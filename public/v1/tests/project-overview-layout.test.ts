/**
 * The project Overview's layout (GP-503, docs/architecture/project-overview.md): the default is valid data, the
 * checks refuse what the browser could not draw, the browser and the server agree on the tile kinds, and the person's
 * agent can read and change the layout through the publication layer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OVERVIEW_LAYOUT_KIND, OVERVIEW_TILE_KINDS, overviewLayoutSchema } from "../platform/overview/layout.js";
import { overviewLayoutProblems } from "../platform/overview/checks.js";
import { initializePublication } from "../platform/publication/bootstrap.js";
import { listActions } from "../platform/publication/actions.js";
import { listDataProviders } from "../platform/publication/providers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshot = path.resolve(here, `../config-library/snapshot/${OVERVIEW_LAYOUT_KIND}/default.json`);
const browser = readFileSync(path.resolve(here, "../../libraries/apps/project-overview/app.js"), "utf8");

test("the default layout is in the snapshot and checks out", () => {
  const entry = JSON.parse(readFileSync(snapshot, "utf8"));
  assert.equal(entry.kind, OVERVIEW_LAYOUT_KIND);
  assert.deepEqual(overviewLayoutProblems(entry.data), []);
  assert.ok(entry.data.tiles.some((tile: { tile: string }) => tile.tile === "photos"), "the default shows photos");
});

test("a layout the browser could not draw is refused, in words an agent can act on", () => {
  const base = { version: 1, tiles: [{ key: "money", tile: "money", w: 1, h: 1 }] };
  assert.deepEqual(overviewLayoutProblems(base), []);
  assert.ok(overviewLayoutProblems({ ...base, tiles: [...base.tiles, { key: "money", tile: "materials", w: 1, h: 1 }] }).some((p) => /same key/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "map", w: 1, h: 1 }] }).length, "unknown tile kind");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "money", w: 5, h: 1 }] }).length, "wider than the grid");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "money", w: 1, h: 1, config: { a: 1 } }] }).some((p) => /takes no config/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "money", w: 1, h: 1, stages: ["someday"] }] }).length, "unknown stage");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "stat", w: 1, h: 1, config: { label: "Days", metric: { source: "nowhere", agg: "count" } } }] }).some((p) => /metric/.test(p)), "a stat's metric is checked by Stats");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "widget", w: 2, h: 2, config: { id: "no.such.widget" } }] }).some((p) => /not a platform widget/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "x", tile: "stat", w: 1, h: 1, config: { label: "<b>", metric: { source: "projects", agg: "count" }, html: "<script>" } }] }).length, "no markup fields");
  assert.equal(overviewLayoutSchema.safeParse({ version: 1, tiles: Array.from({ length: 17 }, (_, i) => ({ key: `t${i}`, tile: "money", w: 1, h: 1 })) }).success, false, "at most 16 tiles");
});

test("the browser draws every tile kind the server accepts, with the same default stages", () => {
  const block = browser.match(/const TILE_STAGES = \{([\s\S]*?)\};/)?.[1] || "";
  for (const [id, kind] of Object.entries(OVERVIEW_TILE_KINDS)) {
    const match = block.match(new RegExp(`\\b${id}: (\\[[^\\]]*\\]|ALL_STAGES)`));
    assert.ok(match, `${id} has default stages in the browser`);
    const found = match![1]!;
    const stages = found === "ALL_STAGES" ? ["lead", "sold", "work", "done", "lost"] : JSON.parse(found.replace(/'/g, '"'));
    assert.deepEqual(stages, [...kind.stages], `${id}'s default stages match`);
    assert.match(browser, new RegExp(`case '${id}':`), `${id} has a renderer`);
  }
});

test("a tile keeps its title in a small cell and is named like the tab it opens (GP-591)", () => {
  // The narrow-cell rule clips the title (overflow:hidden), which lets a flex item shrink to nothing; flex:none keeps it.
  assert.match(browser, /\.po2-tile-label\{flex:none;/, "the tile title never shrinks away");
  assert.match(browser, /PlatformTerminology\?\.get\?\.\('scope\.project_tab'/, "the materials tile is named like its tab");
});

test("the person's agent reads and changes the layout through the publication layer", () => {
  initializePublication();
  const provider = listDataProviders().find((entry) => entry.id === "project-overview");
  assert.ok(provider?.exports.layout, "project-overview.layout is published");
  for (const id of ["overview.layout.save", "overview.layout.reset"]) {
    const action = listActions().find((entry) => entry.id === id);
    assert.ok(action, `${id} is published`);
    assert.ok(action!.executionKinds.includes("agent"), `${id} is open to agents`);
    assert.deepEqual([...action!.policy.permissions], [], `${id} changes only the caller's own view`);
  }
});
