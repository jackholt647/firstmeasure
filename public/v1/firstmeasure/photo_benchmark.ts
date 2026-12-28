import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { FirstMeasureError } from "./errors.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { evaluateBatch, options } from "./photo_providers.js";

type Photo={id:string;source:string;verdict:string;reason:string};
type Source={id:string;owner:string;project:string;photos:Photo[];done:boolean};
type Inputs={
  sourceNames:string[];
  reference:(project:string,name:string)=>Promise<Buffer|null>;
  storedPhoto:(run:string,id:string)=>Promise<Buffer|null>;
  applyResults:(photos:Photo[],data:unknown)=>void;
};
type Attempt={
  model:string;started:number;updated:number;stage:string;done:boolean;estimate:number;
  photos:Photo[];calls:Awaited<ReturnType<typeof evaluateBatch>>["call"][];
};
type Board={refs:string[];hashes:string[];attempts:Attempt[]};
const boards="photo_benchmarks",images="photo_benchmark_refs";
const fail=(message:string)=>new FirstMeasureError("photo_benchmark",400,message);
const hash=(data:Buffer)=>createHash("sha256").update(data).digest("hex");
async function read(run:Source){
  return (await readInternalDocument(boards,run.id))?.data as Board|undefined;
}
async function frozen(run:Source){
  return (await readInternalDocument(images,run.id))?.data as Record<string,string>|undefined;
}
export async function benchmarkStatus(run:Source){
  const board=await read(run);
  for(const a of board?.attempts||[]){
    if(!a.done&&Date.now()-a.updated>210000){
      a.stage="Interrupted · usage may be incomplete";a.done=true;
    }
  }
  return {refs:board?.refs||[],attempts:board?.attempts||[],models:await options()};
}
export async function benchmarkReference(run:Source,name:string){
  if(!(await read(run))?.refs.includes(name)) return null;
  const data=(await frozen(run))?.[name];
  return data?Buffer.from(data,"base64"):null;
}
const request=z.object({benchmark:z.string().uuid(),model:z.string(),version:z.number().int().nonnegative()}).strict();
export async function startBenchmark(body:unknown,owner:string,ownedRun:(id:string,owner:string)=>Promise<Source>,inputs:Inputs){
  const req=request.parse(body);
  const release=await acquireFirstMeasureLock("photo-review:"+owner,{ttlMs:180000,waitMs:0})
    .catch(()=>{throw fail("Another photo run is active. Check its progress.");});
  let started=false;
  try{
    const run=await ownedRun(req.benchmark,owner);
    if(!run.done||!run.photos.length||run.photos.length>40) throw fail("Choose a finished run with saved photos.");
    const selected=(await options()).find(m=>m.model===req.model);
    if(!selected?.ready||!selected.price) throw fail("Provider or pricing unavailable on dev.");
    const {provider,model,price}=selected;
    const board:Board=await read(run)??{refs:[],hashes:[],attempts:[]};
    if(board.attempts.length!==req.version) throw fail("Results changed. Refresh before starting another comparison.");
    const fresh=!board.attempts.length;
    const refs:Record<string,string>=fresh?{}:await frozen(run)??{};
    if(fresh){
      for(const name of inputs.sourceNames){
        const image=await inputs.reference(run.project,name);
        if(image){refs[name]=image.toString("base64");board.refs.push(name);}
        if(board.refs.length===3) break;
      }
    }
    if(!board.refs.length||board.refs.some(name=>!refs[name])) throw fail("Missing benchmark references.");
    // Validate every input before spending anything. Refuse to mix changed imagery into an existing set.
    const previews:string[]=[],hashes:string[]=[];
    for(const p of run.photos){
      const image=await inputs.storedPhoto(run.id,p.id);
      if(!image) throw fail("A saved photo is missing.");
      const preview=await sharp(image).resize(704,704,{fit:"inside"}).jpeg().toBuffer();
      previews.push(preview.toString("base64"));hashes.push(hash(preview));
    }
    if(fresh){
      board.hashes=hashes;
      await saveInternalDocument(images,run.id,{data:refs},{replace:true});
    }else if(hashes.join()!==board.hashes.join()) throw fail("Saved images changed. This benchmark is read-only.");
    const batches=Math.ceil(previews.length/10),rates=price.usd_per_million_tokens;
    const estimate=((1000*(previews.length+batches*board.refs.length)+250*batches)*rates.input+
      120*previews.length*rates.output)/1e6;
    const attempt:Attempt={model,started:Date.now(),updated:Date.now(),estimate,stage:"Starting",done:false,calls:[],
      photos:run.photos.map(p=>({...p,verdict:"pending",reason:""}))};
    board.attempts.push(attempt);
    async function save(){
      attempt.updated=Date.now();
      await saveInternalDocument(boards,run.id,{data:board},{replace:true});
    }
    await save();
    async function execute(){
      for(let i=0;i<previews.length;i+=10){
        attempt.stage="Batch "+(1+i/10)+" of "+batches;
        await save();
        const {call,data}=await evaluateBatch(provider,model,price,board.refs.map(name=>refs[name]!),previews.slice(i,i+10));
        attempt.calls.push(call);
        if(!data){attempt.stage=call.status===200?"Invalid or incomplete response":"Provider failed ("+call.status+")";return;}
        const batch=attempt.photos.slice(i,i+10);
        inputs.applyResults(batch,data);
        if(batch.every(p=>p.verdict==="failed")){attempt.stage="No valid verdicts";return;}
      }
      attempt.stage=attempt.photos.some(p=>p.verdict==="failed")?"Partial":"Complete";
    }
    started=true;
    void execute().catch(()=>{attempt.stage="Interrupted · usage may be incomplete";})
      .finally(async()=>{attempt.done=true;try{await save();}finally{await release();}})
      .catch(()=>console.error("Could not save photo benchmark",run.id));
    return {id:run.id};
  }finally{if(!started) await release();}
}
