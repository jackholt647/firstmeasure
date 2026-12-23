import { fetchSolarWithRetry } from "./transient_failure.js";

const WORLD = 256 * 2 ** 21; // pixels around the world at the scale of a zoom 20, scale 2 static map
const SIZE = 1280;

/**
 * The picture Maps Static gives for zoom=20, size=640x640, scale=2, put together from Google's Map Tiles API instead: same
 * centre, scale and size, as PNG. For keys whose Google project has Map Tiles on but not Maps Static (FM-339).
 * Never throws: null when a tile is missing. The reason goes to `warn`, without the URL, which carries the key.
 */
export async function googleSatelliteFromTiles(point: { lat: number; lng: number }, key: string, warn: (reason: string) => void, request: typeof fetchSolarWithRetry = fetchSolarWithRetry) {
  try {
    if (!key) { warn("no Map Tiles key"); return null; }
    const base = "https://tile.googleapis.com/v1", started = await request(`${base}/createSession?key=${encodeURIComponent(key)}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mapType: "satellite", language: "en-US", region: "US" })
    });
    if (!started.ok) { warn(`session ${started.status} ${hideKey(await started.text())}`); return null; }
    const session = await started.json() as { session?: string; tileWidth?: number }, tile = Number(session.tileWidth) || 256, zoom = 21 - Math.log2(tile / 256);
    if (!session.session || !Number.isInteger(zoom)) { warn("unexpected session"); return null; }

    const sin = Math.sin(point.lat * Math.PI / 180);
    const left = Math.round((point.lng / 360 + .5) * WORLD - SIZE / 2), top = Math.round((.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD - SIZE / 2);
    const x0 = Math.floor(left / tile), y0 = Math.floor(top / tile), x1 = Math.floor((left + SIZE - 1) / tile), y1 = Math.floor((top + SIZE - 1) / tile), wanted: Array<{ x: number; y: number }> = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) wanted.push({ x, y });
    const parts = await Promise.all(wanted.map(async ({ x, y }) => {
      const response = await request(`${base}/2dtiles/${zoom}/${x}/${y}?session=${encodeURIComponent(session.session!)}&key=${encodeURIComponent(key)}`);
      if (!response.ok) throw new Error(`tile ${response.status} ${hideKey(await response.text())}`);
      return { input: Buffer.from(await response.arrayBuffer()), left: (x - x0) * tile, top: (y - y0) * tile };
    }));
    const sharp = (await import("sharp")).default;
    const whole = await sharp({ create: { width: (x1 - x0 + 1) * tile, height: (y1 - y0 + 1) * tile, channels: 3, background: "#000" } }).composite(parts).png().toBuffer();
    return new Uint8Array(await sharp(whole).extract({ left: left - x0 * tile, top: top - y0 * tile, width: SIZE, height: SIZE }).png().toBuffer());
  } catch (error) {
    warn(hideKey(String((error as Error)?.message || error)));
    return null;
  }
}

const hideKey = (value: string) => value.replace(/(key|session)=[^&\s"']+/gi, "$1=***").replace(/\s+/g, " ").trim().slice(0, 300);
