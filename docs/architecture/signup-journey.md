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
  **Master company and copies** (`signup-suite/master.ts`). So a Fully set up
  launch does not wait an hour, the Suite keeps one finished **master**
  company per target and every matching launch is a **copy** of it, made in
  bulk in about a minute ([Copying an organization](#copying-an-organization)).
  The one target today is the preset tagged `default` at the `configured`
  layer, with the default profile and every trade on. The masters are the
  platform configuration document `signup_suite_master` (entries by instance
  id with the target's key and the generator version, the last sweep's
  outcome and a lease), changed only through `mutatePlatformConfiguration`.
  Copies need PostgreSQL (`copySupported`); elsewhere every launch builds
  live.
  - *Matching.* A launch's key (`masterKey`, `v2.` keys since 2026-12-07) is
    a hash of what its records are made of: the signup workflow and the
    synthetic company, categories, profile and trades, normalized so the
    Suite page's body and the bare preset agree. Switches, settings,
    variables, setups and steps are not in it: a copy is given them as they
    stand at launch (*Configuration at launch*), so editing a preset never
    orphans a master. A master built under the old key (the whole plan,
    `legacyMasterKey`) still serves a launch whose old key it matches.
    Organization name, logo, colors and label are not in it. Only a launch
    whose key matches a ready master is copied; any other choice (other
    presets, trade mixes) is built live, and the summary beside Launch says
    which ("copies the master: opens in about a minute" or "no master for this
    choice, building: about an hour"; `POST /launch/plan`'s `preview.copy`).
  - *The copy.* `launchCopy` records the instance at once (`suite.copy` names
    the master, `suite.setup` is `running`), copies the master's organization
    with `copyOrganization` (a new org id, a new owner login with the
    instance's sandbox email, every other person a new unique email), then
    applies only the launch's choices: the name (`patchOrganization`, which
    everything reads live) and the logo and colors. Dates stay as built. The
    owner is already John Doe, Owner, in every department, as the master was
    built. A copy that fails is deleted. `POST /launch` answers at once with
    `copied: true` and no session; the holding tab says "Copying the master
    company…" and, when `setup` is `complete`, signs in through `POST
    /instances/:id/open` (which refuses a copy still being made and every
    master) and opens the portal. The copy's time is kept on the instance
    (`suite.copy.ms`, `rows`, `objects`, `seconds`).
  - *Configuration at launch.* A master keeps the configuration it was built
    from (`suite.master.config`, `launchConfigState`: the workflow's switches,
    settings and scope flags as `workflowConfigState` computes them, the
    preset's signup layer, its setups and steps), and a copy records the
    launch's own (`suite.copy.config`). When the copy is made,
    `applyConfigChanges` writes only what differs: changed switches, settings
    and scope flags, offered apps and signup variables if they changed, and
    the setups and steps the master did not run, as the owner. So what the
    demo company turned on for itself stays, and a switch edited in the MVP
    configuration is in the next copy about a minute later. What it did is
    `suite.setup.config_changes`. Limits: a setting the configuration stops
    naming keeps the master's value, and what a workflow writes only when a
    company is created (terminology, role app options, its own setup steps)
    waits for a rebuild. A master built before 2026-12-07 has no
    configuration kept, and its copies are given nothing.
  - *Demo company setup at launch.* The demo company's setup is
    configuration the demo history does not depend on: its boards and the
    exits between them, CRM results, lead sources, intake rules, referral
    partners and dashboards (`development/demo-company/setup.ts`, from
    `board.ts`, `exits.ts`, `crm.ts`, `dashboards.ts`). Every copy runs it
    from the current code when it is made (`applyDemoSetup`, before
    *Configuration at launch*), so a pipeline or source change reaches the
    next launch without rebuilding the master. Each step adds what is
    missing and updates what differs (a board is saved only when its
    stages, bindings, triggers or timers differ, compared without key
    order), so a second run changes nothing. Then each demo source's leads
    (`DEMO_SOURCE_LEADS`, the four Free inspection web form leads) arrive
    through `receiveLead` (`seedDemoSourceLeads`), with stable request ids so
    a retried copy makes no more. What it did and how long it took is
    `suite.copy.demo_setup` and `suite.copy.demo_leads` (about 1.5 and 3.5
    seconds in the tests). The board and stage ids the history moves
    projects through are `board-ids.ts`, which is part of the history.
  - *Lead import.* Outside connections are never copied, so the synthetic
    category `lead_import` (a sample Google LSA account and a few email and
    API deliveries, `development/lead-import-samples.ts`) is left out of a
    master and seeded by each copy when it is finished (`suite.copy.seed`,
    result in `suite.copy.lead_import`); a launch built live seeds it itself.
  - *Known limit.* Signed documents keep the name the master was built with:
    a signed version and its PDFs are what was sealed and are copied as
    signed (see the copy's signing rule). Live documents show the new name.
  - *Building and rebuilding.* `ensureMasters` (the restart sweep runs it
    every two minutes; Rebuild in the Suite runs it at once with `force` and
    answers with the outcome) holds a lease, removes failed and vanished
    masters (deleting their organizations), and starts one build when a
    target has no ready master, its master was built by another generator
    version (`generatorVersion`, a hash of the demo-company, demo-history,
    demo-payments and demo-reports code and the company profiles, leaving out
    how a run is started, resumed and watched, which shapes no data, and the
    setup files a copy runs at launch, `SETUP_FILES`), was
    built from other configuration (`configVersion`, a hash of the
    configuration library kinds a new company's records are made from: the
    templates and libraries it is given, not the kinds a copy is given at
    launch; `masterVersion` is the two together), or it was built before the
    last 03:00 America/New_York. Where no demo builder runs, it builds only
    when no other Suite demo build is running; with one, beside them. It
    builds through the ordinary Fully set up launch (`launch(input, {
    master })`, about an hour). The previous master
    is copied meanwhile and retired 30 minutes after the new one is ready.
    Each sweep records what it did (`last_sweep`), so the Suite can say why
    nothing builds. A master is never opened and never written to after its
    build.
  - *The demo builder.* A release restarts the dev web service, and systemd
    stops every process it forked, so histories forked by the web process
    stopped at every release. Each dev web node runs
    `firstmeasure-development-demo-builder` (`development/demo-history/
    builder.ts`, installed and updated by
    `tools/dev-push/host/install-demo-builder.sh` as root, with the web unit's
    environment and `KillMode=process`). While one beats
    (`builder-queue.ts`, platform configuration `demo_history_builder`), a web
    process queues a history there instead of forking it; the builder forks
    the worker from the release `current` names at that moment, and it
    finishes on that code whatever is released. Restarting the builder leaves
    its workers running; its own code changes only when it is restarted. A
    node without a builder (a new pool node) forks as before.
  - *Stopped builds.* Without a demo builder, a dev release stops the build's worker part-way. The
    master is then `stopped` (the card says "stopped at done/total by a
    release, resumes by itself"), and the sweep resumes it from its
    checkpoints itself, as the history sweep does for every launch. A run that
    resumed and was stopped again before it got further is tried again after
    10 minutes, up to 5 times at the same point (`autoResumeDue`); one that
    never gets further is `failed` and so removed and rebuilt. A person's Stop
    is never resumed by itself.
  - *Copies come first.* While a copy runs, demo histories (master builds
    included) pause between projects, and nothing resumes a history or starts
    a master build (`signup-suite/copies.ts`): a launch is a person waiting.
  - *Copies survive restarts.* A copy is a resumable job (see
    [Copying an organization](#copying-an-organization)). The process working
    on it holds a PostgreSQL session advisory lock on a direct connection of
    its own (`signup-suite/copies.ts`); the database drops it the moment that
    process goes. Whether a copy is alive is asked of the database, never of a
    heartbeat the copy writes (on dev a busy copy's heartbeat saves did not
    land). Every process looks 3 s after it starts and every 30 s
    (`resumeStoppedCopies`) for a `running` copy whose lock is free and
    resumes it from its checkpoints (`resumeCopy`), so a launch survives any
    number of releases with no one doing anything. Nothing written is removed
    except on Delete, or when the copy cannot finish (a refusal, or the same
    unit failing three times), and then the launch says which table and why.
    Stop (`POST /instances/:id/copy/stop`) stops it between chunks; Resume
    (`/copy/resume`) continues it; the sweep never resumes a stopped copy.
    Delete stops a running copy first. The launch's logo and colors wait in
    `signup_suite_launch_<instance>` until the copy is done.
  - *Progress.* `/instances/:id/demo-history` carries the copy's progress
    (`setup.progress`: rows written of the rows planned, the table it is on,
    then its files). The Suite and the building tab show it as a bar with
    "Copying projects 1,234 / 5,600", the elapsed time, a moving bar while it
    plans, and the stopped or failed state as soon as it happens.
  - *Visibility.* A master is nobody's launch: it is left out of Instances
    and recent launches, and `/open` refuses it. The Launch rail's "Master
    companies" card shows each target's master (when built, whether by the
    current generator), the build in progress, the last check's outcome and
    Rebuild: `GET /master`, `POST /master/rebuild`; `/state` carries the same
    summary as `masters`. The card polls `/master` every 60 s only while a
    master builds.
  - *Why not a pool.* The pool of ready companies (built one at a time,
    each claimed once) it replaced needed an hour of building per launch, so
    it could not keep up with a launch every ten minutes; its refill also
    answered before deciding and swallowed the reason it did nothing.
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
`tests/signup-suite.test.ts` for changes here, and
`tests/signup-suite-master-postgres.test.ts` for masters and copies.

### Controls (running a demo)

A launched company's view in the Suite has a **Controls** panel, for running a demo
from a window that is not screen shared. Every route acts as the company's owner
(as Resume does) and sets no cookie, so the Suite window stays signed out of it:

- **Mode** (`POST /v1/signup-suite/instances/:id/demo-mode`, `{ demo }`): Dev or Demo,
  stored as `organization.metadata.demo_mode`. Demo hides the development tools in the
  company ([dev console](dev-console.md), "Demo mode"). It is development data, not a
  capability: it ships nowhere and no customer sees it.
- **Issue leads** (`POST /v1/signup-suite/instances/:id/leads`): the dev console's Leads
  generator (`development/synthetic-leads.ts`, through `receiveLead`, so routing and
  the company's `lead.received` rules run): how many, which fields, a source from the
  company's catalog (or, with none, the built-in made-up ones by `builtin:<n>`) or
  random, and a **specific lead** whose typed name, phone, email, address and note are
  used as given (`custom`). Quick buttons issue 1, 3 or 5 random leads. A retry of the
  same form (`request_id`) makes only the leads still missing.
- `GET /v1/signup-suite/instances/:id/controls` answers the mode and the lead options.

## Copying an organization

`platform/org-copy/` copies an organization's data exactly into a new
organization. Development only (`copyOrganization` refuses production); the
Signup Suite's master company is its first user.

- **Clone rules** (`platform/org-copy/rules.ts`) are data in one place: one
  rule per SQL table (`TABLE_RULES`) and per document collection
  (`COLLECTION_RULES`). A rule is `copy` (the default: every row of the
  organization, optionally a `where` that finds them, fresh values for named
  fields), `skip` with why (sessions, tokens, push devices, public links,
  saved cards and autopay, provider and integration state, outboxes, agent
  jobs and schedules, realtime, AI usage and billing, session replay, live
  calls), `unsupported` with why (a store the copy cannot place yet: the
  copy fails while the organization has rows there; none today) or `global` (not an organization's data). A table
  with no rule stops the copy before anything is written, and
  `tests/org-copy-rules.test.ts` fails for any table the code creates or any
  registered collection without a rule, and for a skip without a why. Object
  storage prefixes the copy brings along are `OBJECT_PREFIXES` (media and call
  recordings). Add a rule with every new store.
- **History that is also a queue** is copied with `settle`: a row still
  waiting to run or send in the source arrives in the copy finished, with
  the reason, so the copy shows what its source had and its worker replays
  none of it. Work events waiting or in flight arrive `skipped`, unsent
  texts arrive `failed`, and notifications not yet worked out arrive done or
  cancelled. A new table whose rows a worker picks up by status needs
  `settle` (or `skip`), never a plain `copy`.
- **The copy** is a resumable job (`runCopyJob`). It is planned once
  (`org_copy_jobs`): each table's rows are cut into chunks by key, at most
  2,000 rows or about 4 MB as stored each, by its primary key; a tree (rows
  naming a parent row of the same table by one column) by depth from its roots
  and then key, so every parent is in an earlier chunk than its children; any
  other self-referencing table by heap order; revision chains by whole
  subjects. Then every chunk is read, rewritten,
  inserted (`INSERT ... SELECT FROM unnest(...)`) and marked done
  (`org_copy_done`) in one transaction, on three connections at once (fewer
  when the pool is small), each table after every table it references, a
  self-referencing table in order. So a chunk is written exactly once whatever
  stops the copy, and a resumed copy writes only the units not marked: chunks,
  then the signing ledger (appended and marked in one transaction), each file
  unit (an organization prefix, or one order's files; copying one again
  overwrites it), then the lookup rows. Each chunk is read on its own rather
  than in one long transaction: the source is a master, never written after
  its build. The mapping is derived from the source and the new organization
  id alone, so each run builds it again and gets the same one; nothing of it
  is stored. A unit that fails is tried again on the next run; the third
  failure, a key the source repeats, or a refusal marks the job failed with the
  table and the reason (`CopyFailed`). Progress is the units marked done
  (`copyProgress`); Stop is `setCopyJobStatus`. A dry run (`checkCopy`) writes
  the whole copy in one transaction, each batch under a savepoint, and rolls it
  back. The schema is read from the catalog, and every
  value passes one rewriter: the organization id becomes the new one, each
  person's login (identity id, email) becomes theirs, and ids that are keyed
  globally (a table's primary key without the organization, public uuids)
  get fresh ones, derived from the new organization so the same value maps
  the same way in every table and document. Ids scoped to the organization
  stay as they are: two organizations may share them and share nothing.
  Serial ids are renumbered; generated columns are recomputed.
- **Logins.** Every person gets a new identity with the email and password
  hash the caller gives (`login`), a membership in the new organization only,
  and `metadata.org_copy`. Sessions, tokens, credentials, push devices and
  phone numbers are never copied.
- **Revisions and signatures.** Document revisions are rewritten payload by
  payload and their checksums recomputed, so every head still rebuilds and
  verifies. A sealed signing package's sealed fields (`SEALED`: content,
  hashes, signers, receipts, seal, PDFs) are set aside before the rest is
  rewritten and put back unchanged (`sealedRow`), so its receipts still verify
  against what was really signed (which shows the source's name where the
  signed pages printed it) and its PDFs are the source's byte for byte.
  Splicing them inside PostgreSQL was tried and was far slower on dev's
  database. The signing ledger gets the copy's entries appended
  at the end of the chain, under the ledger's lock, so the chain verifies.
- **Media.** Objects under the organization's prefixes are copied
  server-side into the new organization's own prefix (`copySharedObjectPrefix`
  in Spaces, a file copy locally, rewriting the organization id inside JSON
  sidecars), so a copy never writes the source's objects.
- **FirstMeasure orders** (measurement reports; a demo company has one per
  measured project) are keyed by order id across every organization, so each
  of the organization's `projects` rows gets a new order id through the same
  mapping, and everything that names it follows: the project's link
  (`measurement_project`), report, summary and XML URLs, published datasets,
  the manifest, its queue history and file catalog. The order's files
  (`ORDER_OBJECTS`: `projects/<order id>/` in Spaces, or under the
  FirstMeasure storage root) are copied server-side to the new id, eight
  orders at a time, with the ids inside their JSON and XML rewritten (the
  saved editor state names its order). The source's files are only read.
  Known limit: the report PDFs were rendered under the master's name and logo
  and are copied as rendered.
- **Merchant accounts** are copied only when they are the simulator or the
  shared Forward sandbox account; any other is the source's own.
- **Deleting a copy** (`deleteOrganizationData`) removes every row the rules
  copy, children first, the identities the copy made with their sessions,
  and its objects, its FirstMeasure orders' files included. The signing ledger's entries stay: it is one append-only
  chain.
- **Time.** A 120-project demo company (about 18,000 rows, 2,900 documents,
  144 media objects) copies in about 13 seconds on embedded PostgreSQL; the
  full demo company is about three times that. Run
  `node tests/run-embedded-postgres.mjs tests/org-copy-postgres.test.ts`
  (`DEMO_LIMIT` sets the size) and
  `tests/signup-suite-master-postgres.test.ts` for changes here.
