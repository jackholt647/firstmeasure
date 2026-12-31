# Auto draft

An order placed with `"auto_draft": true` is drafted by software and sent to QA through the normal editor. Every other
order is untouched. The flag is accepted by `POST /v1/firstmeasure/projects/queue` and by the public order API, and must
be exactly `true`.

## What happens to a flagged order

1. The order is created as usual, then reserved for the drafting account ("Drafting Desk"), so nobody claims it.
2. When its imagery is ready the drafting account claims it.
3. The pipeline reads the stored height map and photos, finds the roof planes and edges in code, and makes **one** call to
   Claude (Sonnet 5.6) with the pictures and those measurements. The answer is a list of corners, faces and pitches;
   the exact geometry is solved in code.
4. The draft is compared with the height map. If it misses part of the house it is drawn once more. If that is no better,
   the order goes to the drafting queue, without the draft, and a person starts clean.
   Development (`send_misfits_on` in the pipeline's config) sends that draft to QA instead, so its mistakes can be seen.
   `POST /admin/auto-drafts/:id/send-again` lines up a handed-over order once more with its saved drawing, if nobody has it.
5. The geometry is saved as the project's `app_metadata`, and a headless browser opens the real editor, makes the PDF and
   submits. QA gets the files and status a person's submission produces.

Corrections from QA go to people: the drafting account always counts as offline.

Straight to people, at no cost: more than one structure, non-residential, full house, instant. Imagery that has not
arrived after 20 minutes also goes to people. Technical failures are tried three times, a minute or more apart, reusing
the drawing already paid for. A person also gets the order when Claude has refused for 7 minutes in a row
(`FIRSTMEASURE_AUTO_DRAFT_PATIENCE_MIN`), when its own work passes 13 minutes, or 45 minutes after its drawing began.

## Where it lives

| Part | Where | Ships with |
| --- | --- | --- |
| Drafting: imagery, geometry, prompt, model settings, editor submission | `public/measure/internal/.auto_draft/` | measure-internal |
| Cost page (admins) | `public/measure/internal/auto_draft_costs.php` | measure-internal |
| Order flag, queue, drafting account, cost records | `public/v1/firstmeasure/auto_draft.ts` and a few lines in `api.ts`, `storage.ts`, `schemas.ts`, `route-access.ts`, `public-firstmeasure/api.ts` | platform |

Its files end in `.php` and start with a line that answers 404, so no web server shows them; the server takes that line off into a
private temporary folder (`unpackPipeline`). Edit them as the JavaScript they are and keep the first line. The folder is
loaded from `FIRSTMEASURE_EDITOR_RUNTIME_ROOT` and read again for every order, and the work runs in processes of its own, so
changing the prompt, model, effort or thresholds (`config.json.php`) needs only a measure-internal release, no restart.
It brings no packages: the platform part passes in the ones the server already has.

## Turning it on

A FirstMate platform administrator saves the Anthropic key at `/v1/integrations/provider-keys`, under "Anthropic (auto
draft)" ([provider apps](provider-apps.md)). The worker uses it from the next order, without a restart.

Without a saved key the **worker** looks in its own settings: `FIRSTMEASURE_AUTO_DRAFT_API_KEY` or `ANTHROPIC_API_KEY` in its environment, or
`anthropic.api_key` in its provider keys file. A worker without a key, or without the folder, passes flagged orders to the
drafting queue within seconds, so the code can ship before the key is there.

Optional: `FIRSTMEASURE_AUTO_DRAFT=off`, `FIRSTMEASURE_AUTO_DRAFT_COMPUTE` (see below), `FIRSTMEASURE_AUTO_DRAFT_PATIENCE_MIN`,
`FIRSTMEASURE_AUTO_DRAFT_EDITOR_URL`, `FIRSTMEASURE_AUTO_DRAFT_EMAIL`, `FIRSTMEASURE_AUTO_DRAFT_NAME`.

The worker opens the editor on `PUBLIC_BASE_URL`, or where that is unset on `app.1m8.ai` (production data) or `dev.1m8.ai`.
A local stack sets `FIRSTMEASURE_AUTO_DRAFT_EDITOR_URL`.

## Waiting, and never getting lost

There is no limit on how many orders or test attempts are under way (`firstmeasure/drafting.ts` is what both share).

- *Places.* Only computing takes turns: `max(2, min(processors - 2, memory / 3 GB))` at once, for orders and for tests each, so a larger server does
  more by itself. Browsers that send orders to QA have as many places of their own, and Google 3D views are rendered two at a time; the others
  wait in line. Whoever waits for Claude holds only an open connection, so there the limits are Anthropic's own.
- *Refusals* (`waits.mjs.php`). Each passing cause has its own wait: rate, ramp, overload, Claude's own faults, network, credits, spend limit, key. A wait
  doubles with a random spread, or is what `retry-after` says. Attempts wait up to a day, for money or a key up to a week; orders 7 minutes. Models that share limits
  share a gate, money and key close one for everything: while it is closed one asks now and then, and once that works the others follow one after another.
  Whatever would fail every time (another 400, 403, 404, 413) fails at once. An answer that breaks off is paid for as far as it got, so after 8 of those it ends.
- *Stored.* The cause, since when, and the next try are on the record (`wait`), the gates in `model_test_state/claude`. Both survive a restart. Paid answers are saved before
  anything else happens and given back when the work goes on from the top.
- *Found again.* Each worker gives one sign of life; work of a worker silent for 90 seconds is taken over. Every five minutes a sweep puts unfinished work back in line that nobody has there.
- *Always an end.* Computing that takes a server or its own process down three times ends the attempt, or gives the order to a person. Waiting for Claude never counts.
- *Missing buildings.* A passing failure holds the whole attempt instead of leaving a building out. `POST /admin/model-tests/runs/:id/finish` ("Finish the missing buildings") draws
  only those an attempt lacks; the rest stays as it is.

## Costs

Every model response's token usage and price is saved with the order as it arrives (internal documents, collection
`auto_drafts`), so failed attempts are counted too. `/measure/internal/auto_draft_costs.php` lists them per order. Prices
come from `config.json`. Where the AI usage ledger exists, each call is recorded there as well (purpose `auto_draft`).

Tests: `public/v1/tests/firstmeasure-auto-draft.test.ts`.

## Model tests

`measure/internal/model_tests/` (admins) runs blind attempts at any drafted property and compares them. `firstmeasure/model_tests.ts`
keeps the attempts (`model_test_runs`, drawings apart in `model_test_drawings`) and the notes, tags and verdicts (`model_test_notes`);
an attempt never writes to its project.

**Any number run at once.** An attempt computes for a few seconds and then waits minutes for Claude, so the two are apart:

- Computing happens in a short-lived process per attempt (`segment.mjs.php`), a few at a time (`workbench` in `drafting.ts`,
  `FIRSTMEASURE_MODEL_TEST_COMPUTE`, by default as many as the machine allows, and one more for questions and fix window pictures). A process, not a thread: a server
  never gets all of a thread's memory back.
- When it needs an answer it writes the request to a file in the attempt's private temporary folder and ends. The worker sends that file
  (`askClaude` in `ask.mjs.php`) and holds only the connection. The answer goes into `model_test_answers`, and the attempt starts again from the
  top: paid answers come back by a hash of the request, pictures from the folder, until it reaches its next question.
- So everything before a question has to come out exactly the same each time: no clock, no chance, nothing fetched twice. The process also runs
  with `--no-concurrent-recompilation`, because V8 otherwise gives different last decimals now and then. The attempt's `answers` say which
  question each answer was for. An answer is also found by its words alone, when only a picture came out a hair differently. An attempt that
  leaves six answers of the same edition unused ends instead of paying again and again.
- Refusals are waited out as described under "Waiting, and never getting lost". The limit of 2 hours counts computing and answers, not waiting. Orders go
  the same way (`stepOrder`, `sendOrder` in `index.mjs.php`); `runAutoDraft` and `connect` are only for servers from before that.
- `doing` on an attempt or order is what it does now: `claude`, `busy`, `computing`, `line` or `sending`; `wait` says why it is `busy`. `draw_ms` is what the drawing took without the waiting.
- One click can line up 1000 (`MOST_PER_CLICK`), only to catch typing slips; the page asks first above 20 attempts or $10.

A release restarts the worker. It puts its attempts back in line first, which does not count against them, and they carry on from their paid
answers. Only an answer still being written is lost. Three unexpected stops while computing end an attempt. The worker gives one sign of life for all
its attempts (`model_test_workers`). `POST /admin/model-tests/runs/:id/retry` runs a failed or stopped one again under its own number, and
`/stop` ends one that is waiting or under way.

To add an approach, put `approach_<id>.mjs.php` in `.auto_draft/` (settings over the live ones, or a `run` function of its own; the
rules are at the top of `model_test.mjs.php`). To add a model, add it to `models.json.php`. Both appear on the page by themselves.
An approach may list its `steps` instead (`approach_steps.mjs.php`, rules at the top of `steps.mjs.php`): the page then shows each with
a switch and, where a model does it, its own model and thinking level. What was picked travels as `choice.extra.steps`; what each step
did, cost and used comes back as the attempt's `steps`. Its "Square it up" step (`turn.mjs.php`) turns heights, mask, photos and pins
together before the drawing and turns the finished corners back onto the height map.
A step with `repeat` can be added several times (`check1`, `check2`, ...), and a step can have `options`, such as which pictures a
check sees or how its answer is solved (`WAYS` in `solve.mjs.php`; the usual way is what live orders use).
Every round of an attempt is kept in its drawing's record as `rounds` (`rounds.mjs.php`): the model's answer, the solved roof, whether
it was used and why not, and how crooked each was. The page's "Step through" shows them. `straight.mjs.php` decides what counts as
crooked, for the pipeline and for older attempts on the page. The list is written whole each time, so a restart cannot double a round.

**The turn is kept.** A house that was squared up before it was drawn stays turned for good: its `turn` (degrees, the bearing at the top of
the pictures) is on the attempt, and its drawing's metadata has it as the editor's own `viewRotation` (`viewRotationOf` in `turn.mjs.php`).
The corners themselves are stored on the height map, north up, so photos, heights and 3D keep matching; only the view turns. The editor, "Step
through", the fix window and the cards all show it that way, and a fix or a question starts from the same turn, or from the one a person left
the drawing at. Orders do not square up.

**System prompts.** `prompts.mjs.php` says which system prompt each approach sends (`prompt`: one shared by all that answer in one go, one for piece by piece)
and what else it says (`messages`, made by the functions that make the real ones, with a made-up roof). The page shows both. People can save their own
versions of a system prompt there (`model_test_prompts`) and run attempts with them. What to know:

- The text is copied onto the attempt (`prompt`: base, id, name, text, hash) when it is lined up, never looked up later, because every start has to ask
  exactly the same. A standard attempt keeps the text it started with in the same place (`promptFor`), with no `id`. A retry uses it again.
- `deps.system` carries it to the calls. Orders never set that, so they always get the standard one. The form of the answer (the schema) is sent apart.
- An edited shared prompt goes with every question of the attempt that has a system prompt: drawing, corrections, checks. "Square it up" by a model has none.
  Fixes and questions, and any checks added to piece by piece, get the standard shared one.
- Results never mixes attempts whose `prompt.hash` differs. Attempts from before this (24 December) have none and stay a group of their own.
- There is no way yet to make an edited version the standard: change `prompt.mjs.php` and ship it.

**Thinking.** Test attempts ask for `thinking.display: "summarized"`, which changes neither the answer nor its price. The summary is kept with
its round. Orders do not ask for it.

**Draw it piece by piece** (`approach_pieces`, `pieces.mjs.php`, `look.mjs.php`) is a tool loop next to the one-answer approaches. The model has
`look` (any middle, zoom and angle), `draw` (add, change, remove, in the coordinates of whichever view it names) and `finish`. What to know
before changing it:

- Every view has a number, and code turns what is sent in one view into one shared frame, the squared-up picture, which is what is solved.
  Sections join because they use the same point IDs. A part drawn in a view turned square to it adds its direction to the ones the solver
  squares to (`axes` in `sheet`).
- The conversation only ever grows, answers go back unchanged, thinking included, and all results of one answer go in one message. Anything else is
  a 400 on these models. `tool_choice` stays `auto`; forcing a tool is refused.
- An attempt starts again after every answer, so what a call changed is worked out again each time, while what it showed (pictures, solving,
  words) is kept under the call's id with `deps.kept` and never made twice.
- A `draw` with anything wrong in it changes nothing and says why. The first `finish` shows the whole roof once more; the second ends it.
- `most_answers` (40) and `max_cost_usd` ($2) end an attempt with the drawing it has, and the card says so (`limit`). Both can be changed under
  "Extra settings".
- Its round has `actions`: every move in order, with its view in the terms of the untouched pictures, what it changed, the thinking summary, time and
  cost. "Step through" expands the drawing into them, also while it is still drawing (`moves` on the attempt counts them).

An approach with `kind: "fix"` follows up on finished drawings: the attempt's `follow` holds the drawings (`parents`), the screenshots
(`model_test_shots`) with their words, and a message. The result is an attempt of its own; the originals never change. The pictures and
ground for the page's fix window are made once per property by the worker (`model_test_views`).
An approach with `kind: "ask"` answers a question about a drawing. A question is a run with `kind: "ask"` and no number; those with the
same `follow.talk` are one conversation. `follow.turns` freezes which answers a question or fix already knew, and `saidBefore` walks back
through the fixes a drawing came from, so a conversation carries on from one attempt to the next. The model gets the pictures, the drawing
and what was said, not its private reasoning from when it drew.
`GET /admin/model-tests/runs/:id` returns one attempt with its drawing. `editor.php?folder=<project>&attempt=<id>` opens it unsaved.

## Several pinned buildings

Test attempts only (`buildings.mjs.php`, used by `model_test.mjs.php`). The customer's pins say which buildings to draw: every pinned one, and nothing else.
An order with more than one pin still goes to a person, and what an order asks has not changed by a byte. A test attempt on a property with one pin asks one
sentence more: where the pin is, and that the building there is the one to draw.

**Which buildings.** Pins on the same connected part of the building map are one building, which goes by the number of its first pin. A pin is on a building within 4 m,
and may claim one without a pin of its own within 12 m. A pin with nothing measured under it is a building too, marked as not found: the model sees a square
of 15 m around it and is told to look for it in every picture and to leave it out when none shows it. Not-found pins within 15 m of each other are taken as one building.

**What the model gets.** Numbered rings on the height map and the aligned photo, and for each building where the pin and the measured outline are. The draw step has a
choice, "Several buildings":

- *Far ones by themselves* (usual): buildings that fit in 45 m together, or in 1.3 times what the largest needs, share a picture and a call. Others get their own, with their
  own height map mask, their own turn to square and an Apple photo of their own where the stored one does not reach (free; dev has no Apple key).
- *All in one drawing*, or *Each by itself*.

The drawings are joined into one roof in one project (`joinRoofs`); names inside the answer get the building's number in front. The project opens turned to the largest.

Tried on 4 properties with 2 to 5 pins, one attempt of each way, Opus 5.6 at low, nothing checked or redrawn. Both ways drew all 14 buildings, and nothing without a pin.

| Property | Pins, drawings | Far ones apart | All in one |
| --- | --- | --- | --- |
| Owasso, 1 still every 3 s | 5, 4 | $0.685 | $0.477 |
| `df7e204f` | 4 | $0.172 | $0.104 |
| `ab2b776a` | 3 | $0.135 | $0.110 |
| `e8104ecf` | 2 | $0.072 | $0.090 |

Apart is the usual way because each building is squared up by itself: in one drawing a building that stands at an angle to the house was drawn straight.

**Pictures of its own.** The property's height map has to hold every pin, so it can be coarse (Owasso: 0.5 m per pixel), and its photos and quad view are centred on the property.
The part `near` of the starting data (`closer.mjs.php`) therefore gives each group of close buildings, grouped as above, its own middle:

- *Heights*, only when the property's own are coarser than 0.15 m: first the close-ups stored with the order (`structure-N-*.tif`, status "ready", and only when they show the whole building),
  else `closeUp` (about $0.08, once per property). They are laid on the property's ground by the coordinates in the files. The building is drawn on that finer grid and the roof is put back
  on the property's (`comeCloser`). Without any, the coarse map stays in use and the page says so.
- *Google's photo* around that building, when the property's does not reach it or is coarser than 0.08 m per pixel (about $0.002 by itself).
- *A quad view* aimed at that building. `quadPlaces` checks photography separately at each location and requests the 3D capture only for buildings missing views.

An exterior stands on the property's own grid, so it gets the photos and the quad view, but its ground is still graded on the property's height map. "All in one drawing", Fix and Ask use the
pictures of the whole property. Listing photos go along with every question of every building. A pin outside the property's height map is still not drawn, and is reported.

Owasso, scored against the person's roof (one attempt each, Opus 5.6 at low, nothing checked; overlap = shared footprint over joint footprint; #7 also had fewer stills, 1 every 5 s for 1 every 3 s):

| | Person | #4, property's 0.5 m heights | #7, own pictures at 0.1 m |
| --- | --- | --- | --- |
| House, sf and overlap | 9,431 | 9,344, 0.92 | 9,138, 0.94 |
| Barn with the small shed beside it | 2,849 | 2,511, 0.88 | 2,833, 0.91 |
| Shelter | 750 | 721, 0.91 | 750, 0.94 |
| Small shed | 422 | 427, 0.98 | 455, 0.90 |
| Answers, and the pictures once | | $0.685 | $0.601 and $0.239 |

Google has nothing newer than 2013-07-08 there: trees stood over the barn then that newer photos no longer show. Building 5 is not on the finer map either, and the person did not draw it. The look cost $0.028.
An exterior with these pictures has only been tested without a model. The listing search had found no photo of this farm, so listing photos have not been tried here either.

**Which structures.** With several buildings Sonnet at low effort looks once (`lookAtStructures`) at the marked picture from above, each building closer, two sides of its quad view, three stills of each
video, and the listing photos. It says what each building is, whether two pins are one building, which building each video and listing photo shows (the customer's numbers can be wrong: Owasso has two
the wrong way round), and which roofed buildings have no pin. The pins alone decide what is drawn: two pins it calls one building share a drawing when they stand within 6 m, further apart that is only
reported, and buildings without a pin are only reported. A video goes only with the building it shows; an unclear one goes with all. Kept with the starting data until the software changes.

**On the attempt.** `buildings: { pins, list: [{ n, pins, found, drawn, facets, area_sf, covered, what, pictures }], other_sf, outside, footage, same, listing, others }`. `pictures` says what that building really got: metres per pixel of heights and photo, where the heights came from and their date, and whether it had a quad view of its own. Drawn means a quarter of its measured outline is covered. The
card shows it, and "Roof covered" counts only buildings the map has.

**Exteriors.** `wallParts` finds the buildings on the input roof and their pins. With several, a wall's name starts with the building's number (`2B3`), the ground is graded for each building as if it
stood alone (`gradeBuildings`), and "Look at the house" asks one question per building with its own pictures and footage. The answers are joined (`joinAnswers`): the largest building
sets the main material, the others say theirs wall by wall. A building on the input roof without a pin gets bare walls. The finish pass is still one question for all, so the roof color and trim are one for the property.
Owasso with five buildings, 97 walls and 1 still every 3 s cost $1.10 (one attempt, Opus 5.6 at medium, built on the $0.685 roof): about half of it is the large house, the four others are $0.06 to $0.23 each.
Corner boards are slow on such a house, because the editor builds all walls again for each try, and dev is about ten times slower than a desktop PC. With more than 24 corners `cornerBoards` (`finishes.mjs.php`) therefore tries three by themselves, goes without when none works, and else halves the rest, 30 tries at most.

**Not done.** Fixes and questions about a drawing still see the whole property in one picture. The quad view and the Google photo are not fetched per building; a drawing they do not reach goes without.

## Starting data

**House Photo Companion (dev model tests only).** The launcher has two independent choices. Fetch authorizes one Terra search on a missing part, or a new search with Fetch again. Use passes the retained matches to the drafting model. Use alone never calls a search provider. Both start off. The paid choice resets when submitted. A control run with both off receives no file and no photo charge. Run the same choices with Use on to compare. The data viewer shows the saved images and the search and comparison estimates.

It searches with Terra, using the OpenAI key saved on the provider keys page or else the server's own. A worker with neither leaves the search in `model_test_photo_asks` for a web server that has the key (`searchPhotos`, `answerPhotoAsks`), and searches with Claude Sonnet when none takes it within half a minute; the part's note says which, and which listing sites refused the server. The worker runs the Photo Match engine from `photo_tests.ts` with up to 20 candidates, saving at most six visual matches as a `companion` part. The order and personal Photo Match histories are untouched. A zero-match search is kept too. One fetch token per click, a property lock and small `model_test_photo_receipts` checkpoints prevent sibling attempts or a worker restart from repeating a paid search. If interrupted, use Fetch again for a new search. For repeatable input, follow-ups inherit the parent's photo selection. The part ID deduplicates the property's spend across attempts and copies. An attempt using the part includes its original cost plus the drafting model's actual image-token usage.

What an attempt starts from is fetched once per property and kept (`model_test_data.ts`; how it is made and read is in `starting.mjs.php`). Orders do not use this.

- A property has **copies**, a copy has **parts**: `ground` (height map, mask, stored photos, pins, all on one grid), `apple`, `quad`, `planes` (the flat surfaces).
  A part that was missing is added later without fetching the others. Fetching again makes a new copy; old ones stay for the attempts that used them.
- `model_test_data` has one small record per property; the bytes are in `model_test_data_parts`, one document per part (never list that collection). The worker keeps
  files of the last few copies on its disk, and attempts read those. Next to them (`made-<edition>`) lie the turned photos and the pictures without a drawing
  on them, which are the slowest part of getting ready, so a batch makes each once. That folder goes when the worker restarts.
- An attempt's `data` says which copy and parts it used, whether each was reused, and what it took and cost **when it was fetched**. Its own time and `cost_usd`
  include that, so reusing gives the same total as fetching. Sums over several attempts (`spentOn` on the page) count each part's money once.
- `cost_usd` of a part is 0 for our own work on what the project has, and null when nobody knows (Apple). What the order once paid for its imagery is not recorded.
- Going on after an answer or a restart, trying again, and fixes and questions use the copy recorded before, never the newest.
- Nothing that failed is kept: `missing` on the property only says why, and the next attempt that wants the part tries again. A stored photo that could not be
  read makes a copy only its own attempts use. Raise `FORMAT` in `starting.mjs.php` when parts would come out otherwise; the planes notice changes to their code by themselves.
- Routes (admins): `GET` and `POST .../houses/:id/data` (`{ again: true }` fetches anew), `POST .../houses/:id/data/delete`, and `?copy=` on `.../views`. `POST .../runs` takes `again: true`.
- It holds Google imagery. See the open question under "The quad view": deleting it is one button in the page's window, for all copies of a property.
- An attempt's time leaves out turning the photos and drawing the pictures before the first question, as it always has.

## Poor or missing height maps

No order or attempt is refused for its height map. `loadSite` sets `site.heights` to `coarse` (pixels over 0.3 m: a rough guide, outer edges are not
pulled to it, a photo sharp enough and wide enough to show the whole house replaces a coarse aligned one) or `none` (missing or mostly empty: photos
only, pitches as the model judges them, heights made to fit together). `heightNote` tells the model. `Fits heights` does not count then. Only a property
with no height map and no photo is given up. The page keeps the fix window's pictures; `GET .../houses/:id/views?again=1` makes them anew.

## The quad view

A test attempt can show the model the four pictures of the [quad view](quad-view.md). `quadFor` in `model_tests.ts` gets them from the renderer behind
`GET /projects/:id/quad`, only when an attempt asks (`quad` in the functions it lends), and the pipeline cuts them to the house (`angles.mjs.php`).

- Step by step has "Quad view" on the drawing and on each check. The page starts with all four on the drawing and none on a check. The fix window lists
  them, all ticked, and sends the choice as `extra.angles`. Piece by piece does not use them. **Orders never get them** (`angles` in the config is empty, and
  the order worker lends no `quad`).
- The names say where the camera stands. North looks south. For both the property and individual buildings, `quad_capture.ts` opens the same Maps 3.64 photography as the viewer in an isolated Chromium page. It requires tiles to load, a tilted map, the requested heading and a nonblank picture. The map frame targets 64 m across at the actual zoom. Photography has perspective, so the scale and 45° projection assumed in `angles.mjs.php` are approximate. The result lists the real ones in `photos`, and `angleNote` tells the model which pictures are real photos and which are drawn from the mesh. Real ones are cut close to the house and enlarged up to three times (`SIDE_SIZE`, `ENLARGED`). Google's angled photos have no more detail above zoom 21, so capturing at 22 adds nothing. Place corners using the pictures from above.
- Each missing side falls back to the Google 3D render. If needed, `captureFor` creates a capture wide enough for every pin. Complete photography skips that work. If neither source provides a side, the attempt uses the remaining views.
- Fresh attempts replace legacy tile-only `quad` and `near` parts in a new copy. Resumes and follow-ups keep their original inputs. Fetch again to retry coverage after a fallback. The windows' pictures are stored per copy, or per property for older attempts (`model_test_views`).
- **Google's terms are an open question.** Read 27 December 2026: the Map Tiles API policies rule out image analysis and machine interpretation, and the
  Maps Platform terms rule out caching (3.2.3 b) and content made from Google's (3.2.3 c). It is on for development tests by the owner's choice. Settle it before orders or
  production use it.

## Full exteriors

Development only. The page's list switches between Roofing and Full exteriors (`kind` of a property in the `houses` document; a project with
`measurement_scope: "full_house"` is always an exterior). A full exterior is made in two stages, each with its own launcher and cards.

1. **The roof**, by the same approaches as any roof. One finished roof attempt is marked as the input roof (`input_roof` on the note `house-<project>`).
2. **The exterior**, built on that roof. An attempt has `stage: "exterior"` and `input: { roof, copy, label, from }`. `copy` names a frozen copy of the
   roof in `model_test_inputs`, so choosing or fixing another roof later never changes an exterior that is already there.

An approach says what it is for: `stage` ("roof" when left out, or "exterior"), `projects` (kinds of project, all when left out) and `needs`
(`["roof"]` when it must be given an input roof). An approach that draws roof and walls together later is stage "exterior" without `needs`.

**Data.** An exterior attempt is saved like a roof attempt: `metadata` is the input roof's own metadata plus `exteriorsWalls`, the snapshot the editor's
wall mode saves (`WallMode.serialize()`, see `exterior-extrusion-audit.md`). So the editor opens it as a real exterior, unsaved. Windows and doors are the
editor's own stickers: four points on the wall's plane in `wallEdits.$surfaces` with a `feature`. The walls themselves are not cut.

**Who does what.** Code runs the editor's own wall mode on the roof and the ground, so walls and gable walls are exact and the same as a person would get
from that roof. The model looks at the footage and the pictures and answers per numbered wall: material, and openings by distance from the wall's left
corner seen from outside, height above the ground, width and height in feet. Code clamps, squares and places them. The model never gives coordinates.

**The first approach, "Walls first"** (`approach_exterior.mjs.php`). `exterior_walls.mjs.php` runs the editor's own scripts (From Roof, brush, report)
without a browser and `exterior.mjs.php` does the rest: four sides A to D in the house's own direction, whole walls named by side and order (A1, B3), a
drawing of each side for the model, its answer settled (clamped, tops of a row lined up, nothing overlapping, what cannot be there left out and listed) and
placed. Everything shown on the card is counted by the editor's own report afterwards. Porches become recesses with short side walls.

**The ground** (`ground.mjs.php`), on by default; the option "Ground" of the step that builds the walls goes back to "One plane". People grade a house by
clicking one spot of open ground and making it flat: 22 of 27 did. 2 had base parts at different heights, 6 a part tilted 2% or more. So this does the same. Every half metre along the
roof's edge it goes outward past the smeared edge of the roof in the height map to the first open ground. What stands on the ground (car, deck, bush), narrow
dips (window well, stairs) and what trees or other roofs hide is left out. From the rest:
- *Flat*, the usual result: the height just under the middle one, set as the editor's own "DSM point" with the spot it came from.
- *A slope*, from 6% up, when nearly all ground lies within 0.28 m of it. It is made level across the house when it hardly tilts that way.
- *Parts* along the house: flat, sloping, flat is the most. Sloping parts meet the flat ones at the cut lines, without a step. Where the ground would fall more
  than 15% between two levels it is a real step instead. The levels differ by 0.9 m (about 3 ft) or more and enough wall must get nearer. `splitBase` splits
  the base like the base editor does, at a corner of the building when one is near, and the walls follow through the editor's own binding. Parts that cannot be
  built fall back to one flat grade and say so.
- *Detached buildings* (12 square metres or more, 0.6 m away) are flat at a height of their own.

This follows how the user grades in their own recordings. They click the driveway in front of the house. Code cannot tell a driveway: spots that look paved in the
photo gave a worse height than the rule above (1.33 to 1.35 against 1.25 ft from the person's wall bottoms with one flat grade, 27 houses).

The model hears about the ground only when the house is split. The "The ground" page of Step through shows the spots, heights, parts and what was left out. The
old way is `groundBeside`: one tilted plane through the low spots.

| Height of the wall bottoms against the person's version | Houses | One plane | Now |
| --- | --- | --- | --- |
| On the person's roof, off by | 26 | 1.12 ft | 1.05 ft |
| On the person's roof, share of wall within 1 ft | 26 | 61% | 61% |
| On roofs a model drew, off by | 13 | 1.36 ft | 1.23 ft |
| On roofs a model drew, share of wall within 1 ft | 13 | 47% | 52% |
| 4725 W Mercer Way (roof #8), off by | 1 | 1.8 ft | 0.9 ft |

The rules were fitted on all of these houses, so none is a clean test. What is plainly better is the shape, not the height: even the best shape for each house,
picked knowing the answer, only reaches 0.93 ft. What is left is mostly a steady foot or so of foundation, which the height map cannot show. Of the 27 houses 3
get a step (1051 Old Fox Trail, 755 Singleton, 1274 Creekside, the last on the person's roof only), 3 a slope, and none a sloping part between flat ones or a
detached building: those two are only tested on made-up ground. Known misses: the low rear of 1125 Virginia Ave, and houses low on two sides (Old Fox Trail),
since cuts go one way only; a second cut crosswise did not get nearer. A lower bar for splitting (`mends` under 6) splits Mercer Way wrongly.

**Walls without any height.** Where two roofs meet the wall builder now and then leaves a sliver of no height (2 of 13 houses on roofs a model drew). The editor
cannot draw it and then shows no walls at all, so `openWalls` leaves it out. Attempts made before 29 December 2026 on those two houses still do not open.

**Overhang, porches.** `overhangOf` measures how far an upper roof stands out past the wall a lower roof ends at. With another overhang
the walls miss the lower roof, and indoor walls count twice. The drawn roofs run lower roofs about 1 ft under the upper one, so this is nearly always 12
inches, whatever the house has; without such a place it is 18. Behind an open porch the house's own wall is used when it is there. Doors stand on the
ground where they are, which may slope.

**Soffits, edge by edge** (`soffits.mjs.php`). Eaves and rakes get names (E1, E2, the two halves of a gable are one), shown on the plan and the side drawings.
The model gives one soffit for the house and exceptions by name, with how sure it is and the picture that shows it; answers go to usual sizes. Two steps,
both off unless picked: "Set the soffits first" builds all walls again with a setback per edge (`edgeSoffits` in the exterior's own options, read by
`WallGeometry.buildSources`), "Look at the walls and resoffit" uses the editor's Resoffit on standing walls. An edge that fails, or a Resoffit that puts other
edges further off, is undone and named on the card. Only what the model calls clearly seen goes against a measured depth, because its "partly" was right for
6% of the edge length (8 houses, 14 attempts). Told the right depths, the first way reaches 91.5% of the edge length within 3 inches and the second 89.8%
(26 houses); with what the model really reads neither beats the automatic soffit (45% on 6 houses it was not tuned on). Reading them is what is missing.

**Changing walls** (`wall_edits.mjs.php`), a step that is off unless picked. The model asks for named changes on named walls in feet: `move` a stretch in or
out, `bump_out`, `angled_bay`, `remove`, `top`, `bottom`. Code treats a move as a volume added to the house or cut from it: the wall goes to its new place,
returns and corners come or go, the top follows the roof, the ground plan follows. After each change the walls must close, the area must be what the change
should give and the editor's report must work; otherwise it is undone and the reason shown. Only changes the model calls clearly seen are carried out. When something changed the model
looks once more at the new drawings. On 26 houses 88% of 1,040 made-up changes went through and the others were undone. Porches stay `recesses`.
With a real model (6 houses, one attempt each, $2.61, $0.30 of it per house for this step) the clearly seen changes brought the walls slightly nearer to a
person's, 62.0% to 63.2% of the wall within a foot, and the partly seen ones took them further off, 59.9%; that is why those are left out. The rule was chosen on
the same six houses, so it still has to prove itself on others.

**Shapes** (`shapes.mjs.php`). Every opening has a `shape`: a word with a few numbers (`arch 0.8`, `pointed 2.5`, `round_top`, `oval`, `trapezoid 2 4`) or an SVG
path in feet with y going up, plus `U mx my x y` for a round curve through a point. left, bottom, width and height are always the box around it. It is
kept in shares of its box, so it can be made smaller, and becomes the editor's own sticker outline with true curves (`feature.outline`, `curves`). Whether it
fits, and whether two overlap, goes by the outline and not by the box. What cannot be read is drawn as a rectangle and listed in red on the card (`squared`).
An opening is always on a named wall: the editor's report leaves out one without a wall behind it, so a plane of its own is not offered. Other flat things
on a wall can use the same module. On 17 finished attempts about 1,500 made-up shapes were placed: none was refused by the editor, all read back the
same after saving and opening, and areas agreed with the report. The few openings the report missed were missed as plain rectangles too.

**The finish pass** (`finishes.mjs.php`), the last step, on unless switched off. One short question with about a dozen smaller pictures: the drawings with every opening named
(W1, D1, G1), the views from the air and at most six photos or stills, chosen by code so that every side and every door is on one, by what the look at the house
said each picture shows. The answer sets the roof covering (`finishDefaults.roof`), the board along eaves and rakes (`roofTrim`, also saved as
`exteriorsRoofTrim`), trim and colors per kind of opening (`finishDefaults.stickers`, `feature.trim`) and single openings that differ, and corrects wall materials;
then the openings are placed once more on the corrected walls. Trim is made narrower, or left off on a side, where there is no room, and that is listed.
When the answer cannot be used, the exterior stays as it was and the card says so. The editor has four roof coverings; tile and flat roofs get the nearest and say so.
A model with `"fallback": false` in `models.json.php` (Haiku) is asked without the server-side fallback, which it does not have, and `price.long` holds its higher price for questions over 100,000 tokens.
Models compared on the same five houses, one attempt each, by eye against the photos (the look at the house was Haiku's in all of them): Sonnet 5.6 on low thinking, $0.042 a house, had the
roof, trims and doors right as far as the photos show; Opus 5.6 low, $0.066, no better. Haiku 5.5 had the roof covering right five times out of five but left out window trim that is
plainly there: low $0.002, high $0.005. On its highest thinking it cost $0.056, took many minutes and two of five answers were cut off. So Sonnet on low is the default.
A wall with the main wall's material in nearly the same shade counts as the main wall, since the editor picks its picture of brick by the shade.
The editor draws window frames only on rectangles, so an arched window without trim is bare glass in the textured view.

**Slight arches, trim and frames** follow how a person here draws them. `height` is to the highest point and `side_height` is where the straight sides end, so an arch goes down at
the sides and never makes an opening taller; the side height decides over the number in `shape`, and a "rectangle" that is higher in the middle becomes an arch. A window has two colors:
its own frame (`window_frame`, the editor's sticker color) and the boards around it, which carry a color of their own when it is another one. Sizes are without those boards, and a door
has none along the ground. The roof trim's color is that of the board, never of the gutter in front of it. It is left off above the walls named in `none_above`, and wherever it would
run into another part of the roof: small upper edges 3 to 6 inches above a lower roof, on 5 of 15 houses. `corner_boards` are the editor's own trim up the outer corners of siding,
all at once or else corner by corner; a corner after which the report counts more or less wall is taken back and listed. On 27 finished attempts of 15 houses wall and openings
kept their area and all read back the same after saving; one attempt could have no corner boards and one house misses 2 or 3 of 9.

**Opening an attempt.** `editor_attempt.js` keeps the walls of an attempt in memory only. The editor otherwise stores walls per project in the browser and
opens the newest, so attempts, and a person's own work, would show in place of each other. Projects with an id `fullhouse_` are private drafts with their
own list of allowed people and cannot be used here; do not work around that.

**Test properties.** `exterior_tests.ts` keeps copies of finished orders, two projects each. The test copy (`manifest.model_test.kind: "exterior"`) holds
only pictures, height map and footage; the person's drawing is in a second project (`"exterior_answer"`). They are linked only in the note
`house-<test copy>` (`facts.answer`), which attempts are never given. An attempt's reader refuses drawings, reports and measurements by name, and no
attempt can be started on an answer. Both projects always have status `model_test`, so they are in no queue and are never sent or billed.
The footage is listed in the test copy's manifest just as in a customer's order: `elevation_photos` and `exterior_reference_videos`.
A test copy may also hold the close-ups an order has of single buildings (`structure-<pin>-dsm/rgb/mask.tif`, 0.1 m) with their `structure-supplemental-status.json`.
Use only pins listed there as `ready`: an order can hold files that show a neighbour instead, and `finish` refuses those. `imagery_date`, `imagery_quality`,
`meters_per_pixel` and `pins_inside` are added by hand when a copy is made.

**New close-ups.** `closeUp({ latitude, longitude, radius_meters })` in `closeups.ts` gets the height map, photo, building map (one 0.1 m grid) and Google picture of one
place, up to 100 m around it. It saves nothing and never throws: `{ missing }` says why there is none, with `retry` when Google was only busy. Heights that turn out to be
of another place are refused. About $0.077 a call at list price ($0.097 when the picture has to come from Map Tiles).
`photo_only: true` gets Google's picture alone, for a building whose heights are there already: about $0.002 ($0.022 from Map Tiles).

Make: `POST /admin/model-tests/exteriors`, upload the files, then `.../:id/finish`. Remove both, with the attempts: `.../:id/delete`.

**Blind.** The person's own exterior and measurements of a test property are never given to a model. A roof copy is stripped of walls. The person's roof
may only be the input when the user picks it, and is labelled as that.

**Footage.** The order's photos (`elevation_photos`) and videos (`exterior_reference_videos`) are one more part of the starting data, `reel`
(`footage.mjs.php`). A model reads pictures, not video, so the page has `model_tests/stills.php` split each video once, 30 seconds at a time, on a web host
(the worker has no ffmpeg), and hands the stills to Node (`POST .../houses/:id/stills`, collection `model_test_stills`): two for each second, or fewer when a
property has more than 150 seconds of video, since 300 stills is the most. Raise `CUT` in `exterior.js` when they are cut in another way. All of them are kept,
1200 px or less, and the attempt's setting says how many a second go along: `split.mjs.php` holds the settings and the choice (the sharpest near the middle of
each stretch), and the page uses the same file to show count, price and stills before a run (`film.js`). The price is a token for each 28 by 28 pixels. The
step that looks has two options for it, `footage` (the rate; the page starts on one still a second) and `leave` (photos or videos left out). Attempts from
before have "8 pictures" or "16 pictures" and the part `footage`, the most different ones; both still work and are no longer offered. The model is told the
customer's word for the side, that nothing says which way the front faces, and that positions still come from the pictures from above.
The pictures show homes and sometimes people: they stay behind staff sign-in and never go into the repository.
