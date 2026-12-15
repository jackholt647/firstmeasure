# Photo search by content

People find a photo by what is in it, with no tag or caption: "dumpster", "water heater", "a ladder on the roof".
It works across an organization (the top bar search, the Feed's search box) and within one project (its Photos tab).
GP-260 holds the cost research behind the choices here.

## How it works

- **One index per organization.** Every photo is embedded once, into a vector in a space shared with text, and stored in
  `platform_media_embeddings` (PostgreSQL with pgvector, `halfvec(768)`), keyed like `platform_media` and deleted with
  it. The row carries the photo's project as a column: searching one project is the same index filtered, and moving a
  photo to another project (or renaming, tagging, pinning it) changes the column without embedding it again.
- **What is indexed.** Images in a project's or the organization's `photos` slot: what the Photos app shows
  (`isSearchablePhoto`). Logos, avatars, attachments, videos and audio get a `skipped` row so they are looked at once.
  Satellite thumbnails that live only on the project's photo list (no media) are not indexed.
- **Model.** Google's Gemini Embedding 2 (`gemini-embedding-2`, 768 dimensions) through the Gemini API with the
  `gemini.api_key` provider key: about $0.00012 a photo, a millionth of a dollar a search. A photo is sent as its 640 px
  rendition (converted to JPEG when the provider would not read it). Photos and searches must use the same model, so
  each row records `model`; a new model makes the indexer walk the library again and re-embed. The provider is behind
  `media-search/embedder.ts`, so an open-weights model hosted by us (EmbeddingGemma 2) can replace it.

## Keeping the index current

The worker's `media-search-index` task (`indexMediaTick`, every 10 s) walks `platform_media` in write order
(`updated_at`) from a saved cursor (`platform_media_index_state`). Every media write (upload, move, tag, re-upload)
bumps `updated_at`, so a change is indexed within seconds, and the first run indexes everything there already is.
Each row records the media version it was decided for (`media_updated_at`), so the walk looks back five minutes for
writes that committed late without doing anything twice. What identifies a photo's pixels is its file
(`photoSourceKey`): only a new file is embedded again.

Text descriptions of photos (`platform/media_descriptions.ts`, GP-267) are a separate, complementary search: they
are written to the media's metadata and matched by the Photos app's text search. Writing one bumps `updated_at`, which
the indexer sees as a metadata change only (same file, nothing embedded).

When the provider fails as a whole (no key, refused key, quota, outage), the tick saves nothing and waits, from one
minute doubling to fifteen. A photo that cannot be read or embedded is `failed` and retried with backoff, then
`skipped` after five attempts.

## Searching

`GET /v1/platform/organizations/:orgId/media/search?q=&project_id=&limit=` (`media-search/routes.ts`; Photos Feed or
Project Photos app). The words are embedded (remembered for 30 minutes) and compared with the organization's or
project's vectors exactly (`docs/optimization-backlog.md`, "Photo search scans an organization's vectors"). Among the 200 nearest candidates, a match
clears a floor and is near the best one or has the query as an exact AI keyword (`relevantMatches`).
The bounded keyword check catches details in a wider shot without changing similarity scores. Only photos this person may see in the Photos app come
back: the Feed's own source check (`resolveFeedSource`), the project's photo list (trash and "delete forever" are kept
there, not on the media), a project search only for a project they may see, and someone limited to their assigned
projects sees only those (and no unpaired photos). Where search cannot run it answers `available: false` with a
`reason` (`unavailable`: no pgvector; `not_configured`: no key) and the browser keeps its text match.

In the browser, the top bar's `photo` result type (`FirstMateArtifactSearch.searchPhotos`) requests up to 30 matches
in parallel with the text results after a 120 ms pause and at least two characters. The preview shows three rows of thumbnails with its own scroll area.
**See more** overlays the lower right corner and opens
the Feed's standalone mosaic with the same words and up to 100 ranked matches. Changing the words searches
the organization again. Project and upload date filters narrow those returned matches locally. Selecting a
project photo opens its project's Photos tab, and an unpaired photo opens in the Feed. The search source is offered only when the organization has indexed photos
(`platform/search/result-types.ts`). The Feed and a project's Photos tab (`routeScope: 'project'`) add the server's matches to
their text match (`photoContentSearch` in `photos/feed.js`).

Run `tests/media-search.test.ts` for changes here.

## Not built

- Video and audio search (the model embeds both; not indexed yet).
- An approximate index for very large organizations (see the backlog entry).
- Ranking the gallery by match: the Photos tab filters to matches but keeps its day order.
