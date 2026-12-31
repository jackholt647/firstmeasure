# Settings: one design, one set of pages per app

Everything a company or a person sets is drawn with one kit, `public/libraries/settings-kit` (`FirstMateSettingsKit`,
classes `fmst-`). An app has **one set of pages**, and they are the same pages in two places:

| Place | How |
| --- | --- |
| The gear in the app | `S.open(page, options)`: the shared settings window (`AppChrome.settingsModal`, `frameless`) |
| The main Settings | `S.mount(host, { rail:false, … })`: the category's pages are listed on the left of Settings |

Never draw a settings page in only one of the two, a second frame, a second save status or another kind of switch.

## The main Settings

`apps/settings/company.js` is the shell: one list of categories on the left in the groups You, Company, Apps and Work
(`SETTINGS_GROUPS`; a category names its `group` in `settingsSections`), and the page beside it. The category that is open
has its pages under it in the same list (`FirstMateSettingsKit.rail`); there is no second row of tabs. The page's title and
"Saving / Saved" are in its header. On a phone the list is a page of its own and what is chosen slides in over it; a
category with several pages (`many:true`) opens in the list first.

A category gets its content in one of four ways:

- **A kit app** (`KIT_SECTIONS`, `hostKitSettings`). The kit draws the title, the status and the page. A category whose
  pages are in a file of their own is one line in `KIT_FILES` (category -> file): the file is read when the category is first
  opened and makes `FirstMateSettingsKit.create({ id:'<category>' })`; the shell needs nothing else, and settings search
  reads the pages from the file. My Settings and AI Agents are `apps/settings/personal.js`.
  The settings of an app that has no code of its own for them (Channels, Contacts, Documents, Equipment, Reports, Checklists,
  Canvassing, Configuration, …) are in the `APPS` table of `settings-kit/apps.js`: `FirstMateAppSettings.load(id)` reads them,
  `.open(id, page)` is the gear, and `APP_SETTINGS` in `company.js` lists the ones Settings shows. It also has what those pages
  share: `adder` (a line that adds one), `sortable`, `swatches` and `save` (a published action).
  A company without the Communications app has two of its pages by themselves, with `mount({ only })`: Follow-ups and Texts.
- **A kit-styled pane** (`.fmst.is-pane`): Company, Billing, Storage, Domains and App download keep their own code for reading
  and saving and draw the kit's groups and rows. Its `data-size` follows the width like a kit app's.
- **A page that fills the space** and scrolls in its own parts (`FILL_SECTIONS`): the price book, material calculations,
  payroll, automations, connections, lead import.
- **An older pane.** Its own row of tabs is hidden and fed to the list on the left (`syncSettingsSubtabs`), its saving is
  `FirstMateSettingsPages.installAutosave` ([layout contract](../settings-layout.md)). When you change one, move it to the kit.

Addresses are `sub` (the category), `settingsView` (the page) and `settingsEntity` (one thing in it). An older address opens
the page that has it now: `old` in the kit app, `normalizeSettingsLocation` and `renderMoneySettings` in `company.js`.

## The kit

```js
const S = FirstMateSettingsKit.create({ id, title, icon, context(ctx, options), old:{ before:'now' } });
S.define({ id, title, icon, allowed(ctx), load(ctx), draw(ctx, sub) });
```

- `draw` returns markup, or `{ html, title, tools, wide, ready(view) }`; `ready` may return what to do when it is left.
  `sub` is the thing opened in the page, and gives Back.
  A thing opened inside that one (Project Scopes: a scope, then its to-dos) names the one above it with `up(sub)`, and Back
  goes there. `ctx.at(sub)` says what is open on the page without drawing it again, so a link leads to it.
- **Everything saves itself.** A record is `ctx.doc(name, { load, save })`; a control names its place in it (`toggle`, `seg`,
  `input`, `words`, `part`). One save goes out at a time, typing is never written over, and when someone else saved first
  theirs is read and only what was changed here is put on top. `write` may return only what the server changed. A page that saves by itself says so with
  `ctx.told({ error, flush }, 'saving' | 'saved' | 'failed', words)`: the header shows it, on another page too, with Try again.
- Controls: `group`, `row`, `toggle`, `seg`, `input`, `words`, `pick` (a list to choose one from), `flips` (small things that are
  each on or off), `tip`, `fold`, `button`, `chip`, `menu`, `empty`. A page is groups of rows: a label, its control, and a tooltip only where the label cannot say it. No paragraphs, no boxes in boxes.
- `menu(anchor, items, pick, { search, make })`: an item may have a `depth` (a tree), and `make(words)` offers what was typed when
  no item is it. `ctx.loadPeople()` reads who can be picked.
- Someone else saving first is recognised by the server's code (a `revision` conflict, any 409): give a record `read` as well as
  `write`, or their change is refused instead of merged.
- Older pages press the Save buttons of a pane when a field in it changes; the kit's frame is marked
  `data-settings-autosave="off"`, so a kit page may sit in one.
- A page lays itself out by its own width (`data-size`), so it is right in a window, beside the assistant and on a phone.
- The kit loads on demand: `FirstMateEmbeddableApps.ensureFiles(['/libraries/settings-kit/kit.js'])`, then
  `FirstMateSettingsKit.styled()` before anything is drawn. Code that may run before it must do that itself.
- Words are in the language namespace `settings-kit`; an app's own are in the app's.

### Conditions

`settings-kit/conditions.js` (`FirstMateSettingsKit.conditions`) picks conditions of the one contract (`work/conditions.ts`) as lines of
words: `edit(host, { fields, value, onChange })` in a page, `open(anchor, { fields, value, onApply })` at a button, and
`say(value, fields)` for the words. Never write another condition editor in a settings page. A line with no value yet stays on
screen and is not saved.

Notification choices changed on another page or by the assistant arrive as the `notifications.settings` realtime event, sent by
the writers themselves; an open page updates only the rows that differ.

## Scheduling

`apps/scheduling/settings.js` (`FirstMateSchedulingSettings`, opened with `FirstMateScheduling.settings()`), over the published
`scheduling-settings` data and `scheduling.*.save` actions of `v1/appointments/settings.ts`, which the assistant has too.

| Page | What is on it | Saves with |
| --- | --- | --- |
| `types` | the appointment types; one opens as a page (`types`, entity the type's id or `new`) | `scheduling.types.save`, `.order`, `.archive` |
| `rules` | hours, how visits fit, when customers book; `who:<event type>` who can be assigned, `own:<type>:<id>` one assignee's own | `scheduling.rules.save`, `scheduling.assignee-rules.save` |
| `messages` | a line from booking to visit; `confirm`, `reminder` and `way` open one | `scheduling.messages.save` |
| `rescheduling` | what customers can do with a visit; `words` what they read | `scheduling.rescheduling.save` |
| `weather` | weather's own page (`platform-weather/settings.js`, [weather](weather.md)), added last when the company has the forecast; without the file or the switch there are four | `weather.work_limits.save` |

- **A save names only what changes.** The branch's `scheduling` module holds what other parts of the platform keep there too:
  never send or save it whole. The action puts the change on what is saved at that moment, under the catalog's lock, so two
  people on two pages both keep theirs. `revision` is for a caller that wants to be refused (409) when anything changed.
- **A setting turns on what it needs.** Travel, moving and canceling, answering by text and agents each depend on a feature of
  the organization (`NEEDS`): turning the setting on turns it on, and with it off the setting reads as off.
- **0 is a value** (no time between visits, no limit on how far): never `||` a default over it.
- A type put away stays readable for what is booked with it (`catalog.archived`); it cannot be put away while a form books it.
- Which types are asked to confirm is kept on each type (`customer_texts.confirm`); a type without it follows the company
  (`default_required`), and `null` puts it back to that.
- The visit reminder is planned when a visit is saved, again when the setting changes, and sent once
  (`appointment_reminders`, `appointments/service.ts`). A visit booked after its reminder's time gets none.
- Older addresses (`presets`, `availability`, `assignment`, `capacity`, `confirmations`) open the page that has it now.

What a page saves is a published action the assistant has as well; settings never have an AI button or a conversation of their
own. The price book's are `pricebook.settings.*`. Configuration's are `configuration.settings.*`, `configuration.words.*` and `configuration.field*.*`.
[Settings search](settings-search.md) reads the source of the pages, so a new way of declaring them needs its reader in
`public/v1/scripts/settings-search-index.mjs`.

The open page follows what the assistant changes: the kit hears `published.*` (docs/architecture/realtime.md), reads the
page again and draws it only when something on it differs, and waits while a field, a menu or a save is in use. A page that
reads something once into `ctx.data` and then changes it itself names it in `kept` (`K.create({ kept:['me'] })`), or it would
show the old value. A page with an editor of its own (`mount`, `.fmst-fill`) follows by itself.

Run `tests/settings-layout-contract.test.mjs`, `tests/configuration-settings-browser.test.mjs`, `tests/app-settings-publication.test.ts`, `tests/comms-settings-browser.test.mjs`,
`tests/finance-settings-browser.test.mjs`, `tests/crm-settings-browser.test.mjs`, `tests/personal-settings-browser.test.mjs`, `tests/scopes-settings-browser.test.mjs`, `tests/scopes-publication.test.ts`, `tests/scheduling-settings.test.ts`,
`tests/scheduling-settings-effects.test.ts`, `tests/scheduling-settings-browser.test.mjs` and `tests/settings-search-engine-browser.test.mjs` in `public/v1`, and
`tests/app-settings-window.test.mjs`, for changes here.
