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
| `start` | `{ show: finished, layers, before or cutaway, view, choices }` |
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

## The finished presentations

One `presentation_deck` per trade: roofing (`roofing_options`, `roofing_itemized`), `roofing_gutters`, `siding`,
`windows_doors`, `painting`, `kitchen`, `bath`. They share one flow: who we are, what we found, how it is built, choose
yours, extras, what it costs, what happens next, sign, then pop-ups after the last slide. The visual beside a priced choice
follows it (`links`). Few words, about the work. **Nothing about the company is made up:** its name, logo, phone and website
are bound (`org.*`), and years, license and reviews sit in a hidden group that asks for them. Prices before there is an
estimate are samples (`doc-present/templates/roofing-presentation.js`), never part of a deck.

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

`tests/presentation-library.test.ts` checks the library itself: every entry resolves, every set draws, every deck's taps and
steps lead somewhere, no filler words, every maker's picture has a credit. `LIBRARY_ENTRIES=<folder>` lays entries that are
not saved yet (`<kind>/<id>.json`, pictures in `_assets`) over the snapshot, so they can be checked first.
`tests/visuals.test.ts`, `tests/visual-geometry.test.ts`, `tests/visuals-browser.test.mjs` (with `CHROME_PATH`),
`tests/visuals-print-browser.test.ts`, `tests/doc-present-popups-browser.test.mjs` and `tests/presentation-edit-flow.test.ts` (the
assistant) in `public/v1`. To look at one set by itself:
`/libraries/visuals/dev-visual.html?set=roof_layers` (`&still` leaves out the motion, `&scene=house_hip` lays it on another
scene, `&house=<url>` on a report's house, `&dark` puts it on a dark slide).
Every click widget in every look: `/libraries/doc-present/dev-slide-widgets.html` (`?sheet=1`, with `&mode=static` as printed and
`&only=doc.video,doc.quiz`); its test is `tests/slide-widgets-browser.test.mjs`.
