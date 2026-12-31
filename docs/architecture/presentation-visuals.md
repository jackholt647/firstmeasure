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

**Drawn materials.** What nobody photographed is a `pattern` (`visual-patterns.js`): `shingles` (laminate, three_tab, shake,
slate), `shake`, `slate`, `barrel_tile`, `seams`, `corrugated`, `sheets` (osb, old), `joints`, `roll`, `membrane`, `boards`,
`batts`, `lap_siding`, `upright`, `brick`, `laid_stone`, `stucco`, `concrete`, `tiles`, `planks`, `wood`, `stone`, `brushed`,
`ripples`, `cloth`, `grass`, `mesh`, `panels`, `plain`. `w` and `h` are feet of one repeat. A color's `hex` is what the surface
averages to, and what a pattern drawn in its own color takes unless `options.color` says another; `courses` left out means rows of
the real height; `blend` mixes several, as granules are. `ribs` stand up from a surface in rows (standing seams, battens). `fit` is
one picture of a whole thing, such as a door. `turn` turns it on the surface.

An organization's own entries are the same data in its `visual_library` collection, under ids that start with `org.`, read
through `visuals/library.ts`. Nothing reads the two apart.

```bash
node tools/config-library/cli.mjs get visual_set roof_layers
node tools/config-library/cli.mjs put visual_material gaf_timberline_hdz m.json --note "Real swatches"
node tools/config-library/cli.mjs upload shingle.webp     # prints asset:<sha256>
```

**Pictures we draw.** What needs more than a pattern (a shingle's blend of granules, a printed underlayment, a door) is drawn
with `tools/visuals/textures.py` from a small spec: one repeat at its real size that meets itself on all sides, and a second
picture of its relief. `palette.py` reads the blend of a maker's color from a sample of it. They are uploaded like any
picture (`cli.mjs upload`) and carry `permission: "ours"`; the names and colors in them are the maker's own, checked on the
maker's pages. A color nobody could confirm is left out, not guessed.

## How it is drawn

| File (`public/libraries/visuals/`) | |
| --- | --- |
| `visual-geometry.js` | Surfaces and their edges: clipping, strips, sheet joints, lifting a layer so neighbours still meet. No page, no 3D |
| `visual-house.js` | What each layer is on a house, as triangles, and the steps of a cutaway |
| `visual-patterns.js` | The drawn materials |
| `visual-engine.js` | Light, motion, taps, the camera. One drawing context serves every view of a page: a phone allows few |
| `visual-canvas.js` | The same view without 3D: print, page pictures, an old device |
| `visual-photo.js`, `visual-file.js` | A photo, a `.glb`, answering the same calls. Loaded only when a scene is one |

- A layer is clipped to its slope exactly, turns with it, and never overlaps itself. What follows an edge (ice and water,
  starter, drip edge) starts at that edge. `past_wall_in` measures an eave strip from the outside wall, in whole rolls.
- `cover: "joints"` is a strip over every joint of 8 by 4 sheets (`sheet` for another size).
- A home's report corner saved at an impossible height is put back on its slope (`planeHeights`); a report whose roof still
  does not hold together gives no model, and the set falls back to its scene.
- Openings and chimneys of a full exterior report are drawn from it. Without one, walls are plain: nothing is made up.
- A view with `part: "chimney"` on a house finds the biggest chimney of whichever home is drawn (`VisualHouse.chimney`); a
  measured home without one is not offered the view.
- `parapet` edges get a low wall with a cap. A set with nothing on the roof (siding, windows) still shows a finished roof.

**Photos.** A `photo` scene's part has `outlines` (0..1 across and down; an outline inside another is a hole) and a `quad`:
the corners of a flat rectangle on the photo, from its upper left, clockwise, whose real size is `w` by `h` feet. A material
is laid in that perspective. The light on the old surface is kept and the lines of what was there are taken out.

**3D files.** A `.glb` up to 5 MB that holds everything it needs: no outside address, no compression (`visuals/files.ts`,
checked on upload to the library and when an organization's scene is saved, and again on the page). `parts` name meshes, or
anything the meshes stand in. A part a layer lies on takes the layer's material; the rest keeps the file's own.

**Print.** `renderStatic` is one picture of the set as it starts (`start`), drawn when the page is made. The print page
carries the code and the pictures it needs (`visuals/print.ts`), because it fetches nothing.

## The widget

`doc.visual` (`public/libraries/visuals/firstmate-visuals.js`) is the one widget for all of it; `visual-engine.js` draws and
loads (with three.js, from our own files) only when a visualization is about to be seen. Its `config`:

| Key | |
| --- | --- |
| `set` | The set's id |
| `show` | Which controls are on it: `{ choices, layers, views }` |
| `start` | `{ show: finished, layers, before, cutaway or a layer's id, view, camera, choices }` |
| `links` | A choice priced in the estimate: `{ shingle: { group, options: { <option id>: <material> } } }`. A pick in the picture sends the same input a card on the slide sends, and a pick on the slide changes the picture; without `options`, names are matched (`matches`) |
| `taps` | `[{ layer, part or view, action }]`: what a tap on that thing does |

Commands (`FMVisuals.COMMANDS`): `look`, `choose`, `layers`, `step`, `play`, `spread`, `cutaway` (one slope or wall opened in steps, `face` names it), `reset`. A tap on a slide, a step and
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

Two optional words fit every action: `effect: "flip"` or `"fade"` on `show` (how the change looks), and `at` on an action a
widget sends (where it grows from, in the page). `popupsOf`, `owners`, `opens`, `actionsOf` and `rewrite` in the same file
read and change every tap on a page, those inside widgets included (a point, an answer, a chapter, a column). Copying,
moving and deleting use them, in the editor and on the server (`documents/modules/presentation-pages.ts`), so a tap never
points at something that is gone. Never look for `props.action` by hand.

## Click widgets

`libraries/doc-widgets/slide-widgets.js` holds them: video, a video you swipe, gallery, photo grid, before and after,
hotspots, 360° photo, tabs, a list that opens, steps, comparison table, calculator, quiz, reviews, jobs nearby, number,
countdown, PDF pages, web page, sound and a picture that opens. Each is an ordinary document widget with `define({...})`:
`configPanel` is all its settings, `draw(box, config, on)` draws it once for the canvas (`on.edit`), a presentation
(`on.live`) and paper (`on.still`). A new one gives `about`, `trades`, `tags` and `terms` (the search reads them), a line in `GUIDES` saying what goes in `config` (all the assistant sees), at least
two looks, a still, and an entry in `starters`.

- What can be changed where it stands is marked, never wired: `on.words(node, setting, value)` for words,
  `on.picture(node, setting)` for a picture or a file, `data-fmsw-handle` for something to drag. The editor writes it.
- It plays, turns and loads only while seen (`whenSeen`) and undoes what it started (`on.tidy`). A video stops when its
  slide or pop-up goes and starts again if it plays by itself; with sound it starts only from a tap.
- Words are light on a dark slide by themselves (`onDark`), unless a colour was chosen.
- **Tabs, a list that opens and a card that turns hold anything.** They are a group: the row of heads (`doc.tabs`,
  `doc.accordion`) and one frame per part, sharing a `props.group`. Change them with `panes` and `setPanes`, never by hand.
- **The calculator** works out formulas over its own inputs (`evaluate`: arithmetic, comparisons, `pay`, `min`, `max`,
  `round`, `if`; nothing else is reachable). It may start from the estimate's total and is never written back to it: what
  the customer pays stays the estimate's.
- **Reviews and jobs nearby are the company's own** (`documents/modules/slide-data.ts`), by the customer portal's rules:
  from its rating threshold up, no words where feedback is kept private, first name and initial; only jobs marked to show,
  roughly placed. With none there is nothing on the slide. Never put a sample review on one.
- **A web page** asks its site first (`GET /v1/visuals/organizations/:orgId/embed?url=`, `visuals/embed.ts`): one that does
  not let itself be shown inside another page is a link. Never work around a refusal.

## Pictures and video

The editor sends files with `libraries/doc-present/presentation-media.js` (`FMPresentationMedia`): the file plays from this
computer at once while it uploads under an id made here, with its progress at the foot of the editor; a video over the
upload limit (`MOST`) is made smaller in the browser first where the browser can. A video's still is stored with it.

A customer's page reads media with its own link: `GET /v1/document-modules/public/presentations/:token/media/:id`
gives out what that presentation shows (`publicPresentationMedia`) and nothing else, never a receipt, and what could run in
a page only as a download. The answer the customer gets has those addresses in it and no speaker notes.

## Pop-ups

A pop-up is a page with `popup: { style, w_pt?, h_pt?, scrim?, close? }`: anything a slide can hold, made in the same editor.
It is never one of the slides (`FMPresentActions.slides(doc)`): not counted, not reached with Next, not a slide in a report.
Anything that walks `pages` to mean slides uses that function. It opens over the slide with `{ type: "open", page }`, grows
out of what was tapped, and closes the way it came. On a phone it uses the screen, not the small slide.

In the editor (`libraries/doc-present/presentation-taps.js`) a pop-up hangs under the slide that opens it. "When clicked" >
New pop-up makes it and goes there, at its own size (`FMDocModel.pagePaper(doc, page)`; a page is never assumed to be the
deck's size). Copying a slide copies its pop-ups and points the copy at them; deleting one takes its pop-ups unless another
slide opens them too.

## On a phone, and held upright

There is one presentation. On anything held upright (up to 1,100 px wide) the player shows a slide as **one column as wide as
the screen**, made from the slide itself and never saved: `FMDocModel.slidePhonePlan` puts what is on it in reading order and
finds cards that belong side by side, the renderer's `layoutSlides({ width, minHeight, zoom })` lays them out, and
`layoutSlides(null)` is the slide again. Turned sideways it is the slide. A tablet's column is a phone's drawn larger.

- A slide taller than the screen scrolls, down only; sideways turns it. Next is a bar under the thumb, so the slide's own
  Next, Back and page number are left out there (`[data-fmdp-off]`).
- Choices, prices and 3D (`NARROW_WIDGETS`) and pictures take the whole width; a backdrop that touches an edge stays one.
- Steps play by themselves, each as what it brings in comes into view. What waits for a tap still waits.
- **A slide whose steps speak to a 3D view is a story** (`storyOf`): the view stays at the top while the words pass under it,
  and the words that are reached tell it what to show (`data-fmdp-cue`), forward and back. If it all fits, it plays by itself.
- The editor shows it with the phone button in Present. `opts.layout` (`slide`, `column`) has one of the two on any screen.

Never save a second layout for phones, and never fix one slide: change the plan or the renderer, for every deck.

A slide or a pop-up takes only a theme's colors and fonts, never its paper, margins or page artwork (`FMDocModel.ownPages`).

## Presenting

Esc puts away one thing at a time (a sheet, drawing, the black screen, a pop-up) and only then leaves; every overlay of the
player carries `data-fm-escape`, so the window behind it stays. A number and Enter goes to that slide.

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

## The finished presentations

One `presentation_deck` per trade: roofing (`roofing_options`, `roofing_itemized`), `roofing_gutters`, `siding`,
`windows_doors`, `painting`, `kitchen`, `bath`. They share one flow: who we are, what we found, how it is built, choose
yours, extras, what it costs, what happens next, sign, then pop-ups after the last slide. The visual beside a priced choice
follows it (`links`). Few words, about the work. **Nothing about the company is made up:** its name, logo, phone and website
are bound (`org.*`), and years, license and reviews sit in a hidden group that asks for them. Prices before there is an
estimate are samples (`doc-present/templates/roofing-presentation.js`), never part of a deck.

A workflow names one deck, but packages or part by part is decided while the estimate is made: when the named library deck has
a slide for none of the estimate's selections and another of the same trade does, that one is shown (`deckForEstimate`,
`modules/presentation-service.ts`). A slide names a selection without the piece of work an estimate puts before it
(`roof_package`, not `piece_x:roof_package`). A whole package says what sets it apart (`highlights`, else the lines the others
do not have) and everything in it (`includes`), and a 3D view shows it as what it holds.

## Finding things

`libraries/visuals/find.js` is the one list and the one search, for the person's box and the assistant's tool alike (no page
in it; the server loads it with `sharedLibrary`). `things({ visuals, parts, decks, widgets })` makes the list: visualization
sets, choices and prices (`FMDocParts`, by preset), ready slides (every slide of the library's decks, one of each name),
buttons and widgets, each `{ id, kind, name, trades, tags, terms }`. Something new to add is a source there, never a second list.
A widget that should not be offered says `offer: false`. `starters` (`FMSlideWidgets.starters`) are widgets that come with something in
them; each stands in for the bare widget it `covers`.

`find` orders a search and `arrange` what is seen before typing. The company's own trades (`visuals/library.ts companyTrades`,
from what it said it does) come first, what suits everyone with them; what only another trade would use comes back in
`others`, for the closed "Other trades". A company that never said gets everything in one list. `slide`, the words on it and
the names of what its estimate lets the customer choose, puts a few that fit at the top (`fits`).

`libraries/visuals/picker.js` (`FMPicker`) is the one picker. The visual editor's Library tab mounts it for presentations,
documents and websites, the set builder for sets and materials; a host adds its own things with `chrome.picker` and gives
each a `paint(stage)`: **a tile is the thing itself**, drawn by the document renderer with the widget's sample
(`FMDocWidgetPreviews.tile`, for the picker only, never what is placed), or a still of the set. An icon stands in only where
there is nothing to draw (a web page, a PDF). Tiles are drawn when seen and kept by `stamp`, which changes when a set's
scene or any material in it does. `FMPicker.popover` and `choose` are the same picker in a card, or a sheet on a phone.

## Settings

`libraries/visuals/visual-settings.js` (`FMVisualSettings`) is the Design panel's part for one visualization. The small picture
in it is live: turning and opening it, then "Start here", writes `start` (with `start.camera`, `{ at, around, above, fill }`,
which wins over `start.view`); tapping a layer or part chooses what a tap on it does (`taps`, with
the host's `actionField`, which reads and writes through `info.read` and `info.write`). A visualization has no "When clicked" of its own.
**The link to the estimate** is made when a set is placed (`FMVisualLibrary.linksOf`, by the words of the choice and its
materials against the selection and its options) and corrected by hand. An option with no look is marked: picking it on the
slide would leave the picture as it was.

## Making your own

`libraries/visuals/set-builder.js`: `FMSetBuilder.open({ orgId, id?, from?, theme }) -> { id, name } | null`, full screen, out of
what opened it and back into it. Without an `id` it asks what to start from: any set, a house, this customer's home, a room, a
photo, a 3D file. FirstMate's own sets are never changed; the first change makes a copy. Everything saves itself through the
routes below with the entry's `revision`; when somebody else changed it first, the frame says so and offers theirs or mine.

- **Layers** are dragged into order; each is put where the person taps the model (`placeOf` turns the engine's tap into `on`).
- **Choices** hold materials; `material-maker.js` (`FMMaterialMaker`) makes one from a photo of a sample: crop, evened light and
  a seamless edge (`photo-tools.js`), how wide the sample really is, colors. The width is asked because nothing in a photo says it.
- **A photo is looked at first** (`visuals/photo-areas.ts`, purpose `visual_photo_areas`): a vision model marks roof slopes, walls,
  windows and doors, or cabinets, counters and tile, with their real size, and `areasOf` makes them areas: openings cut out of
  the wall they are in, nothing twice, no line that crosses itself, of a window its frame. It is asked in pixels of the picture
  as sent; shares of it came back shifted. Nothing is saved by looking. What the company does starts dressed, each sort a choice
  (`startOwnSet`); the rest stays as photographed. "Outline it myself" stops it, and every corner can still be moved.
  What stands in front of a surface stays the photo's: the engine takes the colors the surface has not out of its mask
  (`surfaceOf`, `visual-photo.js`), unless the area is `whole` (a door is, and "Keep what stands in front" off makes one so).
- **Photo** areas are also outlined by tapping corners; four corners of something square give the plane, and its real width the scale. A new
  area starts with what its name says it wears (`FMFind.wears`: a counter a countertop, a roof shingles).
- **Views** are where the camera is when "Keep this view" is pressed.

| Route (`visuals/api.ts`) | |
| --- | --- |
| `GET /organizations/:orgId/library?q=&kinds=&about=&estimate=` | The library in the company's order. Rows carry `stamp`, and for a material its colors and picture |
| `GET .../sets/:id`, `.../entries/:kind/:id` | One set ready to draw; one entry as it is stored, with its `revision` |
| `POST .../start` | A whole set from the first moment: `{ from: set, scene, photo or file }` (`startOwnSet`) |
| `POST .../photo-areas` | `{ media_id }` -> `{ areas, parts, kinds }`: what was found on a photo. Up to 55 seconds (`OPENAI_PHOTO_AREAS_MODEL`) |
| `POST .../entries/:kind`, `PUT .../entries/:kind/:id`, `DELETE .../entries/:id` | `saveOwnVisual`, `deleteOwnVisual`; a stale `expected_revision` is 409, and so is deleting what a set still uses. A deleted one leaves the library (`removed`), and slides that show it go on drawing it |

Reading needs `view_projects`; changing needs `manage_company_settings`. The company's own are listed with its presentations in
Template Studio, as "Visualization".

## The assistant

It does what a person does here, on the open presentation's draft (`documents/modules/presentation-flow.ts`; the changes
themselves are `presentation-interact.ts`): `presentation_find` (the one search; asked in a sentence it falls back to the
closest), `presentation_interact` (add a visualization, widget, choices or button; a pop-up with its title and text laid
out; taps, checked with `FMPresentActions.problem` and against the set's own layers, choices and views) and
`presentation_make` (the company's own set, material or scene, saved with `saveOwnVisual`). A new widget needs no change
there: its `guide` and `defaults` are what the assistant reads. Slides and pop-ups are kept apart in all of them; a copied
slide gets its own pop-ups, and taps to something removed go with it. The how-to is `presentation_that_opens_up`.

A ready slide (from a deck in the library) is found apart from things (`ready_slides`) and added with its pop-ups. What a
slide has beside its content is set the same way: `hidden`, `locked`, `section`, `only_when`; a step can move a
visualization (effect `visual` with a `command` from `FMVisuals.COMMANDS`). What was recorded is read with
`presentation_activity`, from the same totals as the page.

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
`presentation-activity` (`summary`, `presentation`, `visits`). One switch in Settings › Documents ›
Presentations, also behind the gear in Templates (`presentation-activity.settings.save`), stops it, on pages that are
already open too; the reports then say it is off.

**Made-up sittings**, for looking at it on dev: `npx tsx scripts/presentation-activity-sample.ts --org <id>` in `public/v1`,
and `--remove` takes them out again. They carry a mark and never touch a real one.

## Checking a change

`tests/presentation-library.test.ts` checks the library itself: every entry resolves, every set draws, every deck's taps and
steps lead somewhere, no filler words, every maker's picture has a credit. `LIBRARY_ENTRIES=<folder>` lays entries that are
not saved yet (`<kind>/<id>.json`, pictures in `_assets`) over the snapshot, so they can be checked first.
`tests/visuals.test.ts`, `tests/visual-geometry.test.ts`, `tests/visuals-browser.test.mjs` (with `CHROME_PATH`),
`tests/visuals-print-browser.test.ts`, `tests/visual-library.test.ts` (order, own entries), `tests/visual-builder-browser.test.ts`
(find, add, link, build from a photo, reopen), `tests/doc-present-popups-browser.test.mjs`, `tests/slide-widgets-browser.test.mjs`,
`tests/presentation-edit-flow.test.ts` (the assistant) and `tests/publication-presentations.test.ts` in `public/v1`. Every click
widget in every look: `/libraries/doc-present/dev-slide-widgets.html` (`?sheet=1`, with `&mode=static` as printed and
`&only=doc.video,doc.quiz`). To look at one set by itself: `/libraries/visuals/dev-visual.html?set=roof_layers` (`&still` leaves
out the motion, `&scene=house_hip` lays it on another scene, `&house=<url>` on a report's house, `&dark` puts it on a dark slide).
For what is recorded also `tests/presentation-activity.test.ts` and `tests/presentation-activity-browser.test.ts` there, and
`tests/present-activity-recorder.test.mjs` at the root.
