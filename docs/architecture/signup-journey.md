# Signup journey and the Signup Suite

GP-263. How an organization's way in is recorded, layer by layer, and the
development tool that launches test organizations at any layer.

## The layers

A new customer passes through layers, and each one hands a dataset to the
next. Each layer can see everything above it.

| Layer | Starts from | Recorded |
|---|---|---|
| **Incoming** (ad, website) | - | the incoming dataset: named *sources* and loosely typed *variables* (`ad.id`, `ad.variant`, `site.path`, ...) |
| **Signup** (the signup workflow) | the incoming dataset | each variable the signup sets (`signup.use_case`, ...), each flag it changes, with times |
| **Configuration** (the app as it is turned on) | the signup's variables and the full flag state when signup closed | every later flag change |
| **Setup** (setting the app up) | the configuration | each guided setup started and finished, with its selections |

**What a layer does is code.** Signup pages, setup workflows and whatever
sets flags decide everything; there is no central algorithm that turns
answers into flags. The platform's job is only the **record**: it keeps what
each layer received and did, so any organization's path can be read back
even after the preset or configuration it came from is gone.

## The record (`public/v1/signup-journey/`)

One journey per organization (`signup_journeys`, a SQL store like guided
experiences) and an append-only event list (`signup_journey_events`):

- `organization.created`: the starting flags and offered apps.
  `platform/storage.ts` records it in `createOrganization`.
- `signup.started` (`startSignup`): the incoming dataset and the flags at
  that moment (`start_state`).
- `variable.set` (`setSignupVariables`): one per changed signup variable.
- `flag.changed`: **every** change to the organization's stored app flags or
  the flag console's overrides, whoever made it. `saveGlobal` and
  `mutateGlobal` compare the flags before and after any write that names them
  (or replaces the whole document) and record each change with its source
  (`history/source.ts`: person, agent, system, the Suite's preset). Code that
  sets flags never records anything itself; it calls the ordinary writers.
- `signup.closed` (`closeSignup`): the signup variables and the full flag
  state (`stored`, console `overrides`, `effective`, `app_offers`) as
  `close_state`. The first close is kept; closing again changes nothing.
  Finishing the onboarding wizard closes signup, as does the end of a
  sandbox workflow (`devbar.js`), and so can a signup page
  (`ctx.journey.close()`) or `POST /v1/signup-journey/organizations/:orgId/close`.
- Setups are not copied: `readJourney` reads guided experience progress
  (`listOrganizationProgress`), which every setup already records.

Recording never fails the work it records: the storage hooks catch their own
errors. The record is not development-only; production organizations get it
too. It answers no question for the platform: nothing reads a journey to
decide behavior.

Routes (`/v1/signup-journey`, the signed-in person in their own
organization, `manage_company_settings`; writes need CSRF):
`GET /variables`, `GET /organizations/:orgId`,
`POST /organizations/:orgId/variables` (`{variables: {key: value | null}}`),
`POST /organizations/:orgId/close` (`{reason}`).

## Variables are loose

`signup-journey/variables.ts`. A variable is a key (`a-z0-9_.-`) and any
JSON value. **Assume any variable may be missing or of another type.** Read
with the helpers (`variable`, `hasVariable`, `variableText`,
`variableNumber`, `variableBoolean`, `variableIs`), never with a raw
comparison: `variableIs(vars, "ad.variant", 3)` is true for `3` and `"3"`
and false when there is no `ad.variant`. In a signup page, `ctx.journey`
does the same (`get`, `has`, `is`, `set`, `close`; signup variables first,
then incoming ones).

**Declare what you read** in `signup-journey/declarations.ts` (key, layer,
description, an optional hint and example). Check whether the key exists
first; add it if not, then use it. Declarations describe and never refuse:
the website may send a variable before any code reads it, or the other way
round, and the Suite lists undeclared keys so they can be declared or
cleaned up. `GET /v1/signup-journey/variables` publishes them; app flags are
already published by the capability registry.

## Signup Suite (development)

A fork of the [signup sandbox](../signup-sandbox-spec.md) that leaves the
sandbox as it is. It covers signup to setup; the incoming layer is typed in
by hand until the website sends it (a tracking token later).

- **Presets** are config library entries of kind `signup_suite_preset`
  (`config-library/kinds/signup_suite_preset.ts`), one layer each:
  `incoming` (sources and variables), `signup` (also the signup's variables,
  the flags it set, the offered apps and other settings it left, by dot path
  into the organization's global data, such as `app_placements` and
  `app_groups`, never flags, offers or money) and `configured` (also guided
  setups finished with their selections, synthetic data from
  `development/synthetic-data.ts`, and published setup actions). `based_on`
  names an earlier preset to start from, so a variant is only its
  difference. `workflow_id` is the sandbox configuration the organization is
  made from. Save presets with the CLI, from an instance in the Suite
  ("save as preset"), or in code by exporting the snapshot.
- **Launch** (`POST /v1/signup-suite/launch`,
  `{layer, preset_id?, workflow_id?, incoming?, signup?, setup?, label?, organization?}`;
  the launch's own data is laid over the preset chain):
  - `signup`: the organization is made from the configuration, signup starts
    with the incoming dataset, and the person walks the configuration's
    signup stages;
  - `org`: also lays on the signup's variables and flags and closes signup,
    landing in the app as it is right after signup;
  - `configured`: also finishes setups, makes synthetic data and runs setup
    actions, landing in a set-up app.
  Flags set by a launch are recorded with the source
  `signup_suite:<preset id>`.
  - `organization` (`org` and `configured`): `name`, the organization's own
    name instead of a random one. Names are unique: a name in use (compared
    without case or extra spaces) gets " 2", " 3"..., and the response's
    `org_name` and `name_suffixed` say so. `logo`
    (`{filename, content_type, data_base64}`, at most 4 MB) is stored where
    the onboarding wizard's branding page stores it (`portalUploadLogo`:
    `branding.logo`), and `colors` (`primary`, `secondary`), read from it in
    the browser with `libraries/logo-colors` (the wizard's reading), become
    the brand colors, so the theme follows the logo as after a real signup.
  - **Company profile and trades** (`configured`): `setup.synthetic.profile`
    names a company profile and `setup.synthetic.trades` turns each trade
    (`roofing`, `gutters`, `siding`) on or off, any combination including
    all off; left out, the default profile with every trade on. Profiles are
    data in `signup-suite/company-profiles.ts` (one now,
    `roofing_with_subs`, "Roofing company — subs for gutters and siding");
    another profile is another entry. Both are passed to
    `generateSyntheticData`, which builds the company for them; a preset may
    store them, and a launch's own trades are laid over the preset's one by
    one.
  - **Nothing left to play** (`configured`): after setups, synthetic data and
    setup actions, every guided experience (setups, tab tours, tutorials,
    announcements) is recorded as finished for the organization and for every
    user it has (`finishEveryGuide`, [guided experiences](guided-experiences.md)),
    whether or not they could see it today, so opening any tab plays nothing.
    No completion action runs and no event is recorded. Apps the
    organization was only offered still show their welcome until started: a
    preset that wants every app on sets `signup.app_offers: []`.
  **The launch page** is one sheet, laid out by its pane's width (container
  queries), with everything used every time in view at 1440x900: a switch for
  the three kinds (Into the signup flow, As a new org, Fully set up, which is
  the default), the kind's presets as compact pills starting on the one tagged
  `default` (the Fully set up default is `demo_roofing_company`, the demo
  roofing company: every offered app started, all synthetic categories), the
  Organization (name, logo by click or drop, colors read from it) and the
  Sample company (profile, trades) side by side, and a one-line summary
  beside Launch ("Roofing company · Roofing, Gutters, Siding · ~424 projects ·
  about an hour to build · tutorials off · …"). The plan is behind Details;
  the configuration, label, incoming and signup data, flags, offered apps,
  setups and sample data parts are under one closed Advanced. `POST
  /launch/plan` returns `preview` for a Fully set up launch (profile, trades,
  `projects` from `planDemoHistory`, `minutes` at about 8 s a project) for the
  summary. Launch opens the organization in a new tab and leaves the Suite
  tab as it was (GP-280), showing what was launched; Open on an instance also
  opens a new tab.
  **Sample data progress.** A Fully set up launch's demo history takes about
  an hour after the organization opens. The Suite shows its progress (done
  of total, minutes left from the pace so far, stopped with Resume, Retry
  failed steps) on the launched panel, the Launch tab's recent launches, the
  Instances list (`demo_history` on each configured row) and the instance,
  read from `GET /instances/:id/demo-history` every 5 s while the page is
  seen and only while it runs. "Open when the sample data is ready"
  (remembered) makes the new tab a holding page with the same progress that
  goes to the portal when the run ends. Inside the organization,
  `libraries/demo-history-notice` (loaded by `portal/index.php` only where
  the sandbox is available) puts "Still building sample data, don't edit yet"
  with progress in the portal's attention bar (a PlatformBanners client
  source), then "Sample data ready" briefly, or "Sample data stopped". It
  reads `GET /v1/signup-sandbox/development/demo-history` on
  `PlatformAttention.every`; an organization that is not a sandbox test
  organization gets nothing after the first read, and a sandbox organization
  with no run yet keeps looking every 30 s for ten minutes after the page
  opened (the run starts once the launch's background setup is done). No
  stream.
  **The launch answers at once.** `POST /launch` returns as soon as the
  organization exists and its owner is signed in; a Fully set up launch's
  setup (setups, the demo company, starting the history) goes on in the
  background (`launch(input, { background: true })`) and is recorded on the
  instance as `suite.setup` (`running`, then `complete` or `failed` with its
  error). `GET /instances/:id/demo-history` returns it as `setup` beside
  `history`, so the launched panel, recent launches and the holding page show
  "Setting up the company…" before the history's own progress. A setup lost
  to a restart is judged failed after 30 minutes. This replaced a launch that
  did the setup inside the request and timed out (504) under load.
  **Ready demo companies** (`signup-suite/pool.ts`). So a Fully set up launch
  does not wait an hour, the Suite keeps finished demo companies ready: for
  each target (now one, the preset tagged `default` at the `configured`
  layer, with the default profile and every trade on), `size` of them (default
  2, 0 to 5, a setting stored with the pool). The pool is the platform
  configuration document `signup_suite_pool` (entries by instance id with the
  target's key and when each was built or claimed, and a lease), changed only
  through `mutatePlatformConfiguration`, which is locked.
  - *Matching.* A launch's key (`poolKey`) is a hash of what its organization
    is made of: workflow, incoming and signup data, setups, steps, and the
    synthetic company, categories, profile and trades, normalized so the
    Suite page's body and the bare preset agree. Organization name, logo,
    colors and label are not in it. Only a launch whose key matches a target
    claims; any other choice is built live, and the summary beside Launch says
    which ("a ready company: opens in about a minute" or "no ready company for
    this choice, building: about an hour").
  - *Claim.* `claimPoolOrganization` takes the oldest ready entry inside the
    lock, so two launches never get the same company. The launch then applies
    only its own choices: the organization name (`patchOrganization`, which
    everything reads live, documents included), logo and colors, the launch
    time, and signs in as its owner (already John Doe, Owner, in every
    department). It then starts a refill in the background. Known limit:
    signed document versions are stored whole and keep the name the company
    was built with.
  - *One build at a time.* `refillPool` (the restart sweep runs it every two
    minutes; Refill in the Suite runs it at once) holds a lease, removes
    expired, failed and vanished entries (deleting their organizations) and
    claimed entries older than a week, and starts one build only when no pool
    build is running and no other Suite demo history is running. A launch
    that does not match is never made to wait for the pool.
  - *Age.* A ready company older than 24 hours (from its history's start) is
    expired: never handed out, deleted and rebuilt. Rebuilding was chosen over
    shifting its dates because the dates live in append-only and sealed
    stores (document revisions, signed versions, project history, ledgers)
    that are never edited.
  - *Visibility.* A pool company is nobody's launch: it is left out of
    Instances and recent launches until claimed, then listed as launched at
    the claim. The Launch rail's "Ready demo companies" card shows each
    target's ready and building counts (with the build's progress), the size
    (Keep) and Refill: `GET /pool`, `POST /pool/refill`, `POST /pool/size
    { size }`; `/state` carries the same summary as `pool`, and `POST
    /launch/plan`'s `preview.pool` says how many are ready for that choice.
    The card polls `/pool` every 30 s only while something builds.
- **Instances** (`GET /v1/signup-suite/instances[/:id]`): each launched
  organization with its journey, its setups and its flags now;
  `POST /instances/:id/snapshot` saves what it went through as a preset at a
  layer; `POST /instances/:id/open` signs in as it again.

- **From the dev console** (`libraries/dev-console/sections/signup-suite.js`;
  on a phone: shake, then "Open the full dev menu"): launch at a layer from
  a preset, or switch to a recent Suite organization. The launch's session
  cookies replace this page's, so the phone app's web view switches to the
  new organization too; nothing signs out first.

The Suite's routes are development-only and guarded like the sandbox's
(`signup-suite/api.ts`). Run `tests/signup-journey.test.ts` and
`tests/signup-suite.test.ts` for changes here.
