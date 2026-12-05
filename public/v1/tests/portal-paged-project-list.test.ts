// The portal's project list on the paged route (docs/architecture/paged-lists.md). This runs the portal's own code,
// cut out of public/portal/scripts/core.js, against a stand-in for the server's paged route (the same query the
// route runs, over the same documents, with cards) and requires what `list_projects` now answers to be what it
// answered when it read every project: same rows, same order, same counts, for every view's request.
//   node --import tsx --test tests/portal-paged-project-list.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { PROJECT_CARD_OMITTED, queryListedDocuments } from "../platform/list-keys.js";
import { makeProjectData, seededRandom } from "./helpers/paged-list-fixture.js";

const root = path.resolve(import.meta.dirname, "..", "..");
function between(source: string, start: string, end: string, label: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${label}: the portal's code moved; update the markers in this test`);
  return source.slice(from, to);
}
const DATE_FIELDS = ["completed_at", "uploaded_at", "created_at", "queued_at", "updated_at", "submitted_at"];
function distinctDates(value: any, next: () => string) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (DATE_FIELDS.includes(key) && typeof child === "string" && child) value[key] = next();
    else distinctDates(child, next);
  }
}
/** Stored project documents, most recently written first (listDocuments order), no two with the same date. */
function fixture(count: number, seed: number) {
  const random = seededRandom(seed);
  const documents = [];
  let instant = Date.UTC(2024, 0, 1);
  for (let i = 0; i < count; i++) {
    const data = makeProjectData(random, i);
    data.fixture_no = i;
    const copy = data.measurement && JSON.stringify(data.measurement) === JSON.stringify(data.measurement_project);
    if (!data.created_at) data.created_at = "x";
    const step = Math.floor(random() * 90_000_000);
    distinctDates(data, () => new Date(instant += 1 + step).toISOString());
    if (copy) data.measurement = structuredClone(data.measurement_project);
    documents.push({ id: `project_f${String(i).padStart(4, "0")}`, data, metadata: {}, revision: 1, updated_at: new Date(Date.UTC(2026, 10, 1) + Math.floor(random() * 5_000_000) * 1000 + i).toISOString() });
  }
  return documents.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** The portal's list code with `PlatformAPI.projects` standing on these documents. `paged: false` is a server from before paged lists. */
function portal(documents: any[], options: { paged?: boolean } = {}) {
  const api = readFileSync(path.join(root, "libraries/platform-api/platform-api.js"), "utf8");
  const core = readFileSync(path.join(root, "portal/scripts/core.js"), "utf8");
  const projectContent = vm.runInNewContext(`(function(){
    function cleanText(value){ return String(value ?? '').trim(); }
    ${between(api, "  function firstText(...values){", "  function firstMeasurePath(", "firstText and measurementProjectId")}
    const projectMedia = {
      TOP_DOWN_THUMBNAIL_ID: 'top_down_thumbnail', TOP_DOWN_THUMBNAIL_DESIGNATOR: 'top_down_thumbnail', SATELLITE_MEDIA_SOURCE: 'satellite_top_down',
      ${between(api, "    isSatelliteMedia(photo = {}){", "    savedSatellitePhoto(", "isSatelliteMedia")}
    };
    ${between(api, "  const projectContent = {", "  const dashboard = ", "projectContent")}
    return projectContent;
  })()`);
  const requests: any[] = [];
  const projects = {
    async list() { requests.push({ whole: true }); return { ok: true, documents: structuredClone(documents) }; },
    // What the route answers (pagedCollectionList in platform/api.ts) and what PlatformAPI.projects.listPage makes of it.
    async listPage(_org: string, asked: any) {
      requests.push({ ...asked });
      if (options.paged === false) return { ok: true, documents: structuredClone(documents) };
      const limit = Number(asked.limit);
      const page = queryListedDocuments("projects", documents, {
        limit, search: asked.search || "", includeHidden: !asked.hideDrafts, count: !!asked.count, ...(asked.ids ? { ids: asked.ids } : {}),
        ...(asked.after ? { after: asked.after } : Number(asked.page) > 1 ? { offset: (Number(asked.page) - 1) * limit } : {}),
        ...(asked.card ? PROJECT_CARD_OMITTED : {})
      });
      const unfiltered = queryListedDocuments("projects", documents, { count: true, countOnly: true, includeHidden: true }).total;
      const cards = structuredClone(page.documents) as any[];
      for (const card of cards) for (const key of ["measurement", "measurement_project"]) {
        const other = card.data?.[key]?._same_as;
        if (other) card.data[key] = structuredClone(card.data[other]);
      }
      return { ok: true, paged: true, view: asked.card ? "card" : undefined, documents: cards, next: page.next, total: page.total, unfiltered };
    }
  };
  const window = { PlatformAPI: { projectContent, projects } };
  const rules = between(core, "  function cleanText(...values){", "  async function projectPageFromCandidates(", "the list rules in core.js");
  const paged = between(core, "  const PROJECT_LIST_FIRST_PAGE = 200;", "  async function existingPlatformProjectsByMeasurementKey(", "the paged list in core.js");
  const truthy = between(core, "  function truthyField(value){", "  let firstMeasureSupplementPending", "truthyField");
  const code = vm.runInNewContext(`(function(window, APP){
    ${rules}
    ${truthy}
    ${paged}
    return { remoteProjectFromDocument, platformProjectToViewerProject, dedupeProjectsByIdentity, paginateProjects, platformProjectListPage };
  })`)(window, { userOrgId: "org_test" });
  /** What list_projects answered before paged lists: every project read, then filtered, ordered and cut here. */
  const before = (fields: any) => code.paginateProjects(code.dedupeProjectsByIdentity(documents.map(code.remoteProjectFromDocument).filter(Boolean)).map(code.platformProjectToViewerProject), fields);
  /** What list_projects answers now (routeProjectAction in core.js, without what FirstMeasure adds to each row). */
  const now = async (fields: any) => {
    const page = await code.platformProjectListPage(fields, false);
    if (page.client) return code.paginateProjects(page.candidates, fields);
    const data = code.paginateProjects(page.candidates, { ...fields, page: 1, limit: 0, status_filter: "all" });
    return { ...data, platform_total_count: page.unfiltered, unfiltered_count: page.unfiltered, pagination: page.pagination };
  };
  return { before, now, requests };
}
const numbers = (projects: any[]): number[] => Array.from(projects, (project) => project.fixture_no);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const SEARCHES = ["", "maple", "SMITH", "555-01", "order-shared", "zzz-nothing"];

test("a company that fits in one page: every view's request answers exactly what it did", async () => {
  for (const seed of [21, 22]) {
    const { before, now, requests } = portal(fixture(180, seed));
    for (const search of SEARCHES) for (const hide_drafts of ["1", "0"]) {
      const shared = { status_filter: "all", include_instant_only: "1", view: "card", hide_drafts, ...(search ? { search } : {}) };
      // Stages, List and Map: every project. `progressive` (the first load) is the same answer when it all fits.
      for (const extra of [{}, { progressive: "1" }]) {
        requests.length = 0;
        const fields = { page: 1, limit: 0, ...shared, ...extra };
        const [was, is] = [before(fields), await now(fields)];
        assert.deepEqual(numbers(is.projects), numbers(was.projects), `seed ${seed} '${search}' drafts ${hide_drafts}`);
        assert.deepEqual(plain(is.pagination), plain(was.pagination));
        assert.equal(is.unfiltered_count, was.unfiltered_count);
        assert.equal(requests.length, 1, "one request");
        assert.deepEqual([requests[0].limit, requests[0].card, requests[0].count], [200, true, true]);
      }
      // Tiles: a numbered page of 25, including one past the end (the last page is shown).
      for (const page of [1, 2, 4, 99]) {
        const fields = { page, limit: 25, ...shared };
        const [was, is] = [before(fields), await now(fields)];
        assert.deepEqual(numbers(is.projects), numbers(was.projects), `tiles page ${page} seed ${seed} '${search}'`);
        assert.deepEqual(plain(is.pagination), plain(was.pagination));
        assert.equal(is.unfiltered_count, was.unfiltered_count);
      }
    }
  }
});

test("a larger company: a first page at once, the rest behind it, and together the same list", async () => {
  const documents = fixture(1300, 23);
  const { before, now, requests } = portal(documents);
  for (const search of ["", "maple"]) {
    const fields = { page: 1, limit: 0, status_filter: "all", hide_drafts: "1", ...(search ? { search } : {}) };
    const was = before(fields);
    // Read whole (a refresh of a list already drawn, "select all", another app).
    requests.length = 0;
    const whole = await now(fields);
    assert.deepEqual(numbers(whole.projects), numbers(was.projects));
    assert.equal(whole.pagination.total_count, was.pagination.total_count);
    assert.equal(whole.pagination.next, undefined);
    if (!search) assert.deepEqual(requests.map((request) => request.limit), [200, 500, 500, 500].slice(0, requests.length));
    // The first load: one page, then the next until there is none.
    requests.length = 0;
    const first = await now({ ...fields, progressive: "1" });
    assert.equal(requests.length, 1);
    assert.equal(first.pagination.total_count, was.pagination.total_count, "the count is the whole list's from the first page");
    assert.equal(first.unfiltered_count, was.unfiltered_count);
    const rows = [...numbers(first.projects)];
    assert.deepEqual(rows, numbers(was.projects).slice(0, 200));
    for (let next = first.pagination.next; next;) {
      const more = await now({ ...fields, after: next });
      rows.push(...numbers(more.projects));
      next = more.pagination.next;
    }
    assert.deepEqual(rows, numbers(was.projects));
    // Tiles, anywhere in the list, is one request.
    requests.length = 0;
    const tiles = await now({ ...fields, page: 7, limit: 25 });
    assert.deepEqual(numbers(tiles.projects), numbers(before({ ...fields, page: 7, limit: 25 }).projects));
    assert.equal(requests.length, 1);
  }
  // Only the projects a change event named: those the list still has, and nothing for the others.
  const listed = before({ page: 1, limit: 0, hide_drafts: "1" }).projects;
  const asked = [listed[5].platform_project_id, listed[900].platform_project_id, "project_gone"];
  const changed = await now({ page: 1, limit: 0, hide_drafts: "1", ids: asked });
  assert.deepEqual(numbers(changed.projects).sort(), [listed[5].fixture_no, listed[900].fixture_no].sort());
});

test("a status filter, and a server from before paged lists, work as they did", async () => {
  const documents = fixture(650, 24);
  const paged = portal(documents);
  for (const status_filter of ["completed", "pending"]) {
    const fields = { page: 2, limit: 30, status_filter, hide_drafts: "1" };
    assert.deepEqual(plain(await paged.now(fields)), plain(paged.before(fields)));
  }
  const old = portal(documents, { paged: false });
  for (const fields of [{ page: 1, limit: 0, hide_drafts: "1" }, { page: 1, limit: 0, progressive: "1", search: "maple" }, { page: 3, limit: 25, hide_drafts: "0" }]) {
    const [was, is] = [old.before(fields), await old.now(fields)];
    assert.deepEqual(numbers(is.projects), numbers(was.projects));
    assert.deepEqual(plain(is.pagination), plain(was.pagination));
  }
});
