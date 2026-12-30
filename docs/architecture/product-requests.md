# Requests to FirstMate

What people using FirstMate ask **FirstMate** for: an idea, a problem or a question. One action takes them in from every
place; staff read them all in one list that says how many companies asked for the same thing.

This is not the Feedback app (homeowners rating the company's work), not a to-do, and not "Request Support" on a
report, which starts paid rework.

Code: `public/v1/product-requests/`. Tests: `tests/product-requests.test.ts`, `tests/product-requests-postgres.test.ts`,
`tests/product-requests-callers.test.ts`, `tests/product-requests-cli.test.ts`,
`tests/product-requests-form-browser.test.mjs`, `tests/request-widgets-browser.test.mjs`,
`tests/product-requests-staff-browser.test.mjs`.

## The two records

- A **request** is what one person sent: their words, type, files, the screen they were on, who and which company. It
  never changes and is never deleted by sorting.
- A **topic** is what requests are about. Every request starts its own topic, named by its title (given by the assistant)
  or its first sentence. Staff merge topics that mean the same thing.

How many companies and people asked is always counted from the requests, never stored. A search finds a topic by any
request in it and still counts everyone in it; a filter on company, source or date counts what the filter leaves.

Merging moves the requests to the topic that stays and leaves the merged one pointing at it, so an old link opens what
it became. The event keeps which requests moved, which is what undo puts back. Splitting takes one request out.

## Sending one

The published action `product-requests.submit` (effect `write`, idempotent) is the only writer. It always sends as the
signed-in person, and the caller decides the source (`settings`, `help`, `assistant`, `api`, `app`): nobody can claim
another. No permission or app is needed.

- `/v1/publication` is closed to a company without `platform.expanded_access` (one that only orders reports), so the form
  posts to `POST /v1/product-requests/organizations/:orgId/requests` with `{ input, idempotencyKey }`, which invokes the
  same action.
- Files go first to `POST /v1/product-requests/organizations/:orgId/attachments` (a picture, video, PDF or text file up to
  20 MB) and the request names their `media_ids`: up to five, and only the person's own.
- One person can send 30 an hour.
- Sending is `repeatable` (`platform/publication/actions.ts`): the request's id comes from the key and is inserted once, so
  a send that failed on the server runs again under the same key instead of answering `action_outcome_uncertain`.
- What an organization reads back (`product-requests.sent`) is the person's own, or the company's for someone with
  `manage_company_settings`. It never says where a request stands with FirstMate.

## The form

One form everywhere, `public/libraries/product-requests/requests.js` with `requests.css`:

- `FirstMateRequests.open({ anchor, place, ... })` shows it in a small panel at a button, on a phone in the platform's
  sheet, and resolves with the sent request or `null`. Settings uses it, from the button beside its title and from search.
- `FirstMateRequests.mount(host, { place, ... })` draws it in a page: the Help card, and a card in a conversation.

It is not in the page until someone reaches for it: `FirstMateHelp.requests()` loads it, `FirstMateHelp.sendRequest(options)`
loads and opens it. Never add its script tag to run at page start.

What was typed belongs to the draft, not to what is on screen: Settings and Help each keep theirs while the page is open,
and a card in a conversation has its own. A draft keeps one idempotency key, and exactly what it first sent, until its
words, type or files change. The screen someone was on goes along as names of places and ids, never as text from the
screen or a customer's name.

Settings search finds it through `settingsActions` in `apps/settings/company.js`: an entry that does something instead of
opening a setting. Regenerate the index (`node scripts/settings-search-index.mjs` in `public/v1`) after changing one.

## Types and statuses are data

Config library kinds `request_type` (label, placeholder, what it is for, icon, `emails_support`) and `request_status`
(label, tone, order, `closed`). The form, the assistant, the staff page and the counts read them; nothing in code names
one. A new request gets the status with the lowest order. `request_type` is readable by pages; `request_status` is not.

A type with `emails_support` (Question) is also emailed to support, after it is saved and in the background, with the
person as the reply address. `email_state` on the request says what happened: `sent`, `failed`, or `no_reply_address`
when the person has no real address. On development the subject starts with `[Dev]`.

## The assistant

One tool, `firstmate_request` (`product-requests/assistant.ts`), writes a request and shows the form filled in, as the
widget `product-requests.form` (`libraries/platform-widgets/request-widgets.js`, which mounts the one form). The person
checks it and presses Send. When to offer that is in `productRequestInstructions`: it does the thing when it can be done,
says where it is when FirstMate already does it, and offers to send an idea or a problem otherwise, never after a no.

- **It sends by itself only on the person's words.** `approval` quotes their latest message and the server checks the
  quote (`saidToSend`): "just send it" for something they have not seen, "send it" for a form on the screen. Anything
  unclear shows the form. It never sends a form whose words the person changed, because it cannot see them.
  Words the assistant changed are shown again before they can be sent, also when both were asked for in one message.
- Text that says nothing yet ("I have an idea for FirstMate") is refused, and the assistant asks what it is about.
- **One draft is one request.** The tool gives each request a `draft_id`, kept in the widget's config and sent as
  `context.draft_id`. The request's id is made from the company, the person and the draft, so the form, the assistant, a
  second device and a retry all end in the same request, and the answer is what was sent first. `draft_id` is not stored
  with the context.
- **It stays sent.** The widget asks `product-requests.sent` with `{ draft_id }` whenever it is drawn. Changed words are
  the same draft in a new card; the earlier card says "Changed below".
- The assistant learns that it was sent, or that the words were changed, from the widget's selection
  (`{ sent, edited }`), which it reads with the person's next message. Pressing Send starts no reply.
- The text is in the person's language, without a customer's name, address or phone number. The title is always English
  and in FirstMate's own words, so that three companies asking for the same thing get the same one.

## Outside agents and apps

`product-requests.submit` is open to a `read_write` connection over HTTP and MCP and to a custom app that declares it
(sending FirstMate something is not a message to a customer, so it is not a restricted operation). It is sent as the person
whose key it is or who is using the app, for their company only. What is wrong with an input is one sentence
(`request_input_invalid`), the same for every caller.

Tests: `tests/product-requests-callers.test.ts` (API, MCP, apps, the assistant's tool),
`tests/request-widgets-browser.test.mjs`, `tests/product-requests-cli.test.ts` (the staff tool against a local server).

## Staff

`/v1/internal/product-requests`: `options`, `topics` (search, filters, sort, pages), `topics/:id` (read, rename, status,
type, note, `merge`, `unmerge`), `requests` (every request, oldest first, with a cursor for indexing),
`requests/:id/split`, `requests/:id/attachments/:mediaId`, `keys`. Platform administrators only. Every change is an event
with who made it.

### The staff page

"Requests" in the staff portal's sidebar, for platform administrators. `measure/internal/portal_scripts/requests.js` (the
measure-internal lane) is the sidebar item and the address, and loads `/libraries/product-requests/staff.js` (platform)
when it is first opened. The page can be mounted anywhere:

`FirstMateStaffRequests.mount(host, { basePath, route, onRoute })` returns `{ ready, show(route), refresh(), destroy() }`.

- `#requests/<topic id>?q=…&type=…&sort=…` is a topic open over a list. Opening a topic is a step Back undoes; a filter
  replaces the address.
- One row is one topic, with how many companies asked as its figure. Which columns there are, in what order and which
  leave first is the `collection_view` entry `product_requests.topics`; types, statuses, sources and companies come from
  `options`. The page names none of them.
- Dropping a row on another, or Merge on the rows selected, moves requests to the topic that stays. Undo is in the notice
  and, for any older merge, in the topic's history.
- Every change sends the revision it was made on. When someone else changed the same field first, theirs is shown beside
  what was typed, to keep either; a change to another field is sent again by itself.
- A refresh compares and patches; it never draws the list again.

The staff portal has neither `Portal.ui.showToast` nor the apps runtime, so the page loads the shared files itself and
shows notices with `PlatformUI.showToast`. `platform-ui.js` replaces `confirm`, `alert` and `prompt` with ones that answer
later; the portal's own pages read `if (confirm(…))`, so the page puts the browser's own back as soon as it is loaded.
Never load `platform-ui.js` in the staff portal without doing that.

### Staff keys

A key opens this API and nothing else, `read` or `write`; it cannot manage keys. A platform administrator makes one; an
agent machine listed in `config-library/agent-machines.json` enrolls its own on development:

```bash
sh tools/product-requests/enroll.sh agents:<machine>
node tools/product-requests/cli.mjs list "qr code" --type idea
node tools/product-requests/cli.mjs merge <topic> <topic that means the same>
```

The key is in `~/.config/firstmate/product-requests-key` (mode 600). Never print, copy or commit it.
