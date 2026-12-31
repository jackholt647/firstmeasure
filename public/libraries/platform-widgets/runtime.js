/* Platform widget runtime. Definitions are reusable; every mount owns its state and resources. */
(function(global){
  'use strict';
  if(global.FirstMateWidgets)return;
  const base=new URL('./',document.currentScript.src),definitions=new Map(),renderers=new Map();
  const clone=v=>JSON.parse(JSON.stringify(v)),mounted=new Map();
  const instanceId=()=>global.crypto?.randomUUID?.()||'widget-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const key=(id,version='1')=>id+'@'+version;
  // Selection is an optional capability: one bounded JSON object of references and plain values (ids, ISO dates, hex colors).
  // It is never file bytes, markup or credentials, and it is screen metadata for hosts and agents, never authorization.
  const SELECTION_MAX_BYTES=4096;
  function boundedSelection(value){
    if(value==null)return null;if(typeof value!=='object')throw Error('Invalid selection');let nodes=0;
    const visit=(item,depth)=>{
      if(++nodes>400||depth>3)throw Error('Selection is too large');
      if(item===null||typeof item==='boolean')return item;
      if(typeof item==='number'){if(!Number.isFinite(item))throw Error('Invalid selection');return item;}
      if(typeof item==='string'){if(item.length>512||/[<>]/.test(item)||/^\s*data:/i.test(item))throw Error('Invalid selection');return item;}
      if(Array.isArray(item)){if(!depth||item.length>100)throw Error('Invalid selection');return item.map(child=>visit(child,depth+1));}
      if(typeof item!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(item)))throw Error('Invalid selection');
      const out={};for(const [name,child] of Object.entries(item)){if(name.length>64||['__proto__','prototype','constructor'].includes(name))throw Error('Invalid selection');if(child!==undefined)out[name]=visit(child,depth+1);}return out;
    };
    const clean=visit(value,0);if(new TextEncoder().encode(JSON.stringify(clean)).length>SELECTION_MAX_BYTES)throw Error('Selection is too large');return clean;
  }
  function validate(def,config){
    const schema=def.configSchema||{properties:{},additionalProperties:false};
    for(const [name,value] of Object.entries(config||{})){
      const rule=schema.properties?.[name];if(!rule){if(schema.additionalProperties===false)throw Error('Unknown widget option: '+name);continue;}
      if(rule.type==='integer'&&!Number.isInteger(value)||rule.type==='string'&&typeof value!=='string'||rule.type==='boolean'&&typeof value!=='boolean')throw Error('Invalid widget option: '+name);
      if(rule.enum&&!rule.enum.includes(value)||rule.minimum!=null&&value<rule.minimum||rule.maxLength&&value.length>rule.maxLength)throw Error('Invalid widget option: '+name);
    }
  }
  function register(def,renderer){
    if(!def.id||!def.version||!def.sizing)throw Error('A widget needs identity, version and sizing');
    if(def.selection&&(typeof def.selection.description!=='string'||def.selection.schema?.type!=='object'))throw Error('A widget selection needs a description and an object schema');
    const k=key(def.id,def.version);if(definitions.has(k))throw Error('Duplicate widget: '+k);
    definitions.set(k,Object.freeze(clone(def)));if(renderer)renderers.set(k,renderer);
  }
  // A file the page already included (with its own ?v=) is not run again (GP-449).
  const pathOf=(src)=>{const url=new URL(src,base);url.search='';url.hash='';return url.href;};
  function loadScript(path){const want=pathOf(path);if([...document.querySelectorAll('script[src]')].some(script=>pathOf(script.src)===want))return document.readyState==='loading'?new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true})):Promise.resolve();return new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=new URL(path,base);script.onload=resolve;script.onerror=()=>reject(Error('Widget dependency unavailable'));document.head.append(script);});}
  let typeGraph;
  const typeReady=Promise.all([fetch(new URL('types.json?v=20261009',base)).then(r=>{if(!r.ok)throw Error('Widget types unavailable');return r.json();}),loadScript('types.js?v=20261009')]).then(([rows])=>{typeGraph=global.FirstMateWidgetTypes.create(rows);});
  const catalogReady=fetch(new URL('catalog.json?v=20261231-gp775',base),{credentials:'same-origin',cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('Widget catalog unavailable');return r.json();}).then(rows=>rows.forEach(def=>register(def)));
  const ready=Promise.all([typeReady,catalogReady]).then(()=>{typeGraph.validateDefinitions([...definitions.values()]);return Promise.all([loadScript('gifs.js?v=20261012-composer-media-fixes-v1'),loadScript('grouped-widgets.js?v=20261205-gp545-hover-open'),loadScript('extended-widgets.js?v=20261221-dash-pool'),loadScript('comms-widgets.js?v=20261228-gp745'),loadScript('weather-widgets.js?v=20261231-gp777e'),loadScript('schedule-widgets.js?v=20261231-gp775c'),loadScript('../flows/run-view.js?v=20261207-run-view').then(()=>global.FirstMateFlowRunView?.attachWidget?.(),()=>{})]);});
  ready.catch(()=>{});
  function styles(){
    if(document.getElementById('fm-widget-styles'))return;
    const el=document.createElement('style');el.id='fm-widget-styles';el.textContent=`
    .fm-widget-presentation{flex-shrink:0;min-width:0;width:100%;margin:10px 0}.fm-widget-preview{max-height:max(600px,80vh);overflow:hidden}.fm-widget-presentation[data-expanded=true]>.fm-widget-preview,.fm-widget-presentation[data-side=true]>.fm-widget-preview{max-height:none;overflow:visible}.fm-widget-preview>fm-platform-widget{display:block;min-width:0;width:100%}.fm-widget-preview>fm-platform-widget[data-sizing=fill]{height:max(480px,65vh)}.fm-widget-presentation[data-side=true] fm-platform-widget[data-sizing=fill]{height:var(--fma-widget-height,65vh)}.fm-widget-presentation[data-side=true] .fm-widget-expand{display:none}.fm-widget-presentation[data-whole]>.fm-widget-expand{display:none}.fm-widget-expand{font:inherit;font-size:12px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-radius:8px;padding:7px 12px;cursor:pointer;margin-top:8px}
    .fm-widget,.fm-widget *,.fm-widget-library,.fm-widget-library *{box-sizing:border-box}
    .fm-widget{min-width:0;width:100%;font:inherit;color:inherit}.fm-widget[data-sizing=fill]{height:100%;min-height:var(--fm-widget-min-height,280px)}.fm-widget[data-sizing=aspect]{min-height:240px;aspect-ratio:1.5;position:relative}.fm-widget[data-sizing=content]{height:auto}
    .fm-widget-status{padding:20px;color:#667085;font-size:12px;line-height:1.5}.fm-widget-stack{display:flex;flex-direction:column;gap:12px;min-width:0}.fm-widget-stack>.fm-widget{flex:none}
    .fm-widget-library{height:100%;min-height:360px;min-width:0;display:grid;grid-template-columns:210px minmax(0,1fr);gap:10px;padding:10px;background:#f5f6f8;overflow:hidden}
    .fm-widget-library[data-layout=stacked]{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}
    .fm-widget-stage{min-height:0;min-width:0;overflow:auto;grid-column:2;grid-row:1}.fm-widget-pane{height:100%;min-width:0}.fm-widget-pane[hidden]{display:none!important}
    .fm-widget-selector{min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px;grid-column:1;grid-row:1}
    .fm-widget-selector button{font:inherit;flex:none;cursor:pointer;padding:12px;border:1px solid #e4e7ec;border-radius:9px;background:#fff;color:#475467;text-align:left;font-size:12px;min-width:0}
    .fm-widget-selector button[aria-selected=true]{border-color:var(--primary,#d93025);box-shadow:inset 0 0 0 1px var(--primary,#d93025);color:#101828}
    .fm-widget-library[data-layout=stacked]>.fm-widget-stage{grid-column:1;grid-row:1}.fm-widget-library[data-layout=stacked]>.fm-widget-selector{grid-column:1;grid-row:2;flex-direction:row;overflow-x:auto;padding:2px 1px 4px}.fm-widget-library[data-layout=stacked]>.fm-widget-selector button{white-space:nowrap}
    .fm-widget-card{background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:12px;min-width:0}.fm-widget-card h3{font-size:12px;margin:0 0 10px}.fm-widget-values{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:8px}.fm-widget-value{min-width:0;border-radius:7px;background:#f8fafc;padding:8px}.fm-widget-value span{font-size:11px;color:#667085;display:block;overflow-wrap:anywhere}.fm-widget-value strong{display:block;font-size:14px;margin-top:4px;overflow-wrap:anywhere}.fm-widget-list{display:grid;gap:8px}.fm-widget-list article{border:1px solid #e4e7ec;border-radius:8px;padding:10px;font-size:12px}.fm-widget-list small{display:block;color:#667085;margin-top:4px}.fm-widget-photo{width:100%;height:100%;min-height:240px;object-fit:contain;background:#eef1f5;border-radius:10px;display:block}
    `;document.head.append(el);
  }
  function status(root,message){root.replaceChildren();const el=document.createElement('div');el.className='fm-widget-status';el.setAttribute('role','status');el.textContent=message;root.append(el);}
  function mount(root,reference,context={}){
    styles();const id=root.dataset.instanceId||instanceId();root.dataset.instanceId=id;const ref=clone(reference),config=ref.config||{};let alive=true,revision=0,instance,children=[],visible=true,definition,selection=null,confirmed=false,drawnKey=null;
    root.classList.add('fm-widget');
    const content=document.createElement('div');content.style.cssText='height:100%;min-width:0';root.append(content);
    const observer=new ResizeObserver(()=>{if(alive&&visible){instance?.resize?.({width:root.clientWidth,height:root.clientHeight});context.onSize?.({width:root.clientWidth,height:root.scrollHeight});}});observer.observe(root);
    function clear(){instance?.destroy?.();instance=null;selection=null;confirmed=false;children.forEach(c=>c.destroy());children=[];content.replaceChildren();}
    function selectionState(){
      if(!alive||!definition?.selection)return {value:null,confirmed:false};
      let value=selection;if(instance?.selection){try{value=boundedSelection(instance.selection());}catch{value=null;}}
      return {value,confirmed:confirmed&&value!=null&&JSON.stringify(value)===JSON.stringify(selection)};
    }
    // Renderers report changes here; confirmed marks an explicit "use this" by the user. Widgets that declare no selection ignore it.
    function notifySelection(value,options={}){
      if(!alive||!definition?.selection)return false;
      let next;try{next=boundedSelection(value);if(next&&ref.type)typeGraph.validateSelection(ref.type,next);}catch(error){console.warn('[widgets] selection rejected:',error.message);return false;}
      selection=next;confirmed=options.confirmed===true&&next!=null;
      const detail={instance_id:id,widget:{id:ref.id,version:ref.version||'1'},title:definition.title,surface:context.surface||'project',selection:clone(next),confirmed,label:String(options.label||'').replace(/[<>]/g,'').slice(0,120)};
      try{context.onSelect?.(detail.selection,detail);}finally{root.dispatchEvent(new CustomEvent('fm:widget-selection',{bubbles:true,detail}));}
      return true;
    }
    async function loadData(){
      const source=definition?.sources?.[0],target=ref.target||context.target;
      if(!source)return context.data?.[ref.id];
      const result=await (context.read||((source,target)=>global.PlatformAPI.publication.read(target.organizationId,{...source,target})))(source,target);
      if(result.status!=='ready')throw Error(result.message||'This widget is unavailable.');
      return result.value;
    }
    async function refresh(next=context,options={}){
      context=next;await handle.ready;if(!alive)return;
      try{
        if(children.length)return await Promise.all(children.map(child=>child.refresh(context)));
        if(instance?.refresh)return await instance.refresh({loadData,context,reference:clone(ref)});
        if(instance?.serialize)ref.state=instance.serialize();
        return await update(context,{quiet:true,visibility:options.visibility===true});
      }catch(error){if(alive){clear();status(content,error.message||'Unable to refresh this widget.');}}
    }
    // GP-398: a quiet update (a refresh, scrolling back into view) reads first, shows no Loading…, and redraws only when the
    // data or target differ from what is drawn; a failed quiet read leaves the drawn widget alone. A widget the runtime
    // reads no data for (pickers, document widgets) is redrawn by an explicit refresh, but not for scrolling into view.
    const dataKey=(data,target)=>JSON.stringify({data,target}).replace(/(https?:\/\/[^"?]*)\?[^"]*/g,'$1');
    async function update(next=context,{quiet=false,visibility=false}={}){
      context=next;const generation=++revision;quiet=quiet&&drawnKey!=null;
      try{
        await ready;if(!alive||generation!==revision)return;
        definition=definitions.get(key(ref.id,ref.version||'1'));if(!definition)throw Error('This widget version is unavailable');
        if(!definition.surfaces.includes(context.surface||'project'))throw Error('This widget is not supported on this surface');
        if(ref.type){if(!(definition.types||[]).some(type=>typeGraph.contract(ref.type).ancestors.includes(type)))throw Error('Widget type mismatch');Object.assign(config,typeGraph.config(ref.type,config));}validate(definition,config);root.dataset.sizing=definition.sizing.mode;root.style.setProperty('--fm-widget-min-height',(definition.sizing.minHeight ?? 280)+'px');content.style.height=definition.sizing.mode==='content'?'auto':'100%';
        const renderer=renderers.get(key(definition.id,definition.version));if(!quiet)clear();
        if(definition.children){content.className='fm-widget-stack';content.style.height='auto';for(const child of definition.children){const el=document.createElement('div');content.append(el);children.push(mount(el,child,{...context,target:ref.target||context.target}));}await Promise.all(children.map(c=>c.ready));return;}
        if(!renderer)throw Error('The widget renderer is unavailable');
        if(!quiet)status(content,'Loading…');
        // An entry with drawsOwnData reads through its own store: reading its source here too would only hold back its first draw.
        const source=definition.drawsOwnData?null:definition.sources[0],target=ref.target||context.target;let data=context.data?.[ref.id];
        if(data===undefined&&source){
          if(!target?.organizationId||(target.scope!=='organization'&&!target?.projectId))throw Error('Choose a project to display this widget');
          const result=await (context.read||((source,target)=>global.PlatformAPI.publication.read(target.organizationId,{...source,target})))(source,target);
          if(!alive||generation!==revision)return;
          if(result.status!=='ready'){drawnKey=null;clear();status(content,result.message||({missing:'No data is available yet.',pending:'This report is not ready yet.',denied:'You do not have access to this widget.'}[result.status]||'Unable to load this widget.'));return;}
          data=result.value;
        }
        if(!alive||generation!==revision)return;
        const drawn=dataKey(data,target);if(quiet&&drawn===drawnKey&&(data!==undefined||visibility))return;
        if(quiet)clear();drawnKey=drawn;content.replaceChildren();
        const renderRoot=document.createElement('div');renderRoot.style.cssText=definition.sizing.mode==='content'?'min-width:0':'height:100%;min-width:0';content.append(renderRoot);
        const result=await renderer(renderRoot,{data,config,context,reference:ref,state:ref.state||{},visible,notifySelection});
        if(!alive||generation!==revision){result?.destroy?.();return;}instance=result;instance?.setVisible?.(visible);
      }catch(error){if(alive&&generation===revision&&!quiet){drawnKey=null;clear();status(content,error.message||'Unable to display this widget.');}}
    }
    const handle={ready:null,update,refresh,async configure(next,options={}){await ready;validate(definition||definitions.get(key(ref.id,ref.version||'1')),next);Object.keys(config).forEach(k=>delete config[k]);Object.assign(config,clone(next));ref.config=config;return options.inPlace?refresh(options.context||context):update();},action(id,detail){return instance?.action?.(id,detail);},setVisible(value){visible=!!value;instance?.setVisible?.(visible);children.forEach(c=>c.setVisible(visible));},serialize(){return {...clone(ref),...(instance?.serialize?{state:instance.serialize()}:{})};},selection(){return clone(selectionState().value);},destroy(){if(!alive)return;alive=false;mounted.delete(id);revision++;observer.disconnect();clear();root.replaceChildren();root.classList.remove('fm-widget');delete root.dataset.sizing;}};
    mounted.set(id,{root,handle,selection:selectionState,reference:()=>({...clone(ref),target:ref.target||context.target})});handle.ready=update();return handle;
  }
  function library(root,{items=[],selected,layout='auto',context={},onSelect}={}){
    styles();root.replaceChildren();const shell=document.createElement('div');shell.className='fm-widget-library';const stage=document.createElement('div'),selector=document.createElement('div');stage.className='fm-widget-stage';selector.className='fm-widget-selector';selector.setAttribute('role','tablist');selector.setAttribute('aria-label','Views');shell.append(selector,stage);root.append(shell);
    let alive=true,current=selected||items[0]?.key;const mounted=new Map(),buttons=new Map(),prefix='fmwv-'+Math.random().toString(36).slice(2);
    const sharedContext=()=>({...context,read:context.read||((source,target)=>global.PlatformAPI.publication.read(target.organizationId,{...source,target}))});
    function select(k){if(!alive)return;const item=items.find(i=>i.key===k);if(!item)return;current=k;
      if(!mounted.has(k)){const pane=document.createElement('div');pane.className='fm-widget-pane';pane.id=prefix+'-'+items.indexOf(item);pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby',pane.id+'-tab');stage.append(pane);mounted.set(k,{pane,widget:mount(pane,item,sharedContext())});}
      for(const [id,{pane,widget}]of mounted){pane.hidden=id!==k;widget.setVisible(id===k);}
      for(const [id,button]of buttons){button.setAttribute('aria-selected',String(id===k));button.tabIndex=id===k?0:-1;}
      onSelect?.(k);
    }
    items.forEach((item,index)=>{const b=document.createElement('button');b.type='button';b.textContent=item.title||item.id;b.id=prefix+'-'+index+'-tab';b.setAttribute('role','tab');b.setAttribute('aria-controls',prefix+'-'+index);b.onclick=()=>select(item.key);b.onkeydown=e=>{const step=e.key==='ArrowRight'||e.key==='ArrowDown'?1:e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:0;if(step){e.preventDefault();const next=items[(index+step+items.length)%items.length];select(next.key);buttons.get(next.key).focus();}};selector.append(b);buttons.set(item.key,b);});
    const observer=new ResizeObserver(()=>{shell.dataset.layout=layout==='stacked'||layout==='auto'&&shell.clientWidth<1200?'stacked':'wide';});observer.observe(shell);shell.dataset.layout=layout==='wide'?'wide':'stacked';select(current);
    return {select,update(next,options={}){context=next;for(const [k,entry] of mounted){const item=items.find(i=>i.key===k);if(!options.ids||options.ids.includes(item.id))entry.widget.refresh(sharedContext());}},serialize(){return {selected:current,layout,items:items.map(item=>mounted.get(item.key)?.widget.serialize()||clone(item))};},destroy(){alive=false;observer.disconnect();for(const entry of mounted.values())entry.widget.destroy();root.replaceChildren();},setVisible(value){for(const [k,entry]of mounted)entry.widget.setVisible(value&&k===current);}};
  }
  // An entry that names a feature ("weather.forecast") is offered only to a company that has it.
  const offered=def=>{if(!def.feature)return true;const [app,...rest]=def.feature.split('.');return global.Portal?.appFlags?.has?.(app,rest.join('.'))===true;};
  function attachRenderer(id,version,render){renderers.set(key(id,version),render);}
  // Adapter for the existing document registry: it retains its own pagination contract.
  function registerDocumentWidget(def){if(definitions.has(key('document.'+def.id,String(def.version))))return;register({id:'document.'+def.id,version:String(def.version),title:def.title,description:def.title,app:'documents',surfaces:['document','dashboard'],configSchema:{type:'object',properties:{},additionalProperties:true},sources:[],sizing:{mode:'content',minWidth:180}},(root,{context,config})=>{const render=context.interactive?def.renderInteractive||def.renderStatic:def.renderStatic;return render(root,{...context.documentContext,config});});}
  function adoptDocumentWidgets(){for(const def of global.FMDocWidgets?.list?.()||[])registerDocumentWidget(def);}
  global.addEventListener('fm:document-widget-registered',event=>registerDocumentWidget(event.detail));
  adoptDocumentWidgets();
  const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function presentationHtml(renders=[],{side=false}={}){
    styles();
    const widgetHtml=r=>`<section class="fm-widget-presentation" data-side="${side}"><div class="fm-widget-preview"><fm-platform-widget surface="assistant" reference="${escape(JSON.stringify(r.widget))}" aria-label="${escape(r.title||'Project widget')}"></fm-platform-widget></div><button type="button" class="fm-widget-expand" aria-expanded="false">Expand widget</button></section>`;
    return (Array.isArray(renders)?renders:[]).map(r=>{
      if(r.type==='platform_widget'&&r.widget)return widgetHtml(r);
      if(r.type!=='panel')return '';
      const children=(Array.isArray(r.widgets)?r.widgets:[]).slice(0,6).filter(w=>w.type==='platform_widget'&&w.widget);
      if(!children.length)return '';
      return `<section class="fm-chat-panel" data-chat-panel-id="${escape(r.id||'')}" aria-label="${escape(r.title||'Panel')}">${children.map(widgetHtml).join('')}</section>`;
    }).join('');
  }
  global.document.addEventListener('click',event=>{const button=event.target.closest?.('.fm-widget-expand');if(!button)return;const card=button.closest('.fm-widget-presentation');const expanded=card.dataset.expanded!=='true';card.dataset.expanded=String(expanded);button.setAttribute('aria-expanded',String(expanded));button.textContent=expanded?'Collapse widget':'Expand widget';});
  if(!customElements.get('fm-platform-widget'))customElements.define('fm-platform-widget',class extends HTMLElement{
    static get observedAttributes(){return ['reference','surface'];}
    connectedCallback(){this.instanceId ||= this.dataset.instanceId||instanceId();this.dataset.instanceId=this.instanceId;if(this.visibility)return;if(!this.handle)this.refresh();let seen=false,wasVisible=false;this.visibility=new IntersectionObserver(entries=>{const visible=entries.some(e=>e.isIntersecting);this.handle?.setVisible(visible);if(seen&&visible&&!wasVisible)this.refresh({visibility:true});seen=true;wasVisible=visible;});this.visibility.observe(this);}
    disconnectedCallback(){queueMicrotask(()=>{if(this.isConnected)return;this.visibility?.disconnect();this.visibility=null;this.handle?.destroy();this.handle=null;});}
    attributeChangedCallback(){if(this.isConnected){this.handle?.destroy();this.handle=null;this.refresh();}}
    refresh(options){if(this.handle)return this.handle.refresh(undefined,options);try{const ref=JSON.parse(this.getAttribute('reference')||'{}');const org=global.__APP?.userOrgId;if(org&&ref.target?.organizationId&&ref.target.organizationId!==org)throw Error('This widget belongs to another organization.');this.handle=mount(this,ref,{surface:this.getAttribute('surface')||'assistant',onSize:()=>{const card=this.closest('.fm-widget-presentation'),preview=card?.querySelector('.fm-widget-preview'),button=card?.querySelector('.fm-widget-expand');if(button&&preview)button.hidden=card.dataset.expanded!=='true'&&preview.scrollHeight<=preview.clientHeight+1;}});}catch(error){status(this,error.message);}}
  });
  function reconcile(root,html,selector){
    const reduced=global.matchMedia?.('(prefers-reduced-motion: reduce)').matches,old=new Map([...root.querySelectorAll(selector)].map(el=>[el.dataset.id,{el,top:el.getBoundingClientRect().top,html:el.outerHTML}]));
    const template=document.createElement('template');template.innerHTML=html;
    for(const next of template.content.querySelectorAll(selector)){
      const prior=old.get(next.dataset.id);if(prior?.html===next.outerHTML)next.replaceWith(prior.el);
    }
    root.replaceChildren(template.content);
    if(reduced)return;
    for(const el of root.querySelectorAll(selector)){
      const prior=old.get(el.dataset.id),offset=prior?prior.top-el.getBoundingClientRect().top:12;
      if(!prior||offset)el.animate?.([{opacity:prior?1:0,transform:`translateY(${offset}px)`},{opacity:1,transform:'translateY(0)'}],{duration:260,easing:'cubic-bezier(.2,.8,.2,1)'});
      else if(prior.html!==el.outerHTML)el.animate?.([{backgroundColor:'#eef4ff'},{backgroundColor:'transparent'}],{duration:450});
    }
  }
  function visibleInstances(){return [...mounted].filter(([,entry])=>entry.root.isConnected&&entry.root.getClientRects().length&&!entry.root.closest('[hidden],[inert]')).map(([instance_id,entry])=>{const ref=entry.reference();const picked=entry.selection();return {instance_id,panel_id:entry.root.closest('[data-panel-id]')?.dataset.panelId,widget:{id:ref.id,version:ref.version||'1',target:ref.target,config:ref.config||{},...(ref.type?{type:ref.type}:{})},...(picked.value!=null?{selection:clone(picked.value),selection_confirmed:picked.confirmed}:{})};});}
  function refreshInstance(id){return mounted.get(id)?.handle.refresh();}
  global.FirstMateWidgets={types:async()=>{await ready;return typeGraph.list();},resolve:async(request)=>{await ready;return typeGraph.resolve([...definitions.values()],request);},mountTyped:async(root,request,context={})=>{await ready;const result=typeGraph.resolve([...definitions.values()],{...request,surface:context.surface||request.surface});if(result.status!=='ready'){status(root,result.status==='ambiguous'?'Choose a more specific widget type':'No compatible widget is available');return null;}return mount(root,{...result.widget,target:request.target||context.target},context);},selectionMaxBytes:SELECTION_MAX_BYTES,visibleInstances,refreshInstance,reconcile,presentationHtml,ready,register,attachRenderer,mount,library,registerDocumentWidget,list:async()=>{await ready;return [...definitions.values()].filter(offered).map(clone);},describe:async(id,version='1')=>{await ready;const def=definitions.get(key(id,version));return def?clone(def):null;}};
  global.FirstMateProjectTrays?.registerWidgets?.();
})(window);
