# FirstMate app kit v1: `fm` reference

`import { fm } from "firstmate"`. Also passed to the entry function, and available as the global `fm`. Every call that talks to FirstMate returns a promise and rejects with an `FmError` (`code`, `message`, `status`, `details`); see `guide` for the codes.

## fm.context

The current state: `surface`, `channel`, `app`, `viewer`, `organization`, `project`, `contact`, `device`, `theme`, `locale`, `operations`, `permissions`, `online`, `params`. Full shape in `guide`. Always read it fresh (`fm.context.project`), do not copy it at load.

## fm.can(id) → boolean

Whether this viewer can use a data source or action **that app.json declares**. `false` for anything undeclared. Synchronous.

```js
if (fm.can("contacts.records")) body.append(contactsCard());
```

## fm.permissions.has(key) → boolean

One of the app's own permissions from `app.json` `"permissions"`. Synchronous.

## fm.data

Ids are `provider.export`, exactly as returned by `find_operations`. Every id must be in `app.json` `"data"`.

Options shared by all three:

| Option | Meaning |
|---|---|
| `project` | A project id. Makes the request about that project (`target: { scope: "project", projectId }`). Required by sources whose scopes are `["project"]`. |
| `target` | The full target if you need one: `{ scope: "organization" }` (default), `{ scope: "project", projectId }`, optionally `id` or `branchId`. Never an organization: it is always the viewer's. |
| `args` | The source's own arguments, per its `args_schema` from `describe_operation`. |

### fm.data.read(id, options?) → Promise<value | null>

One value. `null` when there is none. Extra option `path`: a JSON pointer into the value (`"/address/city"`) to get part of it.

```js
const project = await fm.data.read("projects.record", { project: fm.context.project.id });
```

### fm.data.list(id, options?) → Promise<{ items, nextCursor }>

One page of a listable source. Options: `limit` (1–200, default 50), `cursor` (pass the previous `nextCursor`; `null` means no more).

```js
let page = await fm.data.list("contacts.records", { limit: 100 });
while (page.nextCursor && items.length < 500) page = await fm.data.list("contacts.records", { limit: 100, cursor: page.nextCursor });
```

### fm.data.select(id, options?) → Promise<object[]>

The rows of a listable source that match, filtered and sorted by FirstMate. Prefer it to listing everything and filtering in the app.

| Option | Shape |
|---|---|
| `where` | `{ match: "all" \| "any", rules: [{ field, operator, value }, …] }`. `field` is a dot path into a row (`"status"`, `"address.city"`). Rules can nest another `where`. Max 32 rules. |
| `period` | `{ field, from?, through? }`: rows whose date field is in the range, both ends included. ISO dates or date-times. |
| `orderBy` | `{ field, direction: "asc" \| "desc" }`. |
| `limit` | 1–5000, default 1000. **More matches than the limit is an error**, never a shortened result: narrow the query. |
| `fields` | Dot paths to return instead of whole rows: `["name", "address.city"]` gives objects keyed by those paths. Use it for large rows. |
| `withKeys` | `true` returns `{ key, revision, value }` per row instead of the value. |

Operators: `equals`, `not_equals`, `in`, `not_in` (value is a list), `contains`, `not_contains`, `starts_with`, `ends_with`, `is_present`, `is_missing` (no value), `greater_than`, `greater_or_equal`, `less_than`, `less_or_equal` (numbers), `before`, `after` (an ISO date, `"now"`, or relative such as `"now-7d"`, `"now+2h"`).

```js
const open = await fm.data.select("projects.records", {
  where: { match: "all", rules: [{ field: "status", operator: "equals", value: "open" }, { field: "created_at", operator: "after", value: "now-30d" }] },
  orderBy: { field: "created_at", direction: "desc" },
  limit: 200,
  fields: ["id", "name", "status", "created_at"]
});
```

## fm.actions.run(id, input?, options?) → Promise<result>

Runs a published action as the viewer. `id` must be in `app.json` `"actions"`. `input` is an object matching the action's `input_schema`. Options: `project` / `target` as above, `idempotencyKey`.

- An action changes real things. Run it from something the person did (a click), never on load.
- A retry with the same `idempotencyKey` never does the action twice and returns the first result. Without a key each call is a new request. For anything a person might double-click, pass a key you make once per intent: `fm.uid()` when the form opens.
- `ui.button({ onClick })` already disables itself while the promise it returns is pending.
- In a server preview and in `try_action`, actions are dry runs and resolve to `{ simulated: true, action, effect }`.

```js
const key = fm.uid();
save.onclick = async () => {
  try {
    await fm.actions.run("work.todos.create", { title: field.value }, { project: fm.context.project.id, idempotencyKey: key });
    fm.ui.toast("To-do added", { tone: "success" });
  } catch (error) { fm.ui.toast(error.message, { tone: "error" }); }
};
```

## fm.storage

A small key/value store that belongs to the app. Values are JSON.

| Call | Result |
|---|---|
| `fm.storage.get(key, { scope?, fallback? })` | The value, or `fallback` (default `null`). |
| `fm.storage.set(key, value, { scope? })` | `true`. |
| `fm.storage.delete(key, { scope? })` | `true`. |
| `fm.storage.keys({ scope?, prefix? })` | `string[]`. |

`scope`: `"user"` (default: this viewer only) or `"organization"` (shared by everyone who has the app; anyone with the app can write it). Keys: 1–120 of letters, digits, `.`, `_`, `:`, `-`. Limits: 64,000 bytes per value; 500 keys and 1,500,000 bytes per scope. It is for settings and small state, not for copies of FirstMate's data. Changes need a connection.

## fm.ui (things that happen in the page around the app)

| Call | Result |
|---|---|
| `fm.ui.toast(message, { tone?, title? })` | FirstMate's toast. `tone`: `"info"` (default), `"success"`, `"warning"`, `"error"`. |
| `fm.ui.alert(message, { title? })` | Resolves when dismissed. |
| `fm.ui.confirm(message, { title?, okLabel?, danger? })` | Resolves `true` or `false`. Use before anything that cannot be undone. |
| `fm.ui.prompt(message, { title?, value? })` | Resolves the text, or `null` if cancelled. |
| `fm.ui.openProject(projectId, { tab? })` | Opens FirstMate's project window. |
| `fm.ui.openContact(contactId)` | Opens FirstMate's contact window. |
| `fm.ui.setBadge(count)` | Tray only: the number on its top bar button. `0` clears it. |
| `fm.ui.close()` | Tray only: closes the tray. |

For a dialog with your own content use `ui.dialog` (see `ui`).

## fm.media.url(mediaId, { variant? }) → Promise<string>

A URL for an `<img>` of a FirstMate picture (a project photo, a logo) the viewer may see. Needs `"media": true` in `app.json`. `variant`: `"thumbnail"` (default), `"preview"`, `"original"`. Media ids come from data you read. Pictures only.

## fm.asset(path) → string

The URL of one of the app's own pictures by its path in the app: `fm.asset("assets/logo.png")`. Empty string if there is no such file. Synchronous.

## fm.on(name, handler) → unsubscribe, fm.off(name, handler)

| name | detail |
|---|---|
| `"context"` | The changed part of the context (`theme`, `device`, `online`). `fm.context` is already updated. |
| `"visible"` | `{ visible }` for a tray being shown or hidden. Refresh on show. |

## fm.format (in the viewer's locale)

`fm.format.number(value, options?)`, `fm.format.money(value, currency = "USD")`, `fm.format.date(value, options?)`, `fm.format.dateTime(value)`, `fm.format.relative(value)` ("3 days ago"). A missing or invalid value gives `"–"`. Use these instead of formatting by hand.

## fm.uid() → string

A new random id (32 hex characters). Use it for an `idempotencyKey` or a storage key. `crypto.randomUUID` is not reliable inside the frame; use this.

## fm.online → boolean, fm.log(...values), fm.Error, fm.kit

`fm.log` writes a line the person building (and the assistant, with `read_console`) can read; it does nothing visible. `console.error` and `console.warn`, uncaught errors and unhandled rejections are reported there too. `fm.Error(code, message)` makes an `FmError`. `fm.kit` is `1`.
