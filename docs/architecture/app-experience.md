# App experience

Which apps a person has, on which devices, with which options. This is one
system. There is no management application and no field application, and no
office-versus-field distinction anywhere in the platform. A role simply gives
different apps in different places.

Permissions are a separate question. App experience decides whether someone
has an app at all. What they may do inside it is the app's own permissions
([permissions and agents](permissions-and-agents.md)), which the app reads
for itself.

## The parts

| Part | Where | What it is |
|---|---|---|
| Device types | `public/v1/platform/app-experience/devices.ts` | Data. Each type has an id, a label, an icon and the rules a browser uses to sort itself into it. Today: `desktop` and `mobile` (Phone). |
| App registry | `public/v1/platform/app-experience/registry.ts` | Every app a person opens: portal tabs (`portal_tab`), project window views (`project_modal`) and contact window views (`contact_modal`). |
| Resolver | `resolveAppEntitlements` in `public/v1/workforce/access.ts` | Turns the registry, the organization's switches and a person's layers into one entitlement per app. |
| Gate | `requirePlatformAuth({ app })`, `AccessPolicy.app` | A route or published operation that belongs to an app needs that app. |
| Editor | People › App experience (`public/libraries/apps/people/app-grid.js`) | One grid for a role, a group, a department and a person. |

### An app declares

- `devices`: the device types a version of it exists on. A person is never
  shown an app on a device it does not list, and the grid shows that cell as
  absent. Web Editor and Training Studio are desktop only. Template Studio is on
  both: its lists use the shared app header, which fits a phone.
- `capabilities`: the organization switches it belongs to. An app is off for
  everyone while all of its switches are off. It is then left out of the
  catalog, out of every entitlement, and out of the grid. Nobody is asked
  about an app the organization does not use.
  One app's screen can live inside another's: Timesheets is its own tab
  (`portal.timesheets`) or Payroll's sub-tab, decided by the organization's
  switches, not by a second copy of the screen ([timesheets](timesheets.md)).
- `default_visible`: what a person whose layers say nothing gets.
- `default_visible_with: { app, option }` (optional): instead of a fixed default, the app is shown on a device
  exactly when `app` is shown there with its option `option` on, wherever no layer decides it
  (`followVisibility` in `workforce/access.ts`). My timesheets follows Today's time clock this way.
- `options`: settings of the app that are not permissions, such as Today's
  time clock (`time_clock`, passed to the app as `time_clock_enabled`). Overview
  and Reports have a "Project window tab" option (`tab`, passed as
  `show_as_tab`): off, the person keeps the app (its routes, Overview's map as a
  report order's pin canvas) but it is not a tab; anything asking for it lands
  on the first tab, with Reports' measurements in the project details tray. A person
  can pin or unpin any project or contact window app for themselves in the
  [window view editor](window-view-editor.md); the option is the default under it. Whether
  someone clocks in is about how they are paid, not about what they are
  allowed to do.
  Settings of the whole experience rather than one app are **experience
  options** (`platform/app-experience/experience-options.ts`, sent as
  `app_experience.options`). One is `new_button_time_clock` (GP-565): for
  someone whose Today time clock is also on, the New button is their time
  clock (Clock in; Clock out with the shift's time, and under it, always in
  view, a thinner Take a break or Back from break; no menu). It is only in the
  left column, never on the phone's top bar (GP-566); a press draws the new
  state at once, animated, and leaves the phone's drawer open. Every field role turns it on; anyone
  whose time clock is off keeps New. `libraries/time-clock-button` draws it
  over the portal's New button and clocks through `CrewAPI.me.clock`, the same
  path as Today's card; both follow `fm:crew:time-updated`. Run
  `tests/time-clock-button-browser.test.mjs` for changes to it.
- `parameter_permissions`: app parameters that carry one of the viewer's
  permissions (`can_upload` from `crew.receipts.upload`). These follow the
  permission and are not App experience.

To add a device type (a tablet, say), add a row to `DEVICE_TYPES` with its
sorting rules, then list it in the `devices` of the apps that have a version
for it. Roles, groups, departments and people can then set it, and nothing
else changes.

To add an app, add it to the registry and register the runtime app with the
same id. `tests/app-experience-registry.test.ts` fails when the
manifest and the registry disagree.

## Resolution

Each app is resolved once per device it exists on. A layer that leaves a
device or option out says nothing, so the layer below decides:

1. The app's `default_visible`, or the option's `default`.
2. Roles. These add up: the person gets the app if any of their roles shows
   it. A role that says nothing about an app contributes the default.
3. Groups (`resource_groups.attributes_json.app_defaults`) and departments
   (`app_defaults` in the department catalog). When any of them says
   something, it decides; any one showing the app is enough.
4. The person's own setting (`app_access_overrides` on the user).
5. A group or department that restricts the app (`restricted: true`) hides
   it on every device. The server also refuses its routes (`hasAppEntitlement`).

Every layer stores the same shape for an app:
`{ visible: { <device type>: boolean }, options: { <key>: boolean }, params, layout }`.
A group or department setting may also carry `restricted`.

An entitlement (`EffectiveAppEntitlement`) carries `visible` per device,
`visible_devices`, `allowed` (shown on at least one device), `option_values`,
the resolved `params` and `layout`, and where each device's answer came from
(`sources`).

### Experience options

Some settings are about the person's whole experience rather than one app (GP-563). They are declared as data in
`public/v1/platform/app-experience/experience-options.ts`:

- `arrange_apps` (default on): whether the person arranges their own apps: More apps in the left column
  (`renderSidebarLaunchers` in `portal/scripts/core.js`) and Edit view, the `+` of the project and contact windows
  ([window view editor](window-view-editor.md)). Off, they keep the apps and buttons they are given, where they are
  given.
- `project_button_<id>` (default on) for each of the project window's built-in top-right buttons (`notes`, `todo`,
  `messages`, `activity`, `agent`): whether it is shown before the person changes it in Edit view. Its tray still
  opens when something asks for it. A button with no option (one a script registers) is on by default.

They are neither apps nor permissions, and they never hide an app. Every layer stores them with its app settings, as
the options of the entry `experience` (`{ experience: { options: { arrange_apps: false } } }`), and they resolve like
an app's options (`resolveExperienceOptions` in `workforce/access.ts`): the default, then roles (any role turning one
on is enough), then groups and departments, then the person. The session sends the resolved values as
`app_experience.options` (`Portal.appExperience.options` in the browser); the People › App experience grid shows them
as one more tile, Experience, with options and no devices (the access catalog's `experience`). Crew Member, Crew
Foreman and Repairman turn off `arrange_apps`, `project_button_todo` and `project_button_activity`: a crew member has
Notes, the camera and the Agent, and no More apps or Edit view.

Group types do not hold app settings of their own. A group type gives roles
on joining (`member_role_ids`), and those roles bring their apps
([assignee base](assignee-base.md)).

A person People adds starts with no role (or Viewer), so every app falls back
to its `default_visible`: every office app. A setup that adds someone for a
kind of work gives them that work's role while they have not joined yet
(`startInvitedPeopleAs` in `workforce/user-publication.ts`, GP-188), in place of
the starting one: the workforce setup the crew type's roles or Crew Member, the
salesperson setup Salesperson, the team setup Repairman. A role is given only
where the organization has its apps on; someone who has joined is left alone.

## The browser

### Offered apps

Documents, Customer Portal and Materials begin as pending offers in new
organizations (`global.data.app_offers`). Photos does not (GP-88): where it is on
it is on from the start, with no "New" pill and no welcome, and is the project
window's first tab; its tour (`photos.tab_tutorial`) still plays on its first
open. The configured organization switches
are still the ceiling: an off or commercially unavailable app is not advertised.
Existing organizations without this field retain their current active apps.
Any app with an organization switch can be offered (FM-468): its offer holds back the app's own switches (registry
`capabilities`), and `APP_OFFERS` in `app-experience/offers.ts` names only offers whose switches differ (Docs also
holds Documents; Financials holds Money's switch). An app with no switch is always on and cannot be offered. Each
welcome (the advertisement) is a config library entry of kind `app_welcome`, keyed by the offered app id
(`config-library/kinds/app_welcome.ts`), edited on dev and read live into the entitlements. An offered app with no
entry yet shows `placeholderWelcome` (theme `generic`, the app's title, generic copy, no price pill, marked
`placeholder: true`); the sandbox Apps tab says which offers show it. Write an `app_welcome` entry to replace it.
Photos (`platform.photos_feed`, Photos, Activity and Team) is an independent app: an offered project Photos
app never disables it.

Money (its project tab `project.money` and its Financials page
`portal.financials`), Scheduling (its project tab `project.schedule` and its
Scheduling page `portal.scheduling`, one switch `platform.scheduling`) and
Checklists (`project.checklists`) can also be offered,
but no new organization starts with them (`NEW_ORGANIZATION_APP_OFFERS`). A
signup sandbox configuration names its own offers as data
(`settings.app_offers`, written after the demo content is seeded); the MVP
platform offers both, so Financials shows its welcome rather than going
straight into its tour (GP-88). Marking an app offered (or on) in the sandbox Apps tab
when it was off also turns on the features under its switches that are on by
default (`capability_defaults`), since a base such as `expanded_access_off`
turns them all off (FM-470: CRM started with its views off); a feature
turned off while the app is on stays off. Offers with the same switches are one app: starting
either Money offer starts both. A project or contact tab that is a role's view of another (hidden by
default, on exactly that tab's switches: the crew's Materials is Operations, My Checklists is
Checklists) has no tile of its own in the Apps tab; it is listed inside that app and follows its
state (FM-601). A welcome may name a `setup` switch (Money:
`platform.money`); Get Started then continues into that switch's required
setup workflow (`Portal.appSetup.run`, mode `post_add`), which for Money starts
with payments onboarding. Its welcome says "Setup required". Once the person
has launched it (Get Started, or opening it), an app whose required setup (its
switch's, or the nearest parent switch's, so Financials follows Money) is not
complete shows a "Setup required" pill on its project tab and left-column link
(`Portal.appSetup.pendingFor`, `tab-guides.js`); before that it shows "New"
(FM-469).

`capabilityAccessState` resolves offered discovery and operational capabilities
from the same organization snapshot. Pending capability groups are masked before
dependency resolution, so integrations and dependent features remain off. Exact
offered app IDs join the entitlement catalog, then follow the usual role,
department, group, user and device visibility rules. Their entitlement carries
`offered` and `welcome`. Discovery never grants operational app access.

The embeddable runtime mounts the shared `app-runtime/app-welcome.js`
advertisement while preparing the offered app's bundles in the background. Code
registration does not mount the app or read its operational data. Get Started
activates the app, refreshes guide eligibility before the host redraw, and
crossfades into the mounted app. The explicit start skips the normal setup delay. It has designed HTML
and CSS, real localized copy and a Get Started button; it is not a new guide
engine. Opening it neither records `seen_tabs` nor launches a guide, and New
remains visible regardless of personal seen history.

An app's code registers its portal tab while the app is offered, not only once its switch is on (Scheduling,
Communications): the offer holds the switch off, so a tab that waits for it is never listed and its welcome never
shows (GP-87). A member of an app group (`AppChrome.registerGroup`, such as Communications' Call center) has no
entitlement of its own: it uses its parent's, so it is offered, marked New and shows the welcome with its parent, and
Get Started starts the offer of the entitlement's app (`context.entitlement.id`), not the member's id.

Advertisements (the app welcome and the project tab promos in
`apps/tab-promos/project.js`) are white and drawn in the organization's colours.
The primary leads (`--primary-readable`): the FirstMate mark, Get Started, the
illustration's tint and icons, the headline accent, pills and the promo's closing
band. The secondary is the accent, darkened until it reads on white: eyebrows,
check marks, feature rules, the illustration's ring and figures. The mark is
`logo_square.png` as an inline CSS mask (`--fm-mark`), so it paints with the page
and never waits for an image. An app's `theme` picks the illustration; its colour
is only the fallback on a page with no theme. Status pills (Free Forever, Setup
required, Coming soon) keep their own colours.

`POST /v1/platform/organizations/:orgId/app-offers/:appId/start` requires a
verified organization session, CSRF, and an app the caller can see. Anyone with
that visibility can currently activate it; `mayStartOfferedApp` is the single
policy point for later permissions. The writer atomically removes only that
offer and records who started it. It never enables a configured-off switch.
Repeated or concurrent acceptance is harmless. Session/capability refresh then
mounts the real app and lets the existing guided-experience runtime run its setup
or tour. Other sessions see the organization state on their next refresh.

Public signup initializes pending offers; sandbox signup does so after seeding
sample content. Development operators may reset selected welcome screens with
`PUT /v1/platform/organizations/:orgId/app-offers` and `{ apps: [...] }`; this
reset endpoint refuses production. It does not erase any app data.

Tests: `app-offers.test.ts`, `app-experience.test.ts`,
`app-welcome-browser.test.mjs` and `tests/comms-offered-apps-browser.test.mjs`.

The session (`GET /v1/platform/auth/session`) returns `app_entitlements` and
`app_experience: { device_types, app_ids }`. The runtime
(`app-runtime/firstmate-embeddable-apps.js`) sorts the browser into one device
type with the same rules and shows an app only where its entitlement says it is
shown on that device. An app the platform declares (`app_ids`) that has no
entitlement is one the organization has off. The apps launcher lists only the
apps the person has on this device. Contact window tabs follow
`contact.projects`, `contact.media` and `contact.docs`.

Manifest entries and app bundles do not declare their own visibility. They
carry no application, device or permission rule for whether they appear.

## The apps overlay

The apps overlay (the advanced app menu) lists what a person can open as an
app: the portal tabs they have on this device (`appLauncherEntries` in
`portal/scripts/core.js`). A registry portal tab is listed unless it says
`launcher: false` (Settings and the Assistant, which have their own controls);
the session sends the listed ids as `app_experience.launcher_app_ids`. Project
and contact window views, trays, banners and promotions are not portal tabs, so
they never appear, and neither does a switch that only turns on other apps. An
app whose organization placement is `hidden` is not offered there either.

Choosing an app opens it. Only when the app's switch declares a `required`
setup workflow whose status is not `complete` does its setup run instead.
Adding apps the organization has off is the separate catalog
(`appCatalogEntries`, the capability nodes of kind `app`), reached from
"Manage apps and features".

An app whose home is elsewhere can still be a page here: Pricebook
(`portal.pricebook`) lives in Settings and its portal tab opens the same
renderer full screen. Its manifest entry says `placement: 'more'` and
`placementWithoutAppsMenu: 'settings'`, so without the apps overlay it is only
in Settings.

The company Documents app (`portal.documents`, GP-69) is placed the same way: in
More apps, never pinned by default. It lists every document of the company and
opens each one in the document viewer (`public/libraries/doc-viewer`): a modal
that mounts the project Documents engine (`project.documents`) for the
document's project and shows the page with its viewer, and what can be done
with the document in a column on the right ("Edit document" opens the engine's
own document screen over it). The Invoices app opens each invoice in the same
viewer (the invoice's document, `POST /invoices/:id/document`) with the
invoice's actions in that column, and global search opens documents in the
Documents app and invoices in Invoices. The project window's Documents tab does
not use the modal and is unchanged.

## The mobile top bar

On a phone (the portal at 820px or narrower) the bar above search shows the
open app's icon and title. Both come from the app's registry and manifest
entry, the same `icon`, `title` and `terminologyKey` its left-column link
uses (`renderMobileHeader` in `portal/scripts/core.js`), so every portal tab
gets them with no code of its own. An app therefore does not repeat its icon
and title at the top of its content on phones. While it is open, an app may
change what the bar shows:

```js
Portal.mobileHeader?.set('portal.viewer', { title, icon, actions, menu, expanded });
Portal.mobileHeader?.clear('portal.viewer');
```

The key is the app id or the tab id. `title` and `icon` replace the registry
values (`icon: ''` shows none), and `actions` is a node of compact icon
buttons shown beside the title. `menu` (a function) makes the title a dropdown: a button
with a caret whose tap calls `menu({ anchor })`; `expanded` says whether that
menu is open. The CRM's view picker is the bar's title this way (GP-710), so on
a phone the open view's name is the page title and its own title is hidden. A
setting stays with its app and applies whenever that app is the open one.

An app whose content has its own search declares it on its manifest entry with
`presentation: { phoneSearch: 'icon' }` (the CRM does, for "Search New leads").
While it is the open tab on a phone, the header search folds into a search icon
just left of More, so the bar is one row and the app's field is plainly the
app's; the icon opens the header search under the bar, Escape or an empty field
losing focus folds it away, and a field with a query stays open until the icon
closes it (`topbar.js`, on `fm:portal-tab:activated`). It is presentation, not a
setting or a permission; other apps and desktop keep the search bar.

**One page title on a phone.** Because the bar shows the title, an app does not
show its own page title (or the eyebrow above it) at the top of its content on a
phone. The app marks that heading `data-fm-page-title`; the shell hides it while
the bar shows a title (`body.fm-mobile-tab-title`, 820 px and narrower) and
desktop keeps it. Mark only the title and eyebrow, not a subtitle with
information (a date, a count) or a toolbar beside it. Where the markup cannot be
marked yet, the manifest entry names it instead:
`presentation: { phonePageTitle: ['.crew-head .crew-title', ...] }` (selectors
inside the tab's panel; core.js `declarePhonePageTitle`). Prefer the attribute;
the declaration is for markup another team owns.

**Header actions on a phone.** The bar's right side is the More button, whose
sheet holds the top bar's actions (assistant, To Do, messages, notifications,
phone, development tools, app trays). When the sheet would hold two items or
fewer, the bar shows them as icon buttons with their unread badges instead and
there is no More button (`topbar.js` `syncMoreInline`); a third item brings More
back. It follows what the sheet holds and shows, never a role.

Opening another app populates it (GP-530): `activateTab`
(`portal/scripts/core.js`) fades the panel in and its pieces (title, tools,
cards, rows, columns) rise into place in a wave from the top left, so every
portal tab gets the same entrance with no code of its own. The pieces are read
from the layout once: wrappers with one child are walked through, large blocks
split again, only what is in view moves. On an app's first open the wave starts
when the app replaces the host's loader, and what it adds inside for the next
moment (its data arriving) populates too; a redraw of its whole page does not
animate again. Only opacity and `translate` move, through Web Animations that
leave nothing behind; never on the first paint, a re-render, a hidden page or
with reduced motion. An app that wants another declares it on its manifest
entry: `presentation: { transition: 'fade' }` (the panel only) or `'none'`
(then it can draw its own on `fm:portal-tab:activated`). Run
`tests/portal-tab-transition.test.mjs` for changes here.

The More (⋯) button opens a menu at the top right with every desktop top bar action:
the assistant, To Do, messages, notifications, the phone and development
tools. Each entry is shown exactly when its desktop control is, so a phone and
a desktop offer the same actions, all decided by the organization's switches
(`topbar.todos`, `apps.assistant`, `apps.channels`, the phone's calling
setup) and never by a configuration. A script that adds a top bar action adds
its phone entry as a `.ptb-more-item` in `#mobilePlatformMoreMenu`, naming its
group with `data-more-group` (`work`, `inbox`, or the default `tools`), and
hides it with `hidden` whenever its desktop control is hidden.

The compact More menu anchors below its button, which rotates from dots to a
Close icon while open. The menu itself needs no separate header or Close row.
Its action icons use the primary color; Messages and Notifications each have
separate cards. The earlier `topbar.phone_menu` setting is no longer consulted
by this menu. The controls it opens retain their own presentation. Messages,
notifications, To Do and development tools are bottom sheets in the top
layer, one at a time, each with a drag handle, a title with Close, and an
animated open and close. The assistant is the project window's agent bar
(`FirstMateAgentBar` in `project-trays.js`) on the person's main conversation
([global assistant](global-assistant.md#portal-window-and-app-entry)). A
script with another top bar action opens it on a phone with
`Portal.topbar.phoneSheet({ id, label, onClosing, onClosed })`, which returns
the sheet's `body`, `open` and `close`; removing `visible` from a sheet closes
it the same way. Desktop keeps its dropdowns and windows. Run
`tests/mobile-shell-browser.test.mjs` and
`tests/mobile-topbar-trays-browser.test.mjs` for changes here.

## Left-column pins

Whether a whole app sits in the left column is the organization's placement
(`app_placements`, set from the apps overlay's pin by someone who may change
it). An app may also declare views a person can pin on their own as
`subviews` on its manifest entry: `{ id, label, icon, route, requires }`,
where `route` holds the app's route params (My Projects:
`{ projectView: 'map' }`) and `requires.appFlags` lists the app flags the view
needs. An app's sub-tabs count as subviews too: an app group's members
(`AppChrome.registerGroup` with a `routeParam`) or what it declares with
`AppChrome.registerSubtabs` (GP-113: Financials, Communications, Payroll and the
Call Center), listed after its manifest subviews
(docs/architecture/app-groups-and-headers.md). Subviews that are an
organization's data (the CRM's saved views, GP-508) are declared that way when
the app's bundle loads; its manifest entry says `dynamicSubviews: true`, so a
pin the column cannot resolve yet loads the bundle once
(`FirstMateEmbeddableApps.prepare`), and the app calls
`FirstMateLeftColumnPins.refresh()` when its list changes. A pinned subview is a personal preference, `left_column_pins` on
`/me/preferences`, stored as `"<app id>:<subview id>"`, so it survives reloads
and follows the person to their phone. It shows only while the person has the
app and its flags are on, and opens the app with its route.

A pinned subview is its own app (GP-474). Its link opens the app with its
route plus `pinnedView=<app id>:<subview id>`, and the app shows that view
alone: titled with its name, with no view switch or sub-tab strip. Everywhere
else the app leaves it out of its switch, never opens on it by default and
never restores it as the remembered view; opening the app itself (its link,
its More apps tile) while the pin is on screen drops `pinnedView` and the
view's route. Unpinning puts the view back. The rule has one home per kind of
switch, so an app never codes it: `FirstMateLeftColumnPins.pinnedOut(appId)`
and `standalone(appId)` answer it, and `fm:app-subviews:updated` fires when
either changes; `AppChrome.tabs`/`resolve` apply it to app groups,
`AppChrome.shownSubtabs` to an app's own strip (the Call Center), and
AppSlots to a `segmented` item whose options name their `subview` (My
Projects' view switch). Never leaves an app with no view: with every view
pinned out, the app keeps them all.

A person orders an app's views by dragging their rows up and down its More
apps list (Alt+Up/Down from the keyboard); dragging a row off the list pins it
as before. The order is personal, `app_subview_order` on `/me/preferences`
(app id -> view ids), and the app's switch or strip, the list and pins that
follow their app all use it (`orderSubviews`). While More apps is open, pinned
views move up and down the left column like apps (mouse or pen, Alt+Up/Down
on the link): each keeps the place it was dropped in, after the app link
above it or at the top (`left_column_pin_places`, pin key -> tab id or ""),
and pins with the same place keep the pins' order. A pin with no place
follows its app. Unpinning drops its place. While More apps is open every movable link
shows a grip on its left and its pin on its right (GP-700). An app's own views
menu can ask for the same on its pinned views alone while it is open
(`editApp(appId, on)`, the CRM's views menu): they can be dragged and unpinned
there, in a column wide enough for names; the column never widens for it.

`public/libraries/left-column-pins/left-column-pins.js` owns this: the
subview list, the personal pins, the subview links in the left column, the
roll-out of an app's subviews in the apps overlay (hover or focus; a disclosure
button on touch) and dragging. With the advanced app menu on, dragging an
overlay tile, a subview row, or any button marked `data-app-subview="<app
id>:<subview id>"` onto the left column pins it: an app through the same
placement write as its pin, a subview as a personal pin. Every drag has a pin
button that does the same thing from the keyboard. While the apps overlay is
open, a collapsed column that stays collapsed widens slightly so each pin sits
beside its icon. Never special-case an app in the launcher: declare subviews
on the manifest entry or as the app's sub-tabs.

### Order, home app and sections (GP-52)

The pinned apps' order is the organization's `app_order` beside
`app_placements` (app ids; pinned apps it does not list follow in their default
order, `sortPortalTabs`), written by the same placement save. While the apps
overlay is open, each app in the left column shows up and down arrows on hover
and can be dragged up or down (mouse or pen; on touch the arrows). The top app
is the home app: it shows a house there and on its overlay tile, and the portal
opens on it when no tab is asked for (`defaultPortalTab`). Once the column has
an order, a newly pinned app joins it at the bottom. The overlay lists pinned
tiles in the same order.

**The first item opens, pinned views included (GP-742).** With no route and no
home app, the portal opens whatever is first in the left column: when that is
a pinned view, `openPortalDefault` (`core.js`) writes its route
(`FirstMateLeftColumnPins.launchPin`: tab, the view's params, `pinnedView`)
with replace before the app mounts. A dynamic app's view (a CRM saved view) is
not declared until its bundle loads, so the portal starts on `tab` plus
`pinnedView`, which already opens that view alone, and `settleLaunchedPin`
completes the route once it is declared. The app calls
`FirstMateLeftColumnPins.declared(appId)` when it has read its whole list; a
pin not in it is gone: the portal moves on to the next item and this device
remembers not to start there. A route with a tab always wins, and a home app
set below still comes before the column.

**Home app per device (GP-641).** A role, group, department or person can name
the app a device type opens on: `{ experience: { params: { home: { mobile:
"portal.canvassing" } } } }`, stored with the layer's app settings beside the
experience options (`HOME_APP_PARAM` in `experience-options.ts`). It resolves
per device in `resolveHomeApps` (`workforce/access.ts`): the person's own
setting, then their groups and departments (the last one that says), then their
roles (the first, in the order they hold them); with nothing said there is no
home and the portal opens on the left column's first app, as before. A layer
that names an app the person does not have on that device (hidden, restricted,
off for the organization, offered but not started) or that is not a portal tab
is passed over; `""` means "no home" and stops there. The session sends the
result as `app_experience.home` (`{ mobile?: app id, desktop?: app id }`; the
sources are in `access_profile.home_apps`), and `defaultPortalTab` opens that
app when no route asks for a tab and it is in the left column's list on this
device type (`FirstMateEmbeddableApps.device()`). Kept simple on purpose: the
person's own left-column order does not beat a role's home; only a home the
person sets themselves does. People › App experience shows it as "Home on this
device" under each app tile, one house per device, for roles, groups,
departments and the person (`app-grid.js`); a hidden app cannot be made home.
It is not a permission. The Canvasser persona sets Canvassing as the phone's
home ([sales app](sales-app.md), "Canvasser").

While the apps overlay is open, the left column's section headers (Apps, To Do,
Channels, AI) are replaced by switches listing every section the person could
have, on or off (Channels only once Channels is on and the person has it).
These are the personal `left_column_*` preferences My Settings also sets,
offered wherever More apps is (`platform.left_column_settings` only gates My
Settings); the last section on stays on. An app's views roll out of its tile on
hover or keyboard focus, never on the focus More apps gives its first tile. The
left column's setup pill says "Setup" (tabs keep "Setup required"). On desktop the overlay's top left also switches the column between
Thin (`left_column_behavior: tooltip`, names as instant tooltips) and Wide
(`forced_expanded`), personal too; a thin column has no room for the section
switches, so it shows none (an off section is a struck-through header button). More apps keeps its pins and
these controls in every sidebar behavior. The first time someone opens it, the
guided experience `platform.more_apps_tour` (config library, overlay, person,
`manual`) walks through all of this, asked once per page by `offerMoreAppsTour`.
Run `tests/advanced-app-menu-pins.test.mjs` for changes here.

## The server

`requirePlatformAuth({ app: [...] })` refuses with `app_access_denied` unless
the person has at least one of the named apps on some device. Published data
and actions use `AccessPolicy.app` in the same way (`publication_app_denied`).
A route that belongs to an app names it, so a person who does not have
Canvassing cannot reach the canvassing API. Routes that belong to no single
app (sign-in, notifications, search, the event stream) are gated by sign-in
and their own permission and resource checks.

Without expanded access, nobody has roles. Everyone then gets each app's
default, and app gates pass, which keeps FirstMeasure's original
seven-permission behavior.

Search, presence, receipts and the New button take "works with every project"
from the permissions `view_projects` or `manage_projects` (`seesEveryProject`).
Anyone else sees only the projects they are assigned to.

## Global search

The top bar search offers only result types the organization has. Each source
of results declares, in `public/v1/platform/search/result-types.ts`
(`SEARCH_SOURCES`), the switches it needs and the app its results open; a
source is offered when every switch is on and its app is offered here (switch
on, in the person's app experience, placement not `hidden` or `settings`). A
source that needs data to be worth searching says so (`available`). Scopes are
offered only with expanded access and My Projects on, to someone who may open
Settings › Project Scopes (`manage_company_settings`), and only while more than
one scope template is switched on in the branch: an organization that runs a
single scope never chooses one. `GET /organizations/:orgId/search/types`
returns the offered types and sources; `/search` drops project or contact
results the organization does not have, whatever was asked for, and the top
bar shows filters and runs browser providers only for offered ones. Add a
searchable thing as a source with its requirements; never check an
organization or configuration by name. Project notes are found through their
project, not as channels. Run `tests/global-search-types.test.ts` and
`tests/settings-search-contract.test.mjs` for changes here.

`tests/access-gates.test.ts` records every route's, export's and action's gate,
and every app's devices and switches, in `tests/access-gates.snapshot.json`.
Accept a deliberate change with `UPDATE_ACCESS_GATES=1`.

## Rules

Operations uses the existing `project.materials` app id. Its welcome is
`layout: page` (its `app_welcome` entry): one full-width page, the copy centred above the
illustration, instead of the default two sides. While any welcome shows, the
project window's side rail for that app (Operations, Money and Proposals keep one)
is hidden and the welcome takes the width; the rail returns when the app mounts.
The welcome advertisement
activates the organization offer only after Get Started, then opens the shared
Operations guide. The guide can offer Equipment globally as `portal.equipment`
without activating `apps.equipment`; that sidebar entry retains New until its
Get Started action activates it for the organization. New organizations hold the
Equipment offer from signup, but it is advertised only once Operations is on:
`APP_OFFER_PREREQUISITES` in `offers.ts` names `project.materials`, and the
offer joins the entitlements while that app's switches resolve on (its offer
started, or on without one), however Operations was set up: its guide, the
Operations tab's quick start, or skipping the guide (FM-501). Until then the
sidebar shows nothing for Equipment and its start endpoint refuses. Starting
Operations refreshes the session in every portal window, so Equipment appears
in More apps without a reload; other open sessions see it on their next
session refresh. An organization whose Equipment is already started,
or on without an offer, is unaffected. A resource column is
separate from app visibility: initial Operations setup keeps Labor hidden until
configured and Equipment hidden until its capability is active. Existing saved
column settings and existing labor work remain visible.

- Do not add an application id, an office or field flag, or a role
  "application". Show different apps to different roles in App experience.
- Do not hide an app because of a permission. Check the permission in the app
  or its routes.
- Do not declare visibility in a manifest entry or app bundle. Add the app to
  the registry.
- A setting that changes how an app behaves for someone, and that is not
  about what they may do, is an app option. It is not a permission.
- Run `tests/app-experience.test.ts`, `tests/access-gates.test.ts` and
  `tests/app-experience-registry.test.ts` for changes here.
