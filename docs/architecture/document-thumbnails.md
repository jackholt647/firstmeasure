# Document thumbnails

Every list in Template Studio shows the thing itself: themes, document templates and the items in folders such as
Marketing are one near-square card, with a picture on top and the name and details under it; a presentation is a wider
one, as a slide is. A workflow has no picture: it is a short
icon tile (below, "Workflows are icons"). The New
document picker shows the same template pictures. One module does all of it, `public/v1/documents/thumbnails.ts`: add a
kind to `KINDS` there, never another store, queue, route or card.

## What each picture is

| Kind | Picture |
| --- | --- |
| `theme` | One page design of the sample proposal in the theme as it is being edited (`themePagePictures`). |
| `template` | A page (the first unless another is chosen), drawn by the PDF's renderer in the template's own theme with the company's branding and the widgets' samples ([document widgets](document-widgets.md)). An unpublished draft has a picture of its own. |
| `item` | A page of a folder's `document` or `visual_document`. An uploaded photo is its own picture, read at thumbnail size; another file is a sheet with its type on it. Neither is stored here. |
| `presentation` | The first slide of a presentation, with the company in it. An unpublished draft has a picture of its own. One of FirstMate's decks is pictured before anyone has made one from it: the item `library-deck-<deck id>`. |

Marketing is a system folder: its items are media, files, documents and visual documents. There are no email, text or
social templates in the studio. A new item type with a definition is drawn by adding it to the `item` kind.

Sample data is only in the picture. The sample document is never saved, and nothing that resolves, sends, prints or
signs a document reads it. Custom widget code runs in the sandbox it runs in for any render.

## Workflows are icons

A picture of one step of a workflow does not say what the workflow is for, so a workflow is shown as an icon on a calm
square in the brand's tint (`DocumentsAPI.thumbnails.icon`, `.fmdx-thumb-icon`) on a short tile: the icon on the left, the
name and type beside it, the menu and history on the right, three or four across on a desktop and one on a phone. That
tile (`.fmdx-tile-compact` in a `.fmdx-tile-grid-compact`, `ICON_ONLY` in `studio.js`) is for any list whose things have
no picture of their own; a workflow's version history uses the same small tile with date and person. Nothing is drawn
or stored for it. `public/v1/documents/workflows/icon.ts` chooses the icon, in this order:

1. the icon set on the workflow, `definition.icon` (a Font Awesome name, checked on publish). It is part of the
   definition, so it is versioned and rolled back with the rest;
2. the icon of the document type it makes: the type of the templates that start with it (`default_workflow_id`), filed as
   New document files them (the organization's types and assignments, else the kind's icon in `types/registry.ts`), or
   the kind a documents setup recorded on it;
3. what it does: a word in its name (a new lead, an inspection, scheduling, signing, a payment), else the kinds of its
   fields (`measurements`, `signature`, `payment`, an appointment);
4. `fa-diagram-project`.

The workflows list gives each row `icon`, `icon_source` and `icon_automatic` (what it would be without its own), and
`icon_choices`, the list a person searches. A person sets it in the editor's Setup (the `icon.picker` widget, then
Publish); the workflow copilot can put `icon` in the definition it stages; the shared assistant's
`document_workflow_icon_set` publishes the current definition with the icon, or without it to have it worked out again.
A workflow's version history (`/workflows/:id/versions?pictures=1`) gives each version the icon and page names it had.
The reads this takes are listed in the [optimization backlog](../optimization-backlog.md).

## Keeping them current without slowing anything

One row per item in `document_thumbnails` (id `<kind>_<item id>`) holds the choice (`choice`), the number of times it
was asked for again (`take`), and for the published version and the draft (`draft_*`) the JPEG, its `key` and two hashes:

- `stamp`: what a list can tell without opening the item (its version or draft time, the company's brand and details,
  the versions of the themes, the samples). A list compares stamps, answers at once with the picture there is, and
  queues what differs, so any kind of change is caught the next time somebody looks.
- `content`: everything the picture is drawn from. When it has not changed, nothing is drawn: the new stamp is
  recorded. A published draft takes the picture its draft already had.

A draft save, publish or discard queues its own picture once the changes pause; a published theme queues the templates
that now look different. The queue draws one picture at a time in each process (`DOCUMENT_THUMBNAIL_CONCURRENCY`) in
the shared browser, the ones just saved first; a picture that fails is left alone for ten minutes. A finished picture is
announced on `documents.thumbnails` as `{ kind, id, draft, thumbnail }`, and open pages put it in its card
(`DocumentsAPI.thumbnails.follow`) without redrawing the list.

An earlier version of a theme or template is the item `<id>-version-<n>`: the same store, queue, route and event,
drawn when somebody first opens the item's versions (`pictureVersions`, the newest 24). `drawTemplateVersion` draws all
its pages for looking at before rolling back, and keeps nothing.

Raise a kind's number in `DRAWING` when its renderer or its sample changes in a way that should redraw every picture.

## Reading one

List rows carry `thumbnail { key, fit, pending }` (`fit` is `page` or `screen`; `key` is empty until it is drawn) and,
for those who may edit templates and presentations, `draft_thumbnail`. `GET /organizations/:orgId/thumbnails/:kind/:id?v=<key>` returns
the stored picture to whoever may see the item in its list, with `draft=1` only for those who may edit it; it never
draws. A picture never changes under its key, so browsers keep it. In the browser use `DocumentsAPI.thumbnails.paint`,
which shows a blank sheet until there is a picture and swaps a new one in once it has loaded.

## Choosing what one shows

The assistant chooses the page or step, or redraws, with `document_thumbnail_set`; a theme's page design is
`document_theme_change`'s `thumbnail`. Both need `manage_company_settings` and the kind's authoring capability, and
change nothing in the item itself.

Tests: `tests/document-thumbnails.test.ts`, `tests/document-thumbnail-cards-browser.test.mjs` and
`tests/document-create-picker-browser.test.mjs`. Tests that only read lists draw nothing unless `DOCUMENT_THUMBNAILS=1`.
