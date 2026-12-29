import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { chromium } from "playwright-core";
import { quadBuildingImage, quadBuildingsPage, quadImage, quadPage, quadPins, renderPlaces, renderQuad } from "../firstmeasure/quad.js";
import { resolveBrowserExecutablePath } from "../firstmeasure/pdf_runtime.js";

test("quad rejects unknown or repeated selectors before reading storage", async () => {
  for (const value of ["", "up", ["north", "west"]]) {
    await assert.rejects(quadImage("test", value), { code: "invalid_quad_image" });
  }
});

test("each building of a project with several pins can be asked for, and only those", async () => {
  const pins = quadPins({ pins: [{ lat: 1, lng: 2 }, { lat: "x" }] });
  assert.deepEqual(pins[0], { lat: 1, lon: 2 }); assert.deepEqual(quadPins(null), []);
  for (const n of ["0", "2", "3", "1.5", ["1"], undefined]) await assert.rejects(quadBuildingImage("test", pins, n, "north"), { code: "invalid_quad_building" });
  await assert.rejects(quadBuildingImage("test", pins, "1", "all"), { code: "invalid_quad_image" });
});
test("the page of several buildings starts on the first and shows the one that is picked", async t => {
  const executablePath = await resolveBrowserExecutablePath().catch(() => null);
  if (!executablePath) return t.skip("Requires Chromium");
  const browser = await chromium.launch({ executablePath }), asked: string[] = [], dot = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#f00" } }).jpeg().toBuffer();
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => {
      const { search, searchParams } = new URL(route.request().url());
      if (!searchParams.has("image")) return route.fulfill({ body: quadBuildingsPage(3), contentType: "text/html" });
      asked.push(search);
      return searchParams.get("building") === "3" ? route.fulfill({ status: 404, body: "{}" }) : route.fulfill({ body: dot, contentType: "image/jpeg" });
    });
    await page.goto("https://quad.invalid/quad");
    await page.locator("section").waitFor({ timeout: 4000 });
    assert.deepEqual([...asked].sort(), ["east", "north", "south", "west"].map(s => `?image=${s}&building=1`));
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.querySelector("section")!.getBoundingClientRect().bottom <= innerHeight + 1), "all four fit in the window");
    await page.getByRole("button", { name: "Building 3" }).click();
    await page.getByText("does not reach this building").waitFor({ timeout: 4000 });
    await page.getByRole("button", { name: "Middle of the property" }).click();
    await page.locator("section").waitFor({ timeout: 4000 });
    assert.ok(asked.includes("?image=north"));
  } finally { await browser.close(); }
});

// At (0,0) ECEF X is up, Y is east and Z is north. A real tile stores ECEF (x, y, z) as glTF (x, z, -y). Red square 10 m east.
function fixture() {
  const vertices: number[] = [];
  for (const [h, y, r] of [[0,0,90], [1,10,2]] as const) {
    for (const [a,b] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]] as const) {
      vertices.push(h,b*r,-(y+a*r));
    }
  }
  const bytes = Buffer.from(new Float32Array(vertices).buffer);
  return Buffer.from(JSON.stringify({
    asset: {version:"2.0"}, scene:0, scenes:[{nodes:[0]}], nodes:[{mesh:0,translation:[6378137,0,0]}],
    buffers:[{uri:"data:application/octet-stream;base64,"+bytes.toString("base64"),byteLength:bytes.length}],
    bufferViews:[{buffer:0,byteLength:bytes.length}],
    accessors:[0,1].map(i=>({bufferView:0,byteOffset:72*i,componentType:5126,count:6,type:"VEC3",min:[0,-90,-90],max:[1,90,90]})),
    meshes:[{primitives:[0,1].map(i=>({attributes:{POSITION:i},material:i}))}],
    materials:[[0,1,0,1],[1,0,0,1]].map(baseColorFactor=>({pbrMetallicRoughness:{baseColorFactor}}))
  }));
}

test("quad renders the four camera positions and serves a matching individual image", async t => {
  const executablePath = await resolveBrowserExecutablePath().catch(() => null);
  if (!executablePath) return t.skip("Requires Chromium");
  const manifest = {
    anchor:{lat:0,lon:0,name:"test",radiusMeters:90},source:"test",generatedAt:"",
    capture:{maxDepth:1,deepestLeafCount:1},
    tiles:[{file:"test.glb",distanceMeters:0,bytes:0,depth:0,sourcePath:"",geometricError:0}]
  };
  const images = await renderQuad(manifest, async () => fixture());
  assert.deepEqual(Object.keys(images).sort(), ["all","east","north","south","west"]);
  const all = images.all!, single = images.north!;
  const sheet = await sharp(all).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([sheet.info.width,sheet.info.height],[2560,1920]);
  for (const [x,y] of [[440,466],[2120,466],[640,1567],[1920,1284]] as const) {
    const i = (y*2560+x)*3;
    assert.ok(sheet.data[i]! > 220 && sheet.data[i+1]! < 30, "east marker at "+[x,y]);
  }
  const crop = await sharp(all).extract({left:0,top:0,width:1280,height:960}).raw().toBuffer();
  const north = await sharp(single).raw().toBuffer();
  assert.equal(north.length, crop.length);
  // JPEG chroma interpolation differs at the edge of a quadrant.
  const delta = north.reduce((sum, value, i) => sum + Math.abs(value - crop[i]!), 0);
  assert.ok(delta / crop.length < 0.1);
  // Aimed at a place of its own: the red square 10 m east is then in the middle, and seen from the property's middle it lies to the right.
  const places = await renderPlaces(manifest, async () => fixture(), [10, 0].map(m => ({ lat: 0, lon: m / 111320 })));
  for (const [k, x] of [[0, 640], [1, 840]] as const) {
    assert.deepEqual(Object.keys(places[k]!).sort(), ["east","north","south","west"]);
    const { data, info } = await sharp(places[k]!.south!).removeAlpha().raw().toBuffer({ resolveWithObject: true }); let sum = 0, n = 0;
    for (let y = 300; y < 660; y++) for (let u = 200; u < 1100; u++) { const i = (y * info.width + u) * 3; if (data[i]! > 200 && data[i + 1]! < 60) { sum += u; n++; } }
    assert.ok(n > 500 && Math.abs(sum / n - x) < 4, `red square at ${sum / n}, expected ${x}`);
  }
  const browser = await chromium.launch({executablePath});
  try {
    const page = await browser.newPage();
    await page.route("**/*",route => route.fulfill(route.request().url().endsWith("?image=all")
      ? {body:all,contentType:"image/jpeg"} : {body:quadPage,contentType:"text/html"}));
    await page.goto("https://quad.invalid/quad");
    await page.locator("section").waitFor({timeout:4000});
    assert.equal(await page.locator("nav a").count(),4);
    await page.locator("nav a").nth(2).click();
    assert.equal(new URL(page.url()).search,"?image=east");
  } finally { await browser.close(); }
});

test("quad picker searches by address and opens a project by ID", async t => {
  const { quadPicker } = await import("../firstmeasure/quad_picker.js");
  const executablePath = await resolveBrowserExecutablePath().catch(() => null);
  if (!executablePath) return t.skip("Requires Chromium");
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 740 } });
    await page.route("**/*", route => {
      const request = route.request();
      if (request.method() === "POST") {
        const { search } = request.postDataJSON();
        return route.fulfill({ json: { projects: [{ id: "sample", address: search || "Recent address" }], pagination: {total_pages:1} } });
      }
      if (request.url().includes("availability")) return route.fulfill({ json: {available:true} });
      return route.fulfill({ contentType: "text/html", body: quadPicker });
    });
    await page.goto("https://quad.invalid/v1/firstmeasure/quad");
    await page.getByText("3D tiles available →").waitFor({ timeout: 4000 });
    await page.getByLabel("Project address").fill("10 Main Street");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByText("10 Main Street").waitFor({ timeout: 4000 });
    assert.equal(await page.locator("section a").getAttribute("href"), "/v1/firstmeasure/projects/sample/quad");
    await page.locator("summary").click();
    await page.getByLabel("Project ID").fill("sample-123");
    await page.getByRole("button", { name: "Open" }).click();
    assert.equal(new URL(page.url()).pathname, "/v1/firstmeasure/projects/sample-123/quad");
  } finally { await browser.close(); }
});

test("photography pins Maps 3.64, keeps the building and hides overhead fallback", async t => {
  const { photoPage } = await import("../firstmeasure/quad_photo.js");
  const pins = [{lat:1,lon:2},{lat:3,lon:4}];
  const html = photoPage("test", {lat:5,lng:6}, pins, "2", undefined);
  assert.match(html, /v=3\.64&amp;/);
  assert.match(html, /source=tiles&amp;show=2/);
  assert.match(html, /center:{"lat":3,"lng":4}/);
  assert.doesNotMatch(html, /fetch\(/);
  assert.equal(photoPage("test", null, pins, "1", "north").match(/<article /g)?.length, 1);
  const executablePath = await resolveBrowserExecutablePath().catch(() => null);
  if (!executablePath) return t.skip("Requires Chromium");
  const browser = await chromium.launch({executablePath});
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.hostname === "maps.googleapis.com") {
        return route.fulfill({contentType:"application/javascript",body:`
          window.google={maps:{version:"3.64.14a", RenderingType:{RASTER:"RASTER"},
            Map: class {
              constructor(el,o){
                el.textContent=[o.heading,o.tilt,o.zoom,o.mapTypeId,o.renderingType].join("/");
                this.o=o;
              }
              getTilt(){return this.o.heading===270?0:45}
              getHeading(){return this.o.heading===90?180:this.o.heading}
              addListener(name,fn){if(name==="tilesloaded")fn()}
            }}};
          initQuadPhotos();
        `});
      }
      return route.fulfill({contentType:"text/html",body:url.searchParams.get("source")==="tiles" ? quadBuildingsPage(2) : html});
    });
    await page.goto("https://quad.invalid/quad?source=photo&show=2");
    assert.deepEqual(await page.locator(".map").allTextContents(),[180,0,270,90].map(h=>h+"/45/22/satellite/RASTER"));
    assert.equal(await page.locator(".ready").count(),2);
    assert.equal(await page.getByText("No 45° photo here.", {exact:false}).count(),2);
    await page.getByText("3D tiles",{exact:true}).click();
    assert.equal(await page.getByText("Building 2").getAttribute("aria-pressed"),"true");
    await page.getByText("Middle of the property").click();
    assert.equal(await page.getByText("Photography").getAttribute("href"),"?source=photo&show=");
  } finally { await browser.close(); }
});

test("structure photo capture accepts angled photos only, excluding flat maps, blank tiles and incorrect headings", async t => {
  const { photographPlace } = await import("../firstmeasure/quad_capture.js");
  const executablePath = await resolveBrowserExecutablePath().catch(() => null);
  if (!executablePath) return t.skip("Requires Chromium");
  const browser = await chromium.launch({executablePath});
  try {
    const page = await browser.newPage();
    await page.route("https://maps.googleapis.com/**", route => route.fulfill({contentType:"application/javascript", body:`
      window.google={maps:{version:"3.64.14a", RenderingType:{RASTER:"RASTER"},
        Map: class {
          constructor(el,o) {
            this.o=o;
            el.style.background=o.heading===90?"gray":"linear-gradient(45deg,black,white)";
          }
          getZoom(){return this.o.zoom}
          getHeading(){return this.o.heading===270?180:this.o.heading}
          getTilt(){return this.o.heading===0?0:45}
          addListener(event,fn){if(event==="tilesloaded")fn()}
        }}};
      initQuadPhotos();
    `}));
    const got = await photographPlace(page,"test",{lat:40,lon:-75});
    assert.deepEqual(Object.keys(got),["north"]);
    const meta = await sharp(got.north!).metadata();
    assert.equal(meta.format,"jpeg");
    assert.ok(Math.abs(meta.width! / meta.height! - 4/3)<0.01);
    assert.equal(await page.locator("article a:visible").count(),0);
  } finally { await browser.close(); }
});
