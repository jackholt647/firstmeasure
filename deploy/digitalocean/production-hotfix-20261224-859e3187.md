# Production release 859e3187: closed for Christmas (December 24, 2026)

Jack asked for it on December 24 and approved the preview (notice on, expediting off).

- **Hours:** Thursday December 24 8:00 PM to Saturday December 26 8:00 AM Pacific (`2026-12-25T04:00:00Z` to
  `2026-12-26T16:00:00Z`). It starts and ends by itself; no second release is needed. An order window already open on
  this release follows within about 10 seconds.
- **Customers see:** the closed notice on roof and Full Exterior orders, and Standard Delivery as the only choice at
  its usual price, "Processing starts Saturday, 8:00 AM PT". Translated in every language pack.
- **Server:** every rush order and rush upgrade is refused with 409 before any charge (portal, upgrades, additional
  structures, public API). Standard orders are timed from the reopening. Rush orders placed before closing keep the
  delivery they were sold with.
- **Code:** `public/v1/firstmeasure/order_closure.ts` and `REPORT_CLOSURE` in
  `public/libraries/apps/project-request/app.js` hold the same hours; change both together for another closure.
- **Base:** `1ae2c4b65247cd33cde90147dab49512718d14a4`. Release `859e3187a1df53768891c4a814dfc0fb49e94795`, archive
  sha256 `546c4482ff9b9e40510c0453d7429f70c9462837a1639e408d8ecdc70f7bfc84`. Rollback: `1ae2c4b6`, still installed.
- **Rolled out:** worker 23:00, six web nodes 23:01 to 23:14, compatibility 23:15 UTC; all eight verified.
- **Checked:** `tests/order-closure.test.ts` (just before, at and after both ends); ordering, pricing and localization
  suites with the same results as the previous production code; type check; the real order window at a set clock.
- **Not on canonical:** `codex/consolidated-firstmeasure-20260923` does not have this. A production release from there
  before December 26 8:00 AM Pacific would drop the closure.
