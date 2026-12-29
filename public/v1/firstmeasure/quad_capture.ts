import { chromium, type Page } from "playwright-core";
import sharp from "sharp";
import { env } from "../src/config/env.js";
import { googleProviderKey } from "../src/config/provider_keys.js";
import { resolveBrowserExecutablePath } from "./pdf_runtime.js";
import { photoPage } from "./quad_photo.js";

export const sides = ["north", "south", "east", "west"] as const;
export type Photos = Partial<Record<typeof sides[number], Buffer>>;
type Place = { lat: number; lon: number };

// Match the 64 m horizontal frame used by angles.mjs when cropping to a building.
// Pick the highest useful integer raster zoom without making an oversized page.
function frame(lat: number, zoom: number) {
  const width = Math.round(64 * 2 ** zoom / (156543.033928 * Math.cos(lat * Math.PI / 180)));
  return { width, height: Math.round(width * 0.75) };
}

export async function photographPlace(page: Page, key: string, { lat, lon }: Place): Promise<Photos> {
  if (!Number.isFinite(lat) || Math.abs(lat) > 85 || !Number.isFinite(lon) || Math.abs(lon) > 180) return {};
  let zoom = 22;
  while (zoom > 18 && frame(lat, zoom).width > 1800) zoom--;
  const { width, height } = frame(lat, zoom);
  await page.setViewportSize({ width: width * 2, height: height * 2 });
  const url = new URL("/v1/firstmeasure/quad", env.publicBaseUrl).href;
  const body = photoPage(key, {lat, lng:lon}, [], undefined, undefined, zoom);
  // Render the same page locally without a user's session or a request to the project API.
  await page.route(url, route => route.fulfill({ contentType: "text/html", body }), { times: 1 });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 });
  await page.waitForFunction(() => document.querySelectorAll("article[data-loaded],article[data-failed]").length === 4,
    undefined, { timeout: 14000 }).catch(() => {});
  // Maps can emit tilesloaded while the initial overhead layer is changing to 45 degrees.
  await page.waitForTimeout(500);
  const photos: Photos = {};
  for (const side of sides) {
    const cell = page.locator('article.ready[data-side="' + side + '"]');
    if (!await cell.count()) continue;
    try {
      const actual = Number(await cell.getAttribute("data-zoom"));
      if (!Number.isInteger(actual) || actual > zoom || actual < 18) continue;
      const size = frame(lat, actual);
      if (size.width < 320) continue;
      if (actual !== zoom) {
        // Google may clamp the requested zoom. Resize the map so its credits and scale stay intact.
        await cell.locator(".map").evaluate((el, size) => {
          el.style.width = size.width + "px";
          el.style.height = size.height + "px";
        }, size);
        await page.waitForTimeout(350);
      }
      const bytes = await cell.locator(".map").screenshot({ type: "jpeg", quality: 94, timeout: 2500 });
      const stats = await sharp(bytes).extract({ left: Math.floor(size.width / 4), top: Math.floor(size.height / 4),
        width: Math.floor(size.width / 2), height: Math.floor(size.height / 2) }).resize(80,60).png().toBuffer();
      if ((await sharp(stats).stats()).channels.some(c => c.stdev > 5) && await cell.count()) photos[side] = bytes;
    } catch { /* An unavailable side can still be drawn from the mesh. */ }
  }
  return photos;
}

export async function photographPlaces(places: Place[]): Promise<Photos[]> {
  const result: Photos[] = places.map(() => ({}));
  const key = googleProviderKey("browser_internal") || env.googleBrowserApiKey;
  if (!key || !places.length) return result;
  const browser = await chromium.launch({ executablePath: await resolveBrowserExecutablePath(), args: ["--disable-dev-shm-usage"] });
  const timer = setTimeout(() => void browser.close(), 90000);
  try {
    for (const [i, place] of places.entries()) {
      if (!browser.isConnected()) break;
      const page = await browser.newPage({ serviceWorkers: "block" }).catch(() => null);
      if (!page) break;
      try { result[i] = await photographPlace(page, key, place); }
      catch { /* Continue with other buildings. */ }
      finally { await page.close().catch(() => {}); }
    }
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
  return result;
}
