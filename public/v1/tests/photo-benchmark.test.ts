import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { setTimeout as delay } from "node:timers/promises";

test("photo comparisons reuse the same inputs, enforce ownership and never repeat discovery",async t=>{
  const root=await mkdtemp(path.join(tmpdir(),"photo-benchmark-"));
  Object.assign(process.env,{NODE_ENV:"test",FIRSTMATE_ENV:"test",OPENAI_API_KEY:"fixture",ANTHROPIC_API_KEY:"fixture",GEMINI_API_KEY:"fixture",CONFIG_LIBRARY_SOURCE:"snapshot",
    PLATFORM_STORAGE_ROOT:path.join(root,"platform"),INTERNAL_STORAGE_ROOT:path.join(root,"internal"),
    FIRSTMEASURE_STORAGE_ROOT:path.join(root,"measure"),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,"measure/index.sqlite")});
  const {benchmarkStatus,startBenchmark,benchmarkReference}=await import("../firstmeasure/photo_benchmark.js");
  const {applyResults}=await import("../firstmeasure/photo_tests.js");
  const {decode,options,direct,providerFor}=await import("../firstmeasure/photo_providers.js");
  const real=globalThis.fetch;
  t.after(async()=>{globalThis.fetch=real;await (await import("../ai-usage/ledger.js")).flushAiUsage()});
  const requests:string[]=[];
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    requests.push(String(init?.body));
    return Response.json({output_text:JSON.stringify({photos:[{number:1,verdict:"match",reason:"roof"}]}),
      usage:{input_tokens:1000,output_tokens:100,input_tokens_details:{cached_tokens:40}}});
  };
  const run={id:"a8d67930-a88f-4045-bd14-b3536b096332",owner:"me",project:"test",done:true,
    photos:[{source:"https://example.org",id:"1",verdict:"reject",reason:"original"}]};
  const owned=async(id:string,owner:string)=>{
    if(owner!==run.owner||id!==run.id) throw Error("Not owned");
    return run;
  };
  const jpeg=await sharp({create:{width:5,height:5,channels:3,background:"red"}}).jpeg().toBuffer();
  let loaded=0;
  const inputs={sourceNames:["google.png"],reference:async()=>{loaded++;return jpeg},storedPhoto:async()=>jpeg,applyResults};
  const body={benchmark:run.id,model:"gpt-6-luna",version:0};
  await assert.rejects(startBenchmark(body,"other",owned,inputs),/Not owned/);
  await assert.rejects(startBenchmark({...body,model:"unknown"},"me",owned,inputs),/unavailable/);
  for(let version=0;version<2;version++){
    await startBenchmark({...body,version},"me",owned,inputs);
    for(let i=0;i<60;i++){
      await delay(30);
      if((await benchmarkStatus(run)).attempts[version]?.done)break;
    }
    const a=(await benchmarkStatus(run)).attempts[version]!;
    assert.equal(a.stage,"Complete");
    assert.equal(a.photos[0]?.verdict,"match");
    assert.equal(a.calls[0]?.cached,40);
    assert.ok(a.calls[0]?.usd);
    await assert.rejects(startBenchmark(body,"me",owned,inputs),/Results changed/);
  }
  assert.equal(requests.length,2);
  assert.equal(requests[0],requests[1]);
  assert.ok(!requests[0]!.includes("web_search"));
  assert.equal(loaded,1);
  assert.deepEqual(await benchmarkReference(run,"google.png"),jpeg);
  assert.equal(run.photos[0]?.verdict,"reject");
  const list=await options();
  assert.equal(list.length,10);
  assert.equal(providerFor("unknown"),undefined);
  for(const m of list){
    assert.equal(providerFor(m.model),m.provider);
    if(m.provider==="openai")continue;
    const claude=m.provider==="anthropic";
    const page="https://example.org/123-main";
    globalThis.fetch=async(url,init)=>{
      const req=JSON.parse(String(init?.body));
      if(claude){
        assert.equal(req.model,m.model);
        assert.equal(req.tools[0].name,"web_search");
        assert.equal(req.output_config,undefined);
        return Response.json({usage:{input_tokens:30,output_tokens:5,server_tool_use:{web_search_requests:2}},
          content:[{type:"web_search_tool_result",content:[{url:page}]},{type:"text",text:page}]});
      }
      assert.ok(String(url).includes(m.model+":generateContent"));
      assert.ok(req.tools[0].google_search);
      return Response.json({usageMetadata:{promptTokenCount:30,candidatesTokenCount:5},
        candidates:[{groundingMetadata:{webSearchQueries:["one","two","two",""],groundingChunks:[{web:{uri:page}}]},
          content:{parts:[{text:page}]}}]});
    };
    const result=await direct(m.provider,m.model,"Find listings",[],"photo_test.discovery");
    assert.deepEqual(result.listing,{searches:2,sources:[page],pages:[page]});
  }
  const g=decode("gemini",{usageMetadata:{promptTokenCount:20,candidatesTokenCount:12,thoughtsTokenCount:13},
    candidates:[{content:{parts:[{thought:true,text:"hidden"},{text:"result"}]}}]});
  assert.equal(g.text,"result");assert.equal(g.counts.output_tokens,25);
  const c=decode("anthropic",{usage:{input_tokens:23,cache_read_input_tokens:7,output_tokens:12},
    content:[{type:"thinking"},{type:"text",text:"result"}]});
  assert.equal(c.text,"result");assert.equal(c.counts.input_tokens,30);
});
