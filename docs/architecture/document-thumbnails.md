# Document thumbnails

Every list in Template Studio shows the thing itself: themes, document templates, document workflows and the items in
folders such as Marketing are one near-square card, with a picture on top and the name and details under it. The New
document picker shows the same template pictures. One module does all of it, `public/v1/documents/thumbnails.ts`: add a
kind to `KINDS` there, never another store, queue, route or card.

## What each picture is

| Kind | Picture |
| --- | --- |
| `theme` | One page design of the sample proposal in the theme as it is being edited (`themePagePictures`). |
| `template` | A page (the first unless another is chosen), drawn by the PDF's renderer in the template's own theme with the company's branding and the widgets' samples ([document widgets](document-widgets.md)). An unpublished draft has a picture of its own. |
| `workflow` | A step as the person filling it in sees it, drawn by the workflow runtime on a sample job (`workflow-pictures.ts`). The step is the first that is this workflow's own: most begin with the kind of work and its measurements and end in a review, which look alike everywhere. A workflow with no step that has anything on it is drawn as a numbered list of its steps. |
| `item` | A page of a folder's `document` or `visual_document`. An uploaded photo is its own picture, read at thumbnail size; another file is a sheet with its type on it. Neither is stored here. |

Marketing is a system folder: its items are media, files, documents and visual documents. There are no email, text or
social templates in the studio. A new item type with a definition is drawn by adding it to the `item` kind.

Sample data is only in the picture. The sample document is never saved, and nothing that resolves, sends, prints or
signs a document reads it. Custom widget code runs in the sandbox it runs in for any render, and the page a workflow is
drawn in can load nothing.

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

An earlier version of a theme, template or workflow is the item `<id>-version-<n>`: the same store, queue, route and event,
drawn when somebody first opens the item's versions (`pictureVersions`, the newest 24). `drawTemplateVersion` draws all
its pages for looking at before rolling back, and keeps nothing.

Raise a kind's number in `DRAWING` when its renderer or its sample changes in a way that should redraw every picture.

## Reading one

List rows carry `thumbnail { key, fit, pending }` (`fit` is `page` or `screen`; `key` is empty until it is drawn) and,
for those who may edit templates, `draft_thumbnail`. `GET /organizations/:orgId/thumbnails/:kind/:id?v=<key>` returns
the stored picture to whoever may see the item in its list, with `draft=1` only for those who may edit it; it never
draws. A picture never changes under its key, so browsers keep it. In the browser use `DocumentsAPI.thumbnails.paint`,
which shows a blank sheet until there is a picture and swaps a new one in once it has loaded.

## Choosing what one shows

The assistant chooses the page or step, or redraws, with `document_thumbnail_set`; a theme's page design is
`document_theme_change`'s `thumbnail`. Both need `manage_company_settings` and the kind's authoring capability, and
change nothing in the item itself.

Tests: `tests/document-thumbnails.test.ts`, `tests/document-thumbnail-cards-browser.test.mjs` and
`tests/document-create-picker-browser.test.mjs`. Tests that only read lists draw nothing unless `DOCUMENT_THUMBNAILS=1`.
