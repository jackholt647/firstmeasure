# Photos, Activity and Team: views that read themselves

The old Feed did three jobs in one tab. Each is now a kind of [view](crm.md): it is saved, named, pinned, shared,
filtered and put on a dashboard like a view of leads, and one renderer draws it wherever it appears.

- **Photos**: every photo and video on a project or in the organization's own photos, newest first, by day.
- **Activity**: what happened, repeats rolled into one line.
- **Team**: posts people write. On by default; one organization switch turns the whole of it off.

## How a kind is declared

| Where | What |
| --- | --- |
| `public/v1/crm/kinds/index.ts` | `VIEW_KINDS`: label, term, icon, layouts, what a new view starts as, and its module |
| `public/v1/crm/kinds/<kind>.ts` | `KindModule`: `offered`, `fields`, `page`, optional `facets` |
| `public/libraries/view-kinds/<kind>.js` | the renderer, `FirstMateViewKinds.register(id, { styles, mount })` |

A kind answers **a page at a time by cursor** (`kinds/rules.ts`); it never builds every row in memory. The database does
what it can of the view's filter, then every row is matched against the whole filter (`kindMatcher`), so a rule nobody
pushed down is still honoured. A page may be short and still have a `next`.

**Who may see what is the kind's own check**, on the server, for each row: `kindProjects` (`kinds/projects.ts`) gives the
projects this person sees, by the same rule as the project list. A photo, an event or a post of any other project is
never sent, counted or offered as a filter.

Routes, under `/v1/crm/organizations/:orgId/kinds`: the list, `/:kind/fields`, `/:kind/facets` (what the one-tap filters
offer) and `/:kind/page` (`definition` or `view_id`, `search`, `after`, `scope`). `scope` narrows to one project or
contact: that is how a project's Photos tab is the same view.

## How it is drawn

Hosts are thin: the Views app, the Photos app, a project's tab, a contact and a widget each call
`FirstMateViewKinds.mount(node, { orgId, kind, surface, scope, definition, search, change, tools, open })`. The title, the
view menu, saving and pinning are the host's; one-tap filters and content are the renderer's. A one-tap filter is an
ordinary rule of the view's filter (`setRule`), so the filter editor shows it and saving keeps it. A renderer lays itself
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

Posts are the messages people wrote in the feed channel (`readFeedPosts`), pinned ones first. With
`feed_settings.enabled` off the kind is not offered, its views are not listed and a post is refused (`team_posts_off`),
the assistant's included; nothing is deleted.

Run `tests/view-kinds.test.ts`, `tests/feed-api.test.ts` and `tests/crm-views.test.ts` in `public/v1` for changes here.
