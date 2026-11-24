# FirstMate app kit v1: data and actions

How an app reads FirstMate's data and changes things. The list of what exists is not in this document, because it changes as FirstMate does: **look it up every time** with the tools.

## The catalog

FirstMate's apps publish two kinds of operation:

- **Data** (`kind: "data"`): typed, read-only values. Id is `provider.export`, for example `contacts.records`, `todos.items`, `company-profile.profile`. Some are one value, some are lists (`listable: true`).
- **Actions** (`kind: "action"`): business operations with an input and a result, for example `work.todos.create`. `effect` says what it does: `read` or `compute` change nothing; `write` changes FirstMate's records; `external` reaches outside (sends a text or email, charges, calls another service).

An app sees only what is published. It never sees another app's code, tables or internal routes. If what you need is not in the catalog, it cannot be done from an app: say so.

### Looking things up

| Tool | Use |
|---|---|
| `find_operations({ query, kind })` | Search by what you want: "contacts", "project photos", "create to-do", "schedule". Returns id, description, `needs` (permission), `scopes`, `effect`. |
| `describe_operation({ kind, id })` | The contract: `args_schema` and `value_schema` for data; `input_schema` and `output_schema` for an action; `scopes`; `needs`; `idempotency`; and a `use` line. Read this before writing code. |
| `try_data({ id, mode, project_id, args, selection, limit })` | Reads real data as the person you work for (the id must already be in `app.json`). Shows the actual shape and values. Schemas are often loose (`string | number | null`); real data tells you what is there. |
| `try_action({ id, input, project_id })` | Validates an action call and checks permission without doing it. |

Never invent an id, an argument or a field. A wrong id fails the build (`operation_unknown`); a wrong field is `undefined` on screen.

## Declaring

Every id the code uses goes in `app.json`:

```json
{ "data": ["contacts.records", "todos.items"], "actions": ["work.todos.create", "work.todos.transition"] }
```

- Not declared = refused (`app_operation_undeclared`), whoever the viewer is.
- Declare only what the code uses. The person publishing must be able to use everything declared, and everyone can see the list.
- Some actions are closed to apps (setup, sandbox seeding, adding people, connecting accounts, refunds, agent tools). `find_operations` does not return them.

## Scopes and targets

`scopes` says where an operation applies.

| scopes | Call |
|---|---|
| `["organization"]` | `fm.data.read(id)`. The organization is always the viewer's; an app cannot name one. |
| `["project"]` | Needs a project: `fm.data.read(id, { project: projectId })`. |
| both | Either. With a project it is about that project; without, across the organization (often limited to what the viewer is assigned to). |
| `["global"]` | Platform reference data, the same for everyone: `{ target: { scope: "global" } }`. |

In a `project_view` the project is `fm.context.project.id`. Some operations identify their record through the target rather than the input: `{ target: { scope: "project", projectId, id: recordId } }`. `describe_operation` and the action's description say when.

`args` are the source's own filters from its `args_schema` (for example `{ q: "smith" }` to search contacts). They are applied by the source, so prefer them to filtering afterwards.

## Reading well

- **One value:** `fm.data.read`. `null` means there is none.
- **A list, page by page:** `fm.data.list` with `limit` and `cursor`. Show the first page and offer more; do not loop over an unknown number of pages on load.
- **A filtered or sorted list:** `fm.data.select` with `where`, `period`, `orderBy`, `limit`, and `fields` to keep the result small. More matches than `limit` is an error (`selection_too_large`): narrow it or page with `list`.
- Read in parallel with `Promise.all` when the reads are independent. The host runs at most 8 at a time and queues the rest.
- Do not re-read on every keystroke: debounce a search by 250ms.
- Results are the viewer's: another person opening the same app may get fewer rows, or `denied`. Never cache FirstMate's data in `fm.storage` (it would show one person's data to another).
- Dates are ISO strings. Money is a number in the organization's currency unless the schema says otherwise. Format with `fm.format`.

## Changing things

```js
await fm.actions.run("work.todos.create", { title: "Call the customer" }, { project: projectId, idempotencyKey: fm.uid() });
```

- Run actions only from something the person did.
- `idempotency: "required"` actions always get a key (the kit makes one per call if you do not). Make your own with `fm.uid()` **once per intent** (when the form opens, not inside the click handler) so a double click or a retry is the same request.
- After a successful action, read the affected data again rather than patching the screen by hand.
- Before a `write` that is hard to undo, or any `external` action (it reaches a customer or costs money), ask with `fm.ui.confirm` and say exactly what will happen.
- An action can fail validation with a message meant for people: show `error.message`.
- Actions need a connection. Offline they fail with `code: "offline"`.

## Permissions

Each operation has `needs`: permission keys the viewer must hold (every entry; `a|b` means either). Empty means any member, with the source's own per-record checks.

```js
const canSeeContacts = fm.can("contacts.records");   // true only if declared and allowed for this viewer
```

- Build the screen from what `fm.can` allows. A person without access should see a smaller, working app.
- Still catch `denied`: access can change while the app is open.
- An administrator may give a person a needed permission **in this app only**; then `fm.can` is true for them here.
- `fm.permissions.has(key)` is for the app's own switches declared in `app.json`. Use it for app behaviour, not as the guard on FirstMate's data (the server already guards that).

## Outside services

An app has no network. Other systems (accounting, CRMs, suppliers) are connected by an administrator in Settings › Connections. A connection publishes its own data and actions under ids starting `external.`, found with `find_operations` like any other and used the same way.
