# Colour scheme (System / Light / Dark)

A person chooses **System** (the default: follow the device), **Light** or **Dark** in the account menu (the
name at the bottom of the left column; on a phone, the menu drawer). It is a person preference, not an
organization setting: `color_scheme` on `GET/PATCH /v1/platform/me/preferences`, and this browser keeps a copy
(`localStorage["fm-color-scheme"]`) so the page starts in the right scheme before anything loads.

| Piece | Where |
| --- | --- |
| Tokens (light and dark values) and the shell's dark rules | `public/portal/theme.css` |
| First paint (sets `data-fm-theme` before CSS) | inline script in `public/portal/index.php` `<head>` |
| Preference, System listener, the control | `public/libraries/color-scheme/color-scheme.js` (`window.FirstMateColorScheme`) |
| Brand readable on dark | `readableOnDark` in `index.php` `applyTheme` sets `--primary-readable-on-dark` |
| Stored preference | `userPreferencesSchema.color_scheme` in `public/v1/platform/api.ts` |

The page carries the result as `<html data-fm-theme="light|dark">` (and `data-fm-theme-preference`). The project
window is the same page in a same-origin frame, so it follows; another tab or frame follows through the
`storage` event.

## What apps do

Use the tokens instead of literal greys and whites. Every token's light value is the colour the shell already
used, so switching a rule to a token never changes the light page. Always give the light value as the fallback,
so the rule still works on a page without `theme.css` (`var(--fm-surface,#fff)`).

| Token | Light | Use |
| --- | --- | --- |
| `--fm-bg` | `#f0f2f5` | the page behind everything |
| `--fm-surface` | `#ffffff` | cards, panels, sheets, menus, inputs |
| `--fm-surface-2` | `#f8fafc` | a soft band inside a surface: table heads, quiet panels, row hover |
| `--fm-surface-3` | `#f2f4f7` | chips, neutral pills, pressed/selected greys, icon tiles |
| `--fm-elevated` | `#ffffff` | popovers, modals, toasts |
| `--fm-text` | `#101828` | primary text |
| `--fm-text-2` | `#344054` | secondary text, labels, button text |
| `--fm-text-3` | `#667085` | muted text, captions |
| `--fm-text-4` | `#98a2b3` | faint text, disabled, empty-state icons |
| `--fm-border` | `#e4e7ec` | dividers, card edges |
| `--fm-border-strong` | `#d0d5dd` | inputs, buttons |
| `--fm-hover` / `--fm-pressed` | translucent black | hover and pressed fills (translucent white in dark) |
| `--fm-scrim` | `rgba(15,23,42,.42)` | behind sheets and modals |
| `--fm-shadow-sm` / `--fm-shadow` / `--fm-shadow-lg` | | elevation |
| `--fm-success` `--fm-warning` `--fm-danger` `--fm-info` | | status text and icons |
| `--fm-*-soft` / `--fm-*-line` | | the status tint behind it / its border |
| `--fm-brand-soft` | brand at 10% | a brand tint behind brand text (selected chip) |

The shell's older names follow the tokens in dark: `--bg`, `--panel`, `--text`, `--muted`, `--border`,
`--shadow`. Use the `--fm-*` names in new CSS.

### Brand colour

The organization's colour never changes between schemes: `--primary` behind `--on-primary` (buttons, the
header icon, badges) is the same in both. Brand-coloured **text or icons on a page surface** use
`--primary-readable`, which is darkened until it reads on white in light and lightened until it reads on the
dark surfaces in dark (a yellow brand keeps its yellow in dark and is darkened in light). Never draw brand text
with `--primary`, and never put white text on `--primary`: use `--on-primary` (a yellow brand takes dark text).

| On a brand fill (`background: var(--primary)`, `--primary-dark`, a gradient of it) | Write |
| --- | --- |
| text, icons, a tick in a selected checkbox | `color: var(--on-primary,#fff)` |
| translucent white (a spinner's track, a soft ring) | `rgba(var(--on-primary-rgb,255,255,255),.38)` |
| a spinner's moving edge | `border-top-color: var(--on-primary,#fff)` |

`index.php` `applyTheme` sets `--on-primary` (`#fff`, or `#111` when the brand's luminance is over 0.40) and
`--on-primary-rgb` on `<html>` once; the project window is the same page in a frame, so it has them too. Nothing is
computed per element. The `#fff` fallback keeps the default red, and pages without the portal (signup pages),
unchanged. A fill of `--primary-readable` is already dark enough for white text and is not this rule. A colour the
person picks for a scope, stage or course is not the brand; this rule covers only the brand. GP-583 moved every
rule in `public/libraries` and `public/portal` over, and `tests/on-primary-guard.test.mjs` fails on a rule that
fills with the brand and sets white text. A rule that only fills (a selected tick, a hover) and inherits white text
from another rule is not caught: give it `color: var(--on-primary,#fff)` itself.

### Things that stay light

A signature canvas, a document or PDF page, a photo, a map and anything printed stay as they are: they are the
thing itself, not the app around it. Put them on a light `--fm-surface`-independent background (`#fff`).

### Checking

Choose Dark in the account menu, or from the console `FirstMateColorScheme.set('dark')` (`'system'` to go back).
Look at the page at 375 px and at desktop width; nothing should be white-on-white, black-on-black, or a white
card on the dark page.

## Adoption status (December 2026)

Done: the shell (left column, desktop and phone top bars, phone sheets, More menu, account menu, search,
notification and message menus), the shared window frame and the crew app's shared surfaces
(`crew/app.js` `crew_apps_theme`: cards, rows, buttons, fields, pills, chips, modals, checklists, timesheet rows).
Also done (GP-746): Templates and every visual editor (documents, marketing, websites, forms, workflows, call scripts,
themes, presentations, messages), and the setup wizard, domains, texting and billing windows they open.
Every other app still names literal colours and shows light cards on the dark page until it moves to the
tokens: the crew page renderers first (Today, Receipts, Timesheets, Earnings in `payroll/my-pay.js`), then
the project window's tabs, then the rest.
