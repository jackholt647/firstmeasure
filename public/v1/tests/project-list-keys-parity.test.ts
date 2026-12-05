// The server's project list keys (platform/list-keys.ts) are a copy of the portal's list rules. This runs the
// portal's own code, cut out of public/portal/scripts/core.js and public/libraries/platform-api/platform-api.js,
// over thousands of generated projects and requires the server's paged list to be the browser's list: same rows,
// same order, for every search. If this fails after a change to the portal's rules, make the same change in
// list-keys.ts and bump the projects deriver's version.
//   node --import tsx --test tests/project-list-keys-parity.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { documentListDeriver, projectListRecord, queryListedDocuments } from "../platform/list-keys.js";
import { makeProjectData, seededRandom } from "./helpers/paged-list-fixture.js";

const root = path.resolve(import.meta.dirname, "..", "..");
function between(source: string, start: string, end: string, label: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${label}: the portal's code moved; update the markers in this test`);
  return source.slice(from, to);
}

/** The portal's list functions, as the browser runs them. */
function portalListCode() {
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
  // The media constants above are copied by hand; they must still be the library's.
  for (const line of ["TOP_DOWN_THUMBNAIL_ID: 'top_down_thumbnail'", "TOP_DOWN_THUMBNAIL_DESIGNATOR: 'top_down_thumbnail'", "SATELLITE_MEDIA_SOURCE: 'satellite_top_down'"]) assert.ok(api.includes(line), line);
  const chunk = between(core, "  function cleanText(...values){", "  async function projectPageFromCandidates(", "the list rules in core.js");
  const window = { PlatformAPI: { projectContent } };
  return vm.runInNewContext(`(function(window, APP){
    ${chunk}
    return { remoteProjectFromDocument, platformProjectToViewerProject, dedupeProjectsByIdentity, paginateProjects, projectDateMs, projectIdentityKey, isDraftPlatformProject, projectMatchesSearch };
  })`)(window, {});
}

const DATE_FIELDS = ["completed_at", "uploaded_at", "created_at", "queued_at", "updated_at", "submitted_at"];
/** Gives every date in the record its own instant, so no two projects share one. */
function distinctDates(value: any, next: () => string) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (DATE_FIELDS.includes(key) && typeof child === "string" && child) value[key] = next();
    else distinctDates(child, next);
  }
}
function fixture(count: number, seed: number, options: { distinctDates?: boolean } = {}) {
  const random = seededRandom(seed);
  const documents = [];
  let instant = Date.UTC(2024, 0, 1);
  for (let i = 0; i < count; i++) {
    const data = makeProjectData(random, i);
    data.fixture_no = i;
    if (options.distinctDates) {
      // The two copies of the measurement stay equal: the same instants go to both.
      const copy = data.measurement && JSON.stringify(data.measurement) === JSON.stringify(data.measurement_project);
      if (!data.created_at) data.created_at = "x";
      const step = Math.floor(random() * 90_000_000);
      distinctDates(data, () => new Date(instant += 1 + step).toISOString());
      if (copy) data.measurement = structuredClone(data.measurement_project);
    }
    // Written one after another, a millisecond apart, in a shuffled order.
    documents.push({ id: `project_f${String(i).padStart(4, "0")}`, data, metadata: {}, revision: 1, updated_at: new Date(Date.UTC(2026, 10, 1) + Math.floor(random() * 5_000_000) * 1000 + i).toISOString() });
  }
  // listDocuments order: most recently written first.
  return documents.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
// Array.from: the browser code runs in its own context, and its arrays are not this context's arrays.
const numbers = (projects: any[]): number[] => Array.from(projects, (project) => project.fixture_no ?? project.data?.fixture_no);

test("the server's keys for one project are the browser's", () => {
  const portal = portalListCode();
  const deriver = documentListDeriver("projects")!;
  let drafts = 0;
  for (const document of fixture(3000, 7)) {
    const viewer = portal.platformProjectToViewerProject(portal.remoteProjectFromDocument(document));
    const keys = deriver.derive(document);
    const label = JSON.stringify(document.data);
    assert.equal(BigInt(keys.sort!) - 10n ** 17n, BigInt(portal.projectDateMs(viewer)), `date of ${label}`);
    const read = portal.remoteProjectFromDocument(document);
    assert.equal(keys.group, portal.projectIdentityKey(read), `identity of ${label}`);
    assert.equal(BigInt(keys.rank) - 10n ** 17n, BigInt(portal.projectDateMs(read)), `rank of ${label}`);
    assert.equal(keys.hidden, portal.isDraftPlatformProject(viewer), `draft of ${label}`);
    if (keys.hidden) drafts += 1;
    const record = projectListRecord(document)!;
    for (const needle of ["maple", "smith", "555-02", "resident", "order-shared-3", "completed", String(viewer.id).toLowerCase(), "example.test"]) {
      assert.equal(keys.search.includes(needle), portal.projectMatchesSearch(viewer, needle), `search '${needle}' of ${label}`);
      assert.equal(keys.search.includes(needle), portal.projectMatchesSearch(record, needle));
    }
  }
  // What the browser does today, kept as it is: a listed project always has a title ("New Project" when it has no
  // other), so the empty-draft rule never leaves one out. If this changes, the list's `hidden` key starts to matter.
  assert.equal(drafts, 0);
});

function serverList(documents: any[], search: string) {
  const rows: any[] = [];
  let after: string | undefined, total = -1;
  do {
    const page = queryListedDocuments("projects", documents, { search, limit: 60, count: true, ...(after ? { after } : {}) });
    rows.push(...page.documents); after = page.next ?? undefined; total = page.total!;
  } while (after);
  return { rows, total };
}
const SEARCHES = ["", "maple", "SMITH", "555-01", "p1", "order-shared", "queued", "zzz-nothing"];

test("the server's paged list is the browser's list: rows, order and search", () => {
  const portal = portalListCode();
  for (const seed of [1, 2, 3]) {
    const documents = fixture(700, seed, { distinctDates: true });
    const candidates = portal.dedupeProjectsByIdentity(documents.map(portal.remoteProjectFromDocument).filter(Boolean)).map(portal.platformProjectToViewerProject);
    assert.ok(candidates.length < documents.length - 20, "the fixture has projects that share an order");
    for (const search of SEARCHES) {
      const browser = portal.paginateProjects(candidates, { limit: 0, hide_drafts: true, search });
      const server = serverList(documents, search);
      assert.deepEqual(numbers(server.rows), numbers(browser.projects), `seed ${seed}, search '${search}'`);
      assert.equal(server.total, browser.pagination.total_count);
      // A numbered page of 25, as Tiles asks for.
      const third = queryListedDocuments("projects", documents, { search, limit: 25, offset: 50 });
      assert.deepEqual(numbers(third.documents), browser.projects.length > 50 ? numbers(portal.paginateProjects(candidates, { page: 3, limit: 25, hide_drafts: true, search }).projects) : []);
    }
  }
});

test("projects that share a date: the same rows; order differs only for a row that stands for several projects", () => {
  // The browser puts the one row of an order where the most recently written of its projects stood; the server
  // orders it by its own write time. The two differ only among rows with exactly the same date, and only for such
  // rows. Everything else, ties included, is in the browser's order.
  const portal = portalListCode();
  const deriver = documentListDeriver("projects")!;
  for (const seed of [4, 5]) {
    const documents = fixture(700, seed);
    const members = new Map<string, number>();
    for (const document of documents) { const group = deriver.derive(document).group; members.set(group, (members.get(group) ?? 0) + 1); }
    const candidates = portal.dedupeProjectsByIdentity(documents.map(portal.remoteProjectFromDocument).filter(Boolean)).map(portal.platformProjectToViewerProject);
    for (const search of SEARCHES) {
      const browser = portal.paginateProjects(candidates, { limit: 0, hide_drafts: true, search }).projects;
      const server = serverList(documents, search).rows;
      assert.deepEqual([...numbers(server)].sort((a, b) => a - b), [...numbers(browser)].sort((a, b) => a - b), `rows, seed ${seed}, search '${search}'`);
      const singles = new Set(server.filter((document) => members.get(deriver.derive(document).group) === 1).map((document) => document.data.fixture_no));
      assert.ok(singles.size > server.length / 2 || !server.length);
      assert.deepEqual(numbers(server).filter((n) => singles.has(n)), numbers(browser).filter((n) => singles.has(n)), `order, seed ${seed}, search '${search}'`);
    }
  }
});
