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

## On a phone, and held upright

There is one presentation. On anything held upright (up to 1,100 px wide) the player shows a slide as **one column as wide as
the screen**, made from the slide itself and never saved: `FMDocModel.slidePhonePlan` puts what is on it in reading order and
finds cards that belong side by side, the renderer's `layoutSlides({ width, minHeight, zoom })` lays them out, and
`layoutSlides(null)` is the slide again. Turned sideways it is the slide. A tablet's column is a phone's drawn larger.

- A slide taller than the screen scrolls, down only; sideways turns it. Next is a bar under the thumb, so the slide's own
  Next, Back and page number are left out there (`[data-fmdp-off]`).
- Choices, prices and 3D (`NARROW_WIDGETS`) and pictures take the whole width; a backdrop that touches an edge stays one.
- Steps play by themselves, each as what it brings in comes into view. What waits for a tap still waits.
- The editor shows it with the phone button in Present. `opts.layout` (`slide`, `column`) has one of the two on any screen.

Never save a second layout for phones, and never fix one slide: change the plan or the renderer, for every deck.

## Presenting

`FMDocPresent.mount` draws the slide that is shown, then its neighbours, then the rest when nothing else is going on; each is
its own renderer, drawn again only when what it is made of changed. `first()` answers when the first can be seen. A slide
follows the finger; two fingers zoom.

`opts.presenter` says one of ours presents: the slide menu, drawing, a pointer, notes with the next slide in a window of their
own for a second screen, a black screen and Send come from `firstmate-present-tools.js`, loaded once the first slide is up.
Clickers and keys: arrows, space and Page Up/Down turn; `G` slides, `D` draw, `L` pointer, `N` notes, `B` or `.` black, `F` full screen, a number and
Enter goes there.

| `presenter` | |
| --- | --- |
| `onKeepBack(ids, id)` | A slide is left out, or back, for this customer. Answers the ids kept back now |
| `onSaveDrawing(drawing)` | What was drawn, as strokes in the slide's own measure |
| `send` | What the Send sheet needs: `create({ way, to, message, days, access, slide })`, `phones`, `emails` |
| `mayUnlock` | May leave out a locked slide |

`player.sync(presentation)` takes the server's answer after any write: a choice can bring a slide or take one away.

A step can move a visualization: `{ node, effect: 'visual', command: { do: 'layers', show: 'ice_water' } }`. The last command
up to where the slide is holds, so Back undoes it.

**Drawing on a slide** belongs to the sitting and never changes the presentation. Saved, it is a photo of the project: the
server draws the slide again with the strokes over it (`presentation-presenting.ts`, `saveSlideDrawing`).

## Slides kept back

Optional fields of a page. Whoever walks pages leaves them as they are; a copy keeps them.

| Field | |
| --- | --- |
| `hidden: true` | Nobody is shown it |
| `when` | Shown only when it holds: the one condition contract (`work/conditions.ts`) over `estimate` (`text`, `items`, `count`, `total_cents`, `payments`, `choices`), `customer`, `project`, `measurements` and `inputs` |
| `locked: true` | Stays as it is until somebody unlocks it: the document editor refuses every change to it (`locked:slide`) except its lock, its place and its section's name, and the server refuses the same. Unlocking it, and leaving it out for a customer, need `manage_company_settings` |
| `section: 'Why us'` | A section starts here, in the slide menu |

A presentation's own `hidden_slides` are left out for its customer (`PATCH .../presentations/:id/slides`, action
`document-modules.presentation.slides.hide`). `presentation-visibility.ts` works out what is kept back each time a presentation
is read. We get every slide with `kept_back: [{ id, why }]`; **a customer's page never gets those slides**, the rules or the
notes. A button that led to one goes on to the next (`metadata.slides_instead`).

`estimate.text` is every line the customer is getting, in one lower-case text, so "only when the estimate has gutters" is
`{ field: 'estimate.text', operator: 'contains', value: 'gutters' }`.

## Showing it elsewhere

- **A link** opens at a slide (`slide` when it is shared; `...#<token>?slide=<id>`), ends when it is meant to (`expiresAt`), and
  goes by email, by text (always the company's own words, through `sendProjectSms`) or as a code to scan.
- **A showroom screen** is a link to a published presentation (`POST .../presentation-modules/:id/showroom`), filled in with
  the company alone: slides about an estimate and lines that name a customer stay out. The page gets `kiosk: { idle_s, slide_s }`:
  left alone it starts over and goes round by itself, reads what is published by then, and has no way out.
- **One plays another** with the action `{ type: 'presentation', module }`. The host gives `opts.openPresentation(id)`; a
  customer's link opens only presentations its own names (`linkedPresentation`). Closing it comes back to the slide.

Without a connection: [offline](offline.md#presentations).

## Finding things

`libraries/visuals/find.js` is the one search, for the person's box and the assistant's tool alike. The company's own trades
(`visuals/library.ts companyTrades`, from what it said it does) come first, what suits everyone with them; what only another
trade would use comes back in `others`, for the closed "Other trades". Everything that can be added carries `trades`, `tags`
and `terms`. `GET /v1/visuals/organizations/:orgId/library?q=&kinds=` answers with it.

## The assistant

It does what a person does here, on the open presentation's draft (`documents/modules/presentation-flow.ts`; the changes
themselves are `presentation-interact.ts`): `presentation_find` (the one search; asked in a sentence it falls back to the
closest), `presentation_interact` (add a visualization, widget, choices or button; a pop-up with its title and text laid
out; taps, checked with `FMPresentActions.problem` and against the set's own layers, choices and views) and
`presentation_make` (the company's own set, material or scene, saved with `saveOwnVisual`). A new widget needs no change
there: its `guide` and `defaults` are what the assistant reads. Slides and pop-ups are kept apart in all of them; a copied
slide gets its own pop-ups, and taps to something removed go with it. The how-to is `presentation_that_opens_up`.

## What is recorded

The player says what happened (`onActivity`): a slide came up, a pop-up opened, a layer was looked at, an option chosen. The
vocabulary is `documents/modules/presentation-activity.ts`. Time leaves out when nobody was there. Never record anything
typed, or a slide's text; a preview from the editor is not recorded.

## Checking a change

`tests/visuals.test.ts`, `tests/doc-present-popups-browser.test.mjs` and `tests/presentation-edit-flow.test.ts` (the
assistant) in `public/v1`. To look at one set by itself:
`/libraries/visuals/dev-visual.html?set=roof_layers` (`&still` leaves out the motion).
