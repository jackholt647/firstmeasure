import { benchmarkPanel, benchmarkScript } from "./photo_benchmark_page.js";
export const photoPage = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Photo match · FirstMeasure</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f7f9;color:#192837;font:14px/1.5 "Segoe UI",system-ui,sans-serif}
header,.row,nav,.controls{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header{height:64px;padding:0 4vw;background:#132c3b;color:white}
header b{font-size:17px;letter-spacing:-.5px}header span{color:#abbdc8}header small{margin-left:auto;color:#86ead2}
main{max-width:1320px;margin:auto;padding:30px 4vw}h1,h2,p{margin:0}h1{font-size:29px;letter-spacing:-1px}h2{font-size:17px;letter-spacing:-.3px}
small,label,.muted{color:#596c7b;font-size:13px}label{display:grid;gap:6px;font-weight:600}
button,select,input{font:inherit;color:inherit;border:1px solid #d2dbe1;background:white;border-radius:8px;padding:10px 12px;min-width:0}
button,select{cursor:pointer}button:hover{border-color:#00826c}button:disabled{opacity:.6;cursor:wait}
.controls{margin:22px 0;align-items:end;background:white;border:1px solid #dce2e6;border-radius:14px;padding:18px}
.controls label:first-child{flex:1;min-width:min(300px,100%)}input{width:100%}select,input,button#start{height:42px}
#start{background:#007861;color:white;font-weight:600;border:none;padding:0 23px}#start:hover{background:#00604f}
.row{justify-content:space-between}.money{text-align:right;font-variant-numeric:tabular-nums}.money strong{font-size:23px;display:block}
#status{color:#00735d;font-weight:600}#notice{color:#a33c27;margin:8px 0}
#refs{display:flex;gap:12px;overflow:auto;margin:12px 0 30px}
.tile{padding:0;overflow:hidden;position:relative;display:block;text-align:left;border-radius:11px}
.tile img{width:100%;object-fit:cover;display:block;aspect-ratio:1.42;background:#e5ebef}
#refs button{flex:1;min-width:150px;max-width:340px}#refs img{height:157px}
.tag{position:absolute;left:10px;top:10px;background:#172c39dd;color:white;font-size:12px;padding:4px 9px;border-radius:6px}
.match{background:#006750}.uncertain{background:#86551a}.failed,.reject{background:#953d34}
nav{gap:5px}nav button{padding:6px 11px;border-color:transparent;background:none;font-size:13px}
nav button[aria-pressed=true]{background:#daeee9;color:#006758;font-weight:600}
#grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(246px,100%),1fr));gap:16px;margin:15px 0}
.caption{padding:12px;display:block}.caption small{display:block;margin-top:4px}
#empty{text-align:center;padding:42px 18px;border:1px dashed #c6d3db;border-radius:12px;color:#596c7b}
details{margin:15px 0;color:#526474}summary{cursor:pointer}a{color:#006753}
dialog{width:min(1160px,96vw);border:none;border-radius:16px;padding:20px}dialog::backdrop{background:#0e2235bf}
#pair{display:flex;gap:10px;margin:14px 0}
.zoomPane{position:relative;flex:1 1 0;min-width:0;height:58vh;overflow:hidden;border-radius:9px;background:#142431;touch-action:none;user-select:none;cursor:zoom-in}
.zoomPane img{display:block;width:100%;height:100%;object-fit:contain;pointer-events:none}
.zoomPane output{position:absolute;right:10px;bottom:10px;color:white;background:#0e2235db;border-radius:5px;padding:3px 8px;pointer-events:none}
.zoomPane:focus-visible{outline:3px solid #00826c}
#fit{padding:5px 12px}
#reason{margin:10px 0}#history{max-width:100%}
@media(max-width:700px){#pair{flex-direction:column}.zoomPane{flex:none;height:28vh}header{gap:8px}header span{display:none}
.controls>*{flex:1}#start{width:100%}main{padding-top:18px}h1{font-size:24px}nav{gap:0}nav button{padding:6px}}
</style></head><body>
<header><svg width="30" height="30" viewBox="0 0 30 30" fill="none" stroke="#77e2c4" stroke-width="2.5"><path d="M2 15L15 4L28 15M6 13V26H24V13M12 26V17H18V26"/></svg><b>FirstMeasure</b><span>/ &nbsp; Measurement tests</span><small>DEV &nbsp;·&nbsp; Staff only</small></header>
<main><div class="row"><div><h1>Photo match</h1><p class="muted">Compare public listing photos with project imagery.</p></div>
<div class="money"><small>Original search + review</small><strong id="cost">$0.0000</strong></div></div>
<form class="controls" id="controls"><label>Property or project ID<input id="project" list="places" required placeholder="Search by address or paste a project ID" autocomplete="off"></label>
<datalist id="places"></datalist><label>Search model<select id="model" disabled></select></label>
<label>Photo limit<input style="width:88px" type="number" min="1" max="40" value="20" required id="limit"></label>
<button id="start" disabled>Search photos</button></form>
<p id="searchPrice" class="muted" style="margin:-10px 0 15px"></p>
<select id="history" aria-label="Recent runs"><option value="">Recent runs on this browser</option></select>
<div id="notice" role="alert"></div>
<div id="recovery" hidden><button id="retry">Retry unfinished</button> <small>Uses saved photos. Only new comparisons incur API costs.</small></div>
<div class="row"><h2>Reference imagery</h2><span role="status" id="status">Loading properties…</span></div>
<div id="refs"></div>
${benchmarkPanel}
<div class="row"><h2>Listing photos</h2><nav id="tabs"></nav></div>
<div id="grid"></div><div id="empty">Select a property and start a search to review photos here.</div>
<div class="row"><details><summary>Run details</summary><div id="details">No calls yet.</div></details></div>

<small>The selected model searches listings and reviews photos. Search estimates use reported queries at list rates. Gemini may omit queries or include free usage. Review visual matches before using them.</small>
</main>
<dialog id="viewer"><div class="row"><select aria-label="Reference view" id="layer"></select><b id="verdict"></b><button id="close">Close ×</button></div>
<div id="pair">
<div class="zoomPane" id="referencePane" tabindex="0" role="group" aria-label="Measurement view" aria-describedby="zoomHelp"><img id="original" draggable="false" alt="Measurement view"><output hidden></output></div>
<div class="zoomPane" id="listingPane" tabindex="0" role="group" aria-label="Listing photo" aria-describedby="zoomHelp"><img id="candidate" draggable="false" alt="Listing photo"><output hidden></output></div>
</div>
<div class="row"><small id="zoomHelp">Scroll or click to zoom. Drag to pan. Use +, - or 0 with the image focused.</small><button id="fit">Reset zoom</button></div>
<p id="reason"></p><div class="row"><a target="_blank" rel="noopener noreferrer" id="source">Open listing ↗</a><div><button id="prev">← Previous</button> <button id="next">Next →</button></div></div></dialog>
<script>
const $=id=>document.getElementById(id), base=location.pathname, money=n=>'$'+n.toFixed(4);
let catalog=[],run=null,filter='all',visible=[],index=0,timer,serial=0;
const titles={all:'All',match:'Match',uncertain:'Uncertain',reject:'Rejected',pending:'Pending',failed:'Needs retry'};
function el(tag,text){const e=document.createElement(tag);e.textContent=text;return e}
async function api(query='',body){
 const res=await fetch(base+query,body?{method:'POST',headers:{'Content-Type':'application/json','X-Photo-Test':'1'},body:JSON.stringify(body)}:{signal:AbortSignal.timeout(15000)});
 const data=await res.json().catch(()=>({}));
 if(!res.ok)throw Object.assign(Error(res.status===401||res.status===403?'Sign in with your dev staff admin account.':data.message||data.error?.message||'Request failed ('+res.status+')'),{status:res.status});
 return data;
}
${benchmarkScript}
function project(){const value=$('project').value.trim();return catalog.find(h=>h.label===value)?.project||value}
function refs(){
 const id=project();$('refs').replaceChildren();$('layer').replaceChildren();
 if(!/^[a-zA-Z0-9_-]{1,120}$/.test(id))return;
 for(const file of frozen.length?frozen:['google.png','apple.png','azure.png','rgb.png','rgb.jpg']){
  const label=file.split('.')[0].toUpperCase(),url=frozen.length?base+'?run='+run.id+'&benchmark=1&frozen='+file:base+'?project='+encodeURIComponent(id)+'&reference='+file;
  const b=el('button',''),img=new Image(),tag=el('span',label);b.className='tile';tag.className='tag';img.alt=label;
  b.append(img,tag);$('refs').append(b);b.hidden=true;
  img.onload=()=>{if(!b.isConnected)return;b.hidden=false;$('layer').add(new Option(label,url))};
  img.onerror=()=>b.remove();img.src=url;
  b.onclick=()=>{$('layer').value=url;show(-1)};
 }
}
function searchPrice(){
 const m=models.find(m=>m.model===$('model').value),r=m?.price?.usd_per_million_tokens;
 $('searchPrice').textContent=m?.ready?'Search + first review · '+(r?dollars(r.input)+' input / '+dollars(r.output)+' output per million tokens':'Token price unavailable')+
   (m.searchFee!=null?' · '+dollars(m.searchFee)+' per search query':' · Search fee unavailable'):'Dev provider key unavailable';
 return !!m?.ready;
}
$('model').onchange=()=>{$('start').disabled=!searchPrice()};
function busy(on){
 for(const e of $('controls').elements)e.disabled=on;
 $('start').disabled=!searchPrice()||on;$('start').textContent=on?(run?.stage||'Starting...'):'Search photos';$('history').disabled=on;$('retry').disabled=on||!models.some(m=>m.model===run?.model&&m.ready);
}
function render(){
 const photos=run?.photos||[], calls=run?.calls||[];
 const failed=photos.filter(p=>p.verdict==='failed').length;
 $('recovery').hidden=!run?.done||!failed;
 $('retry').textContent='Retry '+failed+' unfinished '+(failed===1?'photo':'photos');
 $('cost').textContent=calls.some(c=>c.usd==null)?'Unavailable':money(calls.reduce((a,c)=>a+c.usd,0));
 $('details').replaceChildren(...calls.map(c=>el('p',c.stage+' · '+c.input+' input / '+c.output+' output tokens · '+c.searches+' searches · '+(c.usd==null?'Unpriced':money(c.usd)))));
 if(run)$('details').prepend(el('p',run.model+' · '+new Date(run.started).toLocaleString()));
 if(run?.blocked.length)$('details').append(el('p','Unavailable sources: '+[...new Set(run.blocked)].join(', ')));
 $('tabs').replaceChildren();$('grid').replaceChildren();
 for(const key of ['all','match','uncertain','reject','pending','failed']){
  if(['failed','pending'].includes(key)&&filter!==key&&!photos.some(p=>p.verdict===key))continue;
  const b=el('button',titles[key]+' '+photos.filter(p=>key==='all'||p.verdict===key).length);
  b.setAttribute('aria-pressed',filter===key);b.onclick=()=>{filter=key;render()};$('tabs').append(b);
 }
 visible=photos.filter(p=>filter==='all'||p.verdict===filter);
 $('empty').hidden=!!visible.length;
 $('empty').textContent=!run?'Choose a property and search to review photos here.':!run.done?run.stage+'…':photos.length?'No photos in this group.':'No photos returned. Check run details for unavailable sources.';
 visible.forEach((p,i)=>{
  const b=el('button',''),img=new Image(),tag=el('span',titles[p.verdict]),cap=el('span',p.source.split('/')[2]);
  tag.className='tag '+p.verdict;b.className='tile';cap.className='caption';cap.append(el('small',p.reason));
  img.loading='lazy';img.alt='Candidate '+(i+1);img.src=photoUrl(p);b.append(img,tag,cap);b.onclick=()=>show(i);$('grid').append(b);
 });
}
function photoUrl(p){return base+'?run='+run.id+'&image='+p.id}
function zoomPane(pane){
 const image=pane.querySelector('img'),label=pane.querySelector('output');
 let scale=1,x=0,y=0,drag=null;
 function paint(){
  const w=pane.clientWidth,h=pane.clientHeight;
  const fit=Math.min(w/(image.naturalWidth||1),h/(image.naturalHeight||1));
  const bound=(offset,size)=>Math.sign(offset)*Math.min(Math.abs(offset),Math.max(0,size/2));
  x=bound(x,image.naturalWidth*fit*scale-w);
  y=bound(y,image.naturalHeight*fit*scale-h);
  image.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
  pane.style.cursor=scale===1?'zoom-in':drag?'grabbing':'grab';
  label.hidden=scale===1;
  label.textContent=Math.round(scale*100)+'%';
 }
 function reset(){drag=null;scale=1;x=y=0;paint()}
 function zoom(next,event){
  const rect=pane.getBoundingClientRect();
  const px=event?event.clientX-rect.left-rect.width/2:0;
  const py=event?event.clientY-rect.top-rect.height/2:0;
  const target=Math.max(1,Math.min(8,next));
  // Keep the point beneath the cursor stationary until the image reaches an edge.
  x=px+(x-px)*target/scale;
  y=py+(y-py)*target/scale;
  scale=target;paint();
 }
 pane.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.metaKey||!e.deltaY)return;
  e.preventDefault();
  const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?pane.clientHeight:1);
  zoom(scale*Math.exp(Math.max(-0.6,Math.min(0.6,-delta*0.0025))),e);
 },{passive:false});
 pane.onpointerdown=e=>{
  if(e.button!==0||drag)return;
  pane.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,left:e.clientX,top:e.clientY,x,y,moved:false};
  paint();
 };
 pane.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.left,dy=e.clientY-drag.top;
  if(!drag.moved&&Math.hypot(dx,dy)<4)return;
  drag.moved=true;x=drag.x+dx;y=drag.y+dy;paint();
 };
 pane.onpointerup=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const click=!drag.moved;drag=null;
  if(click)zoom(scale===1?2.5:1,e);else paint();
 };
 pane.onlostpointercapture=pane.onpointercancel=()=>{drag=null;paint()};
 pane.onkeydown=e=>{
  if(e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.key==='+'||e.key==='=')zoom(scale*1.25);
  else if(e.key==='-')zoom(scale/1.25);
  else if(e.key==='0')reset();
  else return;
  e.preventDefault();
 };
 image.onload=reset;
 new ResizeObserver(paint).observe(pane);
 return reset;
}
const resetReference=zoomPane($('referencePane')),resetListing=zoomPane($('listingPane'));
function resetZoom(){resetReference();resetListing()}
$('fit').onclick=resetZoom;
function show(i){
 resetZoom();
 index=i;const p=visible[i];$('original').src=$('layer').value;$('referencePane').hidden=!$('layer').value;
 for(const id of ['listingPane','prev','next','source'])$(id).hidden=!p;
 $('verdict').textContent=p?titles[p.verdict]+' · '+(i+1)+' / '+visible.length:'Reference';
 $('reason').textContent=p?.reason||'';
 if(p){$('candidate').src=photoUrl(p);$('source').href=p.source}
 if(!$('viewer').open)$('viewer').showModal();
}
$('layer').onchange=()=>{resetReference();$('original').src=$('layer').value};
$('close').onclick=()=>$('viewer').close();
$('prev').onclick=()=>show((index+visible.length-1)%visible.length);
$('next').onclick=()=>show((index+1)%visible.length);
function error(e){$('notice').textContent=e.message;busy(false);$('status').textContent='Stopped'}
async function poll(id,n,attempt=0){
 try{
  const data=await api('?run='+encodeURIComponent(id));if(n!==serial)return;
  if(!data.id)throw Error('Invalid status response');
  const changed=!run||run.updated!==data.updated||run.stage!==data.stage||data.done;
  if(!run){$('model').value=data.model;$('limit').value=data.limit;$('project').value=catalog.find(h=>h.project===data.project)?.label||data.project;refs()}
  run=data;
  const reviewed=run.photos.filter(p=>['match','uncertain','reject'].includes(p.verdict)).length;
  $('status').textContent=run.stage+(run.photos.length?' · '+reviewed+' of '+run.photos.length+' reviewed':'')+
   ' · Updated '+new Date(run.updated).toLocaleTimeString();$('notice').textContent=run.error||'';
  if(changed)render();
  busy(!run.done);
  if(!run.done)timer=setTimeout(()=>poll(id,n),2500);else loadBoard();
 }catch(e){
  if(n!==serial)return;
  if([400,401,403,404].includes(e.status)){error(e);return}
  $('status').textContent='Reconnecting to saved run...';
  $('notice').textContent='Status unavailable. Retrying automatically. No new search will be started.';
  timer=setTimeout(()=>poll(id,n,attempt+1),Math.min(15000,2000*(attempt+1)));
 }
}
$('retry').onclick=async()=>{
 if(!run?.done)return;
 busy(true);$('start').textContent='Resuming...';$('notice').textContent='';
 try{
  const data=await api('',{resume:run.id});
  filter='all';poll(data.id,++serial);
 }catch(e){error(e)}
};
function historyList(){
 const ids=JSON.parse(localStorage.getItem('photo-tests')||'[]');
 $('history').length=1;ids.forEach((id,i)=>$('history').add(new Option('Run '+id.slice(0,8)+(i?'':' · latest'),id)));return ids;
}
function reset(){clearTimeout(timer);serial++;run=null;clearBoard();filter='all';$('notice').textContent='';$('status').textContent='Ready';render()}
$('history').onchange=()=>{const id=$('history').value;if(id){reset();busy(true);poll(id,serial)}};
$('project').onchange=()=>{reset();refs();$('history').value=''};
$('controls').onsubmit=async e=>{
 e.preventDefault();const id=project();if(!/^[a-zA-Z0-9_-]{1,120}$/.test(id))return error(Error('Choose an address from the list or paste a project ID.'));
 reset();busy(true);$('status').textContent='Starting…';
 try{
  const data=await api('',{project:id,model:$('model').value,limit:Number($('limit').value)});
  localStorage.setItem('photo-tests',JSON.stringify([data.id,...historyList()].slice(0,15)));
  historyList();$('history').value=data.id;poll(data.id,serial);
 }catch(e){error(e)}
};
api('?catalog=1').then(data=>{
 setModels(data.models);
 for(const m of models){
  const option=new Option(m.model+(m.ready?'':' · no dev key'),m.model);
  option.disabled=!m.ready;$('model').add(option);
 }
 $('model').value=models.find(m=>m.model==='gpt-6.1-terra'&&m.ready)?.model||models.find(m=>m.ready)?.model||'';
 catalog=data.houses.map(h=>({...h,label:h.address+' · '+h.project}));
 catalog.forEach(h=>$('places').append(new Option(h.label)));historyList();
 const selected=new URLSearchParams(location.search).get('project');
 $('project').value=catalog.find(h=>h.project===selected)?.label||selected||catalog[0]?.label||'';
 $('status').textContent='Ready';if(!models.some(m=>m.ready))$('notice').textContent='No dev providers are configured.';
 const last=$('history').options[1]?.value;
 if(last&&!selected){$('history').value=last;busy(true);poll(last,++serial)}
 else{busy(false);render();refs()}
}).catch(error);
</script></body></html>`;
