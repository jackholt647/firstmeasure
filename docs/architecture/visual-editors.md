# Visual editors

Everything people edit by looking at it is edited in one editor: document
templates and single documents, folder documents, change orders, presentations,
marketing designs and pieces, website pages, the customer portal, website
forms, document workflows, call scripts, staff workflows, themes and messages.
An editor is three parts, and a new thing to edit adds only the third.

| Part | What it is | Where |
| --- | --- | --- |
| **Frame** | The row on top, its words, the save, the menu and the shared assistant beside it | `libraries/editor-frame/editor-frame.js` (`FirstMateEditorFrame`) |
| **Canvas** | The thing itself, as large as there is room for; clicking an item opens its settings beside it | `libraries/doc-editor`, `libraries/visual-editor` |
| **Source** | What is edited, where it saves, and what a value is | the app that owns the record |

Not visual editors: dashboards, automations, checklists, training lessons,
App Studio, purchase orders and the invoice entry form.

## Where they are

Templates has six tabs: Documents, Marketing (and an organization's own folders),
Websites (the website and the customer portal, a card each), Forms (website
forms), Workflows (document workflows, call scripts, staff workflows) and Brand
(logo, colours and fonts on top, themes below). `studioSection=portal` and
`themes` still open the right place. Call scripts are in Communications too: the
same script in the same editor.

## A template and one document differ only in their source

In a template a value is a variable; in a document it is the real value, and
typing over it changes that document and everything worked out from it
([editing a document as sent](document-as-sent-editing.md)). Same canvas, same
tray, same tools. Someone without design access edits words and values in a
document; with it, its layout too, and the head's note says "This document
only".

### One document

`libraries/apps/documents/document-editor.js` (`FirstMateDocumentEditor`) is
the source of every single document: a project's document or change order
(`kind: 'document'`) and a folder's (`folder_document`).

- `store(io)` holds what is open. A document with a template keeps its data
  (`params`), its own changes to the template (`overrides`, worked out by
  `FMDocModel.diffDocument` between what was last saved and what is on the
  page) and its theme, and a save sends only what differs. A folder's document
  has no template: its definition is saved whole and its values show a sample
  job, as a template does.
- Values are put on the page by `doc-editor/document-values.js` and typed by
  `FMDocInlineEdit.attachValues`; what can be typed is the server's answer
  (`kind: input`), never the editor's guess.
- Someone else's save is taken in and what is unsaved here goes on top of it;
  only after three tries does the head ask whose to keep.
- `mount(root, { store, designer, ... })` is the template's own canvas and tray.
  `designer: false` leaves words, values, theme and Preview.
- `headOf(store)` is the same head over a view that is not the editor.

A project's document (`documents/project.js`) is one `EF.workspace` around
three views: its steps, the editor ("Edit manually"; back returns to the step)
and the locked view of one that was signed. The steps stay mounted behind the
editor. Never add a second head, save or assistant to one of them.

## The frame

```js
const EF = FirstMateEditorFrame;
const workspace = await EF.workspace(host, {
  orgId, kind: 'website_page', flowId, subject: { page_id }, back: { label, run }, ready,
  widget: { id: 'page', label, mount(el, frame) { /* the editor, with EF.head({ ...frame }) */ return { refresh(set) {}, destroy() {} }; } },
  onTurn: (phase) => phase === 'sent' && save(),   // the assistant reads what is saved
  redraw                                            // the width passed between a phone's and a desktop's
});
```

- `head({ source, kind, icon, note, start, title, actions(), menu() })` is the
  row. A document editor takes it through `head.shell({ panel, tools })`
  (the open layout's `shell`); any other editor through `head.row(host, { modes })`.
  Its buttons become icons and then one menu as the room shrinks, by container
  query: never write a second header or a breakpoint for one.
- `source` is `{ name, rename?, state(), subscribe(fn), settle(mine)?, retry()? }`.
  `state()` gives an id, never words: `loading`, `saved`, `unsaved`, `saving`,
  `retrying`, `error`, `conflict`, `draft`, `published`. The frame has the one
  set of words for them.
- `saver({ save, after, onState })` saves a moment after the last change, one at
  a time. A save that could not reach the server is tried again by itself; a
  refusal is not. There is no Save button.
- `workspace` opens the shared assistant beside the editor, or the editor alone
  where there is none. An editor has no assistant, chat pane or "AI" button of
  its own.
- `menu(anchor, items)` is the frame's menu. Everything that opens closes with
  the same movement backwards.

## What an editor is, as data

Config library kind `editor_kind`, one entry per kind of thing: `title`, `icon`,
`flow` (the assistant's conversation, a `flow_template` entry, where its
suggested replies live), `chat_width`, `palette` (`desktop`, `phone`). Pass the
id as `kind`; the values in code are only what is used until the entry is read.

## A change from the assistant

An editor that is told of a change made elsewhere calls
`handle.setDocument(doc, { source: 'agent' })`. It is one step: undo takes it
back whole, and what the person did before it can still be undone. The first
thing that changed is scrolled to if none of it is on screen, and what changed
glows once. `quiet: true` leaves out the showing. Without `source: 'agent'` the
document is another one, and its history starts again.

## Look

In the open layout the canvas has no bar under it: pages, "Add section" and full
screen float over its corner (`.fmwe-ch-bottom`).

Chrome uses the `--fm-*` tokens ([colour scheme](color-scheme.md)). Inside a
document `--fm-text` is the document's ink, so an editor's own words use
`--fm-app-text`. A page stays light in dark mode: it is paper.

No subtitles, hints or paragraphs on screen: an icon, a word, and a tooltip.
No box in a box. The canvas gets the room.

Run `tests/editor-frame-browser.test.mjs`, `tests/template-workspace-browser.test.mjs`,
`tests/website-workspace-browser.test.mjs` (websites and the customer portal),
and in `public/v1` `tests/document-editor-outside-change-browser.test.ts` and
`tests/config-library-editor-kind.test.ts` for changes here.
