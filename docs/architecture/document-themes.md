# Document themes

A document theme decides how an organization's documents look and how their pages are laid out. It is a versioned
document asset (`documents/storage.ts`, kind `document_theme`); library themes are config library entries
(`document_theme`), copied into an organization on first use.

## What a theme holds

- `tokens`: `colors` (primary, accent, text, muted, ...), `fonts` (display = headings, body), `spacing` (`gap_pt`).
- `type_styles`: h1, h2, body, caption, legal.
- `page_masters`: page designs. Exactly one default design (`match.role: "*"`), used by every page that has no design of
  its own, and optional variants for `cover`, `pricing` and `signature` pages, switched off with `enabled: false`. Each
  design has its margins (`content_inset`, points), `orientation` (portrait or landscape), artwork (`chrome`, framed on a
  portrait letter page and re-placed for landscape by `FMDocModel.fitArtworkToPaper`) and artwork clearance
  (`layout.clear_artwork`, default on, and `layout.artwork_gap_pt`, default 18).

## Layout happens at render

Documents are laid out with their theme when they render: `FMDocModel.applyThemeLayout` (the editor, previews and the
PDF all use it), so a template reflows when its theme changes and nothing re-writes a template's page regions. Artwork
flush with a page edge claims that edge (`artworkClaims`): the largest pieces first, and a piece that fits inside a side
already claimed takes that side, so pieces stacked in one corner never squeeze content from two sides.
`tests/document-theme-layout.test.ts` checks every library theme's designs in portrait and landscape.

## A document pins its style

`documents/style-pins.ts`. A document is drawn with the theme version and the branding that were current when it was made:

- `theme_ref: { theme_id, version }`. `implied: true` marks a document with no theme chosen, pinned to its type's
  default. A template names a theme only; the version is chosen when a document is made from it.
- `branding_ref: { branding_id, checksum }`, a record in `document_branding_versions`: the branch's resolved branding
  (colors, words) with its logo inlined, stored once under its own sha256 and never rewritten. It holds no organization
  or media ids, so an organization clone keeps its checksum.

Publishing a theme or changing the branding reaches only documents made afterwards. A document moves only by choice:
picking a theme pins that theme's newest version; `style_update: true` on the document patch moves to the newest theme
version and the current branding (the documents app's "Use the newest" in the theme menu, shown when
`GET .../documents/:id/style` says there is something newer; the assistant's `proposal_builder_style_update`). A Signup
Suite launch restyles the copy's unsent documents in the brand it was given. The worker's `document-style-pins` task
pins unsent documents made before this; a sent one is left as its recipients have it.

**PDFs follow edits.** A snapshot records the `document_revision` it was made at. Until a document is sent, signed or
shared in the portal, its next PDF is made from a new snapshot when the revision has moved, and an edit forgets the stored
file. After that the recipients' copy stays until it is sent again. A signed document is its sealed package, always.
Project and contact details a document shows are not part of its revision.

## Copying a document out

References mean nothing outside their organization. `documents/bundle.ts` is the one way a document leaves:
`exportDocumentBundle` carries the template, workflow, theme and branding versions whole with pictures inlined (and
refuses when it cannot be complete), `importDocumentBundle` makes a new draft elsewhere pinned to its own copies. There
is no route or button for it yet. Inside an organization a copy keeps the references. `platform/org-copy` clones every
version row, so pins hold in a cloned organization.

Tests: `tests/document-style-pins.test.ts`, and the signed document in `tests/document-signing.test.ts`.

## Editing: one draft, the same widgets everywhere

- Published versions never change. The edit in progress is the theme's one draft (`draft` on the theme record,
  `documents/theme-drafts.ts`): `GET .../themes/:id/editing`, `PUT|DELETE .../themes/:id/draft`,
  `POST .../themes/:id/draft/publish`. Each save is announced on the realtime topic `documents.theme.<id>`.
- The theme widgets (`libraries/platform-widgets/theme-widgets.js`; catalog `documents.theme_editor`,
  `documents.theme_preview`, `documents.theme_settings`, sourced from the `document-themes.catalog` export) share one
  store per theme on a page: the preview (one page at a time, a page design switcher, orientation, zoom) and the settings
  in data-driven groups (`GROUPS`: designs, layout, colors, fonts, text) that open and close. A refresh patches a group
  only when what it shows changed and nobody is using it.
- The global assistant has `document_themes_list`, `document_theme_get`, `document_theme_show` (puts the widgets beside
  the conversation: the pair, the preview, or chosen groups), `document_theme_change` and `document_theme_replace` (save
  the draft; no widget needs to be open), `document_theme_view_pages` and `document_theme_publish` (only when asked)
  (`documents/theme-assistant.ts`).
- The preview has no panel: the page floats on what is behind it, fitted to all the room there is; the settings are the
  only card. The same in the studio, the assistant and the stacked narrow pair.
- Template Studio › Themes opens a theme as the agentic flow `theme_edit` (config library `flow_template/theme_edit`,
  server `documents/theme-flow.ts`, subject `theme`): the agent beside the same widgets, with the name, save state and
  Publish in one row over them (the player's open layout, flows.md). There is no other theme editor.

## Thumbnails

Every theme has a picture in the Themes list: one page of the sample proposal, drawn from the theme as it is being
edited by the PDF's renderer (`documents/theme-thumbnails.ts`, `themePagePictures`), never a drawn imitation. One row per
theme in `document_theme_thumbnails` holds the page design it shows (`design`), the JPEG, and the `key` it was drawn from:
a hash of the definition, the design and the company brand. `GET .../themes` gives each theme `thumbnail {key, design}`;
`GET .../themes/:id/thumbnail?v=<key>` returns the stored picture, or draws it first when it is missing or its key is out
of date, so existing themes and any kind of change are covered. A draft save, publish or discard also draws it a moment
later and announces `documents.theme_thumbnails`, which open lists follow. The assistant chooses the page design or
redraws with `document_theme_change`'s `thumbnail` option; that never touches the theme itself. Raise `DRAWING` when the
sample page or the renderer changes. `tests/document-theme-thumbnails.test.ts`.

Who may edit: `manage_company_settings` and the `documents.theme_authoring` capability.
