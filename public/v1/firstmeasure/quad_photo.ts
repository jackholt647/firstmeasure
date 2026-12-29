import { badRequest } from "./errors.js";

export function sourceSwitch(photo: boolean, suffix = "") {
  return `<style>
.sources{display:flex;gap:3px;border-radius:10px;padding:3px;background:#18242b;font:600 14px system-ui;white-space:nowrap}
.sources a{padding:7px 12px;color:#c1cfd6;text-decoration:none;border-radius:7px;margin:0}
.sources a[aria-current]{color:#09221d;background:#adede5}
.sources a:hover{outline:1px solid #adede5}
</style><div class="sources" role="group" aria-label="Imagery source">
<a href="?source=photo${suffix}" ${photo ? 'aria-current="page"' : ''}>Photography</a>
<a href="?source=tiles${suffix}" ${photo ? '' : 'aria-current="page"'}>3D tiles</a></div>`;
}

const directions = [
  ["north", 180], ["south", 0], ["east", 270], ["west", 90]
] as const;

type Center = { lat: number | null; lng: number | null };
export function photoPage(key: string, manifest: Center | null, pins: {lat:number;lon:number}[], show: unknown, image: unknown, captureZoom?: number) {
  const views = directions.filter(([name]) => image === undefined || image === "all" || image === name);
  if (!views.length) throw badRequest("invalid_quad_image", "Choose all, north, south, east or west.");
  const multi = pins.length > 1;
  const n = multi && show !== "" ? Number(show ?? 1) : 0;
  if (!Number.isInteger(n) || n < 0 || n > pins.length) throw badRequest("invalid_quad_building");
  const pin = pins[n - 1];
  const lat = pin ? pin.lat : manifest?.lat ?? pins[0]?.lat;
  const lng = pin ? pin.lon : manifest?.lng ?? pins[0]?.lon;
  const valid = typeof lat === "number" && typeof lng === "number" && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const suffix = multi ? "&amp;show=" + (n || "") : "";
  const buildings = multi ? [...pins.map((_, i) => i + 1), 0].map(i =>
    `<a href="?source=photo&amp;show=${i || ""}" ${i === n ? 'aria-current="true"' : ''}>${i ? "Building " + i : "Middle of the property"}</a>`
  ).join("") : "";
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Photography · FirstMeasure Quad view</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0b1013;color:#fff;font:14px system-ui;height:100vh;height:100dvh;display:flex;flex-direction:column}
header,nav{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:8px 12px}
header{justify-content:space-between}
a{color:#adede5;text-decoration:none}
nav:empty{display:none}
nav a{padding:6px 10px;border-radius:7px;background:#172126}
nav a[aria-current]{background:#adede5;color:#0b1013}
small{color:#b6c3ca}
main{flex:1;min-height:0;display:grid;grid-template:repeat(${views.length===1?1:2},minmax(0,1fr))/repeat(${views.length===1?1:2},minmax(0,1fr));gap:2px}
article{position:relative;background:#131d23;overflow:hidden}
.map,.notice{position:absolute;inset:0}
.map{opacity:0}
.ready .map{opacity:1}
.ready .notice{display:none}
.notice{display:grid;place-items:center;text-align:center;padding:38px 8px 8px;pointer-events:none}
article>a{position:absolute;top:9px;left:9px;background:#071116ed;color:white;padding:7px 11px;border-radius:6px;text-transform:capitalize;font-weight:600}
article>a:hover{color:#adede5}
@media(max-width:560px){small{display:none}header{gap:5px;padding:6px}.sources a{padding:6px 8px}}
${captureZoom ? "header,nav,article>a{display:none}main{gap:0}" : ""}
</style>
<header><a href="/v1/firstmeasure/quad">← Projects</a>${sourceSwitch(true, suffix)}<small>Google Maps 3.64 · 45°</small></header>
<nav>${buildings}</nav>
<main>${views.map(([name, heading]) => `<article data-heading="${heading}" data-side="${name}"><div class="map"></div>
<div class="notice" role="status">Loading photography…</div>
<a href="?source=photo${suffix}${views.length===1?"":"&amp;image="+name}">${name} ${views.length===1?"· All views":"↗"}</a></article>`).join("")}</main>
<script>
const cells=[...document.querySelectorAll('article')];
function fail(message){
  for(const cell of cells){cell.dataset.failed='true';cell.classList.remove('ready');cell.querySelector('.notice').textContent=message}
}
window.gm_authFailure=()=>fail('Google Maps could not authorize this page.');
window.initQuadPhotos=()=>{
  clearTimeout(timeout);
  if(!/^3[.]64([.]|$)/.test(google.maps.version)) return fail('Google Maps 3.64 is unavailable. Try 3D tiles.');
  for(const cell of cells){
    const heading=Number(cell.dataset.heading), notice=cell.querySelector('.notice');
    const map=new google.maps.Map(cell.querySelector('.map'),{
      center:${JSON.stringify(valid ? {lat,lng} : null)},zoom:${captureZoom ?? 22},tilt:45,heading,mapTypeId:'satellite',
      renderingType:google.maps.RenderingType.RASTER,disableDefaultUI:true,gestureHandling:'cooperative',keyboardShortcuts:false
    });
    let loaded=false;
    function check(){
      const diff=Math.abs(((Number(map.getHeading())-heading+540)%360)-180);
      const ok=!cell.dataset.failed && loaded && map.getTilt()>=40 && diff<=15;
      if(loaded) cell.dataset.loaded='true';
      ${captureZoom ? "cell.dataset.zoom=String(map.getZoom());" : ""}
      cell.classList.toggle('ready',ok);
      if(loaded&&!ok) notice.textContent='No 45° photo here. Try 3D tiles.';
    }
    ${captureZoom ? "for(const event of ['zoom_changed','heading_changed','tilt_changed']) map.addListener(event,()=>{loaded=false; delete cell.dataset.loaded;check()});" : ""}
    map.addListener('tilesloaded',()=>{loaded=true;check()});
    for(const event of ['idle','heading_changed','tilt_changed']) map.addListener(event,check);
    setTimeout(()=>{if(!loaded) notice.textContent='Photography did not load. Try 3D tiles.'},18000);
  }
};
const timeout=setTimeout(()=>fail('Google Maps did not load. Try 3D tiles.'),18000);
${!valid || !key ? `clearTimeout(timeout);fail('${valid ? "Google Maps is not configured." : "No location for this building."}');` : ""}
</script>
${valid && key ? `<script async src="https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&amp;v=3.64&amp;loading=async&amp;callback=initQuadPhotos" onerror="fail('Google Maps could not load.')"></script>` : ""}
</html>`;
}
