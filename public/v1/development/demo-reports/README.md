# Demo measurement reports

Real FirstMeasure reports for "Fully set up" demo organizations (Signup Suite), from one city, with nobody's name
on them. Development only: every entry point refuses outside `dataEnvironment === "development"`.

## The corpus

Dev's FirstMeasure store holds the corpus: internal FirstMeasure projects `demo_corpus_<hash>` with no
organization, marked `demo_report_corpus: { key, version, city, squares, pitch, eaves_lf, rakes_lf, gutters_lf,
facets, structures }`. Each one carries the property (address, location, pins), the drawn model
(`model_data.xml`), the editor's saved state (`pdf_state.json`), `app_metadata.json` and the aerial images
(`google.png`, `azure.png`). Its `Report.pdf` and `Summary.pdf` are rendered on dev by the worker with FirstMeasure's
default branding. The repository holds no addresses.

`build-corpus.ts` builds it from completed residential reports in one city. It works only from allowlists
(`sanitize.ts`). It never copies the source PDFs or `branding_defaults.json`, or the people on the source order:
homeowner, orderer, staff, emails, notes or QA history. Before it writes anything, it refuses any copy that still
holds an email address, a phone number or a name the source manifest mentions. It reads source reports and never
changes them. Keys (`cin-001`, ...) follow a hash of the source id, so the order is stable and mixes neighbourhoods.
A key is never reused.

Build it on a dev host from a release that includes this folder:

```sh
cd /opt/firstmeasure/current/public/v1   # with the host's env files sourced
node --experimental-sqlite dist/development/demo-reports/cli.js build --city Cincinnati --state OH --prefix cin
node --experimental-sqlite dist/development/demo-reports/cli.js list
node --experimental-sqlite dist/development/demo-reports/cli.js render all   # re-render the corpus PDFs
node --experimental-sqlite dist/development/demo-reports/cli.js repair-links <orgId>   # see below
```

The current corpus is Cincinnati, OH: residential roofs of 8–65 squares at pitches from 2/12 to 14/12. No corpus
report measured walls, so `has_siding_sqft` is always null. Gutters (`has_gutters_lf`) are the eave length on
reports ordered with gutter measurements.

## Using it

- `demoReportAddresses()` lists every corpus address in key order. It returns the same list on every call until the
  corpus is rebuilt.
- `attachDemoReport(ctx, projectId, key, { completedAt, orderedAt, orderedBy, render, events })` gives the
  project a completed order the way a real one appears:
  - a FirstMeasure project owned by the organization (its id is stable per org, project and key, so a retry reuses
    it), with the corpus files and the dates given;
  - the link on the platform project (`measurement_project`, `report_url`, `summary_url`, `xml_url`), as the
    project window writes it;
  - the measurements published and selected as the project's dataset, which materials and proposals read;
  - the top-down photo.
- The PDFs are re-rendered by the worker (`pdf.sync`) under the organization's own logo and colours. They are dated
  `completedAt` and name no customer (the cover reads "Homeowner"). Until that render lands, the corpus copies stand
  in.
- The order's files go through the process's FirstMeasure storage folder (`FIRSTMEASURE_STORAGE_ROOT`) even where
  Postgres and Spaces hold the data. An attach in a process that cannot write it is refused before the project is
  touched (`firstmeasure_storage_unwritable`). An attach that fails after linking puts the project's previous link
  back, so a project never names an order that does not exist (`tests/demo-reports-attach.test.ts`).
- Work events (`measurement.report.ordered` / `completed`) are off by default, because the history writes dated
  activity itself. Pass `events: true` to publish them.

- A failed attach leaves the project's link as it was (the link is written first, so the order is findable while the
  files copy, and taken back if the copy fails).
- `repairDemoReportLinks(ctx)` copies the report again for every sample project whose link names an order that does
  not exist, dated from the project, and removes the link of a project whose address is not in the corpus. Every
  history run ends with it (`reports.repair`); `cli.js repair-links <orgId>` runs it by hand, and with project ids it
  re-copies those projects whatever their state.

Tests: `tests/demo-reports-sanitize.test.ts`.
