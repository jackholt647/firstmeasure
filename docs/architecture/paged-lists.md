# Paged lists

A list of an organization's projects or users is read a page at a time: the database filters, orders and cuts it,
and sends only what a list shows. Before this, every list read the whole collection (on dev a project is about
53 KB, 98% of it two copies of its measurement record) and the browser filtered and ordered it.

## List keys

A collection that has a paged list has a **deriver** in `public/v1/platform/list-keys.ts`
(`DOCUMENT_LIST_DERIVERS`): a pure function from one stored document to its list keys.

| Key | Column on `platform_documents` | Meaning |
| --- | --- | --- |
| `sort` | `list_sort` (text, compared as bytes) | Where the document stands. `null`: the list has no row for it. |
| `search` | `list_search` | Lowercased text a search matches as a substring. |
| `hidden` | `list_hidden` | Left out unless the request says otherwise (a project nothing was written to). |
| `tags` | `list_tags` | Exact-match filters (`branch:<id>`). |
| `group`, `rank` | `list_group`, `list_rank` | Documents with the same group are one row: the one with the greatest rank. |

`upsertDocument` writes the keys in the statement that writes the document, so a list never disagrees with the
documents. Order is `(list_sort, updated_at, id)`, all descending (projects, newest first) or all ascending (users,
by name). `platform_documents_listkeys_idx` serves the order and `platform_documents_listgroup_idx` the "one row per
group" check; both are created with the table (`ensureListKeySchema`).

**The projects deriver is a copy of the portal's own rules** (`public/portal/scripts/core.js`: which records are
listed, the date a project sorts by, what a search reads, which projects are one order). `tests/project-list-keys-parity.test.ts`
runs the portal's code and the deriver over thousands of generated projects and requires the same rows in the same
order. Change a rule in both places and bump the deriver's `version`.

**Keys that are missing or old repair themselves.** Each organization records the deriver version its keys were
written with (`platform_list_state`); a list read whose version differs rewrites that organization's keys first. A
document written by anything other than `upsertDocument` (a script, a restore) is marked by a trigger
(`platform_list_stale`) and repaired by the next list read. `scripts/backfill-list-keys.ts` does the first write for
every organization ahead of time; it is optional.

## Reading a page

`queryDocuments(orgId, collection, query)` in `platform/storage.ts` (PostgreSQL: `storage_postgres.ts`; the file
store runs the same query over the whole collection with `queryListedDocuments`, which is also what the tests
compare against). Callers never write SQL. `DocumentListQuery`: `search`, `includeHidden`, `tags`, `alwaysIds`,
`ids`, `limit` (1 to 500), `after` (the `next` of the page before) or `offset` (a numbered pager), `count`,
`countOnly`, and what to leave out of each document (`omitPaths`, `omitSame`).

`GET /v1/platform/organizations/:org/projects` and `.../users` answer a page when the request has `limit`
(`pagedCollectionList` in `platform/api.ts`), and every document, as before, when it has not. Parameters: `limit`,
`page` or `after`, `search`, `count=1`, and for projects `hide_drafts=1`, `view=card`, `ids=a,b`. The answer is
`{ paged: true, documents, next, total?, unfiltered? }`.

**Who may see a row is decided before the cut.** Users: branch scope becomes tags on the query (and the viewer's
own id is always kept), so a page is never short because rows were removed afterwards. The project list has no
per-person filter today, paged or not.

## Cards

`view=card` leaves out what no list shows (`PROJECT_CARD_OMITTED`): the nested copies of the measurement and the
histories inside each measurement record's `raw`, and `data.measurement` where it repeats `data.measurement_project`
(sent as `{ "_same_as": "measurement_project" }`; `PlatformAPI.projects.listPage` puts the copy back). On dev's
shape a card is about 0.7 KB against 33 KB. It also leaves out the parts of the order's manifest only a report reads
(`language_snapshot` is 26 KB an order; the manifest may sit under `raw.manifest` or flat in `raw`) and the parts of
`work_projection` no list reads (`plans` and the active nodes; lists read `instances`, `active_instances` and
`lifecycle`). Before a list reads something new from a project, check it is not on these lists in `list-keys.ts`.

**A card is never saved.** Each shortened record carries `raw._card_view`, and the work projection `_card_view`. The project write routes refuse a body
that carries it (`project_card_copy`), `PlatformAPI.projects.patch` drops such a field, and the baseline a card left
is completed by the first whole read of the project. The project window reads the whole project when it opens.

## The portal's project list

`list_projects` in `core.js` asks the paged route (`platformProjectListPage`):

- **Tiles** (25 a page): one numbered page.
- **Stages, List, Map** (every project): a first page of 200, drawn at once, then pages of 500 behind it
  (`loadRestOfProjects` in `libraries/apps/projects/viewer.js`). A company whose projects fit in the first page makes
  one request and sees exactly what it saw before.
- A status filter, or a list merged with FirstMeasure's own (`duplicate_check`), still reads every project, as cards.

**Changes.** Every project write publishes `projects.changed` with the ids, once a second per organization at most
(`noteProjectListChanged` in `platform/storage.ts`). The viewer re-reads those projects (`ids=`) and puts them in or
takes them out; a list that fits in one page reads itself again, as it did. The two-minute timer no longer reads a
long list whole; it still refreshes a one-page list and the boards.

## Not built

See [the optimization backlog](../optimization-backlog.md): per-stage paging and counts in the database, search
without a scan, the other readers of whole collections, the People list and pickers in the browser, and the CRM.

## Tests

`tests/paged-lists-postgres.test.ts` (the query against the whole list, writes between pages, repair, index use at
20,000 projects and 2,000 organizations), `tests/paged-list-routes-postgres.test.ts` (routes, cards, the save
refusal, branch scope, the change event, query and byte ceilings), `tests/project-list-keys-parity.test.ts`,
`tests/portal-paged-project-list.test.ts` (the portal's code on the paged route against what it answered before) and
`tests/projects-selection-browser.test.mjs` (the viewer). The PostgreSQL ones run with
`node tests/run-embedded-postgres.mjs <file>` in `public/v1`.
