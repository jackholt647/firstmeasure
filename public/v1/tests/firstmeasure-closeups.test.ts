import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import sharp from "sharp";

Object.assign(process.env, { FIRSTMATE_ENV: "test", GOOGLE_SOLAR_API_KEY: "secret-key", GOOGLE_MAPS_STATIC_API_KEY: "secret-key" });
// On the equator, in the middle of zone 17: UTM 500000, 0. Pictures of 40 m at 0.1 m.
const HERE = { latitude: 0, longitude: -81, radius_meters: 12 }, SIZE = 400;
const tiff = (value: number, east = 0) => new Uint8Array(writeArrayBuffer(new Float32Array(SIZE * SIZE).fill(value), { width: SIZE, height: SIZE, ModelPixelScale: [0.1, 0.1, 0], ModelTiepoint: [0, 0, 0, 500000 - 20 + east, 20, 0], GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32617 } as never) as ArrayBuffer);
const picture = async (even: boolean) => sharp(Buffer.alloc(1280 * 1280 * 3).map((_, i) => even ? 200 : i % 251), { raw: { width: 1280, height: 1280, channels: 3 } }).png().toBuffer();

test("a close-up is of the place asked for, or says why there is none", async () => {
  const { closeUp } = await import("../firstmeasure/closeups.js"), original = globalThis.fetch, photo = await picture(false), grey = await picture(true);
  let asked: URL[] = [], layers = 200, dsm = tiff(210), rgb = tiff(5), shot: Buffer | null = photo, shotStatus = 403;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input)); asked.push(url);
    if (url.pathname.includes("dataLayers")) return new Response(JSON.stringify(layers === 200 ? { dsmUrl: "https://solar.example/dsm", rgbUrl: "https://solar.example/rgb", maskUrl: "https://solar.example/mask", imageryQuality: "HIGH", imageryDate: { year: 2013, month: 7, day: 8 } } : {}), { status: layers });
    if (url.pathname.includes("staticmap")) return shot ? new Response(new Uint8Array(shot), { headers: { "content-type": "image/png" } }) : new Response("no", { status: shotStatus });
    if (url.host === "solar.example") return new Response(url.pathname === "/dsm" ? dsm : url.pathname === "/rgb" ? rgb : tiff(1));
    return new Response("no", { status: 403 });
  }) as typeof fetch;
  try {
    const all = await closeUp(HERE); assert.ok("info" in all);
    assert.deepEqual(all.info, { center: { latitude: 0, longitude: -81 }, radius_meters: 20, imagery_date: "2013-07-08", imagery_quality: "HIGH", meters_per_pixel: 0.1, google: { zoom: 20, scale: 2, center: { latitude: 0, longitude: -81 } }, cost_usd: 0.077 });
    assert.deepEqual([all.dsm, all.rgb, all.mask].map((b) => b?.length), [dsm.length, rgb.length, tiff(1).length]); assert.equal(all.google?.length, photo.length);
    assert.equal(asked.find((u) => u.pathname.includes("dataLayers"))!.searchParams.get("pixelSizeMeters"), "0.1");
    // A photo on another grid does not fit the heights, so it is left out.
    rgb = tiff(5, 10); const apart = await closeUp(HERE); assert.ok("info" in apart && apart.dsm && apart.mask && !apart.rgb); rgb = tiff(5);
    // Heights of a neighbour, empty heights and no coverage: the photo alone, with the reason.
    for (const [bytes, status, why] of [[tiff(210, 30), 200, /another place/], [tiff(-9999), 200, /empty/], [tiff(210), 404, /no height map/]] as const) {
      dsm = bytes; layers = status; const only = await closeUp(HERE); assert.ok("info" in only); assert.deepEqual([only.dsm, only.rgb, only.mask], [null, null, null]); assert.match(only.info.heights_missing!, why); assert.equal(only.info.cost_usd, status === 200 ? 0.077 : 0.002);
    }
    // The photo alone: the height map is not even asked for.
    asked = []; const alone = await closeUp({ ...HERE, photo_only: true }); assert.ok("info" in alone); assert.deepEqual([alone.dsm, alone.rgb, alone.mask, alone.google?.length], [null, null, null, photo.length]);
    assert.equal(alone.info.cost_usd, 0.002); assert.ok(!("heights_missing" in alone.info)); assert.ok(asked.every((u) => u.host === "maps.googleapis.com"));
    shot = null; assert.deepEqual(await closeUp({ ...HERE, photo_only: true }), { missing: "Google has no photo here", cost_usd: 0 });
    shotStatus = 500; assert.deepEqual(await closeUp({ ...HERE, photo_only: true }), { missing: "Google did not answer", retry: true, cost_usd: 0 }); shotStatus = 403;
    // Nothing at all, also when Google's photo only says that there is none.
    shot = null; assert.deepEqual(await closeUp(HERE), { missing: "Google has no height map here", cost_usd: 0 });
    shot = grey; const none = await closeUp(HERE); assert.ok("missing" in none);
    shot = null; layers = 403; const refused = await closeUp(HERE); assert.ok("missing" in refused && !refused.retry && !refused.missing.includes("secret-key"));
    layers = 500; const busy = await closeUp(HERE); assert.ok("missing" in busy && busy.retry);
    asked = []; assert.ok("missing" in await closeUp({ ...HERE, radius_meters: 101 })); assert.ok("missing" in await closeUp({ ...HERE, latitude: NaN })); assert.equal(asked.length, 0);
  } finally { globalThis.fetch = original; }
});
