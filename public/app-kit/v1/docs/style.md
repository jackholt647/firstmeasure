# FirstMate app kit v1: how an app should look and read

A custom app should be indistinguishable in quality from FirstMate's own. The kit does most of it. These are the rules the kit cannot enforce for you.

## What is fixed (do not fight it)

- **Font:** Montserrat, set by the kit on everything. Stylesheets may not set `font-family` or use `@font-face`. For code or ids use the class `fm-mono`.
- **Colours:** the organization's own primary colour arrives as `--fm-primary`. Never hard-code a brand colour. Never hard-code red, blue or black for emphasis: use the tokens.
- **Components:** buttons, fields, cards, tables, tabs, badges and dialogs are the kit's. The app's stylesheet cannot change them.
- **Icons:** Font Awesome 6.0.0, solid style only: `ui.icon("fa-name")` or `<i class="fas fa-name">`. Names added to Font Awesome after 6.0 do not exist here. Safe, common names: `fa-plus`, `fa-pen`, `fa-trash`, `fa-check`, `fa-xmark`, `fa-magnifying-glass`, `fa-filter`, `fa-arrow-up`, `fa-arrow-down`, `fa-arrow-right`, `fa-chevron-right`, `fa-chevron-down`, `fa-ellipsis`, `fa-gear`, `fa-user`, `fa-users`, `fa-address-card`, `fa-phone`, `fa-envelope`, `fa-comment`, `fa-calendar-days`, `fa-clock`, `fa-location-dot`, `fa-house`, `fa-building`, `fa-folder-open`, `fa-file-lines`, `fa-image`, `fa-camera`, `fa-list-check`, `fa-table-columns`, `fa-chart-line`, `fa-chart-column`, `fa-dollar-sign`, `fa-receipt`, `fa-truck`, `fa-hammer`, `fa-screwdriver-wrench`, `fa-box`, `fa-star`, `fa-flag`, `fa-bell`, `fa-circle-info`, `fa-circle-check`, `fa-triangle-exclamation`, `fa-circle-exclamation`, `fa-rotate`, `fa-download`, `fa-upload`, `fa-link`, `fa-lock`, `fa-eye`, `fa-inbox`, `fa-cube`.

Stylesheet rules the build rejects: `@import`, `@font-face`, `font-family`, `!important`, `@layer`, redefining a `--fm-` token, `url()` of anything but one of the app's own pictures or a `data:` picture.

## Layout

- **Lay out by the space the app has, never by the screen.** The same app runs full width, in a 400px tab and in a 380px tray. Use `ui.grid`, flex wrapping, and container queries on `fm-app` (`@container fm-app (max-width: 600px) { … }`). Do not use `@media` width queries or fixed pixel widths for columns.
- A `portal_tab` starts with `ui.page`. Do not draw your own page title bar.
- A `project_view`, `contact_view` and `tray` start with `ui.section` (no page header: the window already has a title). Keep them to one column unless wide.
- Content scrolls inside `ui.page`'s body. Do not set heights in pixels on containers; let content take its natural height. Never nest two scrolling areas side by side unless it is a deliberate master/detail layout.
- Spacing comes from `--fm-space-*` only. 16px between cards, 12px inside them.
- Numbers and money are right-aligned in tables (`align: "right"`) and formatted with `fm.format`. Never show raw decimals, ISO timestamps or ids to a person.
- Leave no dead space: a card with one line in it is the wrong component. No fixed-height boxes that are mostly empty.
- Hit targets are at least the kit's control height (36px). On a phone (`fm.context.device.type === "mobile"`) stack things and keep one primary action visible.

## States

Every view that reads data shows, in the same place:

1. `ui.loading()` while it waits.
2. `ui.empty({ title, text, action })` when there is nothing, saying what would make something appear.
3. `ui.notice({ tone: "danger", title: "Could not load …", text: error.message })` and a Try again button when it fails.

And handle the viewer who may not see it: check `fm.can(id)` first and leave that part out (or show one calm line such as "You don't have access to financials."). Never show a permission error as a crash, and never an empty table with no explanation.

After a change succeeds, say so with `fm.ui.toast(…, { tone: "success" })` and update what is on screen. After it fails, keep what the person typed and show the reason.

## Words

- Plain, short, specific. Say what the thing is: "Add to-do", not "Submit"; "No open jobs", not "No data".
- Sentence case everywhere: "Open jobs this week", not "Open Jobs This Week".
- Use the customer's words (job, customer, crew are theirs to choose; reuse the labels that come back in the data) and never internal ids, field names or status codes. Turn `in_progress` into "In progress".
- No filler ("Welcome to…", "Here you can…"), no exclamation marks, no emoji, no placeholder text such as "Lorem ipsum" or "TODO".
- Buttons are verbs. A destructive button says what it destroys ("Delete note"), is `danger`, and asks first with `fm.ui.confirm`.
- Empty states and errors are one sentence each, without blame, and say what to do next.
- Dates: `fm.format.date` / `relative`. Money: `fm.format.money`. Counts with their noun, singular and plural handled ("1 job", "3 jobs").

## Accessibility

- Every icon-only button has a `title`.
- Every field has a label (`label:` or `ariaLabel:`).
- Colour is never the only signal: a badge has words, an error has text.
- Everything works with the keyboard; the kit's controls already do. For your own clickable elements use a `<button>`.

## What not to build

- No login, account, or permission screens: FirstMate owns those.
- No custom navigation chrome, splash screens, or branding of your own.
- No copies of FirstMate's data kept in `fm.storage`. Read it when you need it.
- No polling faster than once every 30 seconds. Refresh when the person asks or when a tray becomes visible.
