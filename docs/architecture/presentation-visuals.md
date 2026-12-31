# Presentation visuals, taps and pop-ups

How a presentation shows a roof opened layer by layer, a home in new siding or a kitchen with other cabinets; what a tap
on a slide can do; how things to put on a slide are found; and what is recorded while it is shown. The slides, their
choices, prices and contract are [presentation modules](presentation-modules.md).

**The rule: a new trade, product, room or diagram is data.** Code knows surfaces, sizes and materials. If adding a brand,
a layer or a kitchen needs a code change, the contract is missing something: add it to the contract.

## The library

Five config library kinds (`public/v1/visuals/schemas.ts`, declared in `config-library/kinds/visuals.ts`). Every length is
feet, or inches where the name ends in `_in`.

| Kind | What it is |
| --- | --- |
| `visual_trade` | A kind of work, and the company services that make it one of a company's own trades |
| `visual_brand` | Who makes a product: name, logo, and whether its pictures may be used |
| `visual_material` | One product's look, the real size of one repeat of its picture, and its colors |
| `visual_scene` | What is looked at: a `house` in feet, a room of `solids`, a `file` (.glb), a `photo` with its areas marked |
| `visual_set` | Layers laid on a scene in order, and the choices that decide what some are made of |

A set's **layers** go from the first thing put down to the last. Each lies `on` a surface: the `roof` (all of it, a strip
along named `edges`, the plywood `joints`), the `walls`, the `openings`, a piece of `trim`, or named `parts` of a room. It is
made of a fixed `material`, or follows a `choice`. `old` marks what was there before the work. A **choice** lists materials
(`gaf_timberline_hdz`, or `gaf_timberline_hdz#charcoal` for one color), and `sorts` adds every material of a sort, so a new
shingle is offered everywhere without touching a set.

`source: "property"` lays the set on this home's own FirstMeasure model (`visuals/house.ts` reads a report into the same
`house` shape, with the report's own edge types) and falls back to `scene` when there is none.

**Real sizes.** A material is laid in each surface's own plane, level across and up the slope, at its real size. A 4 ft roll
is 4 ft wide on every roof, and its print turns with the slope. Never stretch a texture to fit or lay one flat to the screen.

**Permission.** Every picture or logo from a maker carries a `credit`: the owner, where it came from, and `permission`
(`ours`, `allowed`, `granted`, `ask`, `refused`). `refused` takes it out everywhere at once: the material falls back to its
drawn look or color, the logo is not drawn. Never add a maker's picture without one.

An organization's own entries are the same data in its `visual_library` collection, under ids that start with `org.`, read
through `visuals/library.ts`. Nothing reads the two apart.

```bash
node tools/config-library/cli.mjs get visual_set roof_layers
node tools/config-library/cli.mjs put visual_material gaf_timberline_hdz m.json --note "Real swatches"
node tools/config-library/cli.mjs upload shingle.webp     # prints asset:<sha256>
```

## The widget

`doc.visual` (`public/libraries/visuals/firstmate-visuals.js`) is the one widget for all of it; `visual-engine.js` draws and
loads (with three.js, from our own files) only when a visualization is about to be seen. Its `config`:

| Key | |
| --- | --- |
| `set` | The set's id |
| `show` | Which controls are on it: `{ choices, layers, views }` |
| `start` | `{ show: finished, layers or before, view, choices }` |
| `links` | A choice priced in the estimate: `{ shingle: { group, options: { <option id>: <material> } } }`. A pick in the picture sends the same input a card on the slide sends, and a pick on the slide changes the picture; without `options`, names are matched (`matches`) |
| `taps` | `[{ layer, part or view, action }]`: what a tap on that thing does |

Commands (`FMVisuals.COMMANDS`): `look`, `choose`, `layers`, `step`, `play`, `spread`, `reset`. A tap on a slide, a step and
the assistant all use them. The server's answer (`visuals/widget.ts`) is one bundle: set, scene, the materials and brands it
uses, and the home's model. A customer's link and a rep's screen get the same one.

## Taps

`node.props.action = { type, ... }`. The one list is `libraries/doc-present/firstmate-present-actions.js`: the player runs it,
the editor offers it, the assistant and the server check with it. To add something a tap can do, add it there and run it in
`runAction`. Never add a click listener to a slide.

- An element with `props.hidden` waits for a tap to show it (`show`). Elements with the same `props.group` can take each
  other's place (`mode: "only"`): tabs, accordions and flip cards are made of these.
- A widget runs an action for something inside itself with `fmdp:action`, says what was done with `fmdp:activity`, and makes
  a choice with `fmdp:input`, all sent from its own element (`bubbles: true`). An element in it marked `data-fmdp-commands`
  hears `fmdp:command` and `fmdp:state` (the live choices and prices). Its page hears `fmdp:shown` and `fmdp:hidden`: play,
  draw and time only in between.

## Pop-ups

A pop-up is a page with `popup: { style, w_pt?, h_pt?, scrim?, close? }`: anything a slide can hold, made in the same editor.
It is never one of the slides (`FMPresentActions.slides(doc)`): not counted, not reached with Next, not a slide in a report.
Anything that walks `pages` to mean slides uses that function. It opens over the slide with `{ type: "open", page }`, grows
out of what was tapped, and closes the way it came. On a phone it uses the screen, not the small slide.

## Finding things

`libraries/visuals/find.js` is the one search, for the person's box and the assistant's tool alike. The company's own trades
(`visuals/library.ts companyTrades`, from what it said it does) come first, what suits everyone with them; what only another
trade would use comes back in `others`, for the closed "Other trades". Everything that can be added carries `trades`, `tags`
and `terms`. `GET /v1/visuals/organizations/:orgId/library?q=&kinds=` answers with it.

## What is recorded

The player says what happened (`onActivity`): a slide came up, a pop-up opened, a layer was looked at, an option chosen.
`doc-present/firstmate-present-activity.js` times it and sends it in small parts. The vocabulary is
`documents/modules/presentation-activity.ts`; what is not in the presentation shown is dropped on the server. Never record
anything typed, or a slide's text. A preview from the editor has no presentation to post to and is not recorded.

**Time** is told by signs of somebody there: a touch, a slide, a choice, a video that plays, a 3D view that is turned. Between
two signs no more than `gap_s` apart all of it counts; of a longer stretch only `keep_s`. Beside a customer `gap_s` is six
minutes, because people talk over a slide; alone with a link it is two. A hidden page and a sleeping device count nothing, and
after half an hour away it is a new sitting. These numbers, the limits and the days below are the config library entry
`presentation_activity_defaults/default`.

**Sending.** Every 20 seconds and on leaving. A part has a number, so one that arrives twice counts once, and any order gives
the same. Without a network, parts wait in the offline queue (`platform-offline/contracts/documents.js`) for up to 14 days. A
failure is never shown. Two routes take them: `POST …/organizations/:orgId/presentations/:id/activity` (signed in, with the
project) and `POST …/public/presentations/:token/activity`, which adds to that link's own presentation only, 16 KB at a time,
with limits a minute and a day. Somebody signed in to the company that sent a link is not a customer and is not recorded.

**Kept** (`presentation-activity-store.ts`), each layer made from the one before:

| Table (`presentation_activity_…`) | What | How long |
|---|---|---|
| `batches` | the parts as sent | 90 days |
| `sittings` | one row for each time it was gone through: who presented or sent it, slides and time, what was opened and chosen | 2 years |
| `customers` | how each customer's presentation ended and what it came to | with its sittings |
| `totals` | per presentation version, day, person, branch, way and outcome | kept |

No address or device is kept; a sitting names the link's share, which is all the share already keeps. A report reads `totals`
only, so it costs the same however much was recorded; a project's visits read that project's `sittings`. The worker makes a
changed day's totals again (`presentation-activity-totals`, every 10 seconds), also when a document is signed later, and
clears what is past its days (`presentation-activity-retention`).

**Reports** are one app, `libraries/apps/presentation-activity`: the page under Templates › Presentations › Activity, a
project's visits above its documents, and three dashboard widgets. They work nothing out: figures come from
`presentation-activity-reports.ts`, with how many sittings they rest on. Medians, never averages; no typical time from fewer
than 5 and no percentage or comparison from fewer than 10 (`report`). "When they sign" lists only what differs by
more than chance (`differs`: a rank test on times, a two-proportion test on shares), so it may say nothing. Everybody sees the projects they may open; comparing
people takes `manage_company_settings` or `sales.stats.view_team`. The same figures are the published data
`presentation-activity` (`summary`, `presentation`, `visits`). One switch in Settings › Documents and Templates › Settings
(`presentation-activity.settings.save`) stops it, on pages that are already open too.

**Made-up sittings**, for looking at it on dev: `npx tsx scripts/presentation-activity-sample.ts --org <id>` in `public/v1`,
and `--remove` takes them out again. They carry a mark and never touch a real one.

## Checking a change

`tests/visuals.test.ts` and `tests/doc-present-popups-browser.test.mjs` in `public/v1`; for what is recorded also
`tests/presentation-activity.test.ts` and `tests/presentation-activity-browser.test.ts` there, and
`tests/present-activity-recorder.test.mjs` at the root. To look at one set by itself:
`/libraries/visuals/dev-visual.html?set=roof_layers` (`&still` leaves out the motion).
