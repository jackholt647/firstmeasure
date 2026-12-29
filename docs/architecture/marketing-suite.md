# Marketing suite

Postcards, flyers, door hangers, business cards, a yard sign, a referral card and a rack card, in Template Studio's
Marketing tab. They are filled in with the company, a job or a person, and printed.

## One system, not a second one

A **design** is a document template with `document_type: "marketing"`: the same editor, variables, drafts, versions
and thumbnails. It adds three things to the definition:

- `settings.paper.size` is the finished (trim) size.
- `settings.print` is `{ bleed_pt, safe_pt, min_dpi, keep_clear }`. `keep_clear` lists areas that stay empty (a door
  hanger's hole, a postcard's address). The editor draws the trim, safe and keep-clear lines; nothing printed has them.
  A design started on other paper (`marketing_new_design`) is fitted to it by `refit.ts`: same layout, same bleed.
- `metadata.marketing` is `{ made_from: "company" | "project" | "user", product, size, variants? }` (below).

A photo a design asks for is a param of type `media` with a `photo_role` and a library photo (`asset:<sha256>`) as its
default. FirstMate's designs are config library entries (`document_template`, seeding `marketing_suite`), and so are the
photos (library assets, one copy for every company).

A **piece** is what is made from a design: an item in the Marketing folder with its own copy of the definition, bindings
still live, and a `piece` record: which design and version, whom it is about, its photos, and who confirmed them. Only
`documents/marketing/pieces.ts` writes `piece`; the ordinary folder item routes cannot. Uploads in the folder are
unchanged. The type is `apart`: it is never offered as a job's document.

Code: `public/v1/documents/marketing/`, `public/libraries/apps/documents/marketing.js`.

## What a design declares

Everything a design asks when a piece is made, and every look it comes in, is data in the design
(`declaration.ts`). The setup window, the editor's Setup button, printing and the assistant all read that one
declaration; none of them knows a particular design, so a new kind of piece (its own size, its own options) needs no
code.

- **Whom it is about**: `metadata.marketing.made_from`.
- **Photos**: every `media` param.
- **Options**: a param with `ask: true`. With `choices: [{ value, label }]` it is asked as a picture of each choice;
  without, as words (`max` characters, `lines`, `help`). Text uses it as `{{params.<key>}}`, and a part shown for one
  choice has a condition such as `params.offer == 'inspection'`. A piece keeps its answers in `piece.values`; what it
  does not answer is the param's `default`.
- **Looks** (the window's "Style"): `metadata.marketing.variants: [{ id, name, about, changes }]`. The first is the
  design as it is drawn and changes nothing. Every other look is only what differs from it, as changes: set or clear
  (`null`) fields of a part or a page, remove a part, add a part (a `component_ref` reuses one of the design's
  `components`), or change an option's default. A design with one look keeps no list and shows no Style.
  `lookChanges(base, look)` writes those changes from two drawings of the design: a part moved above or below others
  is taken out and put back in its place, so a look can be a different layout (photo band, split, headline first),
  not only other colors. A look is named for what it is ("Split", "Photo first"; a color sibling "Split, dark"), and
  every look of a design draws the same options, so changing look never loses what was typed or chosen. FirstMate's
  own designs each have at least one look that is another layout; a mirror of a layout is not one.

A piece is a copy of its design in the look chosen (`applyVariant`): the copy keeps its look's id
(`metadata.marketing.variant`), not the list. It is pinned to the version it was made from, so its Setup offers that
version's looks and options whatever is published since. A new look is drawn again from that version; when the piece
was edited in the editor since, the server refuses (`marketing_piece_edited`) until the person says the edits may be
replaced (`replace_edits`). Answers to options are values, not edits, and never replace anything.

Nothing is made that nobody chose: no look or theme is copied per company or per piece, and editing looks or options
changes only the design's draft (versioned like any template change). FirstMeasure's own looks are made the same way,
as changes generated from the design.

Marketing has no themes. Every design is drawn with FirstMate's own copy of the type's theme (`thm_clean`), whose
colors come from the company's brand; an organization's edited themes are never used and Template Studio shows no
theme button for a marketing design.

## The setup window, and Setup in the editor

A new piece starts in a window (`openMaker`): the live preview on the left; on the right only what the design declares,
in plain words: whom it is about (a project or people), Style as a small picture of each look, each option with choices
as a picture of each choice, words options as a box, and its photos. A choice redraws the preview and the pictures and
saves nothing (`POST marketing/preview` with `tiles`). Create makes the piece in the chosen look and opens it.

A piece is edited in the shared editor frame (`openPiece`, [visual editors](visual-editors.md), kind `marketing_piece`):
its own words and layout on the canvas, saved as they change, Download as the main button, the assistant beside it.
Its settings, **Setup**, are the editor's tray. The window and the tray draw the same controls (`mountChoices`); never
write them twice. In the tray each choice is saved as it is made (`PATCH marketing/pieces/:id`), and nothing is saved
while it still needs an answer: a real home's photo waits for the owner's permission, and a new look asks before it
replaces what was changed by hand. A choice, and a change the assistant made, is one undo step. For that the choices
travel in the open document as `metadata.piece_setup`; they are taken out before every save, and an undo sends the
earlier choices and then the earlier page.

## Looks are checked when saved

A design's looks are drawn and inspected when it is published (`requireGoodLooks` in `quality.ts`, called by the
publish routes for marketing): words that do not fit their box or run past the safe line, text whose color is too
close to what is behind it (below 3:1), a logo past the safe line, and a photo that goes past an edge but not to the
bleed. Each look is drawn with the most anyone may put in it: every words option as long as its `max`, every choice
at its longest, so an empty default hides nothing. A problem refuses the publish with the reason in words (`marketing_design_problems`). The assistant's
`marketing_design_change` runs the same check before it saves and answers with every look's picture. Drafts are not
checked, so the editor's autosave never fails.

## Public data only

A piece is handed to strangers, so it is not filled in from the job. `public-data.ts` builds the whole scope: the
company's own details, `params` (services, the website for a QR code, the area, the person on a card, the photos), and
nothing else. `project` and `customer` are empty. A design that binds to a customer's name prints nothing, because the
value was never read. Never add the project or the customer to that scope.

- The area is the neighborhood or city, and never holds a digit.
- What a person types is checked when it is printed: the customer's names, phones, emails and street stop the file.
- Default copy says only what is true of any roofer. No reviews, ratings, years, licenses, warranties or discounts.
- The QR code opens the company's own website. Website forms are embedded and have no address of their own. With no
  website there is no code.

## Photos of someone's home

`photos.ts` offers a job's photos and chooses the best for each place (before, after, exterior), never a satellite or
street view image. A piece with a real photo is not saved or printed until someone confirms that the homeowner agreed and
that no house number, license plate or face can be seen. The server refuses with `photo_permission_needed`; the
confirmation is kept on the piece with the person, the time and the photos. A photo added later is confirmed on its own.

A stock photo in a `before` or `after` place is a warning (`stock_as_finished`): those designs say the company did the roof shown.

The printed file holds the pixels only: every photo is redrawn at the size it is printed, without its location or camera
details.

## The logo

A logo is an image with `fit: "contain"` and `"props.mark": "{{params.logo_on.<place>}}"`, where the place says what is
behind it: `paper`, `tint`, `brand`, `deep` or `photo`. `logo.ts` reads the company's logo once and answers for each place
its shape, the part of the file that is the logo, and the plate it needs. A logo with its own background, or one that can
be read where it stands, gets none; any other gets a white or dark one. The renderer draws the plate to the logo's own
shape with the same edge on every side (`props.plate_pad`). Never put a box behind a logo in a design.

## A company with no phone, website or email

Every design has two layouts, chosen by conditions on its parts: one with a way to reach the company (the phone, else the
website, else the email), one with none of them. The second has no empty place, does not say "call us" and does not repeat
the company's name; what is left is spread over the space. The prompt to add a number is a button in the editor and above
the designs (`addPhone`, `POST marketing/phone`), never something on the page. The download still warns (`no_contact`).

## Print

`trim` is the exact size, `bleed` adds the bleed on every side, `marks` adds crop marks outside it. PDFs carry TrimBox
and BleedBox, and fonts are embedded. Front and back are pages 1 and 2. Cards for several people are one file. A photo
below `min_dpi` at its printed size is a warning, never a refusal.

Text that must stay in its box uses `props.auto_fit`: `true` shrinks to fit the box, `"line"` keeps one line.

## The assistant

Beside an open piece the assistant is the flow `marketing_piece_edit` (config library, `flow_template`; its conversation
is about that one piece, `piece-flow.ts`), for those who may change it. It is told which item is selected and the words on
it. It uses the same tools as everywhere else, and what it changes comes into view in the editor.

`marketing_*` tools (`assistant.ts`): list, find a job and its photos, make (in a look, with answers), view, change
(including the look, with `replace_edits` only on the person's word), edit, print, and start a new design.
`marketing_design` reads a design's options, looks and parts, with `pictures` to draw every look and say what is
wrong; `marketing_design_change` adds, changes or removes looks and options (`preview` draws without saving) and saves
the design's draft, refused in words when a look would print badly. `document_template_publish` publishes it after the
person says so. Photo permission is a quote of the person's latest message, checked
on the server against that message and the question before it (`photoWordProblem`); the model cannot give it. The recipes
are `make_marketing` and `marketing_design_looks`.

## Who has it

The organization switch `documents.marketing_suite`, off by default and on in the default configuration for new
companies. The designs are written for roofing, so a company that said it does something else is not given them
(`marketingSuiteFits`).

## Tests

`tests/marketing-suite.test.ts`, `tests/marketing-looks.test.ts` (the declaration, a kind made only from data, pinned
versions, the assistant's look and option tools, the quality check, printing every look),
`tests/marketing-suite-logo.test.ts` (with `MARKETING_DESIGNS`, a folder of the design entries, it checks every design
with each contact detail missing) and `tests/marketing-suite-browser.test.ts` in `public/v1`.
