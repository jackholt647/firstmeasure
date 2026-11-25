# FirstMate app kit v1: `ui` reference

`import { ui } from "firstmate"`. Every builder returns a DOM element. Children can be an element, a string, a number, `null`/`false` (skipped) or an array of those. **Text you pass is always inserted as text, never as HTML**, so data cannot inject markup. Do not use `innerHTML`.

Build screens by composing builders, then `root.append(...)` or `ui.render(root, ...)`.

## Structure

### ui.page({ title, subtitle?, icon?, actions?, body, flush? })

The frame of a `portal_tab`: FirstMate's page header (icon, title, actions on the right) over a scrolling body. `title` and `icon` default to the app's. `actions`: elements, usually buttons or `ui.tabs`. `flush: true` removes the body's padding (for a full-width table or map). The returned element has `.body` (the scrolling container) for replacing content later.

### ui.section({ title?, actions?, body })

A padded block with an optional heading. The outer element of a `project_view`, `contact_view` or `tray`.

### ui.card({ title?, subtitle?, actions?, body, footer? })

A bordered white panel. `footer`: elements aligned right (form buttons).

### Layout

| Builder | Result |
|---|---|
| `ui.stack(children)` | A column with even gaps. |
| `ui.row(children)` | A row with even gaps that wraps. |
| `ui.spread([left, right])` | Two ends of a row. |
| `ui.grid(children)` | Equal columns that fit as many as the width allows (each at least 260px), then wrap. Use for cards and stats. |

Classes for your own containers: `fm-stack`, `fm-row`, `fm-spread`, `fm-grow` (takes remaining width), `fm-grid`, `fm-grid-2`, `fm-grid-3` (fixed columns that become one column when the app is narrower than 720px), `fm-toolbar`, `fm-divider`.

## Controls

### ui.button({ label?, icon?, primary?, ghost?, danger?, small?, block?, disabled?, title?, onClick })

`ui.button("Save")` is a plain button. One `primary` per view at most. `ghost` for low-emphasis and icon buttons. `danger` for destructive actions (ask with `fm.ui.confirm` first). Without `label`, give `icon` and `title` (the title is its accessible name). If `onClick` returns a promise the button shows as busy and cannot be pressed again until it settles.

### ui.input(opts), ui.textarea(opts), ui.select(opts), ui.search(opts)

Common options: `label`, `hint`, `error`, `value`, `placeholder`, `disabled`, `name`, `ariaLabel`, `invalid`, `onInput(value, element)`, `onChange(value, element)`.

- With `label`, `hint` or `error` the result is a labelled field wrapping the control; otherwise it is the control itself. Get the control from a field with `field.querySelector("input")`.
- `ui.input`: also `type` (`"text"`, `"number"`, `"date"`, `"email"`, `"tel"`, …), `min`, `max`, `step`, `maxLength`, `onEnter(value)`.
- `ui.textarea`: also `rows`.
- `ui.select`: `options` is `["A", "B"]` or `[{ value, label }]`; `value` is the selected one.
- `ui.search`: an input with a search icon.

### ui.field({ label?, hint?, error?, control })

A label over any control you built yourself.

### ui.checkbox({ label, checked?, disabled?, onChange(checked) }), ui.switch({ … })

Same options. Use a switch for a setting that applies at once, a checkbox inside a form.

### ui.tabs({ items: [{ id, label, icon? }], selected?, onChange(id) })

A segmented control for the app's own views. Put it in `ui.page({ actions })`. The element has `.select(id)`.

## Showing data

### ui.table({ columns, rows, onRowClick?, sort?, empty? })

`columns`: `[{ key, label?, align?: "right", width?, sortable?, value?(row), render?(row) }]`. A cell shows `row[key]`, or `value(row)`, or the element/text returned by `render(row)`. Columns sort when their header is clicked unless they use `render` (set `sortable: true` and give `value` to sort a rendered column). Use `align: "right"` for numbers and money. `sort`: `{ key, direction: "asc" | "desc" }` to start sorted. `empty`: what to show with no rows (default an empty state). The element has `.update(rows)`.

```js
const table = ui.table({
  columns: [
    { key: "name", label: "Job" },
    { key: "status", label: "Status", render: (row) => ui.badge(row.status, row.status === "done" ? "success" : "warning"), value: (row) => row.status, sortable: true },
    { key: "total", label: "Total", align: "right", render: (row) => fm.format.money(row.total), value: (row) => row.total, sortable: true }
  ],
  rows,
  onRowClick: (row) => fm.ui.openProject(row.id)
});
```

### ui.list({ items, onItemClick?, empty? })

Rows with an optional icon, a title, a second line and something at the end. `items`: `[{ title, text?, icon?, end?, onClick? , …your own fields }]`. `end` is text or an element (a badge, a date). The element has `.update(items)`. Prefer a list in a `tray` or a narrow view, a table in a page.

### ui.stat({ label, value, note? })

One number with its label. Put several in `ui.grid`.

### ui.kv([[label, value], …])

A two-column list of label and value. `value` may be an element.

### ui.badge(text, tone?)

A small pill. `tone`: `"primary"`, `"success"`, `"warning"`, `"danger"`, `"info"`, or none (grey).

## States (every view that reads data needs all three)

| Builder | When |
|---|---|
| `ui.loading(text?)` | While waiting. `ui.loading(false)` shows the spinner only. |
| `ui.empty({ icon?, title, text?, action? })` | Nothing to show yet. Say what would make something appear; `action` is usually a primary button. |
| `ui.notice({ tone?, title?, text, icon? })` | A message in the flow of the page. `tone`: none (info), `"success"`, `"warning"`, `"danger"`. Use `danger` for a failed load, with a Try again button after it. |

## Overlays

### ui.dialog({ title, body, actions?, wide?, dismissable?, onClose? }) → { element, close }

A dialog inside the app, over a dimmed background. `actions`: `[{ label, primary?, danger?, value?, onClick?(close, event) }]`; without `onClick` a button closes the dialog with its `value`. Escape and a click outside close it unless `dismissable: false`. Focus goes to the first field. For a plain yes/no, use `fm.ui.confirm` instead.

### ui.menu(anchorElement, items) → { close }

A dropdown under (or above) `anchorElement`. `items`: `[{ label, icon?, danger?, disabled?, onClick }, { separator: true }]`.

## Small things

`ui.icon("fa-plus")` (a Font Awesome 6.0 solid icon; see `style`), `ui.text(value, className?)`, `ui.muted(value)`, `ui.render(node, children)` (replace everything inside `node`), `ui.format` (same as `fm.format`).

### ui.el(tag, props?, children?)

Any element, for what the builders do not cover. `props`: `class` (string or array), `text`, `style` (an object), `dataset` (an object), `on<Event>` (`onClick`, `onInput`, …), `value`, `checked`, `disabled`, `hidden`, and any other key as an attribute.

```js
ui.el("div", { class: "board" }, columns.map((column) => ui.el("section", { class: "board-column" }, [ui.el("h3", { text: column.name }), column.cards.map(card)])));
```

## Classes you can use directly

Buttons `fm-button` + `fm-primary` `fm-ghost` `fm-danger` `fm-small` `fm-icon-only` `fm-block`; link `fm-link`. Fields `fm-field` `fm-label` `fm-hint` `fm-error` `fm-input` `fm-select` `fm-textarea` `fm-search` `fm-check` `fm-switch`. Surfaces `fm-card` (`-head` `-title` `-subtitle` `-body` `-foot`), `fm-section` (`-head` `-title` `-actions`), `fm-page` (`-header` `-heading` `-icon` `-title` `-subtitle` `-actions` `-body`). Data `fm-table-wrap` `fm-table` `fm-num`, `fm-list` (`-item` `-icon` `-main` `-title` `-text` `-end`), `fm-badge`, `fm-stat` (`-label` `-value` `-note`), `fm-kv`. States `fm-empty` `fm-loading` `fm-spinner` `fm-skeleton` `fm-notice`. Other `fm-avatar`, `fm-progress` (with a `<span style="width:40%">`), `fm-muted`, `fm-mono`, `fm-hidden`, `fm-sr-only`.

**You cannot restyle these.** The kit's styles win over the app's for anything the kit styles. Add your own class next to a kit class to position it (`margin`, `grid-column`, `width`), not to change how it looks.

## Tokens (CSS custom properties)

Use these in your stylesheet for anything you draw yourself, so it matches and follows the organization's colours.

| Kind | Tokens |
|---|---|
| Brand (the organization's) | `--fm-primary`, `--fm-primary-rgb` (for `rgba(var(--fm-primary-rgb), .1)`), `--fm-primary-dark`, `--fm-primary-readable` (primary that is safe as text on white), `--fm-on-primary` (text on primary), `--fm-secondary` |
| Surfaces | `--fm-bg` (page), `--fm-panel` (cards), `--fm-panel-soft`, `--fm-hover` |
| Text | `--fm-text`, `--fm-text-soft`, `--fm-muted`, `--fm-faint` |
| Lines | `--fm-border`, `--fm-border-strong` |
| Meaning | `--fm-success`, `--fm-success-soft`, `--fm-warning`, `--fm-warning-soft`, `--fm-danger`, `--fm-danger-soft`, `--fm-info`, `--fm-info-soft` |
| Radius | `--fm-radius-sm` 8px, `--fm-radius-md` 10px, `--fm-radius-lg` 12px, `--fm-radius-xl` 16px |
| Shadow | `--fm-shadow`, `--fm-shadow-sm` |
| Space | `--fm-space-1` 4px, `-2` 8px, `-3` 12px, `-4` 16px, `-5` 22px, `-6` 32px |
| Type size | `--fm-text-xs` 11px, `-sm` 12px, `-md` 13px (body), `-lg` 15px, `-xl` 18px, `--fm-text-title` 24px |
| Other | `--fm-control-height` 36px, `--fm-font`, `--fm-font-mono` |

Tokens cannot be redefined. Define your own with another prefix if you need more.
