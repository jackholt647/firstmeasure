# Weather

Two things, each with its own switch: **storms** (which houses hail fell on, on the canvassing map and wherever a house is
shown) and the **forecast** (what the weather will be at each job, for Scheduling). A third, older thing lives in the same
folder: the paid historical weather report a customer orders for one address (`weather/reports.ts`, `weather/pdf.ts`,
`weather/README.md`). It shares only the reader of NOAA's files.

Server: `public/v1/weather/`. Browser: `public/libraries/platform-weather/`.

## Switches

| Flag | Parent | Turns on |
| --- | --- | --- |
| `weather.storms` | `canvassing.app` | The storm layer and strip, hail on doors, storm alerts, the storm data, actions and widgets |
| `weather.forecast` | `platform.scheduling` | The forecast in Scheduling, work limits, the forecast data and widget |

Both are off until somebody turns them on for a company. Off means gone: no button, no setting, no widget in a picker, no
suggestion, no automation offered, no data or action listed for the assistant, and the routes answer `weather_disabled`.
Ask `weatherOn(orgId, "storms" | "forecast")` or `requireWeather` (`weather/access.ts`); never read the flag another way.
In the browser, ask `FirstMateWeather.on("storms")`.

Within a view a person can also put the storm layer away; that is a view preference, not a switch.

## The hail grid

NOAA publishes, every two minutes, the largest hail its radars saw in the last 24 hours, for every 0.01 degree (about 0.6
mile) of the country (MRMS "MESH"). Public, free, every day since 2020-10-14.

- A **storm day** runs from 12:00 UTC to 12:00 UTC (early morning in the United States) and is named by the date it starts
  on. One evening's storm is one day, not two.
- `grid.ts` cuts the country into one-degree **tiles** named by their south-west corner: 102 x 102 cells, one byte each,
  0.02 inch a step, row 0 the northernmost. The extra row and column on each side mean a tile is drawn smoothly and read
  between cells without its neighbours. Each also has a 10 x 10 summary for a view of a whole state.
- `removeSpecks` drops radar mistakes: patches too small for their own peak, or small with no smaller hail around them.
  Checked against four storm days of April 2026: of 447 reports of one inch or more, radar shows hail within 1.5 miles of
  389, and removing specks lost none of them.
- **Hail at a house is an estimate.** At the exact spot radar and reports agree about two times in three; within 1.5 miles
  nine times in ten. So a house always carries both `hail_in` (on it) and `near_in` (within `near_miles`), and the largest
  hail somebody reported nearby. Copy says "about 1.4 in", never that a roof is damaged.
- NOAA's files are 16-bit pictures. Read them with `decodeMrmsGrib2`; the plain greyscale conversion keeps 8 bits and turns
  every size into 0.89, 1.9 or 2.91 inches (the bug the `complex` and `comprehensive` report tiers had until GP-777; the `history` tier customers order
  does not read the grid).

Reports of hail, wind and tornadoes are what people on the ground sent the National Weather Service, and warnings are its
own; both come from the Iowa Environmental Mesonet's archive. Wind and tornadoes are pins and outlines, never painted:
nobody measures them house by house.

## Stored data

`storm_store.ts` (`weather_days`, `weather_hail_tiles`, `weather_storm_reports`, `weather_warnings`, `weather_forecasts`).
It is public data, the same for every company, and names none. What a storm means to a company (doors, customers) is worked
out when it is read, never stored. Six years are under 250 MB.

One table names companies: `weather_storm_alerts`, which branch was told about which day, at what size and how often. A
day's `told_version` is the version of its hail that companies were last told about.

## Daily update

`ingest.ts`, run by the platform worker's `weather-storms` job once a minute: the day that is going on is read again every
half hour, a finished day once, reports hourly, and history fills in from the newest day back (about an hour and a half for
all of it, once). One download at a time per source. `dueWork` decides and is pure. It runs where the platform has its
database; `WEATHER_INGEST=on|off` overrides, `WEATHER_HISTORY_START` shortens the history. No key is needed, nothing about
any company is ever sent, and the `User-Agent` stays generic. After each hail read it tells companies ("Alerts").

## Reading storms

Every place reads through `weather/storms.ts`, so the same house has the same hail everywhere:

- `stormsInArea({ box, from, until, min_in, kinds })`: the storms over an area, newest first.
- `stormTiles({ box, day | "all" })`: the picture. `stormOutline`: what becomes a territory. `stormReports`: the pins.
- `hailHistory(points, window)`: what fell on each of up to a thousand houses. Houses in the same square degree share
  their tiles, so a street costs what one house costs. Never ask house by house in a loop.
- `stormCoverage()`: how far back storms are known. While history is still filling in, say so.

## Alerts

`weather/alerts.ts` `tellStorms`, after each hail read. A company with `weather.storms` on is told when hail of at least
`damage_from_in` fell on its doors (not archived, not do-not-knock), its territories (not the no-knock ones) or the houses
of its past customers (`company_places.ts`: sold projects whose place is known; hail from before their last job was sold
fell on the old roof and does not count). Telling is one work event per branch and
storm day, `weather.storm.hit`:

`{ day, live, peak_in, doors_hit, customers_hit, territories: [{ id, name }], place, branch_id, times_told, before_in,
manager_ids }` and the words a notice uses, `size`, `headline` and `summary`, in the company's units.

- A day going on may tell a branch once more, when its hail has grown by half again. A finished day never repeats itself.
- Only the storm days of the last 48 hours are looked at, so loading history tells nobody.
- Who is told, how and from what size is the organization rule "Tell canvassing managers when hail hits" (config library
  `automation_rule_default/platform_tell_storm_hit`), changed in Settings › Automations. There is no other setting. The
  notice goes to `manager_ids`, everybody with `manage_canvassing` who sees the branch: roles are a company's own words, and
  an owner may have none that says manager. With nobody there it does not fire (an empty audience would be everyone). The
  notice opens Canvassing with the storm picked (`?storm=<day>`). Nothing goes to a homeowner. The rule is judged when a
  branch is told: one raised to 1.5 in misses a storm first told at 1.1 in that ends at 1.6, since that is not half again.
- With storms off the event, the rule and the notification setting are not listed (`capability` on the event definition).
- It asks once for everybody which companies have doors near the hail, then reads those. The worst hail day of 2022 to 2026
  (169 square degrees of damaging hail) over 934 companies, 31,000 projects and 119,500 doors: 8 s the first time after
  a start with every company switched on, 5 s after that, 2.6 s with one company on, 1 ms when there is no new picture
  (December 2026, on a busy machine).

## Published data

Provider `weather` (`weather/publication.ts`). Reads only, for people, the assistant, widgets and the API; refused with
`weather_disabled` when the switch is off, and each shows only what the person may see (branches, `view_projects`).

| Data | Answers |
| --- | --- |
| `weather.storms` | Without an area, the storms that hit the company, with doors, customers and territories hit. With one (`territory_id`, `project_id`, `lat`/`lng`/`miles`, `bbox` as `south,west,north,east`), whatever fell there. `day` with `outline` adds shapes whose `polygon` goes into `canvassing.territory.save` as it is; over 10 square miles `to_knock` is the hardest-hit part a team can knock |
| `weather.house_history` | Every storm at a project, contact, door, address or point |
| `weather.customers_hit` | Past customers hit since their last job was sold, with `total` and `with_phone` counted for the reader. Says a phone number exists, never the number |

The assistant's recipe is the how-to `work_hail_storm`. Its suggested questions are config library data
(`guided_tab_faqs/portal.canvassing`, `guided_tab_faqs/portal.crm`), each offered only while `stormFacts` says it has an
answer.

## Routes

Under `/v1/weather/organizations/:orgId`, for a signed-in person of that company with the switch on. They only read.
`bbox` is `west,south,east,north`; `from`/`until` are storm days (default: the last 24 months).

| Route | Answer |
| --- | --- |
| `GET /storms?bbox&min_in&kinds&from&until` | `{ storms: [{ day, live, version, peak_in, square_miles, reports: { hail, wind, tornado }, largest_report_in, strongest_gust_mph }], coverage: { from, until, complete, updated_at }, hail: { bands, show_from_in, damage_from_in, near_miles } }` |
| `GET /storms/tiles?bbox&day&v` | `{ day, detail: "fine" or "coarse", size, inches_per_step, tiles: [{ lat, lng, max_in, cells }] }`. `day` may be `all`; `cells` is base64 of gzip of `size * size` bytes. Pass the storm's `version` as `v` and the browser keeps it. |
| `GET /storms/outline?bbox&day&min_in` | `{ outlines: [{ polygon: [{ lat, lng }], square_miles, peak_in }] }`, largest first |
| `GET /storms/reports?bbox&day&kinds` | `{ reports: [{ id, at, kind, magnitude, lat, lng, place, reporter, remark }], warnings: [{ id, kind, issued_at, expires_at, hail_in, wind_mph, polygons }] }` |
| `POST /storms/history { points: [{ id, lat, lng }], min_in, from, until }` | `{ places: [{ id, storms: [{ day, live, hail_in, near_in, report }], worst }] }` |
| `POST /forecast { places, from, until }` | See "Forecast" |

Access is declared in `weather/route-access.ts`; nothing under `/v1/weather` but `/ping` answers a stranger. A paid report
opens for the company whose project it was ordered for, and is "not found" to any other.

## Defaults are data

Config library `weather_defaults/default` (`weather/defaults.ts`): the hail bands (size, name, colour), from what size a
storm is shown, from what size it counts as damaging (outlines, counts and alerts start there), how near is near, and the
work limits. Never write a hail size, colour or limit into code: the server sends the bands with the storms.

## Forecast

`POST /v1/weather/organizations/:orgId/forecast` with `{ places: [{ id, project_id } | { id, lat, lng }], from, until }`
(up to 100 places) answers:

```
{ updated_at, attribution, places: [{ id, time_zone, days: [{
  date, condition, high_f, low_f, rain_chance, rain_in, wind_mph, gust_mph,
  night: { condition, rain_chance }, alerts: [{ id, event, severity, starts_at, ends_at }],
  limits: [{ id, reason }], hours: [{ at, temp_f, rain_chance, gust_mph, condition }] }] }] }
```

`condition` is one of `clear partly_cloudy cloudy fog rain storms snow ice wind`. A value a provider does not give is null and
shown as nothing. Days past the forecast are left out: no forecast is never shown as good weather. `hours` come with today
and tomorrow. `limits` are the work limits that day reaches, with a reason a person can read ("Gusts 38 mph"). A limit
warns; it never blocks, moves or cancels anything.

## In the browser

`public/libraries/platform-weather/`, loaded when first needed (never at page start). Everything hangs on
`window.FirstMateWeather`; a place that shows weather mounts a piece and passes data, it never draws its own.

| Piece | File | Use |
| --- | --- | --- |
| Reading, sizes and words | `weather.js` | `on(feature)`; `storms(orgId, { bbox, ... })`, `tiles`, `outline`, `reports`, `history(orgId, points)`, `forecast(orgId, ...)`: one request for the same question asked twice, with the last answers kept; `band(inches)` `{ name, color, from_in }`; `size(inches)` "1.4 in" in the person's units; `dayLabel(day)` |
| The hail on a map | `storm-layer.js` | `stormLayer({ map, orgId, onStorms, onLoading })` gives `{ show(day or "all" or null), setMinimum(inches), storms(), hailAt(latLng), setInsets, destroy }`. One canvas under the pins, smooth between cells, faded in and out, redrawn from what it already has while the map moves. Fainter at street zoom, where the houses matter |
| Every storm in view | `storm-strip.js` | `stormStrip(host, { storms, coverage, selected, minimum, count, onSelect, onMinimum, actions })`: a time line of the storms, their sizes, the legend, and what the host can do with the picked one |
| What fell on a house | `house-storms.js` | `houseStorms(host, { orgId, point or history, limit })`: the largest, then the others by date |
| A day's forecast | `forecast.js` | `day(host, day, { density: "icon" or "chip" or "row" or "full" })`, `week(host, days)` |

Pieces lay themselves out by their own width (container queries), take colour from the `--fm-*` tokens and hail colour from
the bands, animate every appearance and change, and respect `prefers-reduced-motion`.
