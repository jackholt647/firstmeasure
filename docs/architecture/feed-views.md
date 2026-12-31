# Photos, Activity and Team: views that read themselves

The old Feed did three jobs in one tab. Each is now a kind of [view](crm.md): it is saved, named, pinned, shared,
filtered and put on a dashboard like a view of leads, and one renderer draws it wherever it appears.

- **Photos**: every photo and video on a project or in the organization's own photos, newest first, by day.
- **Activity**: what happened, repeats rolled into one line.
- **Team**: posts people write. On by default; one organization switch turns the whole of it off.

## How they are declared

Each is a `ViewKind` ([Kinds](crm.md#kinds)): `public/v1/crm/kinds/photos.ts`, `activity.ts` and `team.ts`, with its renderer in
`public/libraries/view-kinds/`. Their `home` is the Photos app, so someone has them without the CRM.

A kind answers **a page at a time by cursor** (`kinds/rules.ts`); it never builds every row in memory. The database does
what it can of the view's filter, then every row is matched against the whole filter (`kindMatcher`), so a rule nobody
pushed down is still honoured. A page may be short and still have a `next`.

**Who may see what is the kind's own check**, on the server, for each row: `kindProjects` (`kinds/projects.ts`) gives the
projects this person sees, by the same rule as the project list. A photo, an event or a post of any other project is
never sent, counted or offered as a filter.

The Views app reads them with its own `/query`. Everywhere else reads
`/v1/crm/organizations/:orgId/kinds/:kind/query` (`kinds/api.ts`), the same read for people who do not have Views. `scope`
narrows to one project or contact: that is how a project's Photos tab is the same view, and someone with only that tab
must name the project.

## How it is drawn

Hosts are thin: the Views app, the Photos app, a project's tab, a contact and a widget each call
`FirstMateViewKinds.mount(node, { orgId, kind, surface, scope, definition, search, change, tools, open })`. The title, the
view menu, saving, pinning and, in the Views app, the one-tap filters and the size slider are the host's; the content is the
renderer's. Other hosts draw the same chips with `FirstMateCrmKinds` (`apps/crm/kinds.js`). A renderer lays itself
out by its own width (container queries), and a background refresh patches (`pager.refresh`,
[incremental refresh](incremental-refresh.md)).

`tiles.size` (1 to 5) is one setting for pictures and for the tiles of leads, projects and contacts, with one slider
(`sizeControl`).

## Photos

`platform/media_feed.ts` reads pages ordered by when the photo was taken, then id, on the index
`platform_media_taken_idx`. Receipts and documents are not photos. Satellite pictures are (`satellite`), and the default
view leaves them out with an ordinary rule. Picture addresses are signed with their page
([images read straight from storage](media-direct.md)). Search is the content search ([photo search](media-search.md)).

`view-kinds/photos.js` is the only drawing of photos. It works out where each photo goes from its shape, so only the
tiles near the window are on the page and a day out of sight is one empty box. A size, a new photo or a deleted one moves
the tiles that stay; what the person looks at holds its place. Never draw it again to change a tile, and never measure a
tile while scrolling.

Beside the usual host options it takes `fill` ('box': whole rows in exactly that box; 'content': as tall as its rows, three at most),
`sizes: true` (the host has the size slider), `clear()` (takes its filters off, offered when nothing matches) and `gallery` (below).

**What can be done with photos** is `view-kinds/photo-actions.js` (`FirstMatePhotoActions`), for the selection bar, a photo's own menu and the
viewer alike: share, tag, move, download, trash. Each goes through the writer that existed. A photo moves between
projects through `POST …/media/move` (`projects/media-assignment.ts`), checked for the project it leaves and the one it
joins; `GET …/media/projects-near` lists the projects around the person. A change is announced once, as the window event
`fm:photos:changed` with `{ action, ids }`: listen to it rather than reading the list again.

### The viewer

A photo or video opens with `FirstMatePhotoViewer.open({ orgId, id, items, more, scope, changed, tile })` everywhere
(`view-kinds/photo-viewer.js`). It adds the address (`photo`, with `photoScope`), Back, the photos after the last one and growing out of the
tile to the markup library's screen; `route: false` leaves the address alone. Never open the markup viewer for a photo
directly.

### Galleries

A list one record already has (a project's Photos, a contact's media, Docs, the company Documents, a channel's files, the trash) is
`FirstMatePhotoGallery.mount(node, options)` (`view-kinds/photo-gallery.js`, options in its header): the Photos view with
`host.gallery`, under one short header (search, size, tags, the host's buttons, Upload). The header is the slot
`photos.gallery.toolbar`, the selection bar `photos.gallery.dock`. Hand a new list to `set(photos)`; after a change of what the
host itself draws call `draw()`. Neither mounts again. What a record adds (pins, covers, folders, badges, sharing with the
customer portal, a tile drawn as a document) is an option its host gives, never a branch in the gallery. There is no other
gallery: do not write one.

For changes to Photos also run `tests/photo-gallery-browser.test.mjs`, `tests/media-assignment.test.ts`, `tests/project-cover-browser.test.mjs`,
`tests/document-folders-browser.test.mjs` and `tests/project-tab-keep-alive-browser.test.mjs`.

## Activity

Read from `work_events`. Two tables decide everything, and each has one job:

- **Which events are a line** is the server's: `public/v1/crm/kinds/activity-events.ts`. `ACTIVITY_LEFT_OUT` names the types
  that are never a line and why (another line says it, or nobody did anything); `saysNothing` leaves out single events by what
  they carry (a step that finished because its parts did, a project made by the lead that follows, an appointment whose time
  simply came). `ACTIVITY_UNREGISTERED` names the types writers record without the event catalog. `ACTIVITY_NAMES` is the short name
  each type has in the What filter (a test asks for it), and `CATEGORY` places a type whose catalog group is not where someone
  would look for it. The query asks only for types
  that can be a line, so any other never leaves the server.
- **What a line says** is the browser's: `SAYS` in `public/libraries/view-kinds/activity.js`, event type to icon, whole sentence
  (`L('activity_…')`, by a person, by FirstMate, or by nobody it can name; one and several) and where a press goes. A new event
  type with visibility `activity` needs a sentence there, or the test fails. Never print a type.

**Folding** (`foldOf`): the same thing, by one person, on one project, within six hours is one line with a `count` and its
`items`; a few things that come in bursts (leads, contacts, messages, door knocks, clocking in) fold across projects, clocking in
across people too. What an import or an automation makes for many projects at once (`BULK`: documents, material lists,
measurement reports, invoices) with nobody to name is one line for all of it within the hour. The cursor is the last event placed in a line, so none is shown twice. A line that goes on in the next page
or gets a new event later is still one line in the browser (`fold`, `fold_until`), keeps its key, and stays open.

**Layouts**: `list` (by day), `projects` and `people` put the same lines under their project or person, the one something
happened to last first, what has neither at the end. They ask the server for nothing else: a line of several projects or
people is split in the browser into one for each. Three lines of each stand open; because short groups never fill a screen,
only a few pages are read before **Show earlier** asks.

**A note's line says what the note says** (`words`), read through `readableNotes` (`channels/service.ts`), so a note kept to
some departments or people shows its words only to them. No other message's words are sent.

**Who did it** (`doneBy`) is a person here, the customer, FirstMate (`auto`), or nobody. FirstMate is named only when the event
says an automation did it, or a step finished with no one behind it.

**Money**: a line about money needs `view_financials` (payroll also `manage_payroll` or `manage_company_settings`) and is left
out of the query and the filters without it; amounts in other lines are removed. Only the keys in `DETAIL` leave the
server: never the words of a message or comment, or a sender's address or number.

The page draws a day again only when one of its lines changed, so scrolling back a year costs no more per page than the first.

## Team

What people write for each other, and a few posts made by themselves. A post is a root message of the company's hidden feed
channel, so comments, reactions, mentions and files are the ones Channels has (`channels/team-posts.ts`; what a post is about is
on its metadata, listed there). Pinned ones come first. `GET /channels/feed/team` says what this person may do; the page
(`view-kinds/team.js`) and its one box to write in (`team-compose.js`, loaded with the first press) ask nothing else.

**Who.** `view_feed_posts` reads, `comment_feed` writes a post and a comment (every employee by default), `manage_feed` pins,
removes other people's posts and changes the settings. A post about a project is only for people who see that project: every
read, answer, mention and notification asks `teamPostVisible`, a file of a post included (`requirePostOfMedia`), and someone
who may not see it gets the 404 of a post that does not exist. The live event (`feed.post.changed`) carries an id and nothing
of the post. A post whose files are still being sent is only its writer's.

**Posts made by themselves** (`channels/team-automatic.ts`) are config library entries, kind `team_post_event`: the work event,
the conditions that make it count, icon, words and whether a new company has it on. A work event makes at most one post. A post
holds who and which project, never a copy of the event. To offer another, add an entry; there is no code per event. Feed
messages of the older activity feed are kept and not shown.

**Settings** are one page, Settings › Team posts, the same behind the gear (`apps/settings/feed.js`): on or off, who can post,
what is posted by itself. With `enabled` off in `organization_feed_settings/posts` the kind, its views and its widget are not
offered, the routes and the assistant are refused (`team_posts_off`) and nothing is posted by itself; nothing is deleted, and
turning it on brings everything back.

**Hosts** may also give `post` (show this one first, comments open), `draft` (`{ text, project_id, media_ids,
mention_user_ids }`), `only: 'composer'` (the box alone, for what the assistant wrote: the person sends it) and
`settings: false`.

Run `tests/team-posts.test.ts`, `tests/team-view-browser.test.ts`, `tests/view-kinds.test.ts`, `tests/crm-view-kinds.test.ts`,
`tests/feed-api.test.ts` and `tests/crm-views.test.ts` in `public/v1` for changes here.

## The Photos app

`apps/photos/app.js` (app `portal.photos_feed`, named Photos; the tab that was the Feed) is a thin host for people with or
without the Views app: the saved views of the kinds whose `home` it is (`GET /views`), in the look and with the pieces of
the Views app (`crm.css`, the chips and size of `apps/crm/kinds.js`), and the renderer. It has no list, gallery or composer
of its own. A kind nobody shared a view of is there as it starts; someone's own view is beside it, never in its place. The
default views are `crm_view_default` entries (`photos`, `activity`, `team`). Tapped chips, picked people and a search are
looking, not editing: "Save as a view" (in the menu, only then) keeps them as a private view.

- **Address**: `photosView` (a view's id, or its kind), `user` (one person), `photosFind`, `photosWhen` and `photosKind` (a link or the assistant's `platform_navigate` narrows the view with these; they land in the search box and the filters and leave the address when either is changed), `photo` and `photoScope` (the viewer's), `feedPost`
  (one post). The Feed's old links (`feedDensity=posts`, `userTab=activity`, `user`) open the view that shows the same.
- **Left column**: every view can be pinned (`AppChrome.registerSubtabs`, param `photosView`).
- **From elsewhere**: `FirstMatePhotosApp.open({ kind, view, person, search, filter, size, post, draft })` opens the app showing
  that. Prepare `portal.photos_feed` first when it is not loaded.

## Widgets

`view-kinds/widgets.js` registers the pool family `feed` ([dashboards](dashboards.md#the-pool-and-scope)): `photos`, `activity`
and `team_posts`, the kinds' own renderers with `surface: 'widget'`. They take project, contact, period and assignee from the
dashboard; `options` are `view_id` (a saved view; none is the kind as it starts), `size`, and `filter` and `search` (what the
assistant found). Without the company switch Team is not offered.

A Photos widget passes `host.fill`: `'box'` fills exactly the height the dashboard gave it with whole rows (`fillRows` in
`photos.js`; pictures are cropped a little, rows never are), `'content'` is as tall as its rows, three at most (a chat
message). A tile that may only grow to a height is given that height. The project Overview's own `photos` tile already
shows a project's newest photos by default ([project overview](project-overview.md)), so no default dashboard was changed.

## The assistant

It has no button here; the page's assistant is told what is open and changes it.

- **Finding** is two published reads, `photos.find` and `activity.find` (`kinds/publication.ts`, domain `photos`), for the assistant,
  apps and connected agents alike. They read the kinds as the person asking (`readKindPage`), take a job and a person by the
  name someone says (two that match are named, not guessed), days in the company's time zone, and answer with counts, by
  whom and where, and `show`: the widget that draws exactly what was found.
- **Showing** is that widget in the conversation (`showPoolWidget`): real pictures, pressed to open. The assistant's own tools
  `photos_find` and `activity_find` (`kinds/assistant.ts`) do both in one step.
- **The open view**: the app gives the Views app's own contract, `ui_context.crm` and `crm.view.shown`
  ([crm.md](crm.md)), so `crm_show` changes what is on screen and `crm_save_view` saves it. Never add a second tool for it.
- **A post** is `team_post_draft`: it opens the composer with the words, job and photos in it, and the person presses Post.
  The assistant posts nothing.
- Its suggested questions are `guided_tab_faqs/portal.photos_feed`, chosen by the kind on screen (`when` on `kind`).

Run `tests/view-kinds.test.ts`, `tests/photos-app-browser.test.mjs`, `tests/crm-view-kinds.test.ts`, `tests/feed-api.test.ts` and `tests/crm-views.test.ts` in `public/v1` for changes here.

## The trash

A project's photo is trashed in the project's own list of photos. A photo on no project has no such list, so its own
record says it (`trashed_at`, `deleted_at`), written only by `POST /media/:id/trash` (`setMediaTrash`): by whoever took it,
or anyone with `manage_projects` who may see it. One trash shows both.
