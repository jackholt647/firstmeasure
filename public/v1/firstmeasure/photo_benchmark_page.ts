export const benchmarkPanel=String.raw`
<style>
#bench{background:white;border:1px solid #dce2e6;border-radius:14px;padding:18px;margin:18px 0}
#bench .scroll{overflow:auto;max-height:520px;margin:12px 0}
#bench table{width:100%;border-collapse:separate;border-spacing:0;text-align:left;font-size:13px;font-variant-numeric:tabular-nums}
#bench td,#bench th{padding:9px;border-bottom:1px solid #e2e8ec;vertical-align:top;white-space:nowrap}
#bench th{position:sticky;top:0;background:#edf3f5;z-index:1}
#bench td:first-child{position:sticky;left:0;background:white}
#bench td p{width:215px;white-space:normal;margin-top:5px}
#bench img{width:96px;height:65px;object-fit:cover;display:block}
#bench td button{padding:3px}
#bench .pill{color:white;padding:2px 7px;border-radius:5px}
#bench #compare{background:#006750;color:white;font-weight:600}
#bench details{margin:8px 0}
#bench input{width:auto}
#benchError{color:#953d34}
</style>
<section id="bench">
<div class="row"><h2>Compare models</h2><small id="setInfo"></small></div>
<p class="muted">Use a finished search from Recent runs. Each test sends only the saved photos and aerial views to one provider. No new search.</p>
<details><summary>Model pricing · USD per token and per million</summary>
<div class="scroll"><table id="prices"></table></div>
<small>Standard short prompts · Input includes images. Cached input uses the discounted rate. Sources
<a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noreferrer">OpenAI</a> ·
<a href="https://platform.claude.com/docs/en/about-claude/pricing" target="_blank" rel="noreferrer">Anthropic</a> ·
<a href="https://aistudio.google.com/docs/pricing" target="_blank" rel="noreferrer">Google</a></small></details>
<div class="row"><select id="pick" aria-label="Comparison model"></select><b id="estimate"></b><button disabled id="compare">Run comparison</button></div>
<small id="rates"></small>
<p><small>Preview assumes 1,000 input tokens per image, 250 per batch and 120 output per photo. Up to 3 aerial views repeat every 10 photos. Usage cost applies list rates to returned tokens, including thinking. It may differ from your invoice.</small></p>
<p role="status" id="benchError"></p>
<div id="results" hidden>
<div class="scroll"><table id="scores"></table></div>
<div class="row"><b>Photo verdicts</b><label style="display:flex"><input id="diff" type="checkbox">Disagreements only</label></div>
<small>Original verdicts are for context. Earlier aerial imagery may differ. Agreement does not measure accuracy.</small>
<div class="scroll"><table id="matrix"></table></div></div>
</section>`;

export const benchmarkScript=String.raw`
let models=[],attempts=[],frozen=[],benchTimer,benchSeq=0,posting=false;
const dollars=n=>'$'+n.toFixed(9).replace(/0+$/,'').replace(/\.$/,'');
function tableHead(id,labels){
 const row=el('tr','');labels.forEach(label=>row.append(el('th',label)));$(id).replaceChildren(row);
}
function addRow(id,values){
 const row=el('tr','');values.forEach(value=>row.append(el('td',value)));$(id).append(row);return row;
}
function setModels(list){
 models=list;const old=$('pick').value;$('pick').replaceChildren();
 tableHead('prices',['Model','Input / token','Output / token','Input / 1M','Cached / 1M','Output / 1M','Checked']);
 for(const m of list){
  const r=m.price?.usd_per_million_tokens;
  const o=new Option(m.model+(!m.ready?' · no dev key':!r?' · unpriced':''),m.model);
  o.disabled=!m.ready||!r;$('pick').add(o);
  if(r)addRow('prices',[m.model,dollars(r.input/1e6),dollars(r.output/1e6),dollars(r.input),dollars(r.cached_input??r.input),dollars(r.output),m.price.checked_on]);
 }
 if(list.some(m=>m.model===old))$('pick').value=old;
 updatePrice();
}
function updatePrice(){
 const m=models.find(m=>m.model===$('pick').value),r=m?.price?.usd_per_million_tokens;
 const count=run?.done?run.photos.length:0,batches=Math.ceil(count/10),refsCount=frozen.length||3;
 const active=attempts.at(-1)?.done===false;
 $('compare').disabled=posting||active||!count||!m?.ready||!r;
 $('compare').textContent=posting?'Starting…':active?'Running…':'Run comparison';
 $('setInfo').textContent=count?count+' saved photos · '+(frozen.length?frozen.length+' fixed references':'References freeze on first test'):'Choose a saved search';
 $('rates').textContent=r?'Per million tokens · '+dollars(r.input)+' input / '+dollars(r.output)+' output':'';
 $('estimate').textContent=count&&r?'Estimate '+money(((1000*(count+refsCount*batches)+250*batches)*r.input+120*count*r.output)/1e6):'';
}
$('pick').onchange=updatePrice;
function drawBoard(){
 $('results').hidden=!attempts.length;
 if(!attempts.length)return;
 tableHead('scores',['Test','Status','Matches','Uncertain','Rejected','Input','Cached','Output','Estimate','Usage cost','Elapsed']);
 attempts.forEach((a,i)=>{
  const total=k=>a.calls.length&&a.calls.every(c=>c[k]!=null)?a.calls.reduce((s,c)=>s+c[k],0):null;
  const counts=['match','uncertain','reject'].map(v=>a.photos.filter(p=>p.verdict===v).length);
  const row=addRow('scores',['#'+(i+1)+' '+a.model,a.stage,...counts,total('input')??'—',total('cached')??'—',total('output')??'—',
    money(a.estimate),total('usd')==null?'—':money(total('usd')),(Math.max(0,a.updated-a.started)/1000).toFixed(1)+'s']);
  row.title=new Date(a.started).toLocaleString()+' · '+a.calls.map(c=>c.reported).join(', ');
 });
 tableHead('matrix',['Photo','Original · '+run.model,...attempts.map((a,i)=>'#'+(i+1)+' '+a.model)]);
 run.photos.forEach((p,i)=>{
  const group=[p,...attempts.map(a=>a.photos[i])];
  if($('diff').checked&&new Set(group.map(q=>q.verdict).filter(v=>['match','reject','uncertain'].includes(v))).size<2)return;
  const row=addRow('matrix',['']),b=el('button','#'+(i+1)),img=new Image();
  img.loading='lazy';img.alt='View photo '+(i+1);img.src=photoUrl(p);b.prepend(img);
  b.onclick=()=>{filter='all';render();show(i)};row.firstChild.append(b);
  group.forEach((q,j)=>{
   const cell=el('td',''),tag=el('b',q.verdict==='pending'&&attempts[j-1]?.done?'Not reviewed':titles[q.verdict]);
   tag.className='pill '+(q.verdict==='pending'?'uncertain':q.verdict);
   cell.append(tag,el('p',q.reason));row.append(cell);
  });
 });
 if(!$('matrix').rows[1])addRow('matrix',['No disagreements']);
}
$('diff').onchange=drawBoard;
function clearBoard(){
 clearTimeout(benchTimer);benchSeq++;attempts=[];frozen=[];posting=false;$('benchError').textContent='';
 $('results').hidden=true;updatePrice();
}
async function loadBoard(){
 const id=run.id,seq=++benchSeq;
 clearTimeout(benchTimer);
 try{
  const data=await api('?run='+id+'&benchmark=1');
  if(seq!==benchSeq)return;
  attempts=data.attempts;
  if(data.refs.join()!==frozen.join()){frozen=data.refs;refs()}
  setModels(data.models);drawBoard();
  if(attempts.at(-1)?.done===false)benchTimer=setTimeout(loadBoard,3000);
 }catch(e){if(seq===benchSeq)$('benchError').textContent=e.message+' Reopen the saved run to refresh.'}
}
$('compare').onclick=async()=>{
 const id=run.id,seq=benchSeq;
 posting=true;updatePrice();$('benchError').textContent='';
 try{await api('',{benchmark:id,version:attempts.length,model:$('pick').value})}
 catch(e){if(seq===benchSeq)$('benchError').textContent=e.message}
 if(seq===benchSeq){posting=false;await loadBoard();updatePrice()}
};
`;
