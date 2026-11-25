# Folders in a project's Docs tab

GP-272. A project's Docs tab can be organized into folders, the way a desktop
file browser works: New › Folder, open a folder (a click or tap), a breadcrumb
with Back to come out, rename, move and delete from a folder's ⋯ menu (or a
right click), drag documents onto a folder or a breadcrumb with a mouse, and on
any device tick documents (a long press on a phone) and press **Move**. A
document New makes, or a file uploaded or scanned, while a folder is open goes
into that folder.

## A folder only organizes the tab

Where a document sits is kept beside it, never on it: an invoice in a folder is
the same invoice in Finance, receivables, the customer portal and everywhere
else, and a move writes no document revision (so `saveDocumentInstance` and
document history are untouched). Delivered reports, invoices from Payments,
uploaded files and documents made in the document engine are all filed the
same way, by the Docs tab's own id for the entry (`engine:<document id>`,
`invoice:<id>`, an uploaded file's id, `roof_report_pdf`).

## Storage and routes

`public/v1/projects/document-folders.ts`: one record per project in the
ordinary platform document store, collection `project_document_folders`
(file store or Postgres `platform_documents`, no migration):

```
{ project_id, folders: [{ id, name, parent_id, created_at, created_by_user_id, updated_at }],
  placements: { "<entry id>": "<folder id>" } }
```

An entry with no placement, or whose folder is gone, is at the top. Every write
is a read-modify-write on the record's revision, retried when someone else
saved first, so two people moving documents at once never lose a move.

Routes (inside `/v1/platform`, `PlatformAPI.projectDocumentFolders`), each
answering with the whole state `{ folders, placements, revision }`:

- `GET /organizations/:orgId/projects/:projectId/document-folders`: `view_projects`.
- `POST …/document-folders` `{ name, parent_id }`, `PATCH …/document-folders/:folderId` `{ name }`,
  `DELETE …/document-folders/:folderId`, `POST …/document-folders/move` `{ items, folders, to }`:
  `manage_projects` and the CSRF token.

All of them need the apps `project.docs`/`project.documents` and the flag.
Names are one line of at most 120 characters, unique among a folder's folders
(any case); folders nest at most 8 deep and never into themselves. **Deleting a
folder deletes the folders inside it, never a document**: their documents go to
the deleted folder's parent. A project merge brings the merged project's
folders to the survivor (reference adapter `project-document-folders` in
`contacts/references.ts`).

## The flag

`documents.project_folders`, on by default (config library
`capability_defaults/platform`). Off, the tab is flat and works as before, the
routes refuse, and the folders stay stored for when it is on again.

## Browser

`public/libraries/apps/docs/project.js` draws the breadcrumb and folder cards
through the gallery's `introHtml`, filters the gallery and the viewer to the open
folder, adds Move to the selection dock and keeps the open folder in the route
(`documentFolder`, pushed, so Back walks out). `photos/feed.js`
`onItemDragStart({ item, event, selectedItems })` makes tiles draggable for a
mouse and cancels the gallery's drag-select when a drag starts. The document
engine tells its host about every document it makes
(`params.embed.onDocumentCreated`).

Tests: `tests/project-document-folders.test.ts`, `tests/document-folders-browser.test.mjs`.
