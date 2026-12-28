# Edit mode: changing slots and flows visually

Status: designed 2026-11-27 (Jack's direction, same day); the host is built (branch
`claude/edit-mode-build-bcf316`, see "As built" at the end). Development (dev.1m8.ai)
only at first; designed so that companies can later be given it by a switch and a
permission, not a rebuild.

Clickable mockup: [docs/research/flows-slots-20261127/edit-mode/index.html](../research/flows-slots-20261127/edit-mode/index.html)
(open the file in a browser; nothing loads from the network). It shows: switching edit mode
on, hover outlines and the item popup, rename, icon, emphasis, hide, drag and Alt+arrow
reorder, the ghost **+** that adds a button and creates its new flow in one step, the flow
parameter bar redrawing a flow at the same step with the same answers, undo, preview,
publish, history with revert, the platform administrator's destination choice, and the
phone's bottom sheet ("Phone" in its top bar). Data is in memory only.

Edit mode is **one visual editor for the two data-driven parts of the interface**:

- **Slots** (`docs/architecture/slots.md`, being designed by `slots-arch`): every header, toolbar, menu
  and tab row is a declared slot whose buttons are data an organization can add, hide,
  reorder and restyle. A button runs a flow, a published action or opens a route.
- **Flows** ([flows](flows.md), presentation designed by `flows-arch`): every
  step-by-step UI is a flow played by one runtime, drawn in a **presentation**
  (style, size, how steps are shown, other style parameters) that can be swapped.

Edit mode adds no third kind of configuration. It reads and writes the same two kinds
of data those libraries already resolve: **slot overlays** and **flow presentation
overrides**, per organization (and, for a platform administrator, library defaults).
Nothing it does is code; nothing it saves needs a commit, a submit or a rollout.

## The words

| Word | Means |
|---|---|
| **editable** | Anything that announces itself to edit mode: a slot or a mounted flow. |
| **target** | What one save changes: `slot:<slot id>` or `flow:<flow id>` (or `flows:<kind>`, the organization's default presentation for a kind of flow). |
| **overlay** | The organization's changes to a slot, kept apart from the slot's declared items so later code changes still reach it (below). |
| **presentation** | A flow's style parameters. An **override** is the organization's choice for one flow or one kind. |
| **draft** | Changes the editor has made and not published. Shown only to that editor, kept on the server. |
| **publish** | Writes every target the draft changed, at once, as one **changeset**. |
| **destination** | Where a publish lands: **this organization** (default) or **library defaults** (platform administrators only). |

## Who may use it

One server function decides, `editModeAccess(ctx)` in `public/v1/edit-mode/access.ts`.
The browser asks it once (`GET /v1/edit-mode/organizations/:orgId/access`) and every
write asks it again; the browser's answer only decides whether the toggle is drawn.

```ts
EditModeAccess = {
  allowed: boolean,
  destinations: ("organization" | "library")[],   // library: platform administrators only
  reason?: "not_development" | "no_permission" | "feature_off"
}
```

**Now (development only).** `allowed` is the [dev console](dev-console.md) audience,
`guidedDevAccess`: the development data environment, then a platform administrator or a
sandbox test organization's settings managers. `library` is added for a platform
administrator (the [config library](config-library.md)'s write audience). Production
answers `allowed: false` and the edit-mode library is never loaded.

**Later (companies).** The same function, with the environment check replaced by two
checks that are data:

1. the organization switch `platform.visual_customization` (a capability, off by
   default, rolled out with the [feature flag console](feature-flags.md));
2. a platform permission `customize_interface` (granted to Admin by default; an
   organization gives it to other roles in People › Roles).

`library` stays platform administrators only, always. Nothing else changes: the UI,
the routes, the stored data and the checks on what a button may point at are the same
on dev and for a company. That is why the write checks below are written for an
untrusted organization editor from day one, even while only we use it.

## How it is switched on

- **Desktop:** the dev console's **Edit mode** section (first toggle in it), or
  **Ctrl+Shift+E** (Cmd+Shift+E) on any page (Ctrl+Shift+F is the flag console). The
  shortcut works with focus anywhere the platform owns: the top page, any of its frames
  (the project window is one), and inside a text field. Every registry listens in the
  capture phase on its own window, so an app's keydown handler cannot swallow it, and a
  frame's press goes to the top page's editor. It is not a Chrome shortcut; an extension
  that binds it (chrome://extensions/shortcuts) would take it first. The section also
  holds the draft, Publish, Undo and History (below).
- **Turning off while starting.** Switching on loads the draft before the editor is
  ready (a second or two on dev) while the page already shows edit mode on. A second
  press or click in that time is not lost: it waits for the start and then turns off.
  The section's toggle redraws only when its content changes, so the button under the
  pointer is never replaced between pointerdown and click (that once made Turn off take
  two clicks whenever a button was selected).
- **Phone:** the dev tray's header gets an **Edit** button beside the console button,
  and the portal's ⋯ sheet an **Edit mode** entry.
- Later, for companies: Settings › Company has an **Edit layout** button, and the ⋯
  sheet's entry stays. There is no dev console for them; the console section's contents
  (draft, Publish, History) are the floating **edit bar** below, which exists in both.

Edit mode is per browser tab and is remembered for the tab (`sessionStorage`
`fm-edit-mode`), so a refresh keeps it on, a new tab starts it off. It never reloads a
page to switch on or off ([never force-reload](live-layer.md)).

While on, a slim **edit bar** floats at the bottom centre: `Editing · <organization> ·
3 changes · Undo · Preview · Publish · ✕`. On a desktop with the console open it sits
beside the console (it is placed in the docked width).

## How slots and flows announce themselves: the registration contract

Both libraries implement one small contract. It is the only thing they need to know
about edit mode, and it costs nothing when edit mode is off.

### The registry

`public/libraries/edit-mode/registry.js` (about 2 KB, loaded by `platform-api.js` on
every page and every project frame) defines `window.FirstMateEditables`. The editor
itself (`edit-mode.js`, outlines, popups, the parameter bar) loads only when edit mode
is switched on.

```js
const handle = FirstMateEditables.register(el, {
  kind: 'slot' | 'flow',
  target: 'slot:project.header.actions' | 'flow:<flow id>',
  label: ['em_slot_project_header_actions', 'Project header buttons'],   // language key + English
  describe() { ... },          // what the editor needs, read when it opens (below)
  preview(draft) { ... },      // redraw with a draft overlay or presentation; null = the published one
});
handle.changed();              // the editable redrew (new items, new run step): outlines are refreshed
handle.unregister();           // removed from the page (also automatic when el leaves the DOM)

FirstMateEditables.active          // boolean: is edit mode on in this tab
FirstMateEditables.on('change', fn) // edit mode switched on/off; draft for a target changed
FirstMateEditables.draftFor(target) // the current draft for a target, or null
```

**DOM marks** (so the editor can hit-test without asking anyone):

- `data-fm-editable="<target>"` on the registered element;
- `data-fm-slot-item="<item id>"` on each button of a slot (its stable id, the same in
  the overlay);
- `data-fm-flow-surface` on the outer box of a mounted flow (the parameter bar attaches
  to it).

### What a slot describes

```js
describe() → {
  kind: 'slot',
  slot_id: 'project.header.actions',
  context: { app: 'project.overview', record: { type: 'project', id } },   // what the buttons act on
  layout: 'row' | 'menu' | 'tabs' | 'toolbar',
  items: [{ id, label, icon, emphasis, hidden, origin: 'code' | 'library' | 'organization', action }],
  accepts: {
    emphasis: ['primary', 'secondary', 'quiet', 'danger'],   // what this slot can draw
    actions: ['flow', 'action', 'route'],
    max_visible?: 4,             // beyond this the slot overflows into its own ⋯ menu
    moves_from?: ['slot:project.header.menu']   // other slots an item may be dragged in from
  }
}
```

A slot library resolves its items as **declared items → library overlay → organization
overlay → draft** (the draft only when `FirstMateEditables.draftFor(target)` returns one),
in that order, the same everywhere. `preview(draft)` is "resolve again with this draft
and redraw". Hidden items are left out of the page normally; in edit mode the slot draws
them faded with a struck-through eye so they can be shown again.

### What a flow describes

```js
describe() → {
  kind: 'flow',
  flow_id, flow_kind: 'call' | 'workflow', surface: 'modal' | 'panel' | 'call' | 'page',
  presentation: { style: 'cards', size: 'm', steps: 'one', ... },   // as resolved now
  parameters: [                                   // declared by the flow library, drawn generically
    { key: 'style', label: [...], type: 'choice', options: [{ value: 'cards', label: [...] }, ...] },
    { key: 'size',  label: [...], type: 'choice', options: [...] },
    { key: 'steps', label: [...], type: 'choice', options: [...] },
    { key: 'progress', label: [...], type: 'boolean' },
    { key: 'accent', label: [...], type: 'color' }
  ],
  editable: { flow: boolean }                     // may this person open the flow editor
}
```

`preview(presentation)` redraws **the same run at the same step with the same answers**
in the new presentation. This is the one requirement edit mode places on the flow
player: switching style must never restart a run or lose what was typed.

The parameter list is whatever `flows-arch` declares. Edit mode draws `choice`,
`boolean`, `number` (with `min`/`max`) and `color` and nothing flow-specific; a new
parameter needs no change to edit mode.

### Frames

Project windows and other same-origin frames load the registry too. The editor in the
top page reaches each frame's `FirstMateEditables` directly (same origin, as
`live-assets.js` does) and draws outlines in the top page's layer using the frame's
offset. App Studio frames are sandboxed with an opaque origin and are **not** editable:
an organization's custom app is its own code; the slot the app's button sits in, on the
host page, is.

## Hover, outline and the item popup

Everything edit mode draws lives in one **overlay layer**: a `popover="manual"` element
on `<html>` (outside `<body>`, like the console), shown again after any dialog opens so
it stays the top of the top layer, `data-fmr-ignore`, `pointer-events: none` except on
its own controls. Outlines are positioned from `getBoundingClientRect` and redrawn on
scroll, resize, `ResizeObserver`, `handle.changed()` and any change to the page's tree,
classes, styles or hidden flags (a `MutationObserver` on the page and on each frame,
at most every 60 ms; edit mode's own layer is ignored). A tab switch that hides one
app's slots and shows another's, a slot that unmounts, or a live-layer CSS swap never
leaves an outline behind; a host that is detached, `display: none` or covered draws
nothing, and a tab with no slots shows nothing.

**Slots stop working; the rest of the page does not.** A capture-phase listener on the
document (and each frame) swallows `click`, `pointerdown`, `auxclick` and Enter/Space
`keydown` on anything inside `[data-fm-editable]`. Everything else still works, so you
navigate to the next app, open a project or a modal, and edit the slots there. **Try**
in the popup runs one button (with the draft: a flow plays in `preview`, nothing saved;
an action asks first).

| Pointer | What happens |
|---|---|
| Over a slot | The slot's outline turns solid and thicker on a faint wash, a small chip at its top-left corner: "Project header buttons". A **+** at the slot's end, centred on its last button. The + has an invisible bridge across the gap to the last button, and stays 300 ms after the pointer leaves the slot, so moving to it and clicking always works. |
| Over a button in it | Solid outline round the button; after 150 ms the **item popup** appears above the slot's chip, never over it (below the button if no room). Moving into the popup keeps it. |
| Click a button | Selects it: the popup stays (pinned) until Esc, a click elsewhere or another selection. |
| Drag a button | Reorders (below). |
| Over a flow | The flow's surface gets the **parameter bar** (below), not an outline. Buttons inside a flow (its end buttons) are the flow's, edited in the flow editor, not slots. |

**The item popup** is one compact row of icon buttons, each named by its tooltip and
`aria-label` (on a phone, a bottom sheet of icon-over-word tiles, four to a row), and a
second row that opens for the one being changed:

`⠿ drag | Label · Icon · Tooltip · Emphasis · Action · Hide · In ⋯ menu | ↺ · ⋯`

- **Label**: edited in place on the button itself (the popup's field mirrors it). A
  label is organization text: stored as typed, drawn as text, never markup; a label
  left blank means "icon only" and requires an icon.
- **Icon**: a searchable picker of the platform icon set (the names the app already
  draws; no uploads, no SVG).
- **Tooltip**: the item's tooltip (`changes.<id>.tooltip`, at most 200 characters);
  clearing it drops this organization's tooltip.
- **Emphasis**: the slot's `accepts.emphasis`, drawn as the slot would draw each.
- **Action** (below).
- **Hide / Show**: a hidden button stays in the overlay so code changes never bring it
  back by surprise.
- **Put in the ⋯ menu / Show in the row** (buttons only, not a locked item): the slot's
  More menu, the item's `presentation` (`changes.<id>.presentation`: always `overflow`, or
  `[]` to keep it in the row). While editing, a button in More stays drawn in the row with
  a dashed outline, so it can be picked; Preview shows the menu as it will be (GP-376).
- **⋯**: Move to… (another slot in `moves_from`), Duplicate, Try, **Reset** (drop this
  organization's changes to it; for an added button, delete it), and where it came from
  ("Built in", "Library default", "Added by this organization").

A button this organization changed (or added) gets a **↺** in its popup (a bin for an
added one), named by its tooltip: "Changed by this organization: reset to the default".
There are no marks on the page itself.

**How it looks.** Edit mode's chrome takes the organization's primary colour (`--primary`),
with black or white text on it, whichever has more contrast. A slot's outline is dashed
at rest and solid, thicker and washed when hovered or selected; a drop target is double.
A white halo keeps outlines readable on any background.

**Only what the page shows.** A slot is outlined only where it is on top: a slot under a
modal, its backdrop or a frame over it draws nothing (its popup closes), and the topmost
surface's slots are the ones outlined. This is read with `elementsFromPoint` at each
button, again whenever the pointer moves (at most four times a second), on scroll and
resize, and every two seconds. A slot scrolled out of view is not "covered": a selection
in it stays.

**An empty slot** is drawn as one small labelled drop zone ("+ Footer extras") at the
end the slot fills from, not as an outlined box; clicking it adds a button, and a drag
can drop there.

**The page's own tooltips are quiet** while editing (not in Preview): the platform
tooltip is hidden in the page and its frames (`html.fm-em-editing`), and a native `title`
under the pointer is set aside and put back when edit mode ends.

### Drag reorder

Pointer down on the drag handle (or on the button itself, after 4 px of movement)
lifts it: a translucent copy follows the pointer, a 2 px insertion line shows where it
will land between the slot's buttons, and slots in `moves_from` get a dashed outline as
drop targets. Dropping writes `order` (or a `move`) to the draft. Esc while dragging
puts it back. A slot that overflows into its own ⋯ menu opens that menu as a drop
target while something is dragged over it, so an item can be moved in or out of the
overflow.

### The action picker

What a button does is one of three things, each checked when it is saved (below):

| Choice | Stored as | Picked from |
|---|---|---|
| **Start a flow** | `{ type: 'flow', flow_id, surface?: 'modal' \| 'panel' }` | the organization's published flows, searchable, each with its kind; **+ New flow** at the top |
| **Run an action** | `{ type: 'action', action_id, input? }` | published actions ([publication architecture](publication-architecture.md)) that take the slot's `context` (a project slot offers actions with a `project_id` input, filled from the context, never typed) |
| **Open a page** | `{ type: 'route', route }` or `{ type: 'url', url }` | portal routes from the app registry (a tab, a sub-tab, a project view); an outside `https:` URL is allowed and drawn with an "opens outside" mark |

### Adding a button that starts a new flow, in seconds

The whole path, with nothing typed but the name:

1. Hover the slot, click the ghost **+** at its end. A new button appears there, named
   "New button", selected, with the popup's Action row open.
2. **+ New flow** is the first choice. It asks one thing, inline: the name (pre-filled
   with the button's label as you type it, e.g. "Ops Closeout"), and offers starters as
   chips: **Blank workflow** (default), **Blank call script**, the library's
   `flow_template` entries, and **Describe it** (one sentence to the shared assistant,
   which drafts the flow with its `flows_*` tools).
3. Enter. The flow is created and saved (`POST /v1/flows/...`, as the flow editor does:
   flows are their own store and versioned), the button's action points at it, and the
   button's label, icon and emphasis come from the flow (name, icon, colour).
4. The flow editor (`FirstMateFlowEditor.open`) opens docked
   beside the page; its **Play** plays it right there. Closing it returns to the page
   with the button selected.
5. **Publish** in the edit bar. The button is live for the organization.

Clicking the new button before Publish (Try) plays the flow in preview. Publish is
refused for a button whose flow is not published (it says so and offers **Publish the
flow too**).

## The flow parameter bar

When a flow is open (a modal, a panel, the call surface, a public page in preview) and
edit mode is on, a floating bar (36 px, the edit bar's look) is centred over the flow's
surface, 8 px above its top edge, or 8 px inside it when there is no room above. On a
phone it sits just above the edit bar instead, clear of the flow's title:

`✦ · Style [Cards ▾] · Preset [Closeout ▾] · ☰ Steps ▾ · ▭ Window ▾ | For [This flow ▾] · ↺ · ✎`

- Each control is drawn from `describe().parameters`; a change calls
  `handle.preview(presentation)` at once, so the flow redraws in place, at the same step
  with the same answers. Arrow keys on a focused choice step through styles, so cycling
  through every style takes a second per style.
- **Steps** and **Window** menus. Style and Preset stay in the bar; every other
  parameter is in a named menu by what it changes: **Steps** (numbered-list icon: step
  markers, step list, step status, "Step x of y", moving between steps) and **Window**
  (window, header, footer, footer note, size). A parameter's group is the `group` it
  declares, else what its key names (step, list, marker, status, navigation... is
  Steps; frame, window, head, foot, size... is Window), so a parameter a style adds (the
  step list's position) appears in its menu with no editor change. Anything in neither
  goes in **More**. A menu opens directly under its trigger, left-aligned with it,
  inside the window (above it when there is no room below), as an aligned grid of a
  label and its control per row; one is open at a time. The phone sheet shows the same
  groups under their headings. A parameter with one choice (a host that plays only its
  own style) is shown as its name, not as a picker that changes nothing.
- **The bar is Preset, Steps and Window.** Style is shown only when it is a choice (a
  host that plays only its own style has none). Preset is option buttons, one per preset
  the style declares; **Steps** and **Window** are menus, and each ends with its own
  **Reset to preset**, which drops this flow's own values in that group only (off when
  the group has none).
- **Segmented choices.** A choice of up to eight options is segmented: every option in
  view as a compact pill the height of a dropdown, the chosen one filled in the primary
  colour with contrast-picked text, the same look in the bar, the menus and the phone
  sheet; arrow keys step through it. More options than that is a dropdown.
- **A button its own app hides** (Operations' Reserve Equipment unless Scheduling,
  Equipment and equipment assignment are all on: the handler's `state` says `hidden`)
  is not drawn, in edit mode either (GP-333): Show could not bring it back, so drawing it
  only showed editors a button nobody else sees. Only what the organization hid (the
  overlay's `hidden`) is drawn faded in edit mode, to be shown again.
- **Concrete values; the preset sets them all.** No control offers "As the preset": each
  shows the value in force, the flow's own or else what its preset gives (the style
  passes its preset table to edit mode: `registerStyle(id, { presets })`, read through
  the flow player's `describe().presets`). The preset is not one more value of each
  control: picking a preset, or the current one again, sets it and drops this flow's own
  value of everything the preset sets, so each follows the preset again. A flow nobody
  edits stores exactly what it did; an edited one stores the preset plus only the values
  someone chose. When chosen values differ from the preset, it carries a quiet
  **edited** mark.
- **A flow in a modal dialog.** A flow window opened with `showModal()` makes the rest
  of the page inert, so edit mode's layer moves inside the topmost open modal dialog
  while it is open (its popover keeps the same place in the top layer) and back to
  `<html>` when the dialog closes or is removed; otherwise the bar is drawn but every
  click falls through to the dialog's backdrop.
- **For**: whom the change is for. **This flow** (`flow:<id>`, default) or **All
  workflows** / **All call scripts** in this organization (`flows:<kind>`), and, for a
  platform administrator with the library destination chosen, **Library default** for
  this flow template or kind. Which one is in force now ("from All workflows") is the
  tooltip of For and of ↺, so a per-flow override is visible as one.
- **Surface preview**: the ⋯ menu also offers **Show as: modal / panel / page / phone**,
  which mounts the same run in the chosen surface in a preview frame beside it.
  Presentation is per flow, not per surface (see open questions).
- **↺** resets to what this flow would have without its own override.
- **✎ Edit flow** opens the flow editor on this flow (read-only for someone who may not
  edit flows; `describe().editable.flow`) through `FirstMateFlowEditor.edit`: a call compiled from a
  call script opens that script, any other flow itself (flows.md, "One editor"); publishing there redraws the
  flow on the page at its step (`FirstMateFlows.reloadFlow`); the handle it returns says `which` editor opened. A preview that was never saved
  has no flow to open and says so.

When the surface is too narrow for the bar (under 420 px, a container query on the
surface, never the screen) the bar folds to a single **Style ▾** chip that opens the
same controls as a sheet.

## Save, undo, preview and publish

**Draft, then publish.** Every change goes into the editor's draft at once and the page
redraws from it; nothing reaches anyone else until **Publish**. This keeps half-made
changes away from everyone else on the organization (on dev today, from every other
agent and tester; later, from a company's staff), and lets several changes land as one.

- **The draft is on the server**, one per person per organization
  (`edit_mode_drafts`, below), saved 500 ms after each change. A refresh, a phone and a
  desktop, or a crash never lose it. It records the published revision of each target
  it was made against.
- **Only the editor sees it.** Pages with edit mode on fetch the draft and pass it to
  editables (`draftFor`). With edit mode off, a page always shows the published state.
- **Preview** in the edit bar hides outlines and turns buttons back on with the draft
  applied, so the page can be used as it will be. Esc or Preview again returns.
- **Undo / Redo**: Ctrl+Z / Ctrl+Shift+Z (and the bar's Undo) step through the draft's
  operation list, per change, across targets. **Discard** drops the whole draft.
- **Publish** writes every changed target in one changeset with a note (optional, one
  line) to the chosen destination. The page then shows the published state, which is
  the same thing.
- **History**: every publish is a changeset with author, time, note and the targets it
  changed. The console section (and the edit bar's ⋯) lists them; **Revert** publishes
  the earlier state of those targets as a new changeset. Nothing in history is edited
  or removed. A target's own history is under the item popup's ⋯.

### Destinations

| Destination | Writes | Reaches |
|---|---|---|
| **This organization** (default) | the organization's overlay / override per target | this organization only |
| **Library defaults** (platform administrators) | config library entries of the kinds `slot_overlay` and `flow_presentation` (one entry per slot or per flow template / kind) through the config library's own writer, with its author, revision and note | every organization, except where an organization's own overlay sets the same property |

Because an overlay is a **patch by item and property**, not a copy, library changes
keep reaching organizations that changed something else: an organization that renamed
"Close out" still gets the library's new "Order materials" button. Only a property the
organization set itself wins. This is unlike document templates' copies, on purpose:
a button row is many small independent choices.

The destination is chosen in the edit bar (a platform administrator sees **This
organization ▾**). Switching destination with a non-empty draft asks first.

## What is stored

`slots-arch` owns the slot overlay's exact shape and `flows-arch` the presentation's;
edit mode needs these properties of them, and the mockup uses this shape:

```ts
SlotOverlay = {
  slot_id,
  items: { [item_id]: { label?, icon?, emphasis?, hidden?, action? } },   // patches by item
  added: [{ id: 'org_<nanoid>', label, icon, emphasis, action }],          // buttons the organization added
  order?: item_id[],             // ids it knows; a declared item missing here keeps its declared neighbour
  moved_in?: [{ item_id, from: slot_id }]
}
FlowPresentationOverride = { target: 'flow:<id>' | 'flows:call' | 'flows:workflow', presentation: { [key]: value } }
```

Organization data: one record per organization and target in a platform document
collection `ui_overlays` (id `uio_` + sha256(org, target)), each with `revision`,
`updated_at`, `updated_by`; changesets in `ui_overlay_changesets` (append-only: target,
revision before and after, the overlay after, author, note). The browser reads all of
an organization's overlays in one cached call with the app bootstrap (they are small)
and on the `ui_overlays.changed` platform event.

### Routes

Under `/v1/edit-mode/organizations/:orgId` (a covered prefix with its own access table,
[request security](request-security.md)); every write needs CSRF and
`editModeAccess(ctx).allowed`:

| Route | |
|---|---|
| `GET /access` | the access answer above |
| `GET /overlays` | published overlays and overrides (also served to every signed-in member, read-only, with the bootstrap) |
| `GET /draft`, `PUT /draft` `{ ops, base_revisions }` | the caller's own draft only |
| `POST /publish` `{ destination, note?, changes: [{ target, value, expected_revision }] }` | one changeset, all or nothing |
| `GET /changesets?target=` | history |
| `POST /changesets/:id/revert` | revert one changeset (a new one) |

A library-destination publish is passed to the config library writer for each target,
in the same request, and is refused unless the caller is a platform administrator.

### What a publish checks (milliseconds, every save)

- **Slot exists and accepts it**: the slot id is in the slot registry (`slots-arch`
  declares slots as data the server reads, like the app registry), the emphasis is in
  its `accepts`, the action type is accepted, `max_visible` is respected, `moved_in`
  comes from a slot in `moves_from`.
- **Actions are real and allowed**: a flow is this organization's and published; a
  published action is in the catalog and **the publisher may run it themselves** (as
  App Studio refuses to publish anything its publisher could not do); a route is in the
  app registry; a URL is `https:` only. A button never carries an identity: whoever
  clicks it runs it as themselves, and the server authorizes that run fresh. A button
  for an app or action someone does not have is not drawn for them (the slot library
  decides from the entitlement, not edit mode).
- **Text is text**: labels at most 40 characters, no markup; icons from the icon list.
- **Presentation values** are in the parameter's declared options or range.

## Concurrent edits

Two editors in one organization (two agents on dev; two admins later) each have their
own draft. A publish sends each target's `expected_revision`.

- **Nothing changed underneath**: written.
- **Someone published the same target since**: because overlays are patches by item and
  property, the server **rebases** the draft's operations onto the newer overlay when
  they touch different items or properties (Ben hid "Archive", I renamed "Close out":
  both stay) and writes. Only when both changed the **same property of the same item**
  (or the same presentation key) is the publish refused with 409 and the targets
  named; the edit bar shows each conflict as "Ben set Label to 'Closeout', yours is
  'Ops Closeout'" with **Keep mine** / **Keep theirs**, then publishes again.
- **While editing**: the `ui_overlays.changed` platform event (`{ target, revision,
  by }`, [realtime](realtime.md): no stream of its own) updates other open pages; an
  open editor rebases its draft at once and shows "Ben published Project header
  buttons" in the edit bar, so conflicts are found before Publish.
- **A flow** is edited in the flow editor with its own `expected_version`; edit mode
  never writes a flow's definition, only its presentation and the buttons that start
  it.

## Living beside the live layer, hot edits and the dev tray

Edit mode changes **data**; the [live layer](live-layer.md) changes **browser code**.
They do not share files, owners or a release, so the layer's ownership, parking and
bake-down never see edit-mode changes and the router never bakes them. Where they meet
on a page:

- **A live save lands while editing.** Stylesheets swap in place; outlines are measured,
  so they follow. A script change shows the refresh pill as always; the draft is on the
  server and edit mode is in `sessionStorage`, so tapping Refresh comes back to the same
  draft, still in edit mode. Edit mode itself never reloads anything.
- **A hot edit of a setup** (`hot-edit.mjs start`): a flow or setup with an active
  hot-edit signal shows "An agent is changing this" in its parameter bar and its
  controls are disabled until `done`, so a person's presentation change does not land in
  the middle of an agent's redraw.
- **Edit mode's own code** is iterated on the live layer like any browser library, and
  ships through the platform lane.
- **The dev tray** (a top-layer modal `<dialog>`) opens above edit mode's layer; while it
  is open edit mode stops intercepting and hides its popup. An issue filed from the tray
  while edit mode is on carries ``Edit mode: `<selected target>/<item>`, draft: N
  changes`` in its description, like a setup's place.
- **The dev console**: edit mode's controls follow the docked width; the console is never
  outlined, and nothing in the console, the tray, the flag console or App Studio's
  editor is an editable.
- **Session replay**: everything edit mode draws is `data-fmr-ignore`; changes are
  recorded as data revisions, not as page events.

## Phones

There is no hover. Edit mode on a phone (or any coarse pointer):

- **Never over the page's own controls.** The edit bar is one small handle on the right
  edge (the change count on it) until tapped; tapped, it is a bottom sheet (Undo, Publish,
  More, leave, and **Presentation** when a flow is open), closed again with its chevron.
  The handle places itself where no control of the page (or of a same-origin frame) is
  under it, checked on every layout: a flow's Next, a header's buttons and a setup
  sheet's full-width cards stay uncovered. A panel or a warning opens the sheet by itself.
- **No presentation pill over a flow.** A flow's presentation opens from the bar's
  Presentation as a bottom sheet of its own.

- **Tap a slot button** selects it (taps are swallowed in slots as on desktop) and opens a
  **bottom sheet** with the popup's controls as full-width rows: Label, Icon, Emphasis,
  Action, Hide, Move, Reset.
- **Reorder**: long-press (300 ms, a haptic tick in the app) lifts a button and dragging
  moves it; the sheet's **Move** also offers ← → and "to another place".
- **Add**: every slot shows its ghost **+** while edit mode is on (no hover needed).
- **A slot that is hidden on phones** (the mobile top bar folds header buttons into ⋯):
  its ⋯ menu is opened by edit mode and edited as a list. What the phone shows is the
  same slot with the same overlay; a slot draws fewer on a narrow width by its own
  `max_visible` and overflow, never by a phone-only overlay (see open questions).
- **The parameter bar** becomes a row of chips over the flow's sheet (Style, Size,
  Steps, ⋯), each opening its own small sheet; the flow keeps redrawing behind it.
- **The edit bar** is docked above the bottom navigation: changes count, Undo, Publish.

## Accessibility

- Everything works from the keyboard. With edit mode on, **F6** moves focus into the
  overlay layer, where each editable is a focusable outline in page order: Tab/Shift+Tab
  between slots, arrows between a slot's buttons, Enter opens the popup, Esc closes it
  and a second Esc leaves edit mode. **Alt+←/→** (or ↑/↓ in a vertical menu) moves the
  selected button.
- Moves, adds, hides and publishes are announced in a polite `aria-live` region
  ("Ops Closeout moved to position 2 of 5", "3 changes published").
- The popup is a non-modal dialog with a label naming the button and the slot; every
  control has a visible label or `aria-label`; hidden items are marked "hidden" in
  text, not only by fading.
- Outlines differ by line style and weight (slot dashed, hovered slot and button solid,
  drop target double), not only by colour, and carry a white halo so they read on light
  and dark pages in any primary colour.
- `prefers-reduced-motion` turns off the lift and slide animations.
- Copy is `PlatformLanguage.text('edit-mode', 'em_…', English)`; reworded copy gets a
  new key.

## What it is not

- Not a page builder: it changes buttons in declared slots and flow presentation. New
  slots are declared in code by the app that owns them (`slots-arch`).
- Not a permission editor: who may run an action stays the action's permission; who has
  an app stays [app experience](app-experience.md). A button never widens either.
- Not the flow editor: it opens it.
- Not for production yet; there, edit mode does not load.

## Build order

1. Registry (`FirstMateEditables`), the access route and `editModeAccess`, overlays
   store and routes with publish checks, the slot library's resolution through drafts.
2. The editor: outlines, popup, drag, add, action picker, edit bar, console section,
   undo, publish, history.
3. The flow parameter bar (after `flows-arch`'s presentation parameters exist), New
   flow from a button.
4. Phone sheets; library destination; conflict resolution UI.
5. The company gate (capability and permission), when Jack decides to offer it.

## Tests

- `tests/edit-mode-access.test.ts`: dev audience only; production refuses every route
  with 404; library destination for platform administrators only; the later capability
  and permission gate (switch off refuses; permission missing refuses); draft is only
  the caller's own.
- `tests/edit-mode-overlays.test.ts`: resolution order (declared, library, organization,
  draft); a declared item added later lands beside its declared neighbour; hidden stays
  hidden; reset; publish checks (unknown slot, emphasis not accepted, unpublished flow,
  an action the publisher may not run, a route not in the registry, `javascript:` URL,
  markup in a label); changesets and revert; rebase of different properties; 409 on the
  same property; library destination through the config library writer.
- `tests/edit-mode-registry.test.mjs`: `register`, `describe`, `preview`, `draftFor`,
  automatic unregister when an element leaves, frames.
- `tests/edit-mode-browser.test.mjs` (desktop and phone widths): switch on and off
  without reload; slot buttons stop working, the rest of the page works; hover outline and
  popup; rename, icon, emphasis, hide and show; drag reorder and Esc; keyboard reorder and
  announcements; add a button with a new flow and Try it in preview; publish and see it
  with edit mode off; undo and discard; refresh keeps the draft; the dev tray above it; a
  project frame's slots; the parameter bar redrawing a flow at the same step with the same
  answers in every style; a conflict shown and resolved.
- Each slot library and the flow player run the registry contract tests for their own
  editables (`describe` shape, `preview` keeps run state).

## Test mode

Added 2026-11-29 ([decision 14a](flows-slots-decisions.md)). Test mode is **not a second draft**: it is the person's
own edit-mode draft, reached two ways, the visual editor and the shared assistant's authoring tools
(`flows/authoring.ts`). It is how "build a workflow from a button in the Ops header" works:

- **Who.** `authoringAccess(ctx)` (`access.ts`): may edit flows (`canEditFlows`) and holds `manage_company_settings`,
  in any environment, organization destination only. `requireEditMode(ctx, destination, { authoring: true })` admits
  it besides edit mode's dev audience; the routes and the visual editor are unchanged.
- **The flow** is saved by the flow library's own writer as a **draft version** (`saveFlow(..., publish: false)`):
  nothing plays it outside a test run. The draft gets a `flowdef:<flow id>` target, `{ version }`: the flow head's
  published version, written by `publishFlowVersion` (`flows/storage.ts`) with the published version as revision.
  Edit mode still never writes a definition: it only chooses which saved version plays.
- **The button** is an ordinary `slot:` draft operation (an added item whose action is `{ type: "flow", flow_id }`).
- **Only the owner sees it.** `GET /v1/platform/organizations/:orgId/slots` adds `test` for the signed-in person when
  their draft is not empty (`test-mode.ts` `testView`): each slot's overlay with the draft applied, the item ids the
  draft adds or changes, and the flows a Test button plays. `AppSlots` resolves those slots through it (edit mode's
  live draft wins when edit mode is on), draws a **Test** pill and a dashed outline on those items, and marks the
  button's label "test, only you see it". Draft changes from the assistant send `platform.slots.test_draft` to that
  person only, so their open pages redraw in place.
- **A Test button plays a test run.** It starts the run with `source.test: true`; the server plays the newest version
  and every effect is a dry run ([flows](flows.md#test-runs)). The player shows a Test note listing what would happen.
- **Publish** is edit mode's publish (one changeset, all or nothing). A publish check may count what the same changeset
  publishes (`check(ctx, id, value, publishing)`): a button whose flow is published by it passes. Targets with a lower
  `order` are written first (`flowdef:` before `slot:`), so a failure part way never leaves a button pointing at an
  unpublished flow. The assistant's `test_mode_publish` is refused unless the person's message this turn says yes and
  is quoted, and refused in the turn the draft changed; the changeset note records who approved, with their words.
- **Discard** empties the draft; saved flow versions stay in the flow's history.

Tests: `public/v1/tests/flows-test-mode.test.ts` (authorization, owner-only drafts, publish refused without a yes,
a dry run writes nothing) and `public/v1/tests/test-mode-browser.test.mjs` (the Test pill and a test run, 1280 and 375).

## Decisions

The open questions were answered on 2026-11-27; see [decisions](flows-slots-decisions.md).

## As built (2026-11-27)

The host side is built against the contract with test editables; the slot library
(`slots-core`) and the flow player (`flows-phase0`) plug in by registering editables in
the browser and a target adapter on the server. Where the build settles what the design
left open, or differs from it:

**Files.** Browser: `public/libraries/edit-mode/registry.js` (the contract; the one file the
libraries share), `edit-mode.js` (the editor, loaded only after `/access` allows it),
`edit-mode.css`, `ops.js` (draft operations, generated from the server's `ops.ts`).
`platform-api.js` defines a stub `FirstMateEditables` that queues early registrations
and loads the registry. Server: `public/v1/edit-mode/` (`access.ts`, `targets.ts`,
`ops.ts`, `store.ts`, `service.ts`, `api.ts`); `/v1/edit-mode` is a covered prefix.

**Target adapters (server).** Edit mode stores no slot data. The adapters for slots
and flows are in `edit-mode/adapters.ts` (registered with the routes), so the libraries'
own files stay as they are; another library registers its own. Each one is
`registerEditTarget({ prefix, label?, exists, read, check, write, library? })` in
`edit-mode/targets.ts`: `read` returns the organization's value and revision, `check`
runs the publish checks as the publisher (slot accepts, actions real and runnable,
labels text, presentation values declared), `write` writes with an expected revision,
`library` (optional) reads and writes the library default through the config library
writer. The slot adapter reads `platform_slot_overlays` and writes through `saveSlotOverlay`
(the slot library's one writer and its checks), adds the publisher's own checks (each
added button's action is one the publisher may run; its flow is published), and writes
library defaults as config library `slot_overlay` entries. Flow presentation has no store
of its own, so `uiOverlayTarget(...)` keeps `flow:<id>` and `flows:<kind>` in edit mode's
`ui_overlays`, checked by `presentationIssues`; the flow player reads them from
`GET /overlays` (its `setPresentationSource` is fed on first mount and on
`ui_overlays.changed`). A target whose
prefix nobody registered is listed as `unavailable` by `GET /targets` and is read-only.

**Storage.** SQL store `edit-mode` (schemaVersion 1): `edit_mode_drafts` (one per person
per organization: operations, destination, and each target's base revision and value),
`edit_mode_changesets` plus `edit_mode_changeset_targets` (append-only; before and after
per target), `ui_overlays` (not a document collection as first written).

**Draft operations.** A draft is a list of `{ id, target, op: 'set' | 'unset', path, value }`.
A path walks objects by key and lists of `{ id }` by `@<id>`: a slot overlay's added
button is `["added", "@org_x", "label"]`, a built-in button's change is
`["changes", "close", "label"]`, a presentation value is `["presentation", "style"]`.
Containers a path empties are pruned. The overlay shape is slots.md's (`added[]`,
`changes{}`, order by `priority`, the group via `group`); a move writes `priority` (the
midpoint, renumbering the group when there is no room) and, across groups, `group`.
Moving to another slot hides a built-in button in its slot and adds a copy in the other
(an added button just moves); there is no `moved_in`.

**Publish.** `POST /publish { draft_revision, note? }` publishes the caller's saved draft
(the body carries no values). For each target the operations are applied to the value as
it is now; a conflict is a path someone changed since the draft's base that one of the
operations also touches with a different result (409 `edit_mode_conflict` with
`{ conflicts: [{ target, path, base, theirs, mine }], current }`). Keep mine moves the
draft's base to `current`; Keep theirs drops the operations on that path. Targets live in
different stores, so a write that fails part way writes the already-written targets back.
Revert is the operations from a changeset's after to its before, published with the
after as base. `ui_overlays.changed` carries `{ changeset_id, destination, by, targets:
[{ target, label, revision }] }`.

**Contract additions** (registry.js): `FirstMateEditables.previewing` (Preview: draw as
published with the draft, hidden items left out); slot `describe().items[]` carry
`priority` and `group`, and `accepts.groups?`; a slot declared `overlay: "none"` does not
register; an optional `try(itemId)` on a slot runs one button as the draft has it (a
button that starts a flow is tried by edit mode itself: its latest version played with
`FirstMateFlows.preview` in a dialog, nothing saved). A draft value **replaces** the
published one (it already contains it): a slot resolves defaults → library → draft-or-org
overlay, and a flow resolves its kind's and its own override as draft-or-published.
Flows read their drafts with `draftFor('flows:<kind>')` and `draftFor('flow:<id>')` as
slots do; `describe()` may answer with a promise and gives `hot_edit_id`; the editor calls
`preview(null)` to have it redraw now (same step, same answers). A presentation override
is the flow library's structured form `{ id, params, surfaces? }`: the bar writes the style
to `id` and every other parameter to `params.<key>`; ↺ removes this flow's own keys.
An organization's added button id is `org:<id>` (the slot library's form); a page or link
action is `{ type: 'route', route: { tab } | { url } }`.

**Not built yet.** The company gate (decision 17, deferred); Show as modal/panel/page/phone;
the portal ⋯ sheet's Edit mode entry (the dev tray has the Edit button); live-layer
outline tracking beyond measuring on scroll, resize, `ResizeObserver` and `changed()`.

Tests: `public/v1/tests/edit-mode-ops.test.ts`, `public/v1/tests/edit-mode-overlays.test.ts`,
`public/v1/tests/edit-mode-adapters.test.ts` (the real slot and flow adapters),
`tests/edit-mode-registry.test.mjs`, `tests/edit-mode-browser.test.mjs` (the last two
drive Chrome against `tests/helpers/edit-mode-fixture.mjs`, which also serves the page by
hand: `node tests/helpers/edit-mode-fixture.mjs 8790`).

