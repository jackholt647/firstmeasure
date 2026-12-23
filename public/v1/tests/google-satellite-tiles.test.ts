import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { googleSatelliteFromTiles } from "../firstmeasure/google_satellite_tiles.js";

const point = { lat: 42.4876693, lng: -83.254439 }, scale = 2 ** 21, sin = Math.sin(point.lat * Math.PI / 180);
const centre = [(point.lng / 360 + .5) * 256 * scale, (.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 256 * scale];

for (const tile of [256, 512]) test(`map tiles of ${tile} px become the static map's picture, centred on the point`, async () => {
  const zoom = tile === 256 ? 21 : 20, warnings: string[] = [];
  const image = await googleSatelliteFromTiles(point, "SECRET", (w) => warnings.push(w), (async (input: string) => {
    const url = String(input); if (url.includes("createSession")) return new Response(JSON.stringify({ session: "s", tileWidth: tile, tileHeight: tile }));
    const [, z, x, y] = url.match(/2dtiles\/(\d+)\/(\d+)\/(\d+)/)!.map(Number); assert.equal(z, zoom);
    // Red and green say where in the world each pixel is, so the crop can be checked to the pixel.
    const data = Buffer.alloc(tile * tile * 3); for (let j = 0; j < tile; j++) for (let i = 0; i < tile; i++) { data[(j * tile + i) * 3] = (x! * tile + i) & 255; data[(j * tile + i) * 3 + 1] = (y! * tile + j) & 255; }
    return new Response(new Uint8Array(await sharp(data, { raw: { width: tile, height: tile, channels: 3 } }).png().toBuffer()));
  }) as never);
  assert.deepEqual(warnings, []);
  const { data, info } = await sharp(image!).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1280, 1280]);
  const middle = (640 * 1280 + 640) * 3, off = (a: number, b: number) => Math.min((a - b) & 255, (b - a) & 255);
  assert.ok(off(data[middle]!, Math.round(centre[0]!) & 255) <= 1); assert.ok(off(data[middle + 1]!, Math.round(centre[1]!) & 255) <= 1);
});

test("a refusal gives no picture and never logs the key", async () => {
  const warnings: string[] = [];
  assert.equal(await googleSatelliteFromTiles(point, "SECRET", (w) => warnings.push(w), (async () => new Response("not activated key=SECRET", { status: 403 })) as never), null);
  assert.match(warnings[0]!, /403 not activated/); assert.ok(!warnings[0]!.includes("SECRET"));
});
