const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dividers = new WeakMap(), sidebars = new WeakMap();
// Document lists loadDocuments returned: anything else (a host's initial empty list) means the read has not finished.
const loadedDocumentLists = new WeakSet();
const number = value => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(undefined,{maximumFractionDigits:2}) : 'Unavailable';
const label = value => String(value || '').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_.-]/g,' ').replace(/^./,c=>c.toUpperCase());
const money = (value,currency='USD') => {try{return new Intl.NumberFormat(undefined,{style:'currency',currency}).format(value);}catch{return `${number(value)} ${currency}`;}};

// Membership comes from persisted publications, never a document type or module draft.
export async function loadDocuments(orgId, projectId, options = {}) {
  const api = window.PlatformAPI, base = api.baseUrl().replace(/\/platform\/?$/, '');
  const org = encodeURIComponent(orgId), project = encodeURIComponent(projectId);
  const target = {scope:'project',organizationId:orgId,projectId};
  const source = {provider:'datasets',export:'value',target};
  const results = await Promise.allSettled([
    api.request(`${base}/materials/organizations/${org}/projects/${project}/calculus`),
    api.request(`${base}/documents/organizations/${org}/projects/${project}/documents`),
    (async()=>{const rows=[];let cursor;do {const page=await api.publication.list(orgId,source,{limit:200,...(cursor?{cursor}:{})});rows.push(...page.items);cursor=page.nextCursor;}while(cursor);return rows;})(),
    Promise.resolve().then(()=>options.loadReportAssets?.())
  ]);
  const documents = [], failures = results.filter(r=>r.status==='rejected');
  const ledger = results[0].status==='fulfilled' ? results[0].value.ledger : null;
  const docs = results[1].status==='fulfilled' ? results[1].value.documents || [] : [];
  const groups = new Map();
  for (const set of ledger?.sets || []) {
    const origin=set.origin || {};
    if(origin.type!=='document' || !origin.document_id || !origin.snapshot_id)continue;
    const doc=docs.find(d=>d.id===origin.document_id);
    if(!doc || !['completed','signed'].includes(doc.status))continue;
    const key=`${doc.id}:${origin.snapshot_id}`;
    if(!groups.has(key))groups.set(key,{...doc,id:key,documentId:doc.id,source:'document',snapshotId:origin.snapshot_id,acceptedAt:origin.at,sets:[]});
    groups.get(key).sets.push(set);
  }
  await Promise.all([...groups.values()].map(async doc=>{
    try {
      const result=await api.request(`${base}/documents/organizations/${org}/documents/${encodeURIComponent(doc.documentId)}/snapshots`);
      const snapshot=result.snapshots?.find(s=>s.id===doc.snapshotId);
      if(!snapshot)throw Error('Accepted snapshot unavailable');
      doc.snapshot=snapshot;doc.title=snapshot.title || doc.title;
      const computed=snapshot.resolved_definition?.computed_values || {};
      for(const key of ['total_cents','contract_total_cents'])if(typeof computed[key]==='number'){doc.total=money(computed[key]/100,snapshot.params?.pricing?.currency || 'USD');break;}
      const mediaId=doc.preview_media_ref?.media_id || doc.pdf?.latest_media_id;
      if(mediaId)doc.thumbnail=api.media?.thumbnailUrl?.(orgId,mediaId,320);
      documents.push(doc);
    } catch(error){failures.push(error);}
  }));
  // Measurements entered by hand are never merged with a report's here; they come back below as their own entry.
  if(results[2].status==='fulfilled')await Promise.all(results[2].value.filter(d=>d.type==='measurements'&&d.role!=='manual').map(async dataset=>{
    try {
      const result=await api.publication.read(orgId,{...source,target:{...target,id:dataset.id},revision:dataset.revision});
      if(result.status!=='ready'){if(result.status!=='missing')failures.push(result);return;}
      if(!Object.keys(result.value?.measurements || {}).length)return;
      documents.push({...dataset,title:dataset.name,source:'measurement',value:result.value,provenance:result.provenance,revision:dataset.revision});
    }catch(error){failures.push(error);}
  }));
  let completedReport;
  try {
    const report=completedReport=await api.publication.read(orgId,{provider:'project-widgets',export:'report',target});
    if(report.status==='ready'&&report.value?.reportId&&Object.keys(report.value?.measurements || {}).length){
      const same=documents.find(doc=>doc.source==='measurement'&&(doc.provenance?.reportId===report.value.reportId||doc.value?.artifacts?.some(a=>a.id===report.value.reportId)));
      if(same)same.value={...same.value,measurements:{...report.value.measurements,...same.value.measurements}};
      else if(!documents.some(doc=>doc.source==='measurement'))documents.push({id:`report:${report.value.reportId}`,source:'measurement',title:'Measurements',value:{measurements:report.value.measurements,artifacts:[{id:report.value.reportId,kind:'firstmeasure.report'}]}});
    }
  }catch(error){failures.push(error);}
  // Older completed reports can predate dataset publication. Reuse the
  // authorized read-only contracts rather than creating an import.
  if(!documents.some(doc=>doc.source==='measurement'))try {
    const report=completedReport || await api.publication.read(orgId,{provider:'project-widgets',export:'report',target});
    if(report.status==='ready'){
      const quantities=await api.publication.read(orgId,{provider:'project-widgets',export:'measurements',target});
      if(quantities.status==='ready'){
        const measurements=Object.fromEntries((quantities.value.rows || []).filter(row=>typeof row.value==='number'&&Number.isFinite(row.value)).map(row=>[row.key,{value:row.value,unit:row.unit}]));
        if(Object.keys(measurements).length)documents.push({id:`report:${report.value.reportId}`,title:'Completed measurement report',source:'measurement',value:{measurements,artifacts:[{id:report.value.reportId,kind:'firstmeasure.report'}]}});
      }else if(quantities.status!=='missing')failures.push(quantities);
    }else if(report.status!=='missing')failures.push(report);
  }catch(error){failures.push(error);}
  // What the project's scope schemas ask for, and anything entered by hand. Someone who cannot read project data keeps
  // the view they had, so a failure here is not reported as missing scope data.
  try {
    const manual=await api.publication.read(orgId,{provider:'measurement-schemas',export:'manual',target});
    if(manual.status==='ready')documents.push({id:'manual-measurements',source:'manual',form:manual.value,reportReady:completedReport?.status==='ready'});
  }catch{}
  if(results[3]?.status==='fulfilled')documents.push(...reportDocuments(results[3].value));
  documents.sort((a,b)=>a.source.localeCompare(b.source)||String(a.title).localeCompare(String(b.title))||a.id.localeCompare(b.id));
  loadedDocumentLists.add(documents);
  return {documents,error:failures.length?'Some published scope data could not load.':''};
}

// Report references are files, not accepted scope publications or material origins.
export function reportDocuments(assets = {}) {
  return [
    ['roof_report_pdf','Roof Measurement Report','reportUrl',''],
    ['customer_report_pdf','Customer Roof Report','summaryUrl','fa-user'],
    ['roof_report_xml','Roof Report XML','xmlUrl','fa-code']
  ].flatMap(([id,title,key,badge])=>assets?.[key] ? [{id,source:'report_asset',title,url:assets[key],badge,xml:key==='xmlUrl'}] : []);
}
function reportIcon(doc) {
  return `<span class="sw-report-icon" aria-hidden="true"><i class="fas fa-ruler-combined"></i>${doc.badge?`<i class="fas ${esc(doc.badge)} sw-report-icon-badge"></i>`:''}</span>`;
}
export function renderDocumentStrip(documents=[],selectedId='') {
  return documents.filter(d=>['document','report_asset'].includes(d.source)).map(doc=>{
    const report=doc.source==='report_asset',count=doc.sets?.reduce((n,s)=>n+s.lines.length,0) || 0;
    const summary=report ? (doc.xml?'XML':'PDF') : [doc.total,'Accepted '+label(doc.document_type).toLowerCase(),count?`${count} material${count===1?'':'s'}`:''].filter(Boolean).join(' · ');
    return `<button type="button" class="sw-doc-thumb" data-scope-document="${esc(doc.id)}" aria-pressed="${doc.id===selectedId}" title="${esc(doc.title)}">${report?reportIcon(doc):'<i class="fas fa-file-signature" aria-hidden="true"></i>'}<span><strong>${esc(doc.title)}</strong><small>${esc(summary)}</small></span></button>`;
  }).join('');
}
function reportDetail(doc) {
  const link=`<a href="${esc(doc.url)}" target="_blank" rel="noopener" ${doc.xml?'download="roof-report.xml"':''}>${doc.xml?'Download XML':'Open PDF'}</a>`;
  return `<header><h2 tabindex="-1">${esc(doc.title)}</h2>${link}</header>${doc.xml?`<div class="sw-report-file">${reportIcon(doc)}<span>Roof measurements XML</span></div>`:`<iframe class="sw-report-preview" title="${esc(doc.title)}" src="${esc(doc.url)}#view=FitH"></iframe>`}`;
}
function detail(doc) {
  const materials=(doc.sets || []).map(set=>`<section><h3>${esc(set.title)}</h3>${set.lines.length?`<div class="sw-table-wrap"><table><thead><tr><th>Material</th><th>Required</th><th>Order quantity</th><th>Unit cost</th></tr></thead><tbody>${set.lines.map(line=>`<tr><td><strong>${esc(line.name)}</strong>${line.variant?`<small>${esc(line.variant)}</small>`:''}${line.explanation?`<small>${esc(line.explanation)}</small>`:''}${line.group||line.structure?`<small>${esc([line.group,line.structure].filter(Boolean).join(' · '))}</small>`:''}</td><td>${esc(number(line.quantity))} ${esc(line.unit)}</td><td>${esc(number(line.order_quantity))} ${esc(line.order_unit)}</td><td>${line.unit_cost==null?'—':esc(money(line.unit_cost,line.currency))}</td></tr>`).join('')}</tbody></table></div>`:'<p class="sw-empty">This accepted document published a material calculation. Quantities have not been generated yet.</p>'}${set.evaluations?.find(e=>e.id===set.applied_evaluation)?.warnings?.map(w=>`<p class="sw-empty">${esc(w)}</p>`).join('') || ''}</section>`).join('');
  return `<header><small>Accepted ${esc(label(doc.document_type).toLowerCase())}${doc.acceptedAt?` · ${esc(new Date(doc.acceptedAt).toLocaleDateString())}`:''}</small><h2 tabindex="-1">${esc(doc.title)}</h2>${doc.total?`<strong class="sw-total">${esc(doc.total)}</strong>`:''}</header><div class="sw-document-stage" data-scope-stage></div>${materials}`;
}
let rendererReady;
async function renderer() {
  if(window.FMDocRenderer?.render && window.FMDocModel && window.FMDocWidgets)return;
  rendererReady ||= (async()=>{
    for(const [global,url] of [['FMDocModel','/libraries/doc-model/firstmate-doc-model.js'],['FMDocWidgets','/libraries/doc-widgets/firstmate-doc-widgets.js'],['FMSlideWidgets','/libraries/doc-widgets/slide-widgets.js'],['FMDocRenderer','/libraries/doc-renderer/firstmate-doc-renderer.js']]){
      if(window[global])continue;
      await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=url;script.onload=resolve;script.onerror=()=>reject(Error('The accepted document preview could not load.'));document.head.append(script);});
    }
  })().catch(error=>{rendererReady=null;throw error;});
  await rendererReady;
}
// A phone has no rail: the Operations tab there is the host's lists alone (materials/project.js).
const VIEWS=[['roof','fa-ruler-combined','Measurements'],['documents','fa-file-signature','Documents'],['aerial','fa-images','Photos'],['schedule','fa-calendar-days','Schedule']];
export function mountSidebar(root,documents,error,contextKey,options={}) {
  let state=sidebars.get(root);
  // An organization with scheduling off has no Schedule view here at all.
  // The project details tray shows the Measurements view alone (options.measurementsOnly): no tabs, documents, photos or schedule.
  const only=options.measurementsOnly===true;
  const scheduling=options.scheduling!==false&&!only;
  if(!state || state.contextKey!==contextKey || state.scheduling!==scheduling || state.only!==only){
    disposeSidebar(root);
    const views=VIEWS.filter(([key])=>only?key==='roof':scheduling||key!=='schedule');
    state={contextKey,scheduling,only,views,selected:null,handle:null,view:'roof',widgets:{},visible:true,generation:0};sidebars.set(root,state);
    root.innerHTML=`<div class="sw-viewport"><div class="sw-panel" data-scope-panel="roof"></div><div class="sw-panel sw-manual" data-scope-manual hidden></div><button type="button" class="smm-flip" data-scope-manual-flip hidden><i class="fas fa-pen-ruler" aria-hidden="true"></i><span>${esc(text('mm_flip_entries','Your entries'))}</span></button>${only?'':'<div class="sw-panel" data-scope-panel="documents" hidden></div><div class="sw-panel" data-scope-panel="aerial" hidden></div>'}${scheduling?'<div class="sw-panel sw-schedule" data-scope-panel="schedule" hidden></div>':''}</div>${only?'':`<nav class="sw-tabs" role="tablist" aria-label="Project views">${state.views.map(([key,icon,title])=>`<button type="button" role="tab" aria-label="${title}" aria-selected="${state.view===key}" tabindex="${state.view===key?0:-1}" data-scope-view="${key}" title="${title}"><i class="fas ${icon}" aria-hidden="true"></i><span>${title}</span></button>`).join('')}</nav>`}`;
    const tabs=[...root.querySelectorAll('[data-scope-view]')];
    // The rail can be dragged narrow: when any label no longer fits its tab, every tab shows its icon alone (each keeps
    // its aria-label and title). Measured, not a fixed width, so longer translations fall back too.
    const nav=root.querySelector('.sw-tabs');
    if(nav){
      const fit=()=>{nav.classList.remove('sw-tabs-icons');if([...nav.querySelectorAll('span')].some(label=>label.scrollWidth>label.clientWidth))nav.classList.add('sw-tabs-icons');};
      state.tabsObserver=new ResizeObserver(()=>{if(nav.isConnected)fit();});state.tabsObserver.observe(nav);
      document.fonts?.ready?.then(()=>{if(nav.isConnected)fit();});
    }
    tabs.forEach((tab,index)=>{
      tab.onclick=()=>{state.view=tab.dataset.scopeView;showViews(root,state);tab.focus();};
      tab.onkeydown=event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const shown=tabs.filter(t=>t===tab||t.getClientRects().length),at=shown.indexOf(tab);shown[event.key==='Home'?0:event.key==='End'?shown.length-1:(at+(event.key==='ArrowRight'?1:shown.length-1))%shown.length].click();}};
    });
    root.querySelectorAll('[data-scope-panel]').forEach(panel=>panel.setAttribute('role','tabpanel'));
    state.measurementViewers=new Set();
    // Photos and Documents are the shared media carousel (rail-media.js), given the project window's host for its tabs and uploads.
    const railMedia=()=>import(new URL('./rail-media.js?v=20261207-gp573-steady-fit',import.meta.url).href),railHost=options.scheduleContext?.projectWorkspace||options.scheduleContext?.host||null;
    // Mount both report views once, before the user selects them. Their DOM,
    // network results and viewer state survive all local tab changes.
    for(const key of only?['roof']:['roof','aerial']){
      const stage=root.querySelector(`[data-scope-panel="${key}"]`);
      if(key==='aerial'){
        let handle,disposed=false,visible=false;
        state.widgets[key]={setVisible(value){visible=value;handle?.setVisible?.(value);},destroy(){disposed=true;handle?.destroy?.();},serialize(){return handle?.serialize?.();}};
        stage.textContent='Loading photos…';
        railMedia().then(module=>{if(disposed)return;handle=module.mountRailPhotos(stage,{context:options.widgetContext||{},host:railHost});handle.setVisible(visible);}).catch(()=>{if(!disposed)stage.textContent='The photo viewer could not load.';});
      // A project that is not saved yet has no report and no scope to ask for measurements: say so, read nothing.
      }else if(options.draft)stage.innerHTML=`<div class="sw-doc-empty" role="status" data-scope-draft-empty><i class="fas fa-ruler-combined" aria-hidden="true"></i><strong>${esc(text('sw_draft_measurements_save','Save to add measurements'))}</strong><span>${esc(text('sw_draft_measurements_body','A measurement report or measurements entered by hand show here once the project is saved.'))}</span></div>`;
      else if(window.FirstMateWidgets)state.widgets[key]=window.FirstMateWidgets.mount(stage,{id:'reports.roof',version:'1',config:{}},{...options.widgetContext,getMeasurements:()=>Object.assign({},...(state.documents||[]).filter(d=>d.source==='measurement').map(d=>d.value?.measurements||{}),Object.fromEntries(Object.entries(state.options.measurementOverrides||{}).map(([key,value])=>[key,{value}]))),onMeasurementChange:(key,value)=>state.editMeasurement?.(key,value),subscribeMeasurements:listener=>{state.measurementViewers.add(listener);return ()=>state.measurementViewers.delete(listener);},read:options.widgetContext?.read||((source,target)=>window.PlatformAPI.publication.read(target.organizationId,{...source,target}))});
      else stage.textContent='The report viewer could not load.';
    }
    // Schedule is the project's own schedule panel in its widget form. There is one panel, so it is borrowed while
    // this view is showing and handed back when the view, the tab or the window goes away.
    const scheduleStage=root.querySelector('[data-scope-panel="schedule"]');
    if(scheduleStage)state.widgets.schedule={setVisible(value){const app=window.Portal?.ProjectScheduleApp;if(!app?.mountWidget){if(value)scheduleStage.innerHTML='<div class="sw-doc-empty" role="status"><i class="fas fa-calendar-days" aria-hidden="true"></i><strong>Schedule unavailable</strong><span>The schedule could not load here.</span></div>';return;}if(value)app.mountWidget(scheduleStage,state.options?.scheduleContext||null);else app.releaseWidget(scheduleStage);},destroy(){window.Portal?.ProjectScheduleApp?.releaseWidget?.(scheduleStage);}};
    // Documents: every project document as the Docs tab lists it; an accepted document keeps its published materials.
    // Without the module, the documents are drawn as before.
    const documentsStage=root.querySelector('[data-scope-panel="documents"]');
    {let handle,disposed=false,visible=false,legacy=false;
      state.widgets.documents={setVisible(value){visible=value;handle?.setVisible?.(value);},destroy(){disposed=true;handle?.destroy?.();},serialize(){return handle?.serialize?.();},update(){handle?.update?.(state.documents,state.error);},get legacy(){return legacy;}};
      railMedia().then(module=>{if(disposed)return;handle=module.mountRailDocuments(documentsStage,{context:options.widgetContext||{},host:railHost,documents:state.documents||documents||[]});handle.setVisible(visible);}).catch(()=>{legacy=true;if(!disposed)state.redrawDocuments?.();});}
    showViews(root,state);
  }
  state.options=options;
  // A report this person reads from its order, not from published project data: the model the Reports tab shows.
  const reportModelKey=JSON.stringify(options.reportModel||null);
  if(options.reportModel&&state.reportModelKey!==reportModelKey){state.reportModelKey=reportModelKey;state.widgets.roof?.update?.({surface:'project',data:{'reports.roof':options.reportModel}});}
  // The model reads the report once, when it mounts: a report that finished after that read (an order placed in this
  // window) kept "No completed report" beside its own measurements (GP-211). When the measurements name a report the
  // model has not shown, it reads it again, once per report.
  const reportKey=JSON.stringify(documents.filter(d=>d.source==='measurement'||d.source==='manual'&&d.reportReady).map(d=>[d.id,(d.value?.artifacts||[]).map(a=>a.id)]));
  const roofStage=root.querySelector('[data-scope-panel="roof"]');
  if(reportKey!=='[]'&&reportKey!==state.reportKey&&!options.reportModel&&roofStage?.querySelector(':scope > div > .fm-widget-status')){state.reportKey=reportKey;state.widgets.roof?.refresh?.();}
  const loading=!options.draft && !error && options.documentsLoaded!==true && !loadedDocumentLists.has(documents);
  // GP-398: a link's signature is new on every read; it is not a change, so a background read that brought nothing new
  // draws nothing (docs/architecture/incremental-refresh.md).
  const fingerprint=JSON.stringify([documents,error,loading,options.measurementOverrides,options.canOrderMeasurements,options.reportPending],(key,value)=>typeof value==='string'&&/^https?:\/\//.test(value)?value.split('?')[0]:value);
  if(state.fingerprint===fingerprint)return;
  state.fingerprint=fingerprint;state.documents=documents;state.error=error;state.loading=loading;
  // Documents: the selected accepted document fills the viewer and every accepted document sits in the strip beneath it.
  const drawDocuments=()=>{
    if(state.widgets.documents&&!state.widgets.documents.legacy)return state.widgets.documents.update();
    const panel=root.querySelector('[data-scope-panel="documents"]'),accepted=state.documents.filter(d=>['document','report_asset'].includes(d.source));
    if(!panel)return;
    const selected=accepted.find(d=>d.id===state.selected)||accepted[0]||null,key=JSON.stringify([accepted,selected?.id,state.error]);
    if(state.documentsKey===key)return;
    state.documentsKey=key;state.selected=selected?.id||null;state.stageObserver?.disconnect();state.handle?.destroy?.();state.handle=null;const generation=++state.generation;
    panel.innerHTML=`<div class="sw-docs"><div class="sw-detail sw-doc-viewer">${selected?(selected.source==='report_asset'?reportDetail(selected):detail(selected)):`<div class="sw-doc-empty" role="status"><i class="fas fa-file-lines" aria-hidden="true"></i><strong>No document selected</strong><span>${esc(state.error || 'Reports, signed proposals and contracts for this project open here.')}</span></div>`}</div><div class="sw-doc-strip" aria-label="Project documents">${accepted.length?renderDocumentStrip(accepted,selected.id):'<span class="sw-doc-strip-empty">No documents yet</span>'}</div></div>`;
    panel.querySelectorAll('[data-scope-document]').forEach(button=>button.onclick=()=>{state.selected=button.dataset.scopeDocument;drawDocuments();[...panel.querySelectorAll('[data-scope-document]')].find(b=>b.dataset.scopeDocument===state.selected)?.focus();});
    const stage=panel.querySelector('[data-scope-stage]');
    if(stage){stage.textContent='Loading accepted document…';renderer().then(()=>{
      if(!stage.isConnected || state.generation!==generation)return;
      const snapshot=selected.snapshot,definition=snapshot.resolved_definition;
      const dims=window.FMDocModel?.paperDimensions?.(definition) || {w_pt:612};
      let width=0;const paint=()=>{if(!stage.clientWidth||stage.clientWidth===width)return;width=stage.clientWidth;state.handle?.destroy?.();stage.innerHTML='';state.handle=window.FMDocRenderer.render(stage,{document:definition,mode:'static',readonly:true,widgetData:snapshot.widget_data || {},widgetContext:{params:snapshot.params || {},outputs:snapshot.outputs || {}},theme:snapshot.theme,themeContext:{overrides:snapshot.theme_vars || {}},scale:Math.min(1,Math.max(0.1,width/(dims.w_pt*96/72)))});};
      // The panel is hidden until its tab is chosen; paint when it first has a width and again on resize.
      paint();state.stageObserver=new ResizeObserver(()=>{if(stage.isConnected)paint();});state.stageObserver.observe(stage);
    }).catch(e=>{if(stage.isConnected)stage.textContent=e.message;});}
  };
  state.redrawDocuments=drawDocuments;
  // Measurement edits come from the roof key; its open viewers re-read the merged values.
  const draw=()=>{for(const listener of state.measurementViewers||[])listener();drawDocuments();drawManual(root,state,contextKey);};
  state.editMeasurement=(key,value)=>{state.options={...state.options,measurementOverrides:{...state.options.measurementOverrides,[key]:value}};state.options.onMeasurementChange?.(key,value);draw();};
  draw();
}
const text=(key,fallback)=>globalThis.PlatformLanguage?.text('materials',key,fallback)??fallback;
/**
 * Measurements entered by hand. `edit`: the project's scopes name a measurement schema and there is no completed report,
 * so the Measurements view is the editor instead of a dead end. `compare`: a completed report is in use and earlier
 * entries remain; the 3D model stays the view and "Your entries" shows them beside the report's numbers until cleared.
 * `none`: today's view. Another dataset someone selected (not a report, not these entries) is left alone.
 */
export function manualMeasurementMode(form,reportReady){
  if(!form)return 'none';
  const entries=Object.keys(form.manual?.values||{}).length;
  if(reportReady||form.in_use?.source==='report')return entries?'compare':'none';
  if(!form.available||form.in_use?.source==='other')return 'none';
  return 'edit';
}
// While the project's measurements are still being read: a quiet placeholder, never an empty or "no report" state.
function measurementSkeletonHtml(){
  return `<div class="sw-measure-skeleton" role="status" aria-busy="true" aria-label="${esc(text('measurement_loading','Loading measurements'))}"><span></span><span></span><span></span></div>`;
}
function ensureSkeletonStyles(){
  if(document.getElementById('sw-measure-skeleton-styles'))return;
  const style=document.createElement('style');style.id='sw-measure-skeleton-styles';
  style.textContent='.sw-measure-skeleton{box-sizing:border-box;width:100%;padding:18px;display:flex;flex-direction:column;gap:10px}.sw-measure-skeleton span{display:block;height:12px;border-radius:6px;background:linear-gradient(90deg,#eef1f5 0%,#f7f9fb 50%,#eef1f5 100%);background-size:200% 100%;animation:sw-measure-shimmer 1.2s ease-in-out infinite}.sw-measure-skeleton span:first-child{width:46%;height:14px}.sw-measure-skeleton span:nth-child(2){width:100%;height:96px;border-radius:10px}.sw-measure-skeleton span:last-child{width:72%}@keyframes sw-measure-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}@media(prefers-reduced-motion:reduce){.sw-measure-skeleton span{animation:none}}';
  document.head.append(style);
}
/**
 * The measurement ordering widget: Order measurement report and Add measurements manually, or why neither is possible. The
 * Operations Measurements view and the project details tray both start a report order here; ordering itself is the
 * host's existing order session (onOrder) and is unchanged. `data-measurement-options` lists what it offers (`order`,
 * `manual`), so a tour's copy can say only what is on screen (the project details tour's Measurements step has a case for each).
 */
export function mountMeasurementStart(node,{canOrder=false,pending=false,canEnter=false,orderBlocked='',onOrder,onEnter}={}){
  // Once a report is ordered, the widget is its order status (the project window's processing card, with expedite
  // and cancel, or that the report is ready), until the finished measurements replace it.
  const status=window.Portal?.MeasurementOrderStatus;
  node.__orderStatus?.destroy?.();node.__orderStatus=null;
  if(status?.applies?.()){node.__orderStatus=status.mount(node,{onEnter:canEnter?onEnter:null});return;}
  node.innerHTML=`<div class="sw-doc-empty sw-measurement-start" role="status" data-measurement-start data-measurement-options="${[canOrder&&'order',canEnter&&'manual'].filter(Boolean).join(' ')}"><i class="fas fa-ruler-combined" aria-hidden="true"></i><strong>${esc(pending?text('measurement_start_on_order','Measurement report on order'):canOrder||canEnter?text('measurement_start_title','Get measurements'):text('measurement_start_unavailable','Measurements aren\'t available here'))}</strong>${pending?`<span>${esc(canEnter?text('measurement_start_pending','Your measurement report is on order. You can enter measurements while you wait.'):text('measurement_start_pending_wait','Your measurement report is on order. Its measurements show here when it is ready.'))}</span>`:canOrder?'':`<span>${esc(orderBlocked==='feature'?text('measurement_start_blocked_feature','Measurement reports aren\'t turned on for this company.'):text('measurement_start_blocked_permission','Your account can\'t order measurement reports. Ask a company administrator for access.'))}</span>`}${canOrder?`<button type="button" class="smm-btn primary" data-scope-order>${esc(text('measurement_start_order','Order measurement report'))}</button>`:''}${canEnter?`<button type="button" class="smm-btn" data-scope-enter>${esc(text('measurement_start_manual','Add measurements manually'))}</button>`:''}</div>`;
  node.querySelector('[data-scope-order]')?.addEventListener('click',()=>onOrder?.());
  node.querySelector('[data-scope-enter]')?.addEventListener('click',()=>onEnter?.());
}
// Resolved when first needed: a test may load this module from a data: URL, against which nothing resolves.
const manualEditorUrl=()=>new URL('./manual-measurements.js?v=20261124-gp216-dense',import.meta.url).href;
function drawManual(root,state,contextKey){
  const doc=(state.documents||[]).find(d=>d.source==='manual');
  const mode=manualMeasurementMode(doc?.form,doc?.reportReady);
  // One state at a time: still reading (a skeleton), measurements (the model, or entries made by hand), or none, which
  // is the order status once a report is ordered and the launcher before that. The model is never shown without a
  // completed report or measurements, so its "no completed report" message cannot appear here.
  const hasMeasurements=!!doc?.reportReady || ['report','other'].includes(doc?.form?.in_use?.source)
    || !!Object.keys(doc?.form?.manual?.values||{}).length || !!Object.keys(doc?.form?.in_use?.values||{}).length
    || (state.documents||[]).some(entry=>entry.source==='measurement');
  let start=root.querySelector('[data-scope-measurement-start]');
  if(!start){start=document.createElement('div');start.className='sw-panel';start.dataset.scopeMeasurementStart='';start.hidden=true;root.querySelector('.sw-viewport').append(start);}
  state.measurementStartShown=!!state.loading || (!hasMeasurements&&!state.manualEntryRequested);
  if(state.loading){
    start.__orderStatus?.destroy?.();start.__orderStatus=null;
    start.innerHTML=measurementSkeletonHtml();ensureSkeletonStyles();
  }else if(state.measurementStartShown){
    mountMeasurementStart(start,{canOrder:state.options?.canOrderMeasurements===true,pending:state.options?.reportPending===true,canEnter:mode==='edit',orderBlocked:state.options?.orderBlocked||'',
      onOrder:()=>state.options?.onOrderMeasurements?.(),onEnter:()=>{state.manualEntryRequested=true;drawManual(root,state,contextKey);}});
    if(!state.manualStyled){state.manualStyled=true;import(manualEditorUrl()).then(module=>module.ensureStyles?.()).catch(()=>{state.manualStyled=false;});}
  }
  if(mode!=='compare')state.manualOpen=false;
  const shown=(mode==='edit'&&!state.measurementStartShown)||(mode==='compare'&&!!state.manualOpen);
  const changed=shown!==!!state.manualShown;state.manualShown=shown;state.manualMode=mode;
  const panel=root.querySelector('[data-scope-manual]'),flip=root.querySelector('[data-scope-manual-flip]');
  if(flip&&!flip.onclick)flip.onclick=()=>{state.manualOpen=true;drawManual(root,state,contextKey);state.manualHandle?.focus?.();};
  if(shown&&panel){
    const editorMode=mode==='edit'?'edit':'compare';
    if(state.manualHandle)state.manualHandle.update(doc.form,editorMode,!!doc.form.report_linked);
    else if(!state.manualLoading){
      const [orgId,projectId]=contextKey.split(':');state.manualLoading=true;panel.textContent=text('mm_loading','Loading measurements…');
      import(manualEditorUrl()).then(module=>{
        state.manualLoading=false;if(sidebars.get(root)!==state||!state.manualShown)return;
        panel.textContent='';
        const current=(state.documents||[]).find(d=>d.source==='manual');
        state.manualHandle=module.mount(panel,{orgId,projectId,form:current?.form||doc.form,mode:manualMeasurementMode(current?.form,current?.reportReady)==='edit'?'edit':'compare',reportLinked:!!(current?.form||doc.form).report_linked,
          // GP-294: the server builds the lists from measurements entered by hand; the host reads them again.
          onSaved:form=>{const entry=(state.documents||[]).find(d=>d.source==='manual');if(entry)entry.form=form;drawManual(root,state,contextKey);state.options?.onMeasurementsSaved?.(form);},
          onBack:()=>{state.manualOpen=false;drawManual(root,state,contextKey);root.querySelector('[data-scope-manual-flip]')?.focus();}});
      }).catch(()=>{state.manualLoading=false;if(panel.isConnected)panel.textContent=text('mm_load_failed','The measurements editor could not load.');});
    }
  }
  // The flip control and the editor share the editor's styles; load them as soon as either can show.
  if(mode!=='none'&&!state.manualStyled){state.manualStyled=true;import(manualEditorUrl()).then(module=>module.ensureStyles?.()).catch(()=>{state.manualStyled=false;});}
  showViews(root,state,changed);
}
function showViews(root,state,manualChanged=false){
  // A view that replaces another slides in from the side its tab sits on. The first view shown does not move.
  const order=VIEWS.map(([key])=>key),forward=order.indexOf(state.view)>order.indexOf(state.shown),moving=!!state.shown&&state.shown!==state.view;
  root.querySelectorAll('[data-scope-panel]').forEach(panel=>{const active=panel.dataset.scopePanel===state.view;panel.hidden=!active;panel.classList.remove('sw-enter-forward','sw-enter-back');if(active&&moving){void panel.offsetWidth;panel.classList.add(forward?'sw-enter-forward':'sw-enter-back');}});
  // Measurements entered by hand take the Measurements view's place while they are shown; the 3D model keeps its state.
  const manual=root.querySelector('[data-scope-manual]'),flip=root.querySelector('[data-scope-manual-flip]'),manualOn=state.view==='roof'&&!!state.manualShown;
  if(manual){
    const roof=root.querySelector('[data-scope-panel="roof"]');if(manualOn&&roof)roof.hidden=true;
    const appearing=manualOn&&(manual.hidden||manualChanged);manual.hidden=!manualOn;manual.classList.remove('sw-enter-forward','sw-enter-back');
    if(appearing&&(moving||manualChanged)){void manual.offsetWidth;manual.classList.add(forward||!moving?'sw-enter-forward':'sw-enter-back');}
  }
  if(flip)flip.hidden=!(state.view==='roof'&&state.manualMode==='compare'&&!state.manualShown);
  const start=root.querySelector('[data-scope-measurement-start]'),startOn=state.view==='roof'&&!!state.measurementStartShown;
  if(start)start.hidden=!startOn;
  if(startOn)root.querySelector('[data-scope-panel="roof"]').hidden=true;
  state.shown=state.view;root.dataset.scopeShown=state.view;
  root.querySelectorAll('[data-scope-view]').forEach(tab=>{const active=tab.dataset.scopeView===state.view;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;});
  for(const [key,widget] of Object.entries(state.widgets))widget?.setVisible?.(state.visible&&state.view===key&&!(key==='roof'&&(manualOn||startOn)));
  // Widgets that size to their box are told once what is shown changed; the same views again (a background redraw) are
  // not a resize, which would close every menu that closes on one (GP-398).
  const layout=JSON.stringify([state.view,state.visible,manualOn,startOn]);
  if(state.layoutKey!==layout){state.layoutKey=layout;window.dispatchEvent(new Event('resize'));}
}
export function disposeSidebar(root){const state=sidebars.get(root);state?.observer?.disconnect();state?.tabsObserver?.disconnect();state?.stageObserver?.disconnect();state?.handle?.destroy?.();state?.manualHandle?.destroy?.();if(state)for(const widget of Object.values(state.widgets))widget?.destroy?.();sidebars.delete(root);}
/** Shows one of the rail's views, as if its tab had been chosen. */
export function showSidebarView(root,view){const state=sidebars.get(root);if(!state||!(state.views||VIEWS).some(([key])=>key===view))return false;if(state.view!==view){state.view=view;showViews(root,state);}return true;}
export function setSidebarVisible(root,visible){const state=sidebars.get(root);if(state){state.visible=visible;showViews(root,state);}}

// options.defaultRatio is the left side's starting share (percent); options.layout names the arrangement it belongs to,
// so a width someone dragged in one arrangement (e.g. several resource columns) is not reused for another.
export function installDivider(sidebar, options = {}) {
  const parent = sidebar?.parentElement;
  const defaultRatio = Number(options.defaultRatio) || 100 / 3;
  const storageKey = options.layout ? `firstmate.scope.widgetWidth.${options.layout}` : 'firstmate.scope.widgetWidth';
  const installed = dividers.get(sidebar);
  if (installed) { installed.__layout?.(defaultRatio, storageKey); return; }
  if (!parent) return;
  const divider = document.createElement('button');
  divider.className = 'mt-scope-divider';
  divider.type = 'button';
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', 'Resize project widgets and scope of work');
  divider.setAttribute('aria-orientation', 'vertical');
  divider.setAttribute('aria-valuemin', '20');
  divider.setAttribute('aria-valuemax', '65');
  let key = storageKey, layoutDefault = defaultRatio;
  const remembered = name => { try { return Number(localStorage.getItem(name)) || 0; } catch { return 0; } };
  let ratio = remembered(key) || layoutDefault;
  const set = value => {
    ratio = Math.min(65, Math.max(20, value));
    sidebar.style.setProperty('--scope-sidebar-width', `${ratio}%`);
    divider.setAttribute('aria-valuenow', String(Math.round(ratio)));
  };
  const save = () => { try { localStorage.setItem(key, String(ratio)); } catch {} };
  set(ratio);
  // The arrangement changed (e.g. a resource column was added): use that arrangement's remembered or default width.
  divider.__layout = (nextDefault, nextKey) => {
    if (nextKey === key && nextDefault === layoutDefault) return;
    key = nextKey; layoutDefault = nextDefault;
    set(remembered(key) || layoutDefault);
    window.dispatchEvent(new Event('resize'));
  };
  let dragging = false;
  divider.addEventListener('pointerdown', event => { dragging = true; divider.setPointerCapture(event.pointerId); event.preventDefault(); });
  divider.addEventListener('pointermove', event => {
    if (!dragging) return;
    const rect = parent.getBoundingClientRect();
    if (rect.width) set((event.clientX - rect.left) / rect.width * 100);
  });
  const stop = () => { if (dragging) { dragging = false; save(); window.dispatchEvent(new Event('resize')); } };
  divider.addEventListener('pointerup', stop);
  divider.addEventListener('pointercancel', stop);
  divider.addEventListener('lostpointercapture', stop);
  divider.addEventListener('keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    set(event.key === 'Home' ? 20 : event.key === 'End' ? 65 : ratio + (event.key === 'ArrowRight' ? 2 : -2));
    save(); window.dispatchEvent(new Event('resize'));
  });
  sidebar.after(divider);
  divider.__setRatio = set;
  divider.__ratio = () => ratio;
  dividers.set(sidebar, divider);
}

// Gives the left side at least `percent` of the width, sliding there, for one task (placing on the schedule). It is not
// saved as the person's own width: dragging the divider still does that.
export function widenSidebar(sidebar, percent) {
  const divider = dividers.get(sidebar);
  if (!divider?.__setRatio || divider.__ratio() >= percent) return false;
  sidebar.classList.add('sw-width-animating');
  divider.__setRatio(percent);
  setTimeout(() => { sidebar.classList.remove('sw-width-animating'); window.dispatchEvent(new Event('resize')); }, 420);
  return true;
}

export function removeDivider(sidebar) {
  dividers.get(sidebar)?.remove();
  if (sidebar) dividers.delete(sidebar);
}
