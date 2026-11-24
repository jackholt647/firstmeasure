import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {writeArrayBuffer} from 'geotiff';

const solidXml='<ROOT><ROOF><POINT id="a" data="0,0,0"/><POINT id="b" data="30,0,0"/><POINT id="c" data="30,15,9"/><POINT id="d" data="0,15,9"/><LINE id="ab" path="b,a" type="EAVE"/><LINE id="bc" path="b,c" type="RAKE"/><LINE id="cd" path="d,c" type="RIDGE"/><LINE id="da" path="d,a" type="RAKE"/><FACE><POLYGON path="ab,bc,cd,da" pitch="7"/></FACE></ROOF></ROOT>';
// Match xml_generator.js: parent children ids reference sibling WALLPENETRATION faces.
const opening=(prefix,x,y)=>`<POINT id="${prefix}a" data="${x},${y},${y*.6}"/><POINT id="${prefix}b" data="${x+4},${y},${y*.6}"/><POINT id="${prefix}c" data="${x+4},${y+4},${(y+4)*.6}"/><POINT id="${prefix}d" data="${x},${y+4},${(y+4)*.6}"/><LINE id="${prefix}ab" path="${prefix}b,${prefix}a" type="CHIMNEY_FRONT"/><LINE id="${prefix}bc" path="${prefix}b,${prefix}c" type="CHIMNEY_EDGE"/><LINE id="${prefix}cd" path="${prefix}d,${prefix}c" type="CHIMNEY_BACK"/><LINE id="${prefix}da" path="${prefix}d,${prefix}a" type="CHIMNEY_EDGE"/><FACE id="${prefix}" type="WALLPENETRATION"><POLYGON path="${prefix}ab,${prefix}bc,${prefix}cd,${prefix}da" pitch="Infinity"/></FACE>`;
const xml=solidXml.replace('<FACE>','<FACE id="roof" type="ROOF" children="hole1,hole2">').replace('</ROOF>',opening('hole1',4,4)+opening('hole2',20,8)+'</ROOF>');

test('read-only roof viewer draws saved geometry, switches modes and media, and adapts to pane width',async()=>{
  const portal=await readFile(new URL('../../portal/index.php',import.meta.url),'utf8');
  const viewerScript=portal.indexOf('<script src="../libraries/apps/measurements/roof-viewer.js');
  assert.ok(viewerScript>=0 && viewerScript<portal.indexOf('<script src="../libraries/apps/measurements/project.js'),'Portal must preload the renderer before registering Measurements');
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-webgl','--use-angle=swiftshader']});
  try{
    const page=await browser.newPage({viewport:{width:1200,height:720}}),errors=[],writes=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url());});
    const solar=Buffer.from(writeArrayBuffer([[[120,130],[140,150]],[[90,100],[110,120]],[[60,70],[80,90]]],{width:2,height:2,PhotometricInterpretation:2}));
    // The viewer covers a roof-only report with the editor's default shingles, from the editor's finishes.
    await page.route(url=>url.host==='roof.test'&&url.pathname.startsWith('/measure/internal/'),r=>readFile(new URL('../../measure/internal/'+new URL(r.request().url()).pathname.split('/measure/internal/')[1],import.meta.url)).then(body=>r.fulfill({contentType:'text/javascript',body}),()=>r.fulfill({status:404,body:''})));
    await page.route(url=>url.host==='roof.test'&&!url.pathname.startsWith('/measure/internal/'),r=>r.request().url().endsWith('.json')?r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,project:{manifest:{pdf_sync:{status:'completed',completed_at:r.request().url().includes('old')?'2026-11-10T12:00:00Z':'2026-11-17T12:00:00Z'}}}})}):r.request().url().endsWith('.tif')?r.fulfill({contentType:'image/tiff',body:solar}):r.fulfill({contentType:r.request().url().endsWith('.xml')?'application/xml':'text/html',body:r.request().url().endsWith('.xml')?xml:'<style>body{margin:0;font-family:Arial}#viewer{height:700px}</style><div id="viewer"></div>'}));
    await page.goto('http://roof.test/');
    await page.addScriptTag({content:await readFile(new URL('../../libraries/apps/measurements/roof-viewer.js',import.meta.url),'utf8')});
    await page.addScriptTag({url:'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js'});
    // Observe actual mesh rendering without a production debug API.
    await page.evaluate(()=>{const Renderer=THREE.WebGLRenderer;THREE.WebGLRenderer=function(options){const renderer=new Renderer(options),render=renderer.render;renderer.render=function(scene,camera){window.drawnScene=scene;window.drawnCamera=camera;return render.call(renderer,scene,camera);};return renderer;};});
    await page.evaluate(()=>{window.viewer=FirstMeasureRoofViewer.mount(document.querySelector('#viewer'),{xmlUrl:'/model.xml',measurements:{ridgesLf:{value:166.4845006259476}},onMeasurementChange:(key,value)=>window.measurementEdit={key,value},media:[{label:'Aerial view',url:'/rgb.tif',solar:true},{label:'Reference photo',url:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="tan"/></svg>')}]});});
    await page.waitForFunction(()=>document.querySelector('.fm-roof-canvas canvas') && document.querySelector('.fm-roof-message').hidden,{},{timeout:45000});
    const assertOpenings=async()=>{
      const result=await page.evaluate(()=>{
        const meshes=[];drawnScene.traverse(o=>{if(o.isMesh)meshes.push(o);});
        let area=0;
        for(const mesh of meshes){const a=mesh.geometry.attributes.position;for(let i=0;i<a.count;i+=3){const x=a.getX(i+1)-a.getX(i),z=a.getZ(i+1)-a.getZ(i),xx=a.getX(i+2)-a.getX(i),zz=a.getZ(i+2)-a.getZ(i);area+=Math.abs(x*zz-z*xx)/2;}}
        const hit=(x,y)=>new THREE.Raycaster(new THREE.Vector3((x-15)*100/30,300,-(y-7.5)*100/30),new THREE.Vector3(0,-1,0)).intersectObjects(meshes).length;
        return {count:meshes.length,area,hole1:hit(6,6),hole2:hit(22,10),solid:hit(15,7)};
      });
      assert.equal(result.count,1,'Penetration faces must not become roof meshes');
      assert.ok(Math.abs(result.area-(450-32)*(100/30)**2)<.01,'Triangles must exclude both hole areas');
      assert.equal(result.hole1,0);assert.equal(result.hole2,0);assert.ok(result.solid>0);
    };
    await page.getByRole('button',{name:'Reset view',exact:true}).click();
    await assertOpenings();
    const roofLook=()=>page.evaluate(()=>{let mesh;drawnScene.traverse(o=>{if(o.isMesh&&o.userData.roofOnlyMaterial)mesh=o;});const m=mesh.material,uv=mesh.geometry.attributes.uv,v=Array.from({length:uv.count},(_,i)=>uv.getY(i));return {map:m.map?.image?.width||0,category:m.map?.userData?.roofCategory||null,normal:!!m.normalMap,vSpan:Math.max(...v)-Math.min(...v)};});
    const shingles=await roofLook();
    assert.equal(shingles.category,'shingles','A roof-only report takes the editor default covering');assert.equal(shingles.map,512,'The dense editor shingle map, not the old 128 px tile');assert.ok(shingles.normal);
    // The face rises 9 ft over a 15 ft run, 17.49 ft (5.33 m) up the slope: 9.3 repeats of the 0.572 m, four-course tile.
    assert.ok(Math.abs(shingles.vSpan-Math.hypot(15,9)/3.28084/.572)<.01,String(shingles.vSpan));
    await page.waitForFunction(()=>document.querySelector('[data-id=media-0] img'));
    await page.getByRole('button',{name:'Aerial view',exact:true}).click();assert.equal(await page.locator('.fm-roof-media').getAttribute('src').then(x=>x.startsWith('blob:')),true);
    await page.getByRole('button',{name:'3D roof model',exact:true}).click();
    assert.equal(await page.locator('.fm-roof-gallery').evaluate(e=>e.classList.contains('is-compact')),false);
    assert.equal(await page.locator('.fm-roof-key').isVisible(),true);
    // Animations are checked by every frame's box, not one timed sample: software WebGL makes headless frames slow.
    const box=sel=>page.evaluate(s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)};},sel);
    const frames=(button,sel)=>page.evaluate(async([button,sel])=>{document.querySelector(button).click();const out=[],t0=performance.now();while(performance.now()-t0<450){await new Promise(r=>requestAnimationFrame(r));const r=document.querySelector(sel)?.getBoundingClientRect();out.push(r&&{width:Math.round(r.width),height:Math.round(r.height)});}return out;},[button,sel]);
    const beforeHeight=await page.locator('.fm-roof-canvas').evaluate(el=>el.clientHeight);
    const keyHeight=await page.locator('.fm-roof-key-tray').evaluate(e=>e.clientHeight),keyFrames=await frames('[aria-label="Collapse key"]','.fm-roof-key-tray');assert.ok(keyFrames.some(r=>r.height>1&&r.height<keyHeight),JSON.stringify(keyFrames));await page.waitForTimeout(300);assert.ok(await page.locator('.fm-roof-key-tray').evaluate(e=>e.clientHeight)<2);assert.ok(await page.locator('.fm-roof-canvas').evaluate(el=>el.clientHeight)>beforeHeight);await page.getByRole('button',{name:'Expand key',exact:true}).click();await page.waitForTimeout(300);
    // Expand grows the panel out of its spot over the page and Shrink takes it back there, both animated (GP-212); a
    // box of the gallery's height keeps the page's layout meanwhile.
    await page.locator('#viewer').evaluate(e=>{e.style.cssText='width:560px;height:420px;margin:120px 0 0 300px';});await page.waitForTimeout(100);
    const spot=await box('#viewer .fm-roof-gallery'),full={x:0,y:0,width:1200,height:720};
    const growing=await frames('[aria-label="Expand"]','.fm-roof-expanded');assert.equal(await box('#viewer .fm-roof-place').then(r=>r.height),spot.height);
    assert.ok(growing.some(r=>r&&r.width>spot.width+10&&r.width<full.width-10),JSON.stringify(growing));
    await page.waitForFunction(()=>!document.querySelector('.fm-roof-expanded.is-moving'));assert.deepEqual(await box('.fm-roof-expanded'),full);
    const shrinking=await frames('[aria-label="Shrink"]','.fm-roof-expanded');assert.ok(shrinking.some(r=>r&&r.width>spot.width+10&&r.width<full.width-10),JSON.stringify(shrinking));
    await page.waitForFunction(()=>!document.querySelector('.fm-roof-expanded'));assert.deepEqual(await box('#viewer .fm-roof-gallery'),spot);assert.equal(await page.locator('.fm-roof-place').count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Expand');
    await page.emulateMedia({reducedMotion:'reduce'});await page.getByRole('button',{name:'Expand',exact:true}).click();assert.equal(await page.locator('.fm-roof-expanded.is-moving').count(),0);assert.deepEqual(await box('.fm-roof-expanded'),full);
    await page.keyboard.press('Escape');assert.equal(await page.locator('.fm-roof-expanded').count(),0);await page.emulateMedia({reducedMotion:null});
    await page.locator('#viewer').evaluate(e=>{e.style.cssText='';});await page.waitForTimeout(100);
    const canvasBox=await page.locator('.fm-roof-canvas').boundingBox(),legend=await page.locator('.fm-roof-legend').boundingBox();assert.ok(legend.y>=canvasBox.y+canvasBox.height-1);assert.equal(await page.locator('[data-texture]').innerText(),'');
    assert.equal(await page.locator('.fm-roof-key-row').count(),15);assert.equal(await page.locator('.fm-roof-tools [data-key]').count(),0);assert.match(await page.locator('.fm-roof-key').innerText(),/Skylight/);assert.match(await page.locator('[data-edge-select=CHIMNEY_EDGE]').getAttribute('title'),/Chimney Step/);assert.doesNotMatch(await page.locator('.fm-roof-key').innerText(),/Step flashing/);
    const ridge=page.getByRole('textbox',{name:'Ridge length',exact:true});assert.equal(await ridge.inputValue(),'166','whole feet, as the report prints a line total');await ridge.fill('e-3');assert.equal(await ridge.inputValue(),'166');await ridge.fill('25.378');await ridge.press('Tab');assert.equal(await ridge.inputValue(),'25');assert.deepEqual(await page.evaluate(()=>measurementEdit),{key:'ridgesLf',value:25.378});
    await page.getByRole('button',{name:'Highlight Ridge',exact:true}).click();assert.equal(await page.locator('[data-edge-select=RIDGE]').getAttribute('aria-pressed'),'true');const highlights=await page.evaluate(()=>{const lines=[];drawnScene.traverse(o=>{if(o.isLine)lines.push({type:o.userData.type,opacity:o.material.opacity,depth:o.material.depthTest,color:o.material.color.getHexString()});});return lines;});assert.ok(highlights.filter(o=>o.type==='RIDGE').every(o=>o.opacity===1&&!o.depth&&o.color==='ffffff'));assert.ok(highlights.filter(o=>o.type!=='RIDGE').every(o=>o.opacity<.3));await page.getByRole('button',{name:'Highlight Ridge',exact:true}).click();assert.equal(await page.locator('[data-edge-select=RIDGE]').getAttribute('aria-pressed'),'false');
    await page.getByRole('button',{name:'Pitch labels',exact:true}).click();assert.equal(await page.locator('[data-pitch]').getAttribute('aria-pressed'),'true');const anchor=await page.evaluate(()=>{let sprite;const meshes=[];drawnScene.traverse(o=>{if(o.isSprite)sprite=o;if(o.isMesh)meshes.push(o);});return {pitch:sprite.userData.pitch,visible:sprite.parent.visible,hits:new THREE.Raycaster(sprite.position.clone().add(new THREE.Vector3(0,200,0)),new THREE.Vector3(0,-1,0)).intersectObjects(meshes).length};});assert.equal(anchor.pitch,7);assert.ok(anchor.visible);assert.ok(anchor.hits>0,'Pitch label is mounted over the actual face, outside its openings');await page.getByRole('button',{name:'Pitch labels',exact:true}).click();assert.equal(await page.locator('[data-pitch]').getAttribute('aria-pressed'),'false');
    await page.getByRole('button',{name:'Area labels',exact:true}).click();assert.equal(await page.locator('[data-area]').getAttribute('aria-pressed'),'true');assert.ok(await page.evaluate(()=>{let sprite;drawnScene.traverse(o=>{if(o.isSprite)sprite=o;});return sprite.parent.visible&&sprite.userData.area>0;}));await page.getByRole('button',{name:'Pitch labels',exact:true}).click();assert.ok((await page.evaluate(()=>viewer.serialize())).pitch&&(await page.evaluate(()=>viewer.serialize())).area);await page.getByRole('button',{name:'Area labels',exact:true}).click();assert.equal((await page.evaluate(()=>viewer.serialize())).area,false);await page.getByRole('button',{name:'Pitch labels',exact:true}).click();
    await page.getByRole('tab',{name:'Pitches',exact:true}).click();assert.equal(await page.locator('.fm-roof-pitches th[scope=col]').first().textContent(),'7/12');assert.deepEqual(await page.locator('.fm-roof-pitches th[scope=row]').allTextContents(),['Pitch','Squares']);assert.equal(await page.locator('.fm-roof-pitches tr').count(),2);assert.equal(await page.getByRole('textbox',{name:'7/12 pitch squares',exact:true}).inputValue(),'4.84','the report sums each face at its pitch less its chimney holes (FM-520)');await page.getByRole('textbox',{name:'7/12 pitch squares',exact:true}).fill('5.25');await page.getByRole('textbox',{name:'7/12 pitch squares',exact:true}).press('Tab');assert.deepEqual(await page.evaluate(()=>measurementEdit),{key:'pitch7Squares',value:5.25});
    await page.getByRole('tab',{name:'Summary',exact:true}).click();assert.match(await page.locator('.fm-roof-summary').textContent(),/Predominant pitch7\/12/);assert.match(await page.locator('.fm-roof-summary').textContent(),/4 × 5 ft2 chimneys/);await page.getByRole('button',{name:'Collapse key',exact:true}).click();await page.waitForTimeout(300);assert.equal(await page.locator('[data-key]').getAttribute('aria-expanded'),'false');await page.getByRole('tab',{name:'Pitches',exact:true}).click();assert.equal(await page.locator('[data-key]').getAttribute('aria-expanded'),'true');await page.getByRole('tab',{name:'Line types',exact:true}).click();
    const interior=await page.evaluate(()=>FirstMeasureRoofViewer.faceLabelAnchor({points:[[0,0,0],[20,0,0],[20,20,0],[0,20,0]],holes:[[[4,4,0],[16,4,0],[16,16,0],[4,16,0]]],pitch:0}));assert.ok(interior.point[0]<4||interior.point[0]>16||interior.point[1]<4||interior.point[1]>16);assert.ok(interior.clearance>1);
    await page.getByRole('button',{name:'Texture',exact:true}).click();
    assert.equal(await page.locator('[data-texture]').getAttribute('aria-pressed'),'false');
    assert.deepEqual(await roofLook().then(r=>[r.map,r.normal]),[0,false],'Untextured drops the covering');
    await assertOpenings();
    assert.equal(await page.locator('[data-lines]').getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('.fm-roof-key').innerText(),/Eave/);assert.match(await page.locator('.fm-roof-key').innerText(),/Ridge/);
    await mkdir(new URL('../../../output/measurements-viewer/',import.meta.url),{recursive:true});
    await page.screenshot({path:new URL('../../../output/measurements-viewer/geometry-wide.png',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')});
    await page.setViewportSize({width:420,height:720});
    await page.waitForFunction(()=>document.querySelector('.fm-roof-gallery').classList.contains('is-compact'));
    await page.getByRole('button',{name:'Reference photo',exact:true}).click();assert.equal(await page.locator('.fm-roof-tools').isVisible(),false);
    await page.getByRole('button',{name:'3D roof model',exact:true}).click();assert.equal(await page.locator('.fm-roof-tools').isVisible(),true);
    await page.getByRole('button',{name:'Colored lines',exact:true}).click();
    assert.equal(await page.locator('[data-lines]').getAttribute('aria-pressed'),'false');
    await page.getByRole('button',{name:'Texture',exact:true}).click();
    assert.equal(await page.locator('[data-texture]').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('[data-lines]').getAttribute('aria-pressed'),'false');
    await page.getByRole('button',{name:'Colored lines',exact:true}).click();
    assert.equal(await page.locator('.fm-roof-key').isVisible(),true);
    await page.screenshot({path:new URL('../../../output/measurements-viewer/textured-compact.png',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')});
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    assert.equal(await page.evaluate(xml=>FirstMeasureRoofViewer.parseModel(xml)[0].faces[0].points.length,xml),4);
    assert.deepEqual(await page.evaluate(xml=>{const roof=xml.match(/<ROOF>[\s\S]*<\/ROOF>/)[0];return FirstMeasureRoofViewer.parseModel('<ROOT>'+roof+roof+'</ROOT>').map(r=>r.faces.map(f=>f.holes.length));},xml),[[2],[2]],'Face ids stay scoped to their structure');
    assert.equal(await page.evaluate(xml=>FirstMeasureRoofViewer.parseModel(xml)[0].faces[0].holes.length,solidXml),0);
    const classified=await page.evaluate(()=>{const xml='<ROOT><ROOF><POINT id="C1" data="0,0,0"/><POINT id="C2" data="1,0,0"/><POINT id="C3" data="1,1,0"/><LINE id="L1" path="C1,C2" type="STEPFLASH"/><LINE id="L2" path="C2,C3" type="FLASHING"/></ROOF></ROOT>';return [...FirstMeasureRoofViewer.parseModel(xml,[{path:'C1,C2',type:'CHIMNEY_EDGE'},{path:'C2,C3',type:'CHIMNEY_BACK'}])[0].lines.values()].map(line=>line.type);});
    assert.deepEqual(classified,['CHIMNEY_EDGE','CHIMNEY_BACK']);
    const uvs=await page.evaluate(()=>{
      const f=[[0,0,0],[12,0,0],[12,12,9],[0,12,9]];
      const rotate=([x,y,z])=>[(x-y)/Math.sqrt(2),(x+y)/Math.sqrt(2),z];
      return [FirstMeasureRoofViewer.faceTextureUVs(f),FirstMeasureRoofViewer.faceTextureUVs(f.map(rotate))];
    });
    for(const uv of uvs){assert.ok(Math.abs(uv[2][0]-uv[1][0])<1e-8);assert.ok(Math.abs(Math.abs(uv[2][1]-uv[1][1])-1.25)<1e-8);}
    await page.evaluate(()=>viewer.destroy());assert.equal(await page.locator('canvas').count(),0);
    await page.evaluate(()=>{const root=document.querySelector('#viewer');root.hidden=true;window.viewer=FirstMeasureRoofViewer.mount(root,{xmlUrl:'/model.xml',standalone:true});});
    await page.waitForFunction(()=>document.querySelector('.fm-roof-canvas canvas')&&document.querySelector('.fm-roof-message').hidden);
    assert.ok(await page.evaluate(()=>drawnCamera.position.toArray().every(Number.isFinite)),'Hidden eager initialization retains a finite camera');
    await page.evaluate(()=>{document.querySelector('#viewer').hidden=false;viewer.setVisible(true);});
    assert.ok(await page.evaluate(()=>drawnCamera.position.toArray().every(Number.isFinite)));await assertOpenings();
    await page.evaluate(()=>viewer.destroy());
    // A report whose latest PDF predates FM-520 printed each face's whole outline: its model adds the chimneys back to
    // match that PDF. One rendered since shows the holes taken off. Nothing on screen says which.
    for(const [state,squares] of [['/state-old.json','5.21'],['/state-new.json','4.84']]){
      await page.evaluate(url=>{window.viewer=FirstMeasureRoofViewer.mount(document.querySelector('#viewer'),{xmlUrl:'/model.xml',reportStateUrl:url});},state);
      await page.waitForFunction(()=>document.querySelector('.fm-roof-canvas canvas')&&document.querySelector('.fm-roof-message').hidden);
      await page.getByRole('tab',{name:'Pitches',exact:true}).click();
      assert.equal(await page.getByRole('textbox',{name:'7/12 pitch squares',exact:true}).inputValue(),squares,state);
      assert.doesNotMatch(await page.locator('#viewer').innerText(),/hole|FM-520|net|gross/i);
      await page.evaluate(()=>viewer.destroy());
    }
  }finally{await browser.close();}
});

test('media uses only the frozen report aerial and retains reference photos',async()=>{
  const source=await readFile(new URL('../../libraries/apps/measurements/project.js',import.meta.url),'utf8');
  const start=source.indexOf('        media: terminalWithoutReport ? [] : [')+'        media: '.length;
  const end=source.indexOf('        hasCheckedArtifacts:',start);
  const media= new Function('data','files','terminalWithoutReport','projectId','fmUrl','return '+source.slice(start,end).trim().replace(/,$/,''));
  const image='data:image/jpeg;base64,YWJj';
  const files=['rgb.tif','apple.jpg','google.png','azure.png','customer-reference-1.jpg'].map(name=>({name}));
  const result=media({project:{pdf_state:{solarImg:image}}},files,false,'report',x=>x);
  assert.equal(result.length,2);assert.deepEqual(result[0],{url:image,label:'Aerial view'});
  assert.equal(media({project:{}},files,false,'report',x=>x).length,1);
  assert.deepEqual(media({project:{pdf_state:{solarImg:image}}},files,true,'report',x=>x),[]);
});
