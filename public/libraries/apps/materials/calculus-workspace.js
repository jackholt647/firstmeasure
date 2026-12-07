const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const clone = value => JSON.parse(JSON.stringify(value));
const packageQuantity = (quantity, coverage) => {const count=quantity/coverage;return quantity===0?0:Math.max(1,Math.ceil(count-Math.min(1e-9,Number.EPSILON*Math.max(1,count)*4)));};
export function sampleCalculus(options = {}) {
  const example = { type:'materials_calculus', key:'roof', title:'Roof materials', inputSchema:{ type:'object', properties:{ squares:{type:'number',minimum:0,title:'Roof area (squares)'}, waste:{type:'number',minimum:0,maximum:100,title:'Waste (%)'}, product:{type:'string',minLength:1,title:'Price book product ID'} }, required:['squares','waste','product'], additionalProperties:false }, defaults:{squares:20,waste:10,product:'selected-shingle'}, bindings:{}, source:`const { squares, waste, product } = inputs.values;
// A document deliverable can instead use inputs.document.params.
// Additional project measurements: await api.data.read('measurements').
return { outputs: { lines: [{ key: 'shingles', product_id: product,
  name: 'Shingles', quantity: squares * (1 + waste / 100), unit: 'square',
  packaging: { unit: 'bundle', coverage: 1 / 3 },
  explanation: squares + ' squares plus ' + waste + '% waste' }],
  warnings: ['Example includes shingles only. Configure accessories and product coverage before ordering.'] } };` };
  if (options.document) {
    example.inputSchema = {type:'object',additionalProperties:false}; example.defaults = {};
    example.source = example.source.replace('inputs.values','inputs.document.params').replace('// A document deliverable can instead use inputs.document.params.', "if (!Number.isFinite(squares) || squares < 0 || !Number.isFinite(waste) || waste < 0 || waste > 100 || !product) throw new Error('The accepted document must provide squares, waste and product parameters.');");
  }
  return example;
}
function styles() {
  if(document.getElementById('materials-calculus-style'))return;
  const style=document.createElement('style');style.id='materials-calculus-style';style.textContent=`
  .mc{font:13px/1.5 system-ui,sans-serif;color:var(--text-primary,#253044);height:100%;min-height:0;display:flex;flex-direction:column;background:var(--surface,#fff)}
  .mc *{box-sizing:border-box}.mc header,.mc .mc-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.mc header{padding:14px 18px;border-bottom:1px solid #e5e7eb;justify-content:space-between}.mc h2{font-size:16px;margin:0}.mc h3{font-size:14px;margin:0}.mc p{margin:7px 0}.mc main{overflow:auto;min-height:0;padding:16px;flex:1}.mc button{border:1px solid #d5dbe3;background:var(--surface,#fff);color:inherit;border-radius:6px;padding:7px 10px;font:600 12px system-ui;cursor:pointer}.mc button:disabled{opacity:.5;cursor:default}.mc .mc-primary{background:var(--primary,#235c9d);color:var(--on-primary,#fff)}.mc article{border:1px solid #e0e5eb;border-radius:8px;padding:14px;margin-bottom:12px}.mc small{color:#667085}.mc table{width:100%;border-collapse:collapse}.mc th,.mc td{text-align:left;padding:8px;border-bottom:1px solid #edf0f3;vertical-align:top}.mc .mc-table{overflow:auto}.mc .mc-warning{background:#fff7df;color:#785417;padding:9px;border-radius:6px}.mc .mc-error{color:#b42318;white-space:pre-wrap}.mc [role=status]:empty{display:none}.mc [role=status]{padding:8px 16px}.mc details{margin-top:8px}.mc summary{cursor:pointer}.mc pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto;background:#f6f8fa;padding:10px}.mc-dialog{width:min(960px,95vw);max-height:90vh;border:1px solid #d5dbe3;border-radius:10px;padding:18px;background:var(--surface,#fff);color:inherit}.mc-dialog::backdrop{background:#15203470}.mc-dialog form{display:grid;gap:12px}.mc-dialog label{display:grid;gap:4px}.mc input,.mc select,.mc textarea{font:inherit;width:100%;padding:7px;border:1px solid #cdd5df;border-radius:5px;background:var(--surface,#fff);color:inherit}.mc textarea{font:12px/1.5 ui-monospace,monospace;min-height:100px}.mc input[type=checkbox]{width:auto}.mc .mc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}.mc .mc-row{display:grid;grid-template-columns:2fr 2fr 1fr 1fr auto;gap:6px;align-items:end}.mc .mc-empty{padding:36px;max-width:700px}.mc .mc-stack{display:grid;gap:6px}@media(max-width:600px){.mc .mc-row{grid-template-columns:1fr 1fr}.mc table,.mc tbody{display:block}.mc thead{display:none}.mc tr{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #ddd;padding:6px 0}.mc td{display:flex;flex-direction:column;border:0;overflow-wrap:anywhere}.mc td:first-child,.mc td:last-child{grid-column:1/-1}.mc td::before{content:attr(data-label);font-size:11px;color:#667085}.mc header{padding:10px}.mc main{padding:8px}.mc th,.mc td{padding:5px}}
  .mc-embedded{height:auto;font:inherit;background:transparent;margin-bottom:16px;min-width:0}.mc-embedded header{padding:12px 0;border:0}.mc-embedded main{padding:0;overflow:visible}.mc-embedded article{background:var(--surface,#fff);border-color:var(--border,#e0e5eb)}.mc-embedded article[data-set]{scroll-margin:12px}.mc-embedded article[data-selected=true]{border-color:var(--primary,#d92d20);box-shadow:0 0 0 1px var(--primary,#d92d20)}.mc-embedded button{font:inherit}.mc-embedded .mc-empty{padding:14px 0}.mc-source-values{display:grid;gap:6px;padding:8px 12px;overflow-wrap:anywhere}.mc-source-values p{margin:0}.mc-source-list{display:grid;gap:6px;padding:8px}.mc-source-list button{text-align:left;background:transparent;color:inherit;border:1px solid var(--border,#e0e5eb);border-radius:6px;padding:8px;cursor:pointer}.mc-source-list button[aria-pressed=true]{border-color:var(--primary,#d92d20)}.mc-source-values dl{margin:0}.mc-source-values dt{font-size:11px;color:var(--muted,#667085)}.mc-source-values dd{margin:0 0 6px}
  `;document.head.append(style);
}
export async function mountMaterialsCalculus(root, options) {
  styles(); root.classList.add('mc'); if(options.embedded)root.classList.add('mc-embedded');
  let ledger=null, destroyed=false, busy=false, requestToken=0, products=[], selectedSet='';
  const platform=window.PlatformAPI;
  const base=new URL(platform.baseUrl().replace(/\/platform\/?$/,'/materials'),location.href).href.replace(/\/$/,'');
  const url=`${base}/organizations/${encodeURIComponent(options.organizationId)}/projects/${encodeURIComponent(options.projectId)}/calculus`;
  const dialogs=new Set(), pendingRequests=new Map();
  function error(e){const status=root.querySelector('[role=status]');if(status){status.className='mc-error';status.textContent=e.message||String(e);}}
  async function refresh(){const token=++requestToken;try{const result=await platform.request(url);if(!destroyed&&token===requestToken){ledger=result.ledger;render();}}catch(e){if(!destroyed)error(e);}}
  async function command(operation,input,pending){
    const fingerprint=JSON.stringify({operation,input});
    const body=pending || pendingRequests.get(fingerprint) || {key:crypto.randomUUID(),expected_revision:ledger.revision,operation,input};
    pendingRequests.set(fingerprint,body);
    let result;
    try {result=await platform.request(`${url}/commands`,{method:'POST',body});}
    catch(e){if(/materials_revision|material_set_revision|Materials changed|material set changed/.test(`${e.code||''} ${e.message}`)){pendingRequests.delete(fingerprint);await refresh();}throw e;}
    pendingRequests.delete(fingerprint);
    if(!destroyed){ledger=result.ledger;render();}return result;
  }
  function dialog(title,html,submit,label='Save'){
    const d=document.createElement('dialog');d.className='mc mc-dialog';d.innerHTML=`<form><h2>${esc(title)}</h2>${html}<p role="status" class="mc-error"></p><div class="mc-actions"><button type="button" data-close>Cancel</button><button class="mc-primary" type="submit">${esc(label)}</button></div></form>`;
    document.body.append(d);dialogs.add(d);d.showModal();
    d.querySelector('[data-close]').onclick=()=>d.close();
    d.addEventListener('close',()=>{dialogs.delete(d);d.remove();});
    d.querySelector('form').onsubmit=async event=>{event.preventDefault();if(busy)return;busy=true;const buttons=[...d.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);try{const close=await submit(d);if(close!==false)d.close();}catch(e){d.querySelector('[role=status]').textContent=e.message||String(e);}finally{busy=false;buttons.forEach(b=>b.disabled=false);}};
    return d;
  }
  function render(){
    if(destroyed)return;
    root.innerHTML=`<header><div><h2>Document materials</h2><small>Review quantities, adjust the list, then order</small></div><div class="mc-actions"><button data-refresh>Refresh</button><button data-create>New material list</button><button data-order>Order materials</button><button data-delivery>Group delivery</button></div></header><p role="status" aria-live="polite"></p><main>${!ledger?'<p>Loading materials…</p>':contents()}</main>`;
    root.querySelector('[data-refresh]').onclick=refresh;
    root.querySelector('[data-create]').onclick=create;
    root.querySelector('[data-order]').onclick=order;
    root.querySelector('[data-delivery]').onclick=delivery;
    root.querySelectorAll('[data-context]').forEach(b=>b.onclick=()=>select(b.dataset.context));
    root.querySelectorAll('[data-evaluate]').forEach(b=>b.onclick=()=>evaluate(b.dataset.evaluate));
    root.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>review(b.dataset.review,b.dataset.evaluation));
    root.querySelectorAll('[data-amend]').forEach(b=>b.onclick=()=>amend(b.dataset.amend));
    root.querySelectorAll('[data-reschedule]').forEach(b=>b.onclick=()=>dialog('Reschedule delivery', '<label>Delivery date<input name="date" type="date" required></label><label>Reason<input name="reason" required></label>', async d=>command('reschedule',{delivery_id:b.dataset.reschedule,date:d.querySelector('[name=date]').value,reason:d.querySelector('[name=reason]').value})));
    root.querySelectorAll('[data-allocation]').forEach(b=>b.onclick=()=>allocationAction(b.dataset.action,b.dataset.allocation,b.dataset.delivery));
    root.querySelectorAll('header button:not([data-refresh])').forEach(b=>b.disabled=!ledger);
    publishContext();
  }
  function contents(){
    return `${!ledger.sets.length?'<div class="mc-empty"><h3>No document materials yet</h3><p>Material lists from accepted documents appear here. You can also add a manual list. Your existing scope lists are below.</p></div>':''}${ledger.sets.map(set=>`<article data-set="${esc(set.id)}" data-selected="${set.id===selectedSet}"><div class="mc-actions"><h3>${esc(set.title)}</h3><small>Revision ${set.revision} · ${esc(set.origin.title||set.origin.type)}${set.definition.amendment?' · Amendment deliverable':''}</small><button data-context="${esc(set.id)}">View scope</button>${!set.revision||set.origin.type==='document'?`<button data-evaluate="${esc(set.id)}">${set.revision?'Review updated quantities':'Generate materials'}</button>`:''}${set.revision&&!set.definition.amendment?`<button data-amend="${esc(set.id)}">Edit list</button>`:''}</div>${!set.lines.length?'<p>Ready to generate from the accepted scope and project measurements.</p>':linesTable(set.lines)}${set.evaluations.length?`<div class="mc-stack">${set.evaluations.slice(-3).reverse().map(e=>`<div><button data-review="${esc(set.id)}" data-evaluation="${esc(e.id)}">Review ${esc(new Date(e.at).toLocaleString())}</button> <small>${e.lines.length} lines · ${set.applied_evaluation===e.id?'Applied':e.base_revision!==set.revision?'Stale preview':'Awaiting review'}</small></div>`).join('')}</div>`:''}</article>`).join('')}
    ${ledger.unallocated.some(a=>a.excess>0)?`<article class="mc-warning"><h3>Commitments needing reconciliation</h3>${ledger.unallocated.filter(a=>a.excess>0).map(a=>`<p>${esc(a.line.name)}: ${a.excess} ${esc(a.line.order_unit)} remain committed to removed or substituted work. Cancel or return them in Orders.</p>`).join('')}</article>`:''}
    ${ledger.orders.length?`<h3>Orders</h3>${ledger.orders.map(o=>`<article><h3>${esc(o.supplier)} <small>${esc(o.reference)} · recorded internally</small></h3>${o.lines.map(a=>`<div class="mc-actions"><span>${esc(ledger.sets.find(s=>s.id===a.set_id)?.title)} · ${esc(a.line.name)}: ${a.quantity} ${esc(a.line.order_unit)} · ${a.received-a.returned} received · ${a.cancelled} cancelled</span><button data-allocation="${esc(a.id)}" data-action="cancel">Cancel quantity</button><button data-allocation="${esc(a.id)}" data-action="return">Record return</button><button data-allocation="${esc(a.id)}" data-action="price">Adjust purchase price</button><small>${a.unit_cost==null?'Price not recorded':`${a.unit_cost} ${esc(a.currency)} / ${esc(a.line.order_unit)}`}</small></div>`).join('')}</article>`).join('')}`:''}
    ${ledger.deliveries.length?`<h3>Deliveries</h3>${ledger.deliveries.map(d=>`<article><h3>${esc(d.title)} · ${esc(d.date)}</h3><button data-reschedule="${esc(d.id)}">Reschedule</button>${d.allocations.map(id=>{const a=ledger.orders.flatMap(o=>o.lines).find(a=>a.id===id);return `<div class="mc-actions"><span>${esc(ledger.sets.find(s=>s.id===a.set_id)?.title)} · ${esc(a.line.name)}: ${a.received} / ${a.quantity-a.cancelled} ${esc(a.line.order_unit)}</span><button data-allocation="${esc(id)}" data-action="receive" data-delivery="${esc(d.id)}">Receive quantity</button></div>`;}).join('')}</article>`).join('')}`:''}`;
  }
  function linesTable(lines){return `<div class="mc-table"><table><thead><tr><th>Material</th><th>Required</th><th>Purchasing</th><th>Committed / remaining</th><th>Based on</th></tr></thead><tbody>${lines.map(l=>`<tr><td data-label="Material">${esc(l.name)}<br><small>${esc(l.product_id)} ${esc(l.variant)} ${esc(l.structure)}</small></td><td data-label="Required">${l.quantity} ${esc(l.unit)}</td><td data-label="Purchasing">${l.order_quantity??(l.packaging?packageQuantity(l.quantity,l.packaging.coverage):l.quantity)} ${esc(l.order_unit||l.packaging?.unit||l.unit)}</td><td data-label="Committed / remaining">${l.balance?`${l.balance.committed} / ${l.balance.outstanding}${l.balance.excess?`<br><strong class="mc-error">${l.balance.excess} excess</strong>`:''}`:'Preview'}</td><td data-label="Based on">${esc(l.explanation)}</td></tr>`).join('')}</tbody></table></div>`;}
  function create(){
    let created, evaluated;
    const d=dialog('New material list',`<label>Title<input name="title" required value="Manual materials"></label><div data-rows></div><button type="button" data-add>Add material</button>`,async d=>{
      const title=d.querySelector('[name=title]').value,lines=readRows(d);
      if(!lines.length)throw new Error('Add at least one material.');
      const definition={type:'materials_calculus',key:'manual',title,source:`return { outputs: ${JSON.stringify({lines,warnings:[]})} };`,bindings:{},inputSchema:{type:'object',additionalProperties:false},defaults:{}};
      created ||= await command('create',{definition});
      d.querySelectorAll('input,[data-add],[data-remove]').forEach(element=>element.disabled=true);
      evaluated ||= await command('evaluate',{set_id:created.result.set_id});
      await command('apply',{set_id:created.result.set_id,evaluation_id:evaluated.result.evaluation_id,reason:'Create manual material list'});
    },'Create list');
    addRow(d);d.querySelector('[data-add]').onclick=()=>addRow(d);
  }
  function addRow(d,line={}){
    const catalogId=`mc-products-${crypto.randomUUID()}`;
    const row=document.createElement('div');row.className='mc-row';row.dataset.line=JSON.stringify({...line,key:line.key||`manual_${crypto.randomUUID().slice(0,8)}`});row.innerHTML=`<label>Material<input data-name required value="${esc(line.name||'')}"></label><label>Product / SKU<input data-product list="${catalogId}" required value="${esc(line.product_id||'')}"><datalist id="${catalogId}">${products.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</datalist></label><label>Quantity<input data-quantity required type="number" min="0" step="any" value="${line.quantity??1}"></label><label>Unit<input data-unit required value="${esc(line.unit||'each')}"></label><button type="button" data-remove>Remove</button>`;row.querySelector('[data-product]').onchange=()=>{const product=products.find(p=>p.id===row.querySelector('[data-product]').value);if(product){const saved=JSON.parse(row.dataset.line);row.dataset.line=JSON.stringify({...saved,variant:product.variant,...(product.packaging?{packaging:product.packaging}:{packaging:undefined})});row.querySelector('[data-name]').value=product.name;row.querySelector('[data-unit]').value=product.unit;}};row.querySelector('[data-remove]').onclick=()=>row.remove();d.querySelector('[data-rows]').append(row);
  }
  function readRows(d){return [...d.querySelectorAll('[data-rows] .mc-row')].map((r,index)=>{const original=JSON.parse(r.dataset.line);const {id,lineage,balance,order_quantity,order_unit,...rest}=original;return {...rest,key:original.key||`manual_${index}_${crypto.randomUUID().slice(0,8)}`,name:r.querySelector('[data-name]').value,product_id:r.querySelector('[data-product]').value,quantity:Number(r.querySelector('[data-quantity]').value),unit:r.querySelector('[data-unit]').value,...(id?{replaces:id}:{})};});}
  async function evaluate(id){const set=ledger.sets.find(s=>s.id===id);const schema=set.definition.inputSchema;const values=set.evaluations.at(-1)?.inputs||set.definition.defaults;
    if(!Object.keys(schema.properties||{}).length){
      if(busy)return;busy=true;
      try{const result=await command('evaluate',{set_id:id,values});if(!destroyed)review(id,result.result.evaluation_id);}catch(e){error(e);}finally{busy=false;}
      return;
    }
    const controls=Object.entries(schema.properties||{}).map(([key,f])=>`<label>${esc(f.title||key)}${f.type==='boolean'?`<select data-input="${esc(key)}"><option ${values[key]?'':'selected'} value="false">No</option><option ${values[key]?'selected':''} value="true">Yes</option></select>`:`<input data-input="${esc(key)}" ${['number','integer'].includes(f.type)?'type="number" step="any"':''} value="${esc(['object','array'].includes(f.type)?JSON.stringify(values[key]??(f.type==='array'?[]:{})):values[key]??'')}" ${(schema.required||[]).includes(key)?'required':''}>`}</label>`).join('');
    dialog(`Generate ${set.title}`,`<p>Produces a preview. Existing requirements and orders stay as recorded until you apply it.</p><div class="mc-grid">${controls}</div>`,async d=>{const inputs={...values};for(const element of d.querySelectorAll('[data-input]')){const key=element.dataset.input,type=schema.properties[key].type;inputs[key]=['number','integer'].includes(type)?Number(element.value):['object','array','boolean'].includes(type)?JSON.parse(element.value):element.value;}const result=await command('evaluate',{set_id:id,values:inputs});review(id,result.result.evaluation_id);},'Review materials');
  }
  function review(id,eid){const set=ledger.sets.find(s=>s.id===id),evaluation=set.evaluations.find(e=>e.id===eid);const target=set.definition.amendment;const previous=target?ledger.sets.find(s=>s.id===target.set_id):set;const stale=evaluation.base_revision!==set.revision||set.applied_evaluation===eid||!!target&&previous?.revision!==target.revision;
    const d=dialog('Review material requirements',`${target?`<p>Amends ${esc(previous?.title||target.set_id)} at revision ${target.revision}.</p>`:''}${evaluation.warnings.map(w=>`<p class="mc-warning">${esc(w)}</p>`).join('')}<h3>Current requirements</h3>${linesTable(previous?.lines||[])}<h3>${target&&!target.replace_all?'Lines to add or replace':'Proposed requirements'}</h3>${linesTable(evaluation.lines)}${target?`<p>${target.remove?.length||0} prior lines will be removed.</p>`:''}${stale?'<p class="mc-error">Already applied or stale. Calculate a fresh preview and review the target revision.</p>':'<p>Applying records an immutable revision. Existing orders are reconciled against the new requirements.</p>'}<label>Reason<input name="reason" required value="Apply calculated requirements"></label>`,async d=>{await command('apply',{set_id:id,evaluation_id:eid,reason:d.querySelector('[name=reason]').value});},'Apply requirements');d.querySelector('[type=submit]').disabled=stale;
  }
  function amend(id){const set=ledger.sets.find(s=>s.id===id),revision=set.revision;
    const d=dialog(`Edit ${set.title}`,`<p>Editing revision ${revision}. Changed rows are replaced; removed rows stay in history. Orders remain recorded.</p><div data-rows></div><button type="button" data-add>Add material</button><label>Reason<input name="reason" required></label><div data-diff></div>`,async d=>{
      const edited=readRows(d);const additions=edited.filter(l=>{const old=set.lines.find(o=>o.id===l.replaces);return !old||old.name!==l.name||old.product_id!==l.product_id||old.quantity!==l.quantity||old.unit!==l.unit;});
      const removed=set.lines.filter(old=>!edited.some(l=>l.replaces===old.id)||additions.some(l=>l.replaces===old.id)).map(l=>l.id);
      if(!removed.length&&!additions.length)throw new Error('No changes to apply.');
      if(!d.dataset.reviewed){d.querySelector('[data-diff]').innerHTML=`<h3>Review amendment</h3><p>${removed.length} old lines removed; ${additions.length} new lines added.</p><h3>Remove these requirements</h3>${linesTable(set.lines.filter(l=>removed.includes(l.id)))}<h3>Add these requirements</h3>${linesTable(additions)}`;d.dataset.reviewed='true';d.querySelector('[type=submit]').textContent='Apply amendment';d.querySelector('[role=status]').textContent='';return false;}
      await command('amend',{set_id:id,set_revision:revision,remove:removed,add:additions,reason:d.querySelector('[name=reason]').value});
    },'Review amendment');set.lines.forEach(l=>addRow(d,l));d.querySelector('[data-add]').onclick=()=>{addRow(d);delete d.dataset.reviewed;};d.addEventListener('input',()=>{delete d.dataset.reviewed;});d.addEventListener('click',e=>{if(e.target.matches('[data-remove]'))delete d.dataset.reviewed;});
  }
  function order(){const lines=ledger.sets.flatMap(s=>s.lines.filter(l=>l.balance.outstanding>0).map(l=>({set:s,line:l})));
    dialog('Record material order',`<p>Record a supplier commitment after arranging the order. This does not send an order to a supplier.</p><label>Supplier<input name="supplier" required></label><label>Supplier reference<input name="reference"></label>${lines.map(({set,line})=>`<label>${esc(set.title)} · ${esc(line.name)} (${esc(line.order_unit)}; ${line.balance.outstanding} remaining)<input data-purchase="${esc(line.id)}" data-set="${esc(set.id)}" type="number" min="0" max="${line.balance.outstanding}" step="${line.packaging?1:'any'}" value="0"></label>`).join('')||'<p>No outstanding quantities.</p>'}`,async d=>{const selected=[...d.querySelectorAll('[data-purchase]')].filter(e=>Number(e.value)>0).map(e=>({set_id:e.dataset.set,line_id:e.dataset.purchase,quantity:Number(e.value)}));if(!selected.length)throw new Error('Choose at least one positive quantity.');await command('order',{supplier:d.querySelector('[name=supplier]').value,reference:d.querySelector('[name=reference]').value,lines:selected});},'Record commitment');
  }
  function delivery(){const allocations=ledger.orders.flatMap(o=>o.lines.map(a=>({...a,supplier:o.supplier}))).filter(a=>!ledger.deliveries.some(d=>d.allocations.includes(a.id))&&a.quantity>a.cancelled);
    dialog('Group material delivery',`<p>Each selected order line keeps its own material-set allocation.</p><label>Title<input name="title" required value="Material delivery"></label><label>Delivery date<input name="date" required type="date"></label>${allocations.map(a=>`<label><span><input type="checkbox" data-select="${esc(a.id)}"> ${esc(a.supplier)} · ${esc(ledger.sets.find(s=>s.id===a.set_id)?.title)} · ${esc(a.line.name)} (${a.quantity-a.cancelled} ${esc(a.line.order_unit)})</span></label>`).join('')||'<p>No unassigned order lines.</p>'}`,async d=>{const ids=[...d.querySelectorAll('[data-select]:checked')].map(e=>e.dataset.select);if(!ids.length)throw new Error('Choose order lines to group.');await command('delivery',{title:d.querySelector('[name=title]').value,date:d.querySelector('[name=date]').value,allocations:ids});},'Create delivery');
  }
  function allocationAction(action,id,deliveryId){if(action==='price'){dialog('Adjust purchase price','<label>Price per ordering unit<input name="cost" type="number" min="0" step="any" required></label><label>Currency<input name="currency" value="USD" pattern="[A-Z]{3}" required></label><label>Reason<input name="reason" required></label>',async d=>command('price',{allocation_id:id,unit_cost:Number(d.querySelector('[name=cost]').value),currency:d.querySelector('[name=currency]').value,reason:d.querySelector('[name=reason]').value}));return;}dialog(`${action==='receive'?'Receive':action==='return'?'Return':'Cancel'} quantity`,`<label>Quantity<input name="quantity" type="number" step="any" min="0.000001" required></label><label>Reason / receipt reference<input name="reason" required></label>`,async d=>{await command(action,{allocation_id:id,quantity:Number(d.querySelector('[name=quantity]').value),reason:d.querySelector('[name=reason]').value,...(deliveryId?{delivery_id:deliveryId}:{})});});}
  function select(id){
    selectedSet=id;render();
    options.onSelect?.();
    [...root.querySelectorAll('[data-set]')].find(el=>el.dataset.set===id)?.scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  function publishContext(){
    if(!options.onContext || !ledger)return;
    if(!ledger.sets.some(s=>s.id===selectedSet))selectedSet=ledger.sets[0]?.id||'';
    const set=ledger.sets.find(s=>s.id===selectedSet);
    const fields=[];
    const flatten=(value,prefix='',depth=0)=>{if(depth>3||fields.length>=40)return;for(const [key,item] of Object.entries(value||{})){if(fields.length>=40)break;const label=(prefix?prefix+' / ':'')+key.replace(/[_-]/g,' ');if(item!==null&&typeof item==='object')flatten(item,label,depth+1);else if(item!=null)fields.push([label,String(item)]);}};
    if(set)flatten(set.document?.params);
    const values=set?.evaluations.find(e=>e.id===set.applied_evaluation)?.inputs;
    if(values)flatten(values);
    options.onContext(`<div class="mt-left-group-head"><strong>Document scope</strong></div><div class="mc-source-list">${ledger.sets.map(s=>`<button type="button" data-generated-set="${esc(s.id)}" aria-pressed="${s.id===selectedSet}">${esc(s.title)}<br><small>${s.lines.length} materials · ${s.revision?'Generated':'Needs generation'}</small></button>`).join('')||'<p>No accepted document material lists yet.</p>'}</div>${set?`<div class="mc-source-values"><strong>${esc(set.title)}</strong><p>${esc(set.origin.title||'Manual material list')}</p>${set.origin.type==='document'?'<small>Accepted document values</small>':''}<dl>${fields.map(([key,value])=>`<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join('')}</dl><small>${set.revision?'These values accompany the saved material list. Review updated quantities before replacing it.':'Generate materials to review the quantities for this scope.'}</small></div>`:''}`);
  }
  render();await refresh();
  if(platform.publication?.read) platform.publication.read(options.organizationId,{provider:'materials-inputs',export:'products',target:{scope:'organization',organizationId:options.organizationId}}).then(result=>{if(!destroyed&&result.status==='ready')products=result.value;}).catch(()=>{});
  return {refresh,select,destroy(){destroyed=true;requestToken++;dialogs.forEach(d=>d.close());root.classList.remove('mc');}};
}
