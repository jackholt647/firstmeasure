# FirstMate app kit v1: examples

Three small, complete apps. They show the patterns: states, permissions, search, actions, a tray. The ids are real, but **confirm any id and field with `describe_operation` and `try_data` before copying**: FirstMate changes.

## 1. A contact directory (global app)

`app.json`
```json
{
  "manifest": 1, "kit": "1",
  "surfaces": { "portal_tab": { "entry": "src/main.js", "title": "Directory", "icon": "fa-address-card" } },
  "data": ["contacts.records"],
  "actions": [],
  "permissions": [],
  "styles": ["styles/app.css"]
}
```

`src/main.js`
```js
import { fm, ui } from "firstmate";

export default function start({ root }) {
  // Someone without contacts access gets a calm, working page.
  if (!fm.can("contacts.records")) {
    root.append(ui.page({ title: "Directory", body: ui.empty({ icon: "fa-lock", title: "You don't have access to contacts", text: "Ask an administrator if you need it." }) }));
    return;
  }
  const results = ui.el("div", { class: "directory-results" });
  let latest = 0, timer = 0;

  async function load(query) {
    const request = ++latest;
    ui.render(results, ui.loading());
    try {
      const page = await fm.data.list("contacts.records", { limit: 50, args: query ? { q: query } : {} });
      if (request !== latest) return;                       // a newer search has started
      if (!page.items.length) {
        ui.render(results, ui.empty({ icon: "fa-magnifying-glass", title: query ? "No contacts match" : "No contacts yet", text: query ? "Try a name, an email or a phone number." : "Contacts appear here as you add customers." }));
        return;
      }
      ui.render(results, ui.table({
        columns: [
          { key: "name", label: "Name" },
          { key: "company", label: "Company" },
          { key: "phone", label: "Phone" },
          { key: "email", label: "Email" }
        ],
        rows: page.items,
        sort: { key: "name", direction: "asc" },
        onRowClick: (contact) => fm.ui.openContact(contact.id)
      }));
    } catch (error) {
      if (request !== latest) return;
      ui.render(results, [
        ui.notice({ tone: "danger", title: "Could not load contacts.", text: error.message }),
        ui.button({ label: "Try again", onClick: () => load(query) })
      ]);
    }
  }

  const search = ui.search({ placeholder: "Search name, email or phone", ariaLabel: "Search contacts", onInput: (value) => { clearTimeout(timer); timer = setTimeout(() => load(value.trim()), 250); } });
  root.append(ui.page({ title: "Directory", actions: [search], body: results }));
  load("");
}
```

`styles/app.css`
```css
/* Only layout of the app's own elements. Everything visible is the kit's. */
.directory-results { display: flex; flex-direction: column; gap: var(--fm-space-3); flex: 1 1 auto; min-height: 0; }
```

## 2. To-dos on a project (project view, with an action)

`app.json`
```json
{
  "manifest": 1, "kit": "1",
  "surfaces": { "project_view": { "entry": "src/project.js", "title": "Punch list", "icon": "fa-list-check" } },
  "data": ["todos.items"],
  "actions": ["work.todos.create", "work.todos.transition"],
  "permissions": []
}
```

`src/project.js`
```js
import { fm, ui } from "firstmate";

export default function start({ root }) {
  const projectId = fm.context.project && fm.context.project.id;
  const canChange = fm.can("work.todos.create");
  const listArea = ui.el("div");
  let addKey = fm.uid();                                   // one key per "add" the person means to make

  async function refresh() {
    ui.render(listArea, ui.loading());
    try {
      const page = await fm.data.list("todos.items", { project: projectId, limit: 100 });
      ui.render(listArea, ui.list({
        items: page.items.map((todo) => ({
          id: todo.id,
          icon: todo.status === "completed" ? "fa-circle-check" : "fa-list-check",
          title: todo.title,
          text: todo.due_at ? "Due " + fm.format.date(todo.due_at) : "",
          end: todo.status === "completed" ? ui.badge("Done", "success") : fm.can("work.todos.transition") ? ui.button({ label: "Done", small: true, onClick: () => complete(todo) }) : null
        })),
        empty: ui.empty({ icon: "fa-list-check", title: "Nothing on the punch list", text: canChange ? "Add the first item below." : "Items appear here when someone adds them." })
      }));
    } catch (error) {
      ui.render(listArea, error.code === "denied"
        ? ui.notice({ text: "You don't have access to this project's to-dos." })
        : [ui.notice({ tone: "danger", title: "Could not load the list.", text: error.message }), ui.button({ label: "Try again", onClick: refresh })]);
    }
  }

  async function complete(todo) {
    try {
      // This action names its record in the target.
      await fm.actions.run("work.todos.transition", { status: "completed" }, { target: { scope: "project", projectId, id: todo.id } });
      fm.ui.toast("Marked done", { tone: "success" });
      await refresh();
    } catch (error) { fm.ui.toast(error.message, { tone: "error" }); }
  }

  const title = ui.input({ placeholder: "Add an item", ariaLabel: "New item", onEnter: () => add() });
  async function add() {
    const value = title.value.trim();
    if (!value) return;
    try {
      await fm.actions.run("work.todos.create", { title: value }, { project: projectId, idempotencyKey: addKey });
      title.value = "";
      addKey = fm.uid();                                   // the next add is a new request
      await refresh();
    } catch (error) { fm.ui.toast(error.message, { tone: "error" }); }  // what they typed stays in the box
  }

  root.append(ui.section({
    title: "Punch list",
    body: [listArea, canChange ? ui.row([ui.el("div", { class: "fm-grow" }, title), ui.button({ label: "Add", primary: true, onClick: add })]) : null]
  }));
  if (!projectId) { ui.render(listArea, ui.empty({ title: "Open this from a project" })); return; }
  refresh();
}
```

## 3. My open to-dos (tray, with a badge and saved setting)

`app.json`
```json
{
  "manifest": 1, "kit": "1",
  "surfaces": { "tray": { "entry": "src/tray.js", "title": "My list", "icon": "fa-inbox", "width": 360 } },
  "data": ["todos.items"],
  "actions": [],
  "permissions": []
}
```

`src/tray.js`
```js
import { fm, ui } from "firstmate";

export default async function start({ root }) {
  const body = ui.el("div");
  // A small setting of the app's own, kept per person.
  let showLater = await fm.storage.get("showLater", { fallback: false }).catch(() => false);

  async function refresh() {
    ui.render(body, ui.loading(false));
    try {
      const page = await fm.data.list("todos.items", { limit: 50, args: { includeFuture: showLater } });
      fm.ui.setBadge(page.items.length);
      ui.render(body, ui.list({
        items: page.items.map((todo) => ({ title: todo.title, text: todo.project_title || "", end: todo.due_at ? fm.format.relative(todo.due_at) : "", onClick: () => { if (todo.project_id) fm.ui.openProject(todo.project_id); } })),
        empty: ui.empty({ icon: "fa-circle-check", title: "You're all caught up" })
      }));
    } catch (error) {
      ui.render(body, ui.notice({ tone: error.code === "denied" ? undefined : "danger", text: error.code === "denied" ? "You don't have access to to-dos." : error.message }));
    }
  }

  root.append(ui.section({
    title: "My list",
    actions: [ui.switch({ label: "Later too", checked: showLater, onChange: async (on) => { showLater = on; fm.storage.set("showLater", on).catch(() => {}); refresh(); } }), ui.button({ icon: "fa-rotate", ghost: true, small: true, title: "Refresh", onClick: refresh })],
    body
  }));
  // A tray stays loaded while hidden: refresh when it is shown again.
  fm.on("visible", ({ visible }) => { if (visible) refresh(); });
  refresh();
}
```

## Patterns to keep

- Start by checking `fm.can`; draw less for a person with less access.
- Loading, empty and error states in the same place the data will be.
- Guard against a slow earlier request overwriting a newer one (the `latest` counter).
- One idempotency key per intent; a new one after success.
- After an action, read again.
- Words a customer would use; `fm.format` for dates, money and numbers.
