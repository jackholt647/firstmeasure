# Google Calendar sync

Each person can keep their FirstMate schedule and a Google calendar in step, both ways. It is a built-in connection
in **Settings › Connections** (the Google Calendar card), behind the organization switch `platform.google_calendar`
(on by default, under `platform.connections`, which must be on for the Connections tab to show). The code is
`public/v1/integrations/google-calendar.ts`, the Google provider of the engine in `calendar-sync.ts`; the card and its
view are in `libraries/apps/settings/connections.js` (`mountCalendarSync`). Outlook and Apple Calendar run the same
engine and behave as described here; what differs is in [calendar sync](calendar-sync.md). It is a host adapter like Google Local Services Ads ([external connections](external-connections.md)),
not a tenant-authored connector: it uses the platform's Google OAuth client and writes through the schedule's own
writers.

## What it does

- **One connection per person.** Anyone in an organization with the switch can connect their own Google account; no
  company permission is needed, because it only shows them what they can already see and changes only what they can
  already change. A person chooses **Events I'm on** or, if they may see the schedule
  (`manage_schedule|manage_projects|view_projects`), **Every event I can see** (with the calendar's department rule).
  Until they choose (`eventsBy: default`), someone with `manage_schedule` gets every event, since they are rarely
  assigned to events themselves and an unassigned event is nobody's; everyone else gets the events they are on.
- **Its own calendars, one per kind of event.** See "Calendars" below. The scope is `calendar.app.created`: FirstMate
  can see and change only calendars it made, never the person's other calendars. Disconnecting forgets the tokens;
  the calendars stay in Google until they delete them there. Reconnecting reuses those Google still has.
- **Straight away.** Connecting (the sign-in completing, or a sample) starts the first sync at once in the background
  (`syncSoon`, pass after pass until nothing is left), and so does a settings change. While a sync runs the account
  carries `syncing: { since, done, total }`; Settings shows it as a progress bar and refreshes every two seconds.
- **Out.** Every event in range (from the person's look-back, `pastDays`, to a year ahead) that the person is on (directly, through
  `assigned_user_ids`, or through an active group they are a member of) is written as a Google event that wraps ours:
  the title, time and notes (`description`/`notes`) are the editable part; the location is the project's address; the
  description adds, below a `──────── FirstMate ────────` line, the project, customer, type, people, equipment, the
  list it is for and a link that opens the project. Our ids are kept in the event's private extended properties. Google
  event ids are derived from the account and our event, so a retried insert finds the first.
- **In.** The platform worker reads the calendar's changes with a sync token. A change to an event's title, time
  (including all-day, in the organization's local days) or the notes above the line is written back through
  `saveProjectScheduleEvent` or `saveCalendarEventDocument` as the person, inside
  `withChangeSource({ kind: "person", tool: "google_calendar" })`. Permissions, department rules, locks, overlap and
  roster checks, project history, confirmations and notifications therefore apply exactly as for a change made in
  FirstMate. Location and the text below the line are ours and are rewritten on the next push.
- **Made in Google.** An event added to one of the calendars in Google becomes a floating calendar event assigned to
  the person (`source: "google_calendar"`) of that calendar's event type (a plain one when the type will not take it,
  or for a layer or Other events), and is then wrapped like any other. Repeating Google events are not brought in.
- **Deleted in Google.** One that was made in Google is cancelled here. One of ours only leaves that calendar (its link
  is marked `removed_in_google` and it is not put back); the job stays on the schedule.
- **Deleted, cancelled, unscheduled or unassigned here** removes it from Google. An event that only ages out of the
  range stays in Google as it was.

## Calendars

Events go into the person's own calendars, each a Google calendar named `<Company> · <Calendar>`. A **kind of event**
is an event type of the organization (the default types and the branch's own, labelled as the terminology system
labels them), a schedule layer of planned actions (Sales actions, Marketing) or **Other events** (no known type)
(`calendarGroups`, `groupOf`). The connection keeps a `layout`: its calendars (`{ id, name, color }`, at most twelve)
and, for each kind, the calendar it goes into, or `""` for not in Google (`calendarLayout`). By default there are
three calendars, Sales, Operations and Marketing, and each kind starts in the one its id, name or roles point to
(`defaultCalendarFor`: sales, appointments, estimates, inspections and follow-ups go to Sales; marketing, campaigns,
canvassing and posts to Marketing; everything else to Operations). In Settings the calendars are a board of columns
the person drags kinds between (or taps a kind and chooses), with a column for what stays out of Google; they add,
rename and remove calendars there. A layout from an older client (`groups` or `layers`, kind on/off) still works.

Only a calendar with at least one kind in it is made in Google. Renaming one renames it in Google; removing or emptying
one deletes it in Google with the events on it (the schedule keeps them). An event whose kind moves, or whose type
changes, moves to its new calendar. An event added in Google to one of these calendars takes the first event type in
it. The connection keeps `calendars: { <calendar>: { id, name } }`, a sync token per Google calendar (`syncTokens`)
and, on each link, the Google calendar the event is on. A connection from before calendars were grouped keeps its one
old calendar as Operations; calendars of the short-lived one-calendar-per-type layout are deleted on the next sync and
their events written again to the calendars they belong in now.

Events carry their column's color as Google's `colorId` (`googleColorId`). Google answers 401 to setting the calendar's
own color (`calendarList.patch`) with `calendar.app.created`, though its reference lists that scope, so the swatch beside
the calendar's name stays the person's to choose.

When "Events I'm on" sends nothing and the person may see the whole schedule, the sync counts what "Every event I can
see" would send (`counts.elsewhere`) and Settings says so at the top, with a button that sends them.

## What to share

Planned actions (scheduled texts, emails, to-dos and posts; [schedule events](schedule-events.md), "Action events
and layers") belong to a schedule layer. A connection has one switch per layer, chosen when connecting and changed
later in Settings › Connections: a layer is a kind of event like an event type, in the calendar the person puts it
in (`layer:sales`; the older `layers` on/off map is still accepted). A layer
the person never chose uses its config library default, `google_calendar` on the `schedule_layer` entry: `follow`
shares it by the connection's own choice, `off` keeps it out. Marketing is `off`; sales actions `follow`.

An action event is assigned to nobody, so with "Events I'm on" it is the person's when they planned it
(`created_by_user_id`); with "Every event I can see" every shared one goes, within the person's departments. Events
that are not actions are not affected. A change applies on the next sync (the settings page starts one): events no
longer shared are taken off the Google calendar, as when someone is taken off an event.

## Conflicts and refusals

Each link keeps a hash of the payload we last wrote (`ours`) and of the editable fields Google last had (`pushed`), so
our own writes coming back are not mistaken for edits. When both sides changed since the last sync, the newer one wins
(Google's `updated` against our event's `updated_at`). A change from Google that FirstMate refuses (the event is
locked, the person cannot change the schedule, an overlap set to `block`) is undone: our version is written back to
Google and a note is shown on the card ("Recent notes"). Someone who cannot change the schedule gets their events out
and nothing in.

## Running it

- The worker lane `google-calendar` (the platform worker's job list in `src/platform_worker.ts` on clustered hosts,
  `startIntegrationScheduler` in `integrations/jobs.ts` otherwise; until 2026-12-17 the worker list lacked it, so on dev
  only Sync now ever ran) runs every 30 s and syncs
  up to five due accounts; each syncs every two minutes, sooner after **Sync now**, a settings change or a full write
  budget (150 Google writes per pass). Failures back off exponentially up to six hours. With the switch off an account
  waits and carries on when it is turned on again.
- Google sign-in uses the platform's Google OAuth client: `google_calendar_client_id`/`_secret` in server config, or
  Gmail's (`gmail_client_id`/`_secret`), plus `CONNECTIONS_PUBLIC_ORIGIN`. The client's Google Cloud project needs the
  **Google Calendar API** enabled, the scopes `calendar.app.created` and `userinfo.email` on its consent screen, and
  the redirect URI `<origin>/v1/integrations/google-calendar/oauth/callback`. Without them Settings offers only the
  sample calendar (development hosts) or says sign-in is not set up.
- **Google Cloud is set up once for every host (2026-12-14).** Project `firstmate-493422`, OAuth client "FirstMate
  Client" (the one Gmail uses): Calendar API on; both scopes declared (non-sensitive, so no scope review and no user
  cap); redirect URIs registered for `https://app.1m8.ai` and `https://dev.1m8.ai`; audience External, publishing
  status In production; branding home `https://1m8.ai/`, privacy `/privacy/`, terms `/terms/`. A host needs only
  server config: copy `gmail_client_id` and `gmail_client_secret` (collection `server_config` in
  `internal_documents`) from production host to host, never through a terminal or chat, and set
  `CONNECTIONS_PUBLIC_ORIGIN`. Dev got its copy this way on 2026-12-14. A new public origin (another host name) is the
  only change that needs Google Cloud again: its callback must be added to the client.
- **Sample calendar** (development and test hosts only): stands in for Google with its ids, `updated`, sync tokens and
  deleted events, stored beside the account. Its view in Settings plays the part of Google Calendar: add, change or
  delete an event there, then **Sync now**.

## Routes

All under `/v1/integrations/organizations/:orgId/google-calendar`, signed in, with the switch, CSRF on writes, and
always the caller's own account: `GET` (state), `POST` (connect: `{ mode: google|sample, events: mine|all }`),
`PATCH` (`{ events?, enabled? }`), `DELETE` (disconnect), `POST /authorize`, `POST /sync`, and for the sample calendar
`GET|POST /sample/events`, `PATCH|DELETE /sample/events/:eventId`. The OAuth callback is
`/v1/integrations/google-calendar/oauth/callback`; its single-use state names the organization and person, and the
session must be theirs.

## Not built

Google push notifications (changes arrive on the two-minute timer), pushing our changes the moment they are saved
([optimization backlog](../optimization-backlog.md#google-calendar-sync-reconciles-a-year-of-schedule-on-every-pass)),
repeating events, changing who is on an event from Google, a "put it back" for events deleted from the calendar, and
reading a person's other Google calendars as busy time for appointment slots.

Run `tests/google-calendar.test.ts` for changes here.

## How far back

Each connection keeps `pastDays`: a number of days (30 by default) or `"all"` (from 2000). The window starts at
midnight UTC that many days back. Settings shows it as a field you type in ("45 days", "3 months", "forever") or
pick from. A wider window sends our older events on the next sync on its own; events made in Google before the
window was widened come in only with a full resync (`POST /sync` with `{ full: true }`), which drops the sync tokens
and reads every calendar from the start of the window. Settings offers Resync after a widening. Narrowing removes
nothing from Google: events that fall out of the window stay there as they were.
