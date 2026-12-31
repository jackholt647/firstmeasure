# Images read straight from storage

Read this before changing how a page gets a picture's address, the media file
routes' redirects, what a media record's `direct_urls` holds, profile photo
thumbnails, or resizing a photo before upload.

Before this, every picture was an authenticated API request that read the
session and the media record and then pulled the bytes from the bucket through
Node. A thumbnail took 110 to 210 ms on an idle dev and 24 of them queued
behind the browser's six connections. Now the API decides who may see a
picture and the bucket sends it.

## Rules

1. **Access is decided where it always was.** A signed URL is minted only for
   a record its route has just allowed this caller to read, in the organization
   that check was made in (`withDirectUrls`, `mediaFileRedirect` in
   `public/v1/platform/media_direct.ts`). Nothing in that module decides who
   may see anything. Do not mint from a route that has not authorized the
   record, and never from an id a caller sent without reading the record.
2. **One organization's files are never reachable from another's.** The key is
   built from the checked organization id and the record's own id and path; a
   record that names another organization, an id that is not an id and a path
   that climbs are refused.
3. **Only raster images** (JPEG, PNG, WebP, GIF, AVIF). SVG, HTML, PDF, video
   and anything served as a download keep the file route, where the uploaded
   file rules of [request security](request-security.md) apply. Receipts keep
   the route (they are never kept by a browser). One exception: a `<video>` element on a customer's presentation is
   sent to a signed address after the presentation is checked (`mediaDirectVideoUrl`), because a phone asks for a
   film in dozens of ranges.
4. **A signed URL is never stored.** It stops working within two windows. Store
   the media id; ask for the URL when drawing.
5. **Anything that reads the bytes uses the file route.** The bucket answers no
   CORS headers, so `fetch`, a canvas, `<img crossorigin>`, a video and a
   download get the bytes from the API as before.

## Signing windows

`presignGetUrl` (`public/v1/src/storage/presign.ts`) signs with a time we
choose. `directUrlWindow` rounds the time down to the window
(`MEDIA_DIRECT_URL_WINDOW_SECONDS`, default 3600, 300 to 86400) and signs for
two windows, so:

- every read inside a window returns the identical URL, and the browser keeps
  what it fetched under it;
- a URL handed out in the last second of a window still works for a whole
  window;
- someone who loses access keeps a working URL for at most two windows.

The URL fixes the response's `Cache-Control` to what `mediaFileCaching` gives
the same variant on the file route: a rendition is kept for a year
(`immutable`), an original and any variant of a slot record (a logo, an avatar)
is asked about every time.

## What carries URLs

| Where | What |
|---|---|
| `GET /organizations/:org/media`, `GET .../media/:id`, the upload answer | `direct_urls` (`thumb_160`, `thumb_320`, `thumb_640`, `display`, `original`) and `direct_urls_until` (seconds since 1970) on each record |
| `GET /v1/channels/.../feed/catalog` | the same on `media` and `unassigned_media` |
| `GET .../media/:id/file` | a 302 to the signed URL for a plain `<img>` |
| `GET /customer-portals/.../media/:id/file` | the same, never kept (the share is checked on every view) |
| `GET /document-modules/public/presentations/:token/media/:id` | the same, for a plain `<img>` and a `<video>`; only what that presentation shows |

A record whose file route makes a check a list does not (a post's attachment,
which follows the post) gets no `direct_urls`; its file route redirects after
that check.

**The redirect.** The file route redirects only when the request says it is a
plain picture: `Sec-Fetch-Dest: image`, `Sec-Fetch-Mode: no-cors`, no `Range`
(`isPlainImageRequest`). Every access check has already passed. The 302 is kept
until the window turns for a rendition and never for an original or a slot
record, and it carries `Vary: Sec-Fetch-Dest, Sec-Fetch-Mode` so a `fetch` of
the same address is not answered from it. A client that sends no such headers
gets the bytes.

**Off.** `MEDIA_DIRECT_URLS=off` on a host turns both off. They are also off
wherever media is not in the bucket (file storage), and for a person whose
organization has [offline](offline.md) on: the service worker saves pictures by
reading the file route, which it cannot do across origins. Moving those
organizations needs the bucket to allow cross-origin reads from the app's
origins and the offline engine to save a picture under its media id and variant
(not its address).

## In the browser

`PlatformAPI.media.noteDirect(orgId, records)` remembers the URLs a response
carried (`media.list` and `media.get` call it; the Feed calls it with its
catalog). `PlatformAPI.media.imageUrl(orgId, mediaId, variant)` returns the
direct URL while it has more than a minute left, and the file route otherwise
(also offline, and under a service worker). A direct URL that fails is traded
once for its file route before the app's own error handler runs. Use
`imageUrl` for an `<img src>` in a grid; keep `fileUrl` for everything else.

## Thumbnails everywhere

- `ChannelsAPI.mediaFileUrl(orgId, mediaId, variant)` takes a variant. Chat
  attachments, Feed post and comment images and note images show `thumb_640`
  and link to the file.
- A **profile photo** (a user's avatar or profile slot, a contact's `profile`
  slot) gets 160 and 320 px copies at upload whatever its size
  (`uploadThumbnailSettings`), in both stores. Stored avatar addresses name no
  variant, so the file route serves a profile photo's 320 px copy to a plain
  `<img>` that names none (`defaultFileVariant`); a `fetch` and
  `?variant=original` still get the original.
- A variant an image lacks is served from its original (`mediaVariantEntry`),
  so older and smaller pictures need no migration.

## Before upload

`PlatformAPI.media.upload(orgId, file, { resize })` makes a photo smaller on
the device first: a JPEG, PNG or WebP longer than the limit on a side is drawn
upright (EXIF orientation applied) at the limit and encoded in the same format.
The copy carries no EXIF data. GIF, SVG, HEIC, video, documents, a picture the
browser cannot decode and a copy that came out no smaller are sent unchanged.
The record's id comes from the file the person chose, so a retry is the same
record.

It is **off unless the caller asks**. The project camera, the Feed camera and
project photo uploads (`projectMedia.uploadMedia`) ask. An upload whose file is
the record never does: documents, signed files, measurement artifacts, logos,
what the photo editor saves.

The limit is a setting: 2560 px and quality 0.85 by default, changed for a
page by `__APP.mediaUpload` (`{ resize_photos, max_edge, quality }`) and for
one upload by passing an object. There is no per-organization store or screen
for it yet.

## Tests

`public/v1/tests/media-direct.test.ts`: the published Signature Version 4
example, identical URLs inside a window, organization isolation, who gets URLs
and who gets none, the redirect's conditions and caching, profile photo
variants and the default variant, and the five surfaces' thumbnail addresses.
