# Document themes

A document theme decides how an organization's documents look and how their pages are laid out. It is a versioned
document asset (`documents/storage.ts`, kind `document_theme`); library themes are config library entries
(`document_theme`), copied into an organization on first use.

## What a theme holds

- `tokens`: `colors` (primary, accent, text, muted, ...), `fonts` (display = headings, body), `spacing` (`gap_pt`). A color
  is a CSS color or `{ from: "org.branding.colors.primary", fallback }`, which follows the company's brand.
- `colors.table_header` fills the header row of every table that follows the theme, `colors.table_header_text` colors its
  words (left out: `FMDocModel.readableOn` the fill). `type_styles.total` is the total under a table. A theme that sets
  neither leaves both as each template drew them, so older themes draw exactly as before.
- `type_styles`: h1, h2, body, caption, legal, total.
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
  store per theme on a page.
- **Click to change.** The editor shows one sample page (`PAGES`: a proposal's cover, page, pricing and signature, an
  invoice, a website; `libraries/doc-model/theme-sample.js`), switched in the strip under it. After each draw `collect()`
  finds what can be clicked (blocks by `data-style-ref`, tables, artwork, the header, footer and side margins) and lays a
  button over each; a click opens that one entry of `TARGETS` in the tray. A new setting is a `TARGETS` entry, its
  controls (`data-set="name:arg"`) and its `SETTERS` line, never a panel of its own. Margins are dragged on the page.
- **What changed glows**, by comparing each spot's computed look before and after a draw. A change made elsewhere (the
  assistant, another page, undo) goes to the page that shows it first (`changesBetween`, `pageFor`).
- **Undo** is the store's: one step per control, drag or change from elsewhere. Nothing is saved by a button; a save that
  does not get through is tried again (`EF.retrier`).
- **Publish** says what it changes in its tooltip, from the difference with the published definition.
- The website page is drawn in the company's brand, not the theme: websites follow branding only. A click there opens the
  brand's two colors, saved to the brand at once.
- The settings patch in place and never touch a field in use.
- The global assistant has `document_themes_list`, `document_theme_get`, `document_theme_show` (puts the widgets beside
  the conversation: the pair, the preview, or chosen groups), `document_theme_change` and `document_theme_replace` (save
  the draft; no widget needs to be open), `document_theme_view_pages` and `document_theme_publish` (only when asked)
  (`documents/theme-assistant.ts`).
- `brand_get` and `brand_change` (`documents/brand-assistant.ts`) read and change the company's brand: colors, fonts, logo
  shape. They write what the band writes and announce it on the realtime topic `branding`.
- The preview has no panel: the page floats on what is behind it, fitted to all the room there is; the settings are the
  only card. The same in the studio, the assistant and the stacked narrow pair.
- Template Studio › Themes opens a theme as the agentic flow `theme_edit` (config library `flow_template/theme_edit`,
  server `documents/theme-flow.ts`, subject `theme`): the agent beside the same widgets, with the name, save state and
  Publish in one row over them (the player's open layout, flows.md). There is no other theme editor.

## Brand: the band above the themes

Templates › Brand is one page: `PlatformBrandKit.mount(host, { orgId, branchId, prefix })` (`libraries/brand-kit`) draws the
band (logo, colors, two fonts), the theme cards are below it. The band and the theme editor share one
`PlatformBrandKit.model(orgId, branchId)` per page, which saves by itself to the branch's `branding` and its
`presentation_style` module. Brand changes apply at once (there is no draft); documents already made keep the branding they
were pinned to. Settings › Company uses the same markup.

A font is drawn on screen from Google Fonts (`documents.css`); the PDF harness embeds Montserrat only (`render.ts`
`embeddedFontFaces`), so other fonts fall back in a PDF.

## Thumbnails

Every theme has a picture in the Themes list: one page of the sample proposal in the theme as it is being edited. See
[document thumbnails](document-thumbnails.md). The assistant chooses the page design or redraws with
`document_theme_change`'s `thumbnail` option; that never touches the theme itself.

Who may edit: `manage_company_settings` and the `documents.theme_authoring` capability.

Tests: `tests/theme-editor-browser.test.ts`, `tests/brand-kit-browser.test.mjs`, `tests/brand-assistant.test.ts` and
`tests/document-theme-layout.test.ts`.
