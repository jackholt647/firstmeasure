# Requests to FirstMate

What people using FirstMate ask **FirstMate** for: an idea, a problem or a question. One action takes them in from every
place; staff read them all in one list that says how many companies asked for the same thing.

This is not the Feedback app (homeowners rating the company's work), not a to-do, and not "Request Support" on a
report, which starts paid rework.

Code: `public/v1/product-requests/`. Tests: `tests/product-requests.test.ts`, `tests/product-requests-postgres.test.ts`,
`tests/product-requests-form-browser.test.mjs`.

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

## Staff

`/v1/internal/product-requests`: `options`, `topics` (search, filters, sort, pages), `topics/:id` (read, rename, status,
type, note, `merge`, `unmerge`), `requests` (every request, oldest first, with a cursor for indexing),
`requests/:id/split`, `requests/:id/attachments/:mediaId`, `keys`. Platform administrators only. Every change is an event
with who made it.

### Staff keys

A key opens this API and nothing else, `read` or `write`; it cannot manage keys. A platform administrator makes one; an
agent machine listed in `config-library/agent-machines.json` enrolls its own on development:

```bash
sh tools/product-requests/enroll.sh agents:<machine>
node tools/product-requests/cli.mjs list "qr code" --type idea
node tools/product-requests/cli.mjs merge <topic> <topic that means the same>
```

The key is in `~/.config/firstmate/product-requests-key` (mode 600). Never print, copy or commit it.
