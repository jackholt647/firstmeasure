# Document templates: editing

A document template is the document new proposals, contracts, invoices and the rest are made from. Published versions
are immutable (`documents/storage.ts`); this page is about the edit in progress and where it happens.

## One draft

The edit in progress is the template's one draft, `draft` on the template record (`documents/template-drafts.ts`):
`GET .../templates/:id/editing` (the draft, else the published definition), `PUT|DELETE .../templates/:id/draft`, and
the publish route. A draft changes nothing for new documents until it is published. A save with an `expected_revision`
that is no longer current is refused (409), and the editor then offers "Load theirs" or "Keep mine". Every save,
publish and discard is announced on the realtime topic `documents.template.<id>`; open editors follow it, and are left
alone while they hold changes of their own. Editing needs `manage_company_settings` and `documents.templates_studio`.

The editor saves the draft by itself a moment after the last change; there is no Save button, and a save that could not reach the server is tried again by itself. Only an edit counts:
opening a template, or drawing a change from elsewhere, is never reported as one.

## One editor, opened anywhere

`libraries/apps/documents/template-editor.js` (`FirstMateTemplateEditor`, loaded when first needed) holds everything:
a store per template on the page, `mountEditor` (the document, with or without its settings tray), `mountPanel` (the template's own
settings alone) and the header (name, save state, Publish: the shared [editor frame](visual-editors.md)). It is mounted by:

- the **platform widgets** `documents.template_editor`, `documents.template_document` and `documents.template_panel`
  (`libraries/platform-widgets/template-widgets.js`, a small file registered at page start; config `template_id`). The global assistant opens them with `document_template_show` from any conversation;
- **Template Studio › Templates**, which opens a template as the agentic flow `template_edit` (config library
  `flow_template/template_edit`, server `documents/template-flow.ts`, subject `template`) in the player's open layout
  (flows.md, `canvas`): the agent on the left, the same widget beside it. Without the agent (the assistant is off, or the
  flow is missing) the same editor fills the page with the way back in its header.

Widgets about the same template on one page share its store, so the document and the panel may be apart.

The document is drawn with a sample job and there are no tabs on the right. Clicking an item opens one tray with that
item's settings, which changes in place and closes only with its close button
([document widgets](document-widgets.md)). The template's own settings (tags, departments, who may change what, the
details it asks for, its calculations) are in the same tray behind the settings button in the toolbar. A widget declares
the data it needs, and its defaults are set in its own tray (the default payments with the payment schedule). Do not add a
tab, a panel or a shared settings form. The only agent is the one beside the document. The menu's agent items (Translate, Document Agent) go
to it through `mountEditor`'s `agent: { ask(task) }`; without it (a widget in a conversation, or no
assistant) they are not offered.

The assistant edits the same draft without any widget open: `document_templates_list`, `document_template_read`,
`_view`, `_edit_text`, `_layout`, `_set_data`, `_replace` and `_publish` (only when asked)
(`documents/template-assistant.ts`), and the items on it with the `document_widget_*` tools (`documents/widget-assistant.ts`).

## The open layout of the document editor

`FMDocEditor.mount` (and `FMVisualEditor.mount`, which passes it on) takes `shell`: `"open"`, or
`{ layout: "open", lead(host), trail(host), menu() }`. It is a parameter of the one editor, never a copy. Without it the editor is
framed as it always was, which is what "Edit manually" (document-as-sent-editing.md) uses.

- Nothing is drawn behind the page: it floats on the host's background with a small margin.
- The toolbar is a floating strip at the top right with the everyday controls (`OPEN_TOOLBAR`: mode, undo and redo,
  zoom, font, size, bold, italic, underline and colors). Everything else is one menu button: the whole File to Help
  menubar as submenus, the host's own items (`menu()`), and "More tools" for the toolbar controls that were put away.
- The right panel is a floating card that slides away; its button follows the controls.
- `trail(host)` draws the host's own buttons last in the toolbar: Publish at the far right. They never
  leave it. When room is short the formatting goes into the menu first, then font, size and history.
- The size control (smaller, the percentage with its menu, larger, fit) is the same in Doc, Visual and Preview, in the
  same place, and keeps one size between them. It is the PDF viewer's control; there is no second zoom bar.
- The document's place and size move as one (`glide`, one curve and length) when the tray, the assistant or Fit changes
  the room, from wherever it is at that moment, keeping the text being read in place. A size the person chose is never
  changed by the tray. `prefers-reduced-motion` gets the end state at once.
- `lead(host)` draws the host's header at the left of the toolbar's row.
- `panelLabel` is the host's word for the panel's button (Details in the workflow editor), shown while the row has room.

The workflow editor (`doc-workflow/firstmate-workflow-editor.js`, a wrapper of `FMVisualEditor`) adds three options to it:

- `viewSheet: { maxZoom }`: a workflow page is one 600px sheet, not a website, so it is fitted to all the room there is
  (up to `maxZoom`) and glides like a paper page. The renderer still lays it out 600px wide.
- `autoOpenPanel: false`: a field is edited in a card at the field (settings, display condition), and the panel opens only
  from its button or the menu. Keep field settings in that card, never in a second tray.
- `chrome.paletteOver`: the palette's panel opens over the canvas, and steps aside while something is dragged out of it.

Anything drawn around the page listens to the editor: `moved` (the page has another place or size, on every frame of a
glide) and `glide` (`{ from, to, duration, easing }`, for bars that share the canvas's room). Never place such a control
on scroll and resize alone. Run `tests/workflow-editor-field-card-browser.test.mjs` for changes here.
- What fits follows the editor's own width, never the window's: under 860px the panel comes over the document, under
  560px the header takes its own row, the toolbar scrolls sideways and the panel fills the editor.

## The list

Template Studio's Templates, Workflows and Themes are one continuous grid each (`drawCardList` in `studio.js`), with no
headings. Pinned templates come first in their own order, then a thin line, then everything else in the order of the
organization's document types (`GET /document-types`, what New document and Document types use), by name within a type.
A workflow has the type of the templates that start with it, and its card shows an icon
([document thumbnails](document-thumbnails.md#workflows-are-icons)). `DocumentsAPI.filing` says which type a template is filed
under and which are pinned; the project's New document reads the same two functions, so never write a second rule.

- **Pins** are the organization's, the ones at the top of New document (`settings.pinned_template_ids`,
  `documents.pinTemplates`, up to 12): the card's pin, its menu, and dragging or Move earlier / Move later for the
  order. Workflows and themes have none.
- **Search and Shown** are the slot `documents.studio.list` ([slots](slots.md)): types, tags (when anything has one) and
  Archived, everything at first. What is hidden is remembered while the studio is open, so a new type shows by itself.
  The menu is `AppSlots.shown`, for any list that chooses what it shows.
- **A card** is a picture, the name (two lines) and one short line: its type and what is out of the ordinary
  (unpublished changes, a status other than active). A star marks the default of its type.
- **One document is one card**, at its latest version. A card with earlier versions opens outward into them
  (`version-history.js`: `GET .../versions?pictures=1`, pictures by [document thumbnails](document-thumbnails.md)). Looking
  at one shows its pages; rolling back asks, then publishes that definition as a new version. It re-reads the template
  first and says so when unpublished changes would be lost. No version is changed or removed, and documents keep theirs.

A redraw changes only the cards that differ.

## Selection

There is one selection (`state.selection`, node ids) and one layer that draws it (`drawSelection`). Every outline, handle
and chip belongs to that layer, in Doc and in Visual. Do not add another outline, another overlay, or a class on the item
that has to be remembered and removed.

- An outline stores no position. `measureOutlines` reads the item as it is on screen, once a frame, whenever something
  could have moved it (`watchOutlines`: size, content, scroll, a picture arriving, focus). Anything new that moves the page
  calls `touchOutlines()`, with a time for an animation. Nothing else positions an outline.
- Resizing, moving, text reflow, zoom, the tray and the agent never clear the selection. After a render the item is found
  again by its id; a deleted one is dropped. Changing mode commits what is being typed and keeps what the new mode can
  select. Preview shows none. The tray keeps its last item until it is closed.
- `editor.outlineProblems()` says in words what is wrong with the outlines, and is empty when they are right. Tests read it
  after every step; on development it is said once, quietly, in the console, with the steps that led to it.
- An empty page header or footer takes the caret with a click and becomes part of the template with the first thing put in it.

### Several at once

In Doc every paragraph is a text box of its own, and the browser's selection ends where the box does. Text chosen past
that is part of the one selection: `state.picks` is a list of pieces, `{ node_id, block_id, from, to }` in characters (a
value is as long as its formula), beside the items in `state.selection`, and the same layer outlines both (`text:` ids).

- **Ctrl** (Cmd on a Mac) and a click adds or takes away a paragraph, a filled-in value or an item. **Shift** and a click,
  a drag past the end of a text box, and Shift with the arrow keys take everything from where it began. From a cell of one
  row to the same cell of another it is that column, as in a table (`columnBetween`). An item in front of or behind the
  text has no place in between: Shift adds or takes it away.
- One piece alone is the browser's own selection (or `state.field`) again, so nothing else has to know about pieces. With
  pieces, the browser has no selection and the editor has the keyboard; the browser taking one in the text ends them.
- What acts on the text goes over `pickedText()`: `format`, `mutateCoveredBlocks`, `applyStyleRef`, copy and cut, and
  `deleteSelection`. It changes the saved runs, not the page, and is one step. Bold, italic and the like take everything
  one way: on, unless all of it is on.
- Delete (`removePicks`): a paragraph picked whole goes with its line; a cell of a row stays, empty, so the others keep
  their place, unless the whole row was picked; what is left of the first and last paragraph of a stretch becomes one.
  Typing replaces a stretch, and does nothing to pieces picked one by one.

## Placing items

`spotFor` turns a box on screen into what is stored for an item, for the page and parent it is really in, and
`placeCommands` stores it. Dragging, all eight handles, arrow keys, the layout choices, paste and insert go through them;
`showAt` draws a gesture with the same numbers, so what is seen is what is kept. Never compute a frame anywhere else.

- Front and Behind move an item to the page it is seen on, at that place. Top and bottom and In line put it in the text
  beside what it was next to. An item dragged out of the text leaves it as it is picked up (`state.lifted`), so the pages
  under the hand are the pages it lands on.
- `carry` is the one way to drag or resize: it calls back whenever what is under the hand may have changed (the hand, a
  scroll, a zoom), scrolls near the edges, and ends by Escape or a lost pointer with nothing changed. While it runs no
  text is selected and nothing on the page answers. `lift` draws what is carried: a picture of it above everything, its
  held point under the cursor at every zoom (tested to 1px). Guides show where a free item will snap to; it goes there
  when it is let go. In Doc an item in the text goes between two pieces, where the line shows (`flowSpot`), and the text
  closes and opens around it (`settleAfter`).
- An item the assistant adds without naming a neighbour goes between blocks of the text (`placeInText`): money under the
  payments, the rest before the signatures, never over the text or in a header. The editor scrolls to it (`reveal`).
- A page that only exists because the text runs on to it cannot hold an item by itself. The item keeps
  `props.near` (`{ id, part, dy }`): the paragraph or list it was put beside. The renderer (`placeNear`) puts it there, on
  whatever page that is, in the editor, for the customer and in the PDF.
- The model keeps items reachable whoever moves them: after every command `settledFrame` refuses sizes that are not numbers
  and keeps widgets and lists on their page, and some of any artwork. A template opened with an item outside every page shows
  it on the nearest one (`settleLostNodes`); that is saved with the next edit, not by opening it.
- Behind the text, an item is selected wherever it is what is seen at that point: not on words, a picture or a fill. It is
  drawn under the words in every mode and in the PDF.
- In Doc, an item set in front of or behind the text that is dragged over a column of a row, or beside or just under
  something in the text, goes into the text there (`intoTextAt`, `intoTextCommands`): the insertion line shows where, and
  letting go is one step. Over a column it is stacked with what is there (a column holding one thing becomes a stack of
  the two). Holding Alt keeps it where it is put, in front or behind. The tray still switches between in line, in front
  and behind.

## Clicking in a page

Doc is a word processor. A click anywhere on a page that is not on words or an item puts the caret at the nearest place
in the text (`caretFromClick` in the Doc projection): on the nearest line at the same distance across, at the end of the
words above or the start of the words below a gap, or after the last thing on the page.

- What sits in the flow (a widget, a picture, a row of boxes) takes up lines, so there is always a place right before and
  right after it. A click beside or below it goes after it; above it, before it. An empty frame between things is only
  room, never an item.
- Where there are no words at that place, the editor offers an empty line (`openSlot`, an overlay that changes nothing). The
  first thing typed into it makes it a paragraph of the template, and the typing that follows is the same undo step; a
  page break there (Ctrl+Enter) is one step and the caret goes to what now starts the next page. A line made this way and
  left empty is taken away again.
- The arrow keys reach the same places: down from the last line of some words goes past what follows to the place after it.
- Items in front of or behind the text are not in the flow and take no part; a click on one follows the selection rules.
- Empty paragraphs at the end of the text print nothing (the renderer leaves them out of Preview, the customer's copy and the
  PDF), so a line left at the end never makes a blank page.
- A page break moves what follows it to the next page; what comes before it still runs on over pages as usual.

## Filled-in values

In a template's editor a value the document fills in is one character of the text and one item: a click takes all of it
(`state.field`, drawn by the same outline layer as `field:`), and it has the toolbar and the tray. Only there: `samples` is
the switch, so "Edit manually" on a sent document keeps [its own rules](document-as-sent-editing.md), and a value inside a
widget belongs to the widget.

- `state.field` is which paragraph and the how-manieth value in it, never an element: it is found again after every render
  (`fieldPieces`). The browser's own text selection leads, and `readField` follows it.
- Its look is stored on its run (`text: "{{...}}"` beside `font`, `weight`, `color`), so what a customer gets has it.
  `formatValues` writes it, because the browser's formatting commands pass over a value. Text and values selected
  together are formatted in one step.
- Typing never replaces it: with a value selected the words go after it. Backspace or Delete beside one takes hold of it and
  a second press removes it. Copy and paste carry `application/x-firstmate-text`, where it is still a value; another
  program gets the words.
- What is read back from the page keeps what the page does not show (`keepLook`), and a paragraph nobody touched is saved
  exactly as it was (`untouchedKept`).
- What it is and how it is written belong to [document variables](document-variables.md): the tray mounts their component
  (`fieldBody`) and `changeField` puts the new value, with what it asks of the template, in one step.

### Putting one in

Typing `{` in the text, Insert › Variable and the words' own menu open the list of values (`FirstMateDocFields.mountPicker`)
at the caret; Escape after `{` types a plain `{`. Selected words become a value with the look they had ("Make this a
variable"); "Make this plain text" is the reverse. Each is one step with what the value needs of the template
(`definition_patch`), made by `putValue` and `changeField` over `FMVariableBlocks`. A setting that holds a value
(`kind: "binding"`, a widget's data) is `bindingField`: its name and the same list. Nothing in the editor shows a formula,
key or path, and there is no second list of tokens.

## The theme

The theme button is in the toolbar beside the settings button (in the menu when there is no room). Its list has
**Company default** first, then the themes, read when it opens.

- `definition.theme_ref` null means the template follows the organization's default: each new document takes the default
  as it is then. A `theme_ref` is a choice and stays. A document keeps the theme it was made with. An untouched library
  template follows the default whatever its entry suggests, and is opened for editing that way. The meaning is in one
  place, `documents/template-theme.ts`, used for new documents, thumbnails and the assistant's pictures; the editor gets
  `default_theme_id` from `/editing`.
- Pointing at a theme, the arrow keys, or a first tap draws the open document in it (`editor.showTheme(definition)`): no
  edit, save, undo step or request, and what was being read stays in place. Leaving, Escape and closing draw its own
  again. Choosing is `editor.chooseTheme(ref)`, one edit.
- "Edit theme" opens the theme in use and comes back to the same place (`editTheme` and `at` of `mountEditor`; a host
  that passes no `editTheme` has no link).
- The assistant: `document_template_themes`, `document_template_theme_show` (the same preview, nothing changed),
  `document_template_theme_set`.

## Tests

`tests/document-editor-insert-value-browser.test.ts`: putting values in and back into words. `tests/document-editor-theme-browser.test.ts`: the theme button; `document-template-drafts.test.ts`: what following the default means.

`public/v1/tests/document-editor-fields-browser.test.ts` covers filled-in values: formatting, keyboard, clipboard, tray and
what a customer sees.

`public/v1/tests/document-editor-click-caret-browser.test.ts` covers clicking in a page at 67% and 100%, and
`document-pay-box-layout-browser.test.ts` that nothing in the payment box is drawn over anything else at any amount.

`public/v1/tests/document-editor-selection-browser.test.ts` covers selection and placing: what people reported, and a random
run that does anything in any order and checks everything above after each step. Three short seeds run by default;
`EDITOR_SEEDS=1-40 EDITOR_STEPS=60` is a long run, and a failure prints its seed and the fewest steps that repeat it.

`tests/document-template-drafts.test.ts` (in `public/v1`), `tests/template-workspace-browser.test.mjs` (screenshots with
`TEMPLATE_WORKSPACE_SHOTS=<folder>`), `tests/documents-studio-ui-contract.test.mjs` and
`tests/work-departments-browser.test.mjs` (in `public/v1`). The list: `tests/documents-studio-list-browser.test.mjs`.

## The proposals

The library's three proposals (`tpl_instant_roofing_options`, `_detailed`, `_onepage`; document setup makes a company's
`tpl_setup_proposal` from one of them) share one design built from widgets: `fm.options@1`, `fm.line_items@4`,
`fm.payment_schedule@2`, `doc.signature`, `doc.pay_now`. Their wording is ordinary text, so the setup's wording step still
finds it. A heading that must not be left alone at the foot of a page has `props.keep_next` (and so does the space under
it): the renderer moves it with what follows. To look at a template while writing it:
`npx tsx scripts/draw-document-template.ts <entry.json> <folder> [theme id...]` in `public/v1`.

A demo company copied from a master built before a library change gets the current proposal at launch
(`refreshDemoProposal` in `development/demo-company/setup.ts`, by the library entry's `base_sha256`).

In Doc view a flowing page's own texts are typed into where they stand, whether the page body is one linked text stream
or an ordinary frame (`overflow: "paginate"`, as in these proposals). What a widget, a repeated row or a shared section
draws is not the template's text. A part that only stands in for something missing (`bind.if: "!not_empty(...)"`, the
company's name when there is no logo) is left out of the preview while the sample has the real thing.
"Who signs" and "Must be signed" in the signature's tray read and write the document's own signature record.

The picture of a template in Template Studio and in New document is drawn by
[document thumbnails](document-thumbnails.md).
