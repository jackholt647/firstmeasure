import assert from "node:assert/strict";
import test from "node:test";
import { applyResults, reviewState } from "../firstmeasure/photo_tests.js";
import { photoPage } from "../firstmeasure/photo_page.js";

function fixture(){
  const photos=["a","b","c"].map(id=>({id,verdict:"pending",reason:"",source:"https://example.org/"}));
  return {id:"test",project:"demo",owner:"owner",started:1,stage:"Comparing",done:false,
    model:"gpt-6.1-terra" as const,limit:3,calls:[],blocked:[],photos};
}
test("stale work becomes retryable while completed verdicts survive",()=>{
  const run=fixture();
  run.photos[0]!.verdict="match";
  const state=reviewState(run,100,600000);
  assert.equal(state.stage,"Interrupted");
  assert.equal(state.done,true);
  assert.deepEqual(state.photos.map(p=>p.verdict),["match","failed","failed"]);
});
test("an old start time does not interrupt a healthy run",()=>{
  const state=reviewState(fixture(),1650000,1800000);
  assert.equal(state.done,false);
  assert.ok(state.photos.every(p=>p.verdict==="pending"));
});
test("old failed runs cannot show pending forever",()=>{
  const state=reviewState({...fixture(),done:true,error:"Stopped"},1000,2000);
  assert.ok(state.photos.every(p=>p.verdict==="failed"&&p.reason==="Stopped"));
});
test("partial and duplicate results do not invalidate other photos",()=>{
  const {photos}=fixture();
  applyResults(photos,{photos:[{number:3,verdict:"match",reason:"roof and wings"},
    {number:1,verdict:"uncertain",reason:"trees"},{number:1,verdict:"reject",reason:"other"}]});
  assert.deepEqual(photos.map(p=>p.verdict),["failed","failed","match"]);
  applyResults(photos.filter(p=>p.verdict==="failed"),{photos:[
    {number:2,verdict:"uncertain",reason:"trees"},{number:1,verdict:"reject",reason:"other"}]});
  assert.deepEqual(photos.map(p=>p.verdict),["reject","uncertain","match"]);
});
test("the inline browser script parses",()=>{
  new Function(photoPage.split("<script>")[1]!.split("</script>")[0]!);
});

test("photo viewer zooms around the cursor, pans within the image and resets",()=>{
  const script=photoPage.slice(photoPage.indexOf("function zoomPane("),photoPage.indexOf("const resetReference="));
  const zoomPane=new Function("ResizeObserver",script+";return zoomPane")(class {observe(){}});
  function fixture(){
    const image={naturalWidth:800,naturalHeight:600,style:{transform:""}};
    const label={hidden:true,textContent:""};
    const events:Record<string,Function>={};
    const pane={
      clientWidth:400,clientHeight:300,style:{},
      getBoundingClientRect:()=>({left:10,top:20,width:400,height:300}),
      querySelector:(s:string)=>s==="img"?image:label,
      setPointerCapture:()=>{},
      addEventListener:(type:string,fn:Function)=>{events[type]=fn}
    };
    const reset=zoomPane(pane);
    return {image,label,events,pane:pane as typeof pane & Record<string,Function>,reset};
  }
  const a=fixture(),b=fixture();
  const point={clientX:310,clientY:170,pointerId:1,button:0};
  const wheel=(deltaY:number)=>a.events.wheel!({...point,deltaMode:0,deltaY,preventDefault(){}});
  wheel(-100);
  assert.equal(a.label.textContent,"128%");
  const [dx,dy,scale]=a.image.style.transform.match(/-?[0-9.]+/g)!.map(Number);
  assert.ok(Math.abs(dx!+100*scale!-100)<0.001);
  assert.equal(dy,0);
  assert.equal(b.label.hidden,true);
  for(let i=0;i<10;i++)wheel(-500);
  assert.equal(a.label.textContent,"800%");
  a.pane.onpointerdown!(point);
  a.pane.onpointermove!({...point,clientX:9000});
  a.pane.onpointerup!(point);
  assert.equal(a.image.style.transform,"translate(1400px,0px) scale(8)");
  a.pane.onpointerdown!(point);
  a.pane.onpointerup!(point);
  assert.equal(a.label.hidden,true);
  assert.equal(a.image.style.transform,"translate(0px,0px) scale(1)");
  wheel(-100);a.reset();
  assert.equal(a.label.hidden,true);
});
