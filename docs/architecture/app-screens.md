# App screens

`public/libraries/app-screens/` is what an app built from screens stands on (GP-750, drawn from Payroll's `core.js`).
Financials uses it; Payroll still has its own copy of the same ideas and can move to it. Start a new app here.

`FirstMateScreens.create({...})` returns the app's core. It gives the app, once:

| Piece | What |
|---|---|
| Words, dates, money | `t(key, fallback, values)` in the app's language namespace; `money`, `moneyShort`, `moneyTiny`, `minus`, `dateLabel`, `dateNear`, `centsOf` (what someone typed, in cents) |
| `actions`, `can` | every control is declared with what it needs (permission keys, `flag:` holds); `ctx.can(id)` |
| Data | one store per organization and scope; a screen watches names (`records?states=overdue`), sees kept answers at once and is told only when an answer differs |
| Writes | `ctx.perform(work)`: busy once, the error in a toast, everything on screen read again, also in the app's other scopes |
| Screens | `defineView(id, { mount(host, ctx) })`, mounted the same in a tab, a project window, a tile and beside the assistant; `ctx.child` mounts one inside another |
| Pages in a screen | `ui.slides(host)`: a page slides over the first and back, both ways; `ctx.screen` is what is on show (`question()`, `context()`), for a panel about it |
| Panels | `ctx.panel(options)` in the app's area ([side-panel.md](side-panel.md)) |
| Markup | `ui`: button, iconButton, segments, search, status, figure, mark, name, state, skeleton, menu, confirm; classes `fms-` |
| Routes | `travel(nav, route, { source, keys, replace })`: what is closed goes back to the entry it was opened from |

Rules:

- Lists are the [data grid](data-grid.md); columns are declared in the app and picked by a `collection_view` entry.
- CSS uses page tokens only. App classes have the app's own prefix; `fms-` is changed here, never overridden in an app.
- A screen fits its container, not the window: container queries `fms` (a screen), `fmsapp` (the app), `fmspanel` (a panel).
- A background read never redraws: `ui.patch` and `grid.update` change what differs.
- A row of buttons at the foot of a panel carries `data-fm-toast-above`: a toast (`platform-ui`) shows above it, never on it.
- The app's `updated` event tells every open screen that something changed; the client that writes sends it.
