# Marketing suite

Postcards, flyers, door hangers, business cards, a yard sign, a referral card and a rack card, in Template Studio's
Marketing tab. They are filled in with the company, a job or a person, and printed.

## One system, not a second one

A **design** is a document template with `document_type: "marketing"`: the same editor, themes, variables, drafts,
versions and thumbnails. It adds three things to the definition:

- `settings.paper.size` is the finished (trim) size.
- `settings.print` is `{ bleed_pt, safe_pt, min_dpi, keep_clear }`. `keep_clear` lists areas that stay empty (a door
  hanger's hole, a postcard's address). The editor draws the trim, safe and keep-clear lines; nothing printed has them.
  A design started on other paper (`marketing_new_design`) is fitted to it by `refit.ts`: same layout, same bleed.
- `metadata.marketing` is `{ made_from: "company" | "project" | "user", product, size }`.

A photo a design asks for is a param of type `media` with a `photo_role` and a library photo (`asset:<sha256>`) as its
default. FirstMate's designs are config library entries (`document_template`, seeding `marketing_suite`), and so are the
photos (library assets, one copy for every company).

A **piece** is what is made from a design: an item in the Marketing folder with its own copy of the definition, bindings
still live, and a `piece` record: which design and version, whom it is about, its photos, and who confirmed them. Only
`documents/marketing/pieces.ts` writes `piece`; the ordinary folder item routes cannot. Uploads in the folder are
unchanged. The type is `apart`: it is never offered as a job's document.

Clicking a design makes the piece and opens it in the editor (`startPiece`). A company design asks nothing; a project
or people design asks only which, in a small picker, and a real home's photo asks for the owner's permission there
when the server answers `photo_permission_needed`. The piece's own "Project and photos" button opens the larger dialog
(`openMaker`) to change whom it is about and its photos. There is no style or theme choice: designs are full-bleed, so
a document theme changes nothing. Different looks would be design variants, each with its own picture.

Code: `public/v1/documents/marketing/`, `public/libraries/apps/documents/marketing.js`.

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

`marketing_*` tools (`assistant.ts`): list, find a job and its photos, make, view, change, edit, print, and start a new
design. `document_template_*` tools change a design. Photo permission is a quote of the person's latest message, checked
on the server against that message and the question before it (`photoWordProblem`); the model cannot give it. The recipe
is `make_marketing`.

## Who has it

The organization switch `documents.marketing_suite`, off by default and on in the default configuration for new
companies. The designs are written for roofing, so a company that said it does something else is not given them
(`marketingSuiteFits`).

## Tests

`tests/marketing-suite.test.ts`, `tests/marketing-suite-logo.test.ts` (with `MARKETING_DESIGNS`, a folder of the design
entries, it checks every design with each contact detail missing) and `tests/marketing-suite-browser.test.ts` in `public/v1`.
