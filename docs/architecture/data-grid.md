# Data grid

`public/libraries/data-grid/data-grid.js`: rows of records against columns that
are data. Use it for a list of records in any app instead of another table. The
file's header is the full list of options.

```js
const grid = FirstMateDataGrid.create(host, { label, columns, rows, rowId, onOpen });
grid.update({ rows, selected });
grid.destroy();
```

## What it settles for you

- **It fits.** The grid measures its own room, not the window. As that shrinks,
  columns leave by `priority` (0 stays longest, 5 by default); the `lead`
  column and the `main` figure stay. Below `cardWidth` (520 px) a row is an item:
  the lead, a line of detail, the main figure. It does not scroll sideways
  unless `scroll` is set, for something shaped like a calendar.
- **It patches.** `update` changes only what differs, so scroll, focus and an
  open menu survive a background refresh ([incremental refresh](incremental-refresh.md)).
  Give `rowId` something that stays the same.
- **Rows open things.** `onOpen` runs on a click or Enter; the arrow keys move
  between rows. A button or field inside a cell keeps its own click.
- **Money is aligned.** `type: 'money'` and `'number'` are right-aligned with
  even figures.

`render` and `total` return HTML (`totalLabel` names the totals row in the lead column; a figure or a total is never cut: its column is as wide as the longest, measured in the page's font), so escape names with `FirstMateDataGrid.esc`.
A column with `value` can be sorted and hidden while empty (`hideEmpty`). Rows
the server sorted are kept in its order with `presorted`. A
value that is not known is left blank or said in words, never 0.

## Views are data

Which columns show, in what order and with what importance is an entry of the
config library kind `collection_view`, read by pages from
`/v1/config-library/read/collection_view`:

```json
{ "title": "People in a pay run", "collection": "payroll.batch",
  "columns": [{ "id": "person" }, { "id": "*" }, { "id": "to_pay", "priority": 0 }] }
```

The app declares every column it can draw; the view picks and orders them.
`"*"` stands for the columns that depend on the data (a column per kind of
earning). An id the app does not know is skipped, and without a view every
declared column shows, so a view can never break a list. It may also carry
`sort`, `layouts`, `default_layout` and `filters`; an app uses the ones it
reads. No screen reads `filters` yet.

Payroll's use is `columnsFor` and `viewOf` in `apps/payroll/core.js`, for
`payroll.run`, `payroll.people`, `payroll.timesheets` and `payroll.shifts`.
Another app names its views `<app>.<collection>`.

Run `tests/config-library-collection-view.test.ts` in `public/v1` for changes to
the kind, and the browser tests of the apps that use the grid
(`tests/payroll-app-browser.test.mjs`) for changes to the grid.
