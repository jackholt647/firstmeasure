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
