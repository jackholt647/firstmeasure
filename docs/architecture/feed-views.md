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

## Activity

Read from `work_events`. Events of one kind, by one person, on one project, within six hours are one line with a `count`.
The cursor is the last event placed in a line, so none is shown twice. `ACTIVITY_CATEGORIES` sorts event types into money,
documents, schedule and work; only the fields listed there leave the server.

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
