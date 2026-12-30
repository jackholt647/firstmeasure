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

Read from `work_events`. Two tables decide everything, and each has one job:

- **Which events are a line** is the server's: `public/v1/crm/kinds/activity-events.ts`. `ACTIVITY_LEFT_OUT` names the types
  that are never a line and why (another line says it, or nobody did anything); `saysNothing` leaves out single events by what
  they carry (a step that finished because its parts did, a project made by the lead that follows, an appointment whose time
  simply came). `ACTIVITY_UNREGISTERED` names the types writers record without the event catalog. The query asks only for types
  that can be a line, so any other never leaves the server.
- **What a line says** is the browser's: `SAYS` in `public/libraries/view-kinds/activity.js`, event type to icon, whole sentence
  (`L('activity_…')`, by a person, by FirstMate, or by nobody it can name; one and several) and where a press goes. A new event
  type with visibility `activity` needs a sentence there, or the test fails. Never print a type.

**Folding** (`foldOf`): the same thing, by one person, on one project, within six hours is one line with a `count` and its
`items`; a few things that come in bursts (leads, contacts, messages, door knocks, clocking in) fold across projects, clocking in
across people too. The cursor is the last event placed in a line, so none is shown twice. A line that goes on in the next page
or gets a new event later is still one line in the browser (`fold`, `fold_until`), keeps its key, and stays open.

**Who did it** (`doneBy`) is a person here, the customer, FirstMate (`auto`), or nobody. FirstMate is named only when the event
says an automation did it, or a step finished with no one behind it.

**Money**: a line about money needs `view_financials` (payroll also `manage_payroll` or `manage_company_settings`) and is left
out of the query and the filters without it; amounts in other lines are removed. Only the keys in `DETAIL` leave the
server: never the words of a message or comment, or a sender's address or number.

The page draws a day again only when one of its lines changed, so scrolling back a year costs no more per page than the first.

## Team

Posts are the messages people wrote in the feed channel (`readFeedPosts`), pinned ones first. With
`enabled` off in `organization_feed_settings/posts` the kind is not offered, its views are not listed and a post is refused (`team_posts_off`),
the assistant's included; nothing is deleted.

Run `tests/view-kinds.test.ts`, `tests/crm-view-kinds.test.ts`, `tests/feed-api.test.ts` and `tests/crm-views.test.ts` in `public/v1` for changes here.
