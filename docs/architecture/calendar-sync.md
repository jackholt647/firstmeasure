# Calendar sync: Google, Outlook and Apple

A person can keep their FirstMate schedule in step with Google Calendar, Outlook and Apple Calendar, both ways, and
can connect any or all of them at once. Each is a built-in connection in **Settings › Connections** with its own
organization switch (`platform.google_calendar`, `platform.outlook_calendar`, `platform.apple_calendar`, all under
`platform.connections`).

All three run one engine, `public/v1/integrations/calendar-sync.ts`. What the sync does (what goes out, what comes
back, the calendars and their board, conflicts and refusals, how far back, the sample calendar) is described once in
[Google Calendar sync](google-calendar-sync.md) and is the same for every service: read that first. This page covers
what differs.

## The engine and its providers

A service is a `CalendarProvider` (`calendar-sync.ts`): its id, names, switch, storage kinds, how it signs in
(`oauth` or `password`) and a `client()` that does the remote calls. Each client speaks the engine's event shape
(Google's: `summary`, `description`, `start`/`end` as `dateTime` or `date`, `extendedProperties.private`, `status`,
`recurrence`) and translates to its service; the engine never knows which service it is talking to. Add a service by
adding a provider and a client, never by branching in the engine.

| | Google | Outlook | Apple |
|---|---|---|---|
| File | `google-calendar.ts` | `outlook-calendar.ts` | `apple-calendar.ts` |
| API | Calendar API v3 | Microsoft Graph v1.0 | iCloud CalDAV |
| Sign-in | OAuth, `calendar.app.created` | OAuth, `Calendars.ReadWrite` | Apple ID + app-specific password |
| Storage kinds | `google-calendar*` | `outlook-calendar*` | `apple-calendar*` |
| Event ids here | `gcal_…` | `ocal_…` | `acal_…` |
| Source of events made there | `google_calendar` | `outlook_calendar` | `apple_calendar` |
| Our private data | extended properties | single-value extended property | `X-FIRSTMATE` property |
| Changes read with | sync token | calendar view delta link | `sync-collection` token |
| Calendar color | event `colorId` | calendar `color` (nearest of Outlook's presets) | calendar `calendar-color` |

Routes are the same for each, under `/v1/integrations/organizations/:orgId/<service>` (`google-calendar`,
`outlook-calendar`, `apple-calendar`), registered by one loop in `integrations/api.ts`; Apple adds
`POST /password` (a new app-specific password) and has no OAuth callback. Each service has its own platform worker lane
(`src/platform_worker.ts`, `integrations/jobs.ts`). A link's remote id is still stored as `googleId` and its origin as
`google` for every service: they are storage names, not meanings. The schedule layer default
(`google_calendar` on `schedule_layer`) applies to every service.

An event made in one service comes onto the schedule and then goes out to the others like any other event. An event
made in one service is never brought in again from another: an unlinked event that carries a FirstMate id is skipped.

## Outlook

- **Microsoft app.** Sign-in uses the platform's Microsoft Entra app: server config `outlook_calendar_client_id` and
  `_secret`, or `microsoft_client_id` and `_secret`, plus `CONNECTIONS_PUBLIC_ORIGIN`. The app is registered for
  "accounts in any organizational directory and personal Microsoft accounts" (the `common` endpoints), with the
  delegated Graph permissions `offline_access`, `User.Read` and `Calendars.ReadWrite`, and the redirect URI
  `<origin>/v1/integrations/outlook-calendar/oauth/callback` for each host. Without it Settings offers only the sample
  calendar or says sign-in is not set up. A platform administrator enters the keys on the provider keys page
  (`/v1/integrations/provider-keys`, "Microsoft (Outlook)"), which never shows them again.
- **The app (2026-12-21).** "FirstMate" in the Entra directory of Jack's Microsoft account, application (client) ID
  `7cb433db-fe63-4889-a3a2-96082eed69e5`, any Entra tenant plus personal accounts, redirect URIs for `app.1m8.ai` and
  `dev.1m8.ai`, delegated `Calendars.ReadWrite`, `offline_access`, `User.Read`. No verified publisher yet.
- **A certificate, not a secret.** The app proves itself with a certificate (an RFC 7523 client assertion, RS256,
  `x5t` thumbprint) when server config has `microsoft_client_certificate` and `microsoft_client_key`; it wins over a
  secret. The key is made on the host with openssl and written straight to `server_config`, never printed; only the
  public certificate is uploaded to the app in Entra (Certificates & secrets). Dev's certificate (thumbprint
  `8A3BB739…107F`, "FirstMate dev server") was made 2026-12-21 and expires 2028-12-20. Production gets its own the
  same way when Outlook is released there. Nobody copies a key or secret by hand.
- **Business accounts.** Most work tenants let a person consent to an app only if its publisher is verified (a
  Microsoft partner account linked to the app). Until then a work account may need its administrator to approve the
  app; personal Outlook.com accounts work either way.
- **Its own calendars.** Graph has no scope limited to calendars the app made, so FirstMate asks for
  `Calendars.ReadWrite` and only ever touches the calendars it made, by id. A calendar of the same name left from an
  earlier connection is reused.
- **Reading changes.** Each calendar is read with `calendarView/delta` over the sync window; the delta link is kept as
  the token, with the time it was taken, and dropped after seven days for a full read. A removed entry is checked with a
  read before it is treated as deleted. Bodies come back as text (`Prefer: outlook.body-content-type="text"`); one
  Outlook turned into HTML is read as text. Times are written and read in UTC. Inserts carry a `transactionId` so a
  retry does not make a second event.

## Apple

- **No OAuth.** Apple offers no sign-in a server can use for iCloud Calendar; an Apple developer account does not
  change that. A person makes an **app-specific password** for FirstMate at account.apple.com (Sign-In and Security ›
  App-Specific Passwords; it needs two-factor authentication, which every current Apple ID has) and types it, with
  their Apple ID, into Settings. The password is kept with the other connection credentials, never shown again, and
  is masked in session replays. If they revoke it, the connection says sign-in was refused and offers Sign in again.
- **CalDAV.** The calendar home is found from `caldav.icloud.com` (current-user-principal, then calendar-home-set) and
  only `https://*.icloud.com` is ever called. Calendars are made with `MKCALENDAR` and renamed or recolored with
  `PROPPATCH`; events are `.ics` files written with `If-None-Match: *` (new) or `If-Match` (changed), and changes are
  read with `sync-collection` then fetched with `calendar-multiget`. A token iCloud no longer accepts is a full read.
- **Editing an iPhone's event.** A change from FirstMate rewrites only the summary, notes, location, times, status and
  `X-FIRSTMATE` of the event; alarms, attendees, time zones, Apple's own properties and overrides of single occurrences
  stay as the device wrote them, and `SEQUENCE` goes up. Times with a `TZID` are read in that zone; floating times in the
  organization's.

## Sample calendars

Every service offers a sample calendar on development and test hosts, the same way as Google's: it stands in for the
service, and its view in Settings plays the part of that service's calendar.

Run `tests/calendar-providers.test.ts` and `tests/google-calendar.test.ts` for changes here. The provider tests run the
Outlook and Apple clients against small stand-in Graph and CalDAV servers (`OUTLOOK_GRAPH_TEST_ROOT`,
`APPLE_CALDAV_TEST_ROOT`, honored only under `NODE_ENV=test`).
