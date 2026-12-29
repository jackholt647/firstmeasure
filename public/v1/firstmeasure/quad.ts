import { sourceSwitch } from "./quad_photo.js";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright-core";
import { workbench } from "./drafting.js";
import { badRequest, FirstMeasureError, notFound } from "./errors.js";
import { geodeticToECEF, readProjectGoogle3dManifest, readProjectGoogle3dTile, type Google3dManifest } from "./google3d.js";
import { resolveBrowserExecutablePath } from "./pdf_runtime.js";

// Camera positions in the editor's east / up / south frame, in production order.
const angles = [
  { name: "north", x: 0, z: -1 }, { name: "south", x: 0, z: 1 },
  { name: "east", x: 1, z: 0 }, { name: "west", x: -1, z: 0 }
];
// Concurrent requests for different sides share the same tile reads and browser.
const pending = new Map<string, Promise<Record<string, Buffer>>>();
// Each render opens a browser, so two at a time. The others wait their turn, however many; none is turned away.
const inTurn = workbench(2, 15 * 60_000);

export async function quadImage(projectId: string, image: unknown) {
  if (typeof image !== "string" || (image !== "all" && !angles.some(a => a.name === image))) {
    throw badRequest("invalid_quad_image", "Choose all, north, south, east or west.");
  }
  let job = pending.get(projectId);
  if (!job) {
    job = readProjectGoogle3dManifest(projectId).then(manifest => inTurn(1, () =>
      renderQuad(manifest, async file => (await readProjectGoogle3dTile(projectId, file)).content))
    ).finally(() => pending.delete(projectId));
    pending.set(projectId, job);
  }
  return (await job)[image]!;
}

type Place = { lat: number; lon: number };
/** The four sides of each place instead of the middle of the property, from the same capture. A place that the capture does not reach comes back as null. */
export async function quadsAt(projectId: string, places: Place[]) {
  const key = `${projectId}@${JSON.stringify(places)}`; let job = pendingPlaces.get(key);
  if (!job) {
    job = readProjectGoogle3dManifest(projectId).then(async manifest => {
      // Further out there are only coarse pieces of the 3D picture, which look like a building but are not one to measure.
      const { lat, lon, radiusMeters } = manifest.anchor, near = places.map(p => Math.hypot((p.lat - lat) * 110950, (p.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180)) + 15 <= radiusMeters);
      const some = places.filter((_, i) => near[i]), made = some.length ? await inTurn(1, () => renderPlaces(manifest, async file => (await readProjectGoogle3dTile(projectId, file)).content, some)) : [];
      return near.map(yes => yes ? made.shift() ?? null : null);
    }).finally(() => pendingPlaces.delete(key));
    pendingPlaces.set(key, job);
  }
  return job;
}
/** Where the project's pins are. One pin, or none, is the usual page: the middle of the property is the house. */
export function quadPins(manifest: unknown): Place[] {
  const pins = (manifest as { pins?: unknown })?.pins;
  return (Array.isArray(pins) ? pins : []).map(p => ({ lat: Number(p?.lat ?? NaN), lon: Number(p?.lng ?? NaN) }));
}
/** One side of one pinned building, numbered from 1. The page asks for the four sides at once, and they share one render. */
export async function quadBuildingImage(projectId: string, pins: Place[], building: unknown, image: unknown) {
  if (typeof image !== "string" || !angles.some(a => a.name === image)) throw badRequest("invalid_quad_image", "Choose north, south, east or west.");
  const n = typeof building === "string" && /^[1-9]\d{0,2}$/.test(building) ? Number(building) : 0, place = pins[n - 1];
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lon)) throw badRequest("invalid_quad_building", "This project has no such building.");
  const [images] = await quadsAt(projectId, [place]);
  if (!images) throw notFound("quad_unavailable", "The Google 3D capture does not reach this building.");
  return images[image]!;
}
const pendingPlaces = new Map<string, Promise<Array<Record<string, Buffer> | null>>>();

export async function renderQuad(manifest: Google3dManifest, read: (file: string) => Promise<Buffer>) {
  const [images] = await renderPlaces(manifest, read);
  if (!images) throw notFound("quad_unavailable", "No surface at the project center.");
  return images;
}

/** places: what to aim at. Left out: the middle of the property, with the sheet of all four. */
export async function renderPlaces(manifest: Google3dManifest, read: (file: string) => Promise<Buffer>, places?: Place[]): Promise<Array<Record<string, Buffer> | null>> {
  const { lat, lon } = manifest.anchor;
  if (!manifest.tiles.length) throw notFound("quad_unavailable", "Empty Google 3D capture.");
  const libs = path.join(path.dirname(createRequire(import.meta.url).resolve("three")), "../examples/js");
  const browser = await chromium.launch({
    executablePath: await resolveBrowserExecutablePath(),
    args: ["--enable-unsafe-swiftshader", "--disable-dev-shm-usage"]
  });
  const timer = setTimeout(() => void browser.close(), 45000 + 10000 * (places?.length ?? 0));
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    // Offline origin. No user URLs, Google credentials or portal cookies reach Chromium.
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== "https://quad.invalid") return route.abort();
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
      if (/^\/draco\/(draco_decoder\.wasm|draco_wasm_wrapper\.js|draco_decoder\.js)$/.test(url.pathname)) {
        return route.fulfill({ path: path.join(libs, "libs/draco/gltf", path.basename(url.pathname)) });
      }
      const index = /^\/tile\/(\d+)$/.exec(url.pathname)?.[1];
      const tile = index && manifest.tiles[Number(index)];
      if (!tile) return route.abort();
      try {
        await route.fulfill({ body: await read(tile.file), contentType: "model/gltf-binary" });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto("https://quad.invalid/");
    for (const file of ["../../build/three.min.js", "loaders/DRACOLoader.js", "loaders/GLTFLoader.js"]) {
      await page.addScriptTag({ path: path.join(libs, file) });
    }
    const data = await page.evaluate(async ({ lat, lon, origin, count, views, targets }) => {
      const T = (window as any).THREE;
      const scene = new T.Scene();
      const phi = lat * Math.PI / 180, lambda = lon * Math.PI / 180;
      const up = new T.Vector3(Math.cos(phi)*Math.cos(lambda), Math.cos(phi)*Math.sin(lambda), Math.sin(phi));
      const east = new T.Vector3(-Math.sin(lambda), Math.cos(lambda), 0);
      const south = east.clone().cross(up);
      const root = new T.Group();
      root.matrixAutoUpdate = false;
      root.matrix.makeBasis(east, up, south).setPosition(origin.x, origin.y, origin.z).invert();
      scene.add(root);
      // glTF has Y up, the globe has Z up: the same quarter turn as googleTileCalibrationRoot in the editor.
      const tiles = new T.Group();
      tiles.rotation.x = Math.PI / 2;
      root.add(tiles);
      const draco = new T.DRACOLoader().setDecoderPath("/draco/").setWorkerLimit(2);
      const loader = new T.GLTFLoader().setDRACOLoader(draco);
      const credits = new Set<string>(["Google"]);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(4, count) }, async () => {
        while (next < count) {
          const gltf = await loader.loadAsync("/tile/" + next++);
          for (const credit of (gltf.asset?.copyright || "").split(";")) {
            if (credit.trim()) credits.add(credit.trim());
          }
          gltf.scene.traverse((mesh: any) => {
            if (!mesh.isMesh) return;
            mesh.material = new T.MeshBasicMaterial({
              map: mesh.material.map, color: mesh.material.color, side: T.DoubleSide
            });
          });
          tiles.add(gltf.scene);
        }
      }));
      draco.dispose();
      scene.updateMatrixWorld(true);
      // The anchor is at ellipsoid height zero. Aim at the actual roof surface.
      const w = 1280, h = 960, cols = 2;
      const renderer = new T.WebGLRenderer({ antialias: true });
      renderer.outputEncoding = T.sRGBEncoding;
      renderer.setSize(w, h);
      const sheet = document.createElement("canvas");
      sheet.width = w * cols;
      sheet.height = h * cols;
      const ctx = sheet.getContext("2d")!;
      const camera = new T.OrthographicCamera(-32, 32, 24, -24, 1, 400);
      const side = document.createElement("canvas");
      side.width = w;
      side.height = h;
      return (targets ?? [null]).map(target => {
      const aim = target ? new T.Vector3(target.x, target.y, target.z).applyMatrix4(root.matrix) : new T.Vector3();
      const ray = new T.Raycaster(new T.Vector3(aim.x, 12000, aim.z), new T.Vector3(0, -1, 0));
      const hit = ray.intersectObject(root, true)[0];
      if (!hit) return null;
      const images: Record<string, string> = {};
      ctx.clearRect(0, 0, sheet.width, sheet.height);
      views.forEach(({ x, z, name }, i) => {
        camera.position.set(aim.x + x * 100, hit.point.y + 100, aim.z + z * 100);
        camera.lookAt(hit.point);
        renderer.render(scene, camera);
        ctx.save();
        ctx.translate(i % cols * w, Math.floor(i / cols) * h);
        ctx.drawImage(renderer.domElement, 0, 0);
        ctx.fillStyle = "#081317cc";
        ctx.fillRect(18, 18, 138, 44);
        ctx.fillStyle = "white";
        ctx.font = "bold 22px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(name.toUpperCase(), 87, 48);
        ctx.font = "18px sans-serif";
        ctx.textAlign = "right";
        ctx.shadowColor = "black";
        ctx.shadowBlur = 4;
        ctx.fillText("© " + [...credits].join(" · "), w - 14, h - 14, w - 28);
        ctx.restore();
        side.getContext("2d")!.drawImage(sheet, i % cols * w, Math.floor(i / cols) * h, w, h, 0, 0, w, h);
        images[name] = side.toDataURL("image/jpeg", 0.94);
      });
      if (!target) images.all = sheet.toDataURL("image/jpeg", 0.94);
      return images;
      });
    }, { lat, lon, origin: geodeticToECEF(lat, lon), count: manifest.tiles.length, views: angles, targets: places?.map(p => geodeticToECEF(p.lat, p.lon)) ?? null });
    return data.map(images => images && Object.fromEntries(Object.entries(images).map(([key, url]) =>
      [key, Buffer.from(url.split(",")[1]!, "base64")]
    )));
  } catch (error) {
    if (error instanceof FirstMeasureError) throw error;
    throw new FirstMeasureError("quad_render_failed", 502, "Could not render the Google 3D capture.");
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

export const quadPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quad view · FirstMeasure</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0b1013;color:#fff;font:16px system-ui}
body{display:flex;flex-direction:column;height:100vh;height:100dvh}
header{display:flex;justify-content:center;padding:8px}
main{flex:1;min-height:0;display:grid;place-items:center}
section{grid-area:1/1;width:min(100vw,calc((100dvh - 112px)*4/3));aspect-ratio:4/3;position:relative}
img,nav{position:absolute;inset:0;width:100%;height:100%}
nav{display:grid;grid-template:1fr 1fr/1fr 1fr}
a{color:#adede5}
aside{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);display:flex;gap:18px;padding:9px 15px;background:#0b1013ed;border-radius:9px;font-size:14px;white-space:nowrap}
aside a{text-decoration:none}
aside a:hover{text-decoration:underline}
nav a{border:1px solid #0b1013;cursor:zoom-in}
nav a:is(:hover,:focus-visible){outline:3px solid #8aefdf;outline-offset:-4px}
p{grid-area:1/1;text-align:center;padding:1rem}
[hidden]{display:none}
</style>
<header>${sourceSwitch(false)}</header>
<main>
<p role="status">Loading four views…</p>
<section hidden><img alt="North and south views above east and west views">
<nav aria-label="Open individual image">
${angles.map(a => `<a href="?image=${a.name}" aria-label="Open ${a.name} view"></a>`).join("")}
</nav></section></main>
<aside><a href="/v1/firstmeasure/quad">← Projects</a><a hidden href="?image=all">Combined JPEG ↗</a></aside>
<script>
const img=document.querySelector('img'), statusText=document.querySelector('p');
img.onload=()=>{document.querySelector('aside a:last-child').hidden=false;statusText.hidden=true;img.parentElement.hidden=false};
async function load(){
  try{
    const response=await fetch('?image=all');
    if(response.status===404){statusText.textContent='No Google 3D capture is available for this house.';return}
    if(!response.ok || !response.headers.get('content-type')?.startsWith('image/jpeg')) throw Error();
    img.src=URL.createObjectURL(await response.blob());
    await img.decode();
  }catch{statusText.innerHTML='Unable to load the views. <a href="">Try again</a>'}
}
load();
</script></html>`;

/** The page of a project with several pins: each building by itself, the first one to begin with, and the middle of the property last. */
export const quadBuildingsPage = (count: number) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quad view · FirstMeasure</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0b1013;color:#fff;font:16px system-ui;height:100vh;height:100dvh;display:flex;flex-direction:column}
nav{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 14px}
nav a{color:#adede5;text-decoration:none;margin-right:10px}
button{padding:7px 13px;border:1px solid #3b4a50;border-radius:8px;background:#172126;color:#fff;font:inherit;font-size:14px;cursor:pointer}
button[aria-pressed=true]{background:#adede5;border-color:#adede5;color:#0b1013;font-weight:600}
main{flex:1;min-height:0;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);place-items:center;overflow:hidden}
section{grid-area:1/1;height:100%;max-width:100%;aspect-ratio:4/3;display:grid;grid-template:repeat(2,minmax(0,1fr))/repeat(2,minmax(0,1fr));gap:2px}
section a{position:relative;min-width:0;min-height:0;cursor:zoom-in}
section img{width:100%;height:100%;object-fit:contain;display:block}
section a:is(:hover,:focus-visible){outline:3px solid #8aefdf;outline-offset:-4px}
p{grid-area:1/1;text-align:center;padding:1rem}
[hidden]{display:none!important}
</style>
<nav aria-label="Buildings"><a href="/v1/firstmeasure/quad">← Projects</a>${sourceSwitch(false)}${Array.from({ length: count }, (_, i) => `<button type="button" data-building="${i + 1}">Building ${i + 1}</button>`).join("")}<button type="button" data-building="">Middle of the property</button></nav>
<main><p role="status"></p><section hidden>${angles.map(a => `<a data-side="${a.name}" target="_blank"><img alt="Seen from the ${a.name}"></a>`).join("")}</section></main>
<script>
const words=document.querySelector('p'), grid=document.querySelector('section'), buttons=[...document.querySelectorAll('button')], made=new Map();
let asked=0;
async function fetchSides(building){
  return Object.fromEntries(await Promise.all([...grid.children].map(async a=>{
    const side=a.dataset.side, response=await fetch('?image='+side+(building?'&building='+building:''));
    if(response.status===404) throw new Error(building?'The Google 3D capture does not reach this building, or there is none for this property.':'No Google 3D capture is available for this property.');
    if(!response.ok||!response.headers.get('content-type')?.startsWith('image/jpeg')) throw new Error('Unable to load the views. Press the button to try again.');
    return [side,URL.createObjectURL(await response.blob())];
  })));
}
async function show(building){
  const turn=++asked;
  document.querySelector('.sources a').href='?source=photo&show='+building;
  document.querySelector('.sources a:last-child').href='?source=tiles&show='+building;
  history.replaceState(null,'','?source=tiles&show='+building);
  buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.building===building)));
  words.hidden=false; grid.hidden=true; words.textContent='Loading four views…';
  try{
    if(!made.has(building)){const job=fetchSides(building);made.set(building,job);job.catch(()=>made.delete(building))}
    const sides=await made.get(building);
    if(turn!==asked) return;
    for(const a of grid.children){a.href=sides[a.dataset.side];a.firstChild.src=a.href}
    words.hidden=true; grid.hidden=false;
  }catch(error){if(turn===asked) words.textContent=error.message}
}
buttons.forEach(b=>b.onclick=()=>show(b.dataset.building));
const first=new URLSearchParams(location.search).get('show');
show(buttons.some(b=>b.dataset.building===first)?first:'1');
</script></html>`;
