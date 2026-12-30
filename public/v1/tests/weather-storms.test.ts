/**
 * Storms (docs/architecture/weather.md): NOAA's file is read at full precision, specks are not storms, the same house
 * gets the same hail from every reader, a storm becomes an outline, and the daily update reads the right things in the
 * right order. No network: a small country is made up here.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

process.env.PLATFORM_STORAGE_ROOT = mkdtempSync(path.join(os.tmpdir(), "fm-weather-"));
const grid = await import("../weather/grid.js"), mrms = await import("../weather/mrms.js"), ingest = await import("../weather/ingest.js");
const store = await import("../weather/storm_store.js"), storms = await import("../weather/storms.js");
after(async () => { await store.weatherStore().close(); await closePlatformFixtureStores(); });

/** Three degrees by three, its north-west corner at 34 N 99 W. Values in hundredths of an inch by the caller. */
const N = 34, W = -99, SIDE = 300;
function country(inchesAt: (lat: number, lng: number) => number) {
  const packed = Buffer.alloc(SIDE * SIDE * 2);
  for (let y = 0; y < SIDE; y += 1) for (let x = 0; x < SIDE; x += 1) packed.writeUInt16LE(Math.round(Math.max(0, inchesAt(N - (y + 0.5) / 100, W + (x + 0.5) / 100)) * 254) + 30, (y * SIDE + x) * 2);
  return { product: "MESH_Max_1440min_00.50", key: "", observed_at: "", width: SIDE, height: SIDE, lat1: N - 0.005, lon1: W + 0.005, lat2: 0, lon2: 0, di: 0.01, dj: 0.01, scanMode: 0, referenceValue: -30, binaryScale: 0, decimalScale: 1, data: packed } as Parameters<typeof grid.rasterFromGrid>[0];
}
/** A round storm: `peak` in the middle, nothing at `radius` degrees. */
const cell = (lat: number, lng: number, peak: number, radius: number) => (a: number, b: number) => peak * (1 - Math.hypot(a - lat, b - lng) / radius);

test("the file is read at 16 bits, so 1.38 inches is not 0.89 or 1.9", async () => {
  const sharp = (await import("sharp")).default, inches = [0, 0.6, 1.02, 1.38, 1.9, 2.91];
  const raw = new Uint16Array(inches.map((value) => Math.round(value * 254) + 30));
  const png = await sharp(raw, { raw: { width: 6, height: 1, channels: 1 } } as never).toColourspace("grey16").png().toBuffer();
  assert.equal(png[24], 16, "the fixture is a 16-bit picture");
  const section = (number: number, body: Buffer) => { const head = Buffer.alloc(5); head.writeUInt32BE(body.length + 5); head[4] = number; return Buffer.concat([head, body]); };
  const three = Buffer.alloc(67), five = Buffer.alloc(16);
  three.writeUInt32BE(6, 9 + 16); three.writeUInt32BE(1, 9 + 20);
  three.writeInt32BE(33_995_000, 9 + 32); three.writeUInt32BE(261_005_000, 9 + 36); three.writeInt32BE(33_995_000, 9 + 41); three.writeUInt32BE(261_055_000, 9 + 45); three.writeUInt32BE(10_000, 9 + 49); three.writeUInt32BE(10_000, 9 + 53);
  five.writeUInt16BE(41, 4); five.writeFloatBE(-30, 6); five.writeInt16BE(0, 10); five.writeInt16BE(1, 12); five[14] = 16;
  const file = Buffer.concat([Buffer.from("GRIB"), Buffer.alloc(12), section(3, three), section(5, five), section(7, png), Buffer.from("7777")]);
  const read = await mrms.decodeMrmsGrib2(file, { product: "MESH_Max_1440min_00.50", key: "", observed_at: "" });
  assert.deepEqual([...new Uint16Array(read.data.buffer, read.data.byteOffset, 6)], [...raw]);
  assert.equal(mrms.analyzeMrmsGrid(read, { lat: 33.995, lon: -98.965 }, 0.1).record?.magnitude, 1.38, "the report says the size that fell");
});

test("a speck is not a storm, a swath is, and tiles read alike across their edge", () => {
  const swath = cell(33, -97.5, 2.4, 0.2), raster = grid.rasterFromGrid(country((a, b) => Math.max(swath(a, b), cell(31.5, -98.5, 5, 0.018)(a, b))));
  assert.equal(grid.removeSpecks(raster), 1);
  const tiles = grid.tilesFromRaster(raster);
  assert.deepEqual(tiles.map((tile) => `${tile.lat},${tile.lng}`).sort(), ["32,-98", "33,-98"], "the storm sits on the 33rd parallel; the speck left nothing");
  const above = tiles.find((tile) => tile.lat === 33)!, below = tiles.find((tile) => tile.lat === 32)!;
  assert.ok(Math.abs(grid.hailAt(above, { lat: 33.00001, lng: -97.44 }) - grid.hailAt(below, { lat: 32.99999, lng: -97.44 })) <= 0.02);
  assert.ok(Math.abs(grid.hailAt(below, { lat: 32.95, lng: -97.5 }) - 2.4 * (1 - 0.05 / 0.2)) < 0.06, "a value between cells is the storm's own");
  assert.equal(grid.toInches(Math.max(...above.coarse)), above.max_in, "the summary keeps the largest");
});

test("a storm's outline is a closed, simple shape of the right size, around the hail", () => {
  const tiles = grid.tilesFromRaster(grid.rasterFromGrid(country(cell(33, -97.5, 2, 0.2))));
  const [outline, ...rest] = grid.outlineHail(tiles, { west: -98, south: 32.5, east: -97, north: 33.5 }, 1);
  assert.equal(rest.length, 0);
  assert.ok(outline!.polygon.length >= 6 && outline!.polygon.length <= 80);
  for (const point of outline!.polygon) assert.ok(Math.abs(Math.hypot(point.lat - 33, point.lng + 97.5) - 0.1) < 0.012, "an inch fell a tenth of a degree out");
  const expected = Math.PI * 0.1 ** 2 * 69.05 ** 2 * Math.cos(33 * Math.PI / 180);
  assert.ok(Math.abs(outline!.square_miles - expected) / expected < 0.06, `${outline!.square_miles} against ${expected}`);
  assert.equal(grid.outlineHail(tiles, { west: -98, south: 32.5, east: -97, north: 33.5 }, 2.5).length, 0);
});

test("storms over an area, the picture, and what fell on each house", async () => {
  const today = ingest.stormDayOf(Date.now()), big = ingest.addDays(today, -40), small = ingest.addDays(today, -5), at = new Date().toISOString();
  const day = (name: string, peak: number, state: "final" | "live") => store.saveHailDay({ day: name, state, source: "test", at, tiles: grid.tilesFromRaster(grid.rasterFromGrid(country(cell(32.7, -97.4, peak, 0.2)))) });
  await day(big, 2, "final"); await day(small, 0.9, "live");
  await store.saveStormReports({ days: [big, small], final: false, at, reports: [
    { id: "a", day: big, at: `${big}T23:10:00.000Z`, kind: "hail", magnitude: 1.75, lat: 32.71, lng: -97.41, place: "Westcliff, TX", reporter: "Trained Spotter", remark: "" },
    { id: "b", day: small, at: `${small}T23:10:00.000Z`, kind: "wind", magnitude: 62, lat: 32.72, lng: -97.39, place: "", reporter: "", remark: "" }
  ] });
  storms.forgetStorms();
  const box = { west: -97.5, south: 32.6, east: -97.3, north: 32.8 };
  const list = await storms.stormsInArea({ box });
  assert.deepEqual(list.map((storm) => [storm.day, storm.live]), [[small, true], [big, false]]);
  assert.ok(Math.abs(list[1]!.peak_in - 2) < 0.1 && list[1]!.square_miles! > 80);
  assert.deepEqual([list[1]!.largest_report_in, list[0]!.strongest_gust_mph, list[0]!.square_miles], [1.75, 62, 0]);
  assert.deepEqual((await storms.stormsInArea({ box, min_in: 1 })).map((storm) => storm.day), [big]);
  assert.deepEqual((await storms.stormsInArea({ box: { west: -99, south: 31, east: -98.5, north: 31.5 } })), [], "somewhere else has none");

  const [near, edge, far] = await storms.hailHistory([{ id: "near", lat: 32.7, lng: -97.4 }, { id: "edge", lat: 32.7, lng: -97.21 }, { id: "far", lat: 32.2, lng: -97.9 }]);
  assert.deepEqual(near!.storms.map((storm) => storm.day), [small, big]);
  assert.equal(near!.worst!.day, big);
  assert.deepEqual([near!.worst!.report!.size_in, near!.worst!.report!.reporter], [1.75, "Trained Spotter"]);
  assert.equal(edge!.worst, null, "nothing worth the name fell there");
  assert.deepEqual([far!.storms, far!.worst], [[], null]);

  const one = await storms.stormTiles({ box, day: big }), all = await storms.stormTiles({ box, day: "all" });
  assert.equal(one.detail, "fine");
  const same = { ...one.tiles[0]! }, place = { lat: 32.7123, lng: -97.4321 };
  assert.equal(grid.hailAt(same, place), (await storms.hailHistory([{ id: "x", ...place }]))[0]!.worst!.hail_in, "the map and the door say the same");
  assert.deepEqual(Buffer.from(all.tiles[0]!.cells), Buffer.from(same.cells), "every storm in one picture keeps the largest");
  assert.equal((await storms.stormTiles({ box: { west: -105, south: 28, east: -92, north: 36 }, day: big })).detail, "coarse");

  const version = async () => (await store.listStormDays(big, big))[0]!.version, before = await version();
  await day(big, 2, "final"); assert.equal(await version(), before, "the same day again changes nothing");
  await day(big, 2.2, "final"); assert.equal(await version(), before + 1);
});

test("what is read next: today, then yesterday's finished day, reports, and history from the newest back", () => {
  const now = Date.parse("2026-05-10T20:10:00Z"), start = "2026-04-20";
  assert.equal(ingest.stormDayOf(Date.parse("2026-05-10T11:59:00Z")), "2026-05-09", "an evening storm and the hours after midnight are one day");
  const work = ingest.dueWork(new Map(), now, start);
  assert.deepEqual(work.slice(0, 5), [{ kind: "hail", day: "2026-05-10" }, { kind: "hail", day: "2026-05-09" }, { kind: "reports", from: "2026-05-03", until: "2026-05-10" }, { kind: "warnings", day: "2026-05-10" }, { kind: "hail", day: "2026-05-08" }]);
  assert.deepEqual(work.at(-1), { kind: "reports", from: "2026-04-20", until: "2026-05-02" });
  const row = (over: object) => ({ hail_state: "final", hail_at: new Date(now - 60_000).toISOString(), attempts: 0, reports_at: new Date(now - 60_000).toISOString(), reports_final: true, warnings_at: new Date(now).toISOString(), ...over });
  const days = new Map<string, ReturnType<typeof row>>();
  for (let day = "2026-05-10"; day >= start; day = ingest.addDays(day, -1)) days.set(day, row({}));
  assert.deepEqual(ingest.dueWork(days, now, start), [], "nothing to do is nothing asked of NOAA");
  days.set("2026-05-10", row({ hail_state: "live", hail_at: new Date(now - 31 * 60_000).toISOString() }));
  days.set("2026-05-01", row({ hail_state: "", attempts: 2, hail_at: new Date(now - 10 * 60_000).toISOString() }));
  assert.deepEqual(ingest.dueWork(days, now, start), [{ kind: "hail", day: "2026-05-10" }], "a day that failed waits its turn");
  const windows = ingest.liveWindows("2026-05-10", now).map((window) => [window.product.slice(9, 15), (window.at - ingest.dayStart("2026-05-10")) / 3_600_000]);
  assert.deepEqual(windows.map(([, end]) => Number((end as number).toFixed(2))), [6, 8.17]);
  for (const elapsed of [0.5, 3.4, 6, 7, 13, 24]) {
    // Every minute of the day so far is inside a window, and no window reaches back before it began.
    const from = ingest.dayStart("2026-05-10"), covered = ingest.liveWindows("2026-05-10", from + elapsed * 3_600_000).map((window) => { const end = (window.at - from) / 3_600_000; return [end - (window.product.includes("360") ? 6 : 1), end] as const; }).sort((a, b) => a[0] - b[0]);
    assert.ok(covered.every(([begin]) => begin >= 0));
    let reach = 0;
    for (const [begin, end] of covered) { assert.ok(begin <= reach + 1e-9); reach = Math.max(reach, end); }
    if (elapsed >= 1) assert.ok(Math.abs(reach - elapsed) < 1e-9, `${elapsed}h is covered`);
  }
});

test("people's reports: only hail, wind and tornadoes, on their storm day, once each", () => {
  const csv = `VALID,VALID2,LAT,LON,MAG,WFO,TYPECODE,TYPETEXT,CITY,COUNTY,STATE,SOURCE,REMARK\n202604260130,x,32.71,-97.40,1.75,FWD,H,HAIL,2 W Westcliff,Tarrant,TX,Trained Spotter,Golf balls_ some larger.\n202604260130,x,32.71,-97.40,1.00,FWD,H,HAIL,2 W Westcliff,Tarrant,TX,Public,\n202604251800,x,32,-97,0,FWD,D,TSTM WND DMG,Cleburne,Johnson,TX,Public,Tree down\n202604251800,x,46,-87,1,MQT,S,SNOW,X,Y,MI,Public,\n`;
  const reports = ingest.reportsFromCsv(csv);
  assert.deepEqual(reports.map((report) => [report.day, report.kind, report.magnitude]), [["2026-04-25", "hail", 1.75], ["2026-04-25", "wind", null]]);
  assert.equal(reports[0]!.remark, "Golf balls, some larger.");
});
