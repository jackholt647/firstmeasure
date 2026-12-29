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

Templates has eight tabs: Documents, Presentations (the slides proposals show,
[presentation modules](presentation-modules.md)), Marketing (and an organization's own folders),
Websites (the website and the customer portal, a card each), Forms (website
forms), Workflows (document workflows, call scripts, staff workflows), Messages
(every text and email, those people pick and those FirstMate sends; [message
editor](message-editor.md#the-messages-tab)) and Brand (logo, colours and fonts
on top, themes below). `studioSection=portal` and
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
three views: its steps, the editor ("Edit manually" in the head of every step;
back returns to the step)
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
back whole, and what the person did before it can still be undone. An assistant
saves several times for one request, and that is one step too: `EF.turn()` names
the request being worked on, and every editor's history joins changes of the
same one. The first
thing that changed is scrolled to if none of it is on screen, and what changed
glows once. `quiet: true` leaves out the showing. Without `source: 'agent'` the
document is another one, and its history starts again.

## The assistant in every editor

Whatever a person can do in an editor by hand, the shared assistant can do in the open one. There is one of it: each kind's
conversation is an agentic flow about one record, and what they share is `v1/flows/editor-assistant.ts`.

- **Opening line and suggested replies are data**: `agent.editor` in the kind's `flow_template` entry
  (`template_edit`, `document_view`, `folder_document_edit`, `marketing_piece_edit`, `presentation_edit`, `theme_edit`,
  `web_page_edit`, `form_build`, `workflow_edit`, `call_script_edit`, `message_edit`). `opening`, `reopen` and
  `suggestions: [{ say, when }]`; `when` is the one condition contract (`work/conditions.ts`) over the record's **facts**, so
  a proposal without a warranty is offered one and a page with a contact form is not. The first three that fit are shown,
  never one just said, and they are worked out again after every reply. Never add suggestions in code.
- **Facts** say what is in the record now. Everything made of pages has `text` (all its words, lower case), `words`,
  `widgets`, `pages`, `sections`, `photos`, `empty_photos`, `tables`, `buttons`, `hidden`, `page_numbers`
  (`documents/document-facts.ts`); each kind adds its own (`type`, `portal`, `slides`, `notes`, `designs`, `channel` ...)
  where it calls `registerEditorFlow(flowId, idKey, read)`. A message is not stored anywhere yet, so it comes with the turn
  (`registerTurnEditorFlow`).
- **The rules** (`EDITOR_RULES`) are written once: the smallest change that does it, "this" is what is selected, never make
  up what only the person knows, one sentence about what changed. A kind's entry adds only what is true of that kind.
- **What is selected** comes from the editor: its `showing()` gives `selected_id`, `selected_kind`, `selected_name`
  (`FirstMateTemplateEditor.selectionOf`), and marked words or a table cell, through `context` in `EF.workspace`.
- **Undo**: a tool that saves calls `rememberEdit` (and the kind registers `registerEditorRestore`), so the reply offers
  Undo, and then Redo. It is refused when someone changed the record since.
- **One service**: a tool saves through the function the editor's own route calls. What is done to a whole record from a
  menu (rename, tags, copy, archive, default, an earlier version) is `studio.records.*` for every kind
  (`documents/studio-records.ts`). What can be put on a page (tables that add themselves up, shapes, boxes, buttons, QR
  codes, charts, page numbers, widgets) is one list of layout changes for every surface (`documents/layout-parts.ts`).
- **What is said is what is seen**: sizes change against what a text has now (`style` with `scale`; the size may sit on the
  words, the text, a named style or the theme: `documents/text-look.ts`), and every picture comes with `to_fix`: what runs
  past its edge, texts that run into each other, and a size change that does not show because the text shrinks to its box.
  A tool that changes text sizes returns `...resized(run, sizes)`, one that draws returns `...drawnProblems(run, drawn)`.
- Publishing, sending and charging stay the person's own words or button.

- **One widget**: an editor is one widget beside the conversation. A part of it is a place the widget is asked for
  (`refresh(set)`: a form's `show`, a template's `node`), never another widget or tab.
- **Blanks are never drawn**: `refuseDrawnBlanks` (`documents/text-edits.ts`) refuses underscores in new words. A value
  prints by itself, what only the document needs is asked when one is made, and a signature is an item.

The same change has the same name in every editor's tool: one answer of a question is `add_choice`, `set_choice` or
`remove_choice` in a form, a call script and a document workflow. A tool call with the wrong input is told where it is
wrong and what is taken there (`agents/runtime.ts`, `inputProblem`), so the next one can be right.

A new kind of editor needs: an entry with `agent.editor`, `registerEditorFlow`, tools that save through its service with
`rememberEdit`, and `context` with its selection. Run `tests/editor-assistant.test.ts`, `tests/document-layout-parts.test.ts`,
`tests/studio-records.test.ts`,
`tests/workflow-page-edits.test.ts`, `tests/document-viewer-flow.test.ts`, `tests/presentation-edit-flow.test.ts`,
`tests/workflow-edit-flow.test.ts`, `tests/website-page-assistant.test.ts` and `tests/message-editor-browser.test.mjs`.

## New

Templates' New (`studio.js` `openMaker`, flow `studio_new`) is one page for every tab and folder: the assistant on the
left, what can be made on the right (`makeOptions(section)`). A tap makes it; so do words. Nobody says it twice:

- One of the options: the assistant names it with `set { make, name, build }`; `build` is what they said it should be, and
  `EF.carry(build)` says it in the editor that opens next.
- Something a tool made itself (a document from the library or built from words, a page, a marketing piece, a form):
  `openMadeInTemplates(run, kind, id, name)` (`flows/agentic.ts`) opens it in its editor in the same conversation.
- `agent.starts_over` in the flow: each New is a new conversation, and the last one is kept.

## Look

In the open layout the canvas has no bar under it: pages, "Add section" and full
screen float over its corner (`.fmwe-ch-bottom`).

Chrome uses the `--fm-*` tokens ([colour scheme](color-scheme.md)). Inside a
document `--fm-text` is the document's ink, so an editor's own words use
`--fm-app-text`. A page stays light in dark mode: it is paper.

Whatever opens (a menu, a tray, a window) leaves by the same movement backwards,
so a test waits for it to be `detached`. On a phone the head is one row and trays
are sheets. A new page is a white sheet at once, never an empty grey canvas.

No subtitles, hints or paragraphs on screen: an icon, a word, and a tooltip.
No box in a box. The canvas gets the room.

Icons are Font Awesome 6.0.0: a name added in 6.1 or later draws nothing.

## Room, and one thing open at a time

- **Tight.** Under 760px beside other work (an agent widget, a split screen) the
  frame shows the page first and the conversation over it when asked
  (`.is-tight`). It is measured on the editor's own box, never the window.
- One panel is open at a time. A panel marked `alone` takes the place of the
  settings while it is open; closing it brings back the one before.
- Escape closes the last thing opened, then lets go of what is selected; it never
  leaves the editor.

## Putting something on the page

- The palette and the assistant offer the same things: `widget_insert` in the
  editor's policy decides what can be added, for both.
- A new item lands in the middle of what is on screen, selected, and never on top
  of what is there: a full section, or one a phone draws as a column, gets a
  section after it.
- It has the same size in the design whatever width the page is looked at.
  Website frames are stored at the design width, so screen pixels are turned
  into page units with `shownPxPerPt(el)`, never with a section's height: forms
  and stacked columns make a section taller than its design.
- A new page goes last and is scrolled to.
- The small pictures of pages and sections close in on what is on them
  (`fillThumbnail`); a sheet of paper is always shown whole.

## Words people see

A value, a condition, a colour or a widget is named as a person would say it. A
key, a formula, a version number or a file name on screen is a bug.

Run `tests/editor-frame-browser.test.mjs`, `tests/template-workspace-browser.test.mjs`,
`tests/website-workspace-browser.test.mjs` (websites and the customer portal),
and in `public/v1` `tests/document-editor-outside-change-browser.test.ts` and
`tests/config-library-editor-kind.test.ts` for changes here.
