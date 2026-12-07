// Operations uses the document workflow player and the ordinary guide player.
// This file owns only their presentation; documents, artifacts and setup progress live on the server.
const array=value=>Array.isArray(value)?value:[];
const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const copy=(key,fallback)=>window.PlatformLanguage?.text?.('guided-experiences',key,fallback)??fallback;
const scripts=new Map();
function loadScript(path){
  if(!scripts.has(path))scripts.set(path,new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=path;script.onload=resolve;script.onerror=()=>{script.remove();scripts.delete(path);reject(Error(copy('gx_ops_script_error','Could not load the workflow. Try again.')));};document.head.append(script);
  }));
  return scripts.get(path);
}
async function workflowRuntime(){
  if(!window.FMDocModel)await loadScript('/libraries/doc-model/firstmate-doc-model.js');
  if(!window.FMDocRenderer)await loadScript('/libraries/doc-renderer/firstmate-doc-renderer.js');
  if(!window.FMDocWorkflow)await loadScript('/libraries/doc-workflow/firstmate-doc-workflow.js');
  return window.FMDocWorkflow;
}
// Opening the setup reads the report; it never imports a dataset or changes the selected source.
export async function loadOperationsMeasurements(env){
  const result=await window.PlatformAPI.publication.measurements(env.orgId,env.projectId);
  const dataset=object(result.result||result),data=object(dataset.value);
  if(dataset.status==='ready'){
    const values={};
    for(const [key,entry] of Object.entries(object(data.measurements))){
      const raw=typeof entry==='number'?entry:entry?.value;
      if(raw==null||!Number.isFinite(Number(raw)))continue;
      values[key]=Number(raw);
    }
    return {values,source:copy('gx_ops_measurement_source','Project measurements'),...object(window.FMDocWorkflow?.structures?.fromDataset?.(dataset))};
  }
  // Only an explicitly missing dataset permits the legacy report fallback. A denied or unavailable
  // selected source must not silently be replaced with another report.
  if(dataset.status!=='missing')throw Error('Project measurement dataset is unavailable.');
  if(!window.FirstMeasureAPI?.roofMeasurements?.load)await loadScript('/libraries/firstmeasure-api/firstmeasure-api.js');
  const saved=await window.PlatformAPI.projects.get(env.orgId,env.projectId);
  const project={...object(object(saved.document).data),id:env.projectId,organization_id:env.orgId};
  const loaded=await window.FirstMeasureAPI.roofMeasurements.load(project,{force:true});
  const values=Object.fromEntries(Object.entries(object(loaded.measurements)).filter(([,value])=>typeof value==='number'&&Number.isFinite(value)));
  // A legacy report does not supply a waste percentage. Keep the workflow's default instead.
  if(!(values.wastePercent>0))delete values.wastePercent;
  return {values,source:copy('gx_ops_measurement_source','Project measurements'),...(loaded.origin==='project_measurement_dataset'?object(window.FMDocWorkflow?.structures?.fromDataset?.(loaded.source)): {})};
}
function installStyle(){
  if(document.getElementById('gx-operations-style'))return;
  const style=document.createElement('style');style.id='gx-operations-style';style.textContent=`
  .ops-setup{display:flex;flex-direction:column;gap:20px;min-height:0;height:100%;color:#17212f}.ops-setup p{margin:0;color:#657083;line-height:1.65}.ops-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.ops-path{gap:14px;overflow:auto;container-type:inline-size}.ops-choice .gxs-choice-icon{background:rgba(var(--primary-rgb,217,48,37),.08)}.ops-choice,.ops-card{font:inherit;text-align:left;background:#fff;border:1px solid #dce2e9;border-radius:14px;padding:22px;display:flex;flex-direction:column;gap:12px;color:inherit;cursor:pointer}.ops-choice:hover,.ops-card:hover{border-color:var(--primary,#d93025);box-shadow:0 5px 18px #17212f0b}.ops-choice strong,.ops-card strong{font-size:17px}.ops-choice small,.ops-card span{font-size:13px;line-height:1.5;color:#657083}.ops-choice i{font-size:26px;color:var(--primary,#d93025)}.ops-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.ops-check{display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:#e7f4ec;color:#25804a;font-size:22px}.ops-minutes{font-size:11px!important;font-weight:700}.ops-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:auto;padding-top:12px}.ops-btn{font:inherit;font-weight:700;font-size:13px;cursor:pointer;border:1px solid #d0d7df;border-radius:9px;padding:11px 17px;background:white;color:#344054;min-height:44px}.ops-btn.primary{background:var(--primary,#d93025);border-color:transparent;color:var(--on-primary,#fff)}.ops-btn:disabled,.ops-card:disabled,.ops-choice:disabled{opacity:.55;cursor:wait}.ops-error{color:#b42318!important;font-size:13px}.ops-error:empty{display:none}.ops-workflow{min-height:0;flex:1;overflow:hidden}.ops-workflow>.fmdw{height:100%}.ops-loading{display:grid;place-items:center;min-height:120px;color:#667085}/* GP-446: the step pane carries .ops-setup-step/.ops-workflow-step (markStep); a sheet-wide rule finds it at .gxs > .gxs-sheet > .gxs-widget > .gxs-stage > .gxs-step. */.gxs:has(>*>*>*>.ops-workflow-step) .gxs-sheet{width:min(1320px,calc(100vw - 32px))}.gxs-step[data-fill].ops-setup-step .gxs-body{min-height:0;flex:1}.gxs:has(>*>*>*>.ops-setup-step) .gxs-step[data-fill]{overflow:hidden}.ops-ready{height:auto;gap:14px;padding-bottom:4px}.ops-ready .ops-cards{gap:10px}.ops-ready .ops-card{padding:14px 16px;gap:4px}.ops-ready .ops-card strong{font-size:15px}.ops-ready .ops-card .ops-check{width:22px;height:22px;font-size:13px}.ops-ready-lead strong{display:block;font-size:16px;margin-bottom:2px}.ops-ready-lead p{font-size:13px;line-height:1.5}.ops-skip{margin-top:0;padding-top:14px;border-top:1px solid #edf0f3;justify-content:space-between}.ops-skip>span{font-size:14px;color:#344054;font-weight:600}.ops-status{font-size:12px;color:#667085}.ops-status:empty{display:none}@media(max-width:640px){.ops-cards{grid-template-columns:1fr}.ops-choice,.ops-card{padding:17px}.ops-actions{align-items:stretch}.ops-actions .ops-btn{flex:1 1 100%;width:100%}.ops-actions>span{width:100%;text-align:center;font-size:12px}.ops-setup{gap:14px}.gxs:has(>*>*>*>.ops-workflow-step) .gxs-sheet{width:100vw}}@media(max-width:760px){.gxs-step.ops-workflow-step{padding:0}.gxs-step.ops-workflow-step .ops-setup{gap:0}.gxs-step.ops-workflow-step .ops-error:not(:empty),.gxs-step.ops-workflow-step .ops-status:not(:empty){padding:6px 14px}.ops-workflow .fmdw-section:has(>.fmdw-section-items>.fmdw-item-sole){border:0;background:transparent;padding:0}.ops-workflow .fmdw-items:has(>*>*>*>*>.fmdw-piece-grid)>.fmdw-section{margin-block:auto}.ops-workflow .fmdw-piece-grid{grid-template-columns:1fr;gap:12px}.ops-workflow .fmdw-piece-type{display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 14px;align-items:center;padding:14px 46px 14px 14px;min-height:76px}.ops-workflow .fmdw-piece-type:has(>small) .fmdw-piece-type-icon{grid-row:span 2}.ops-workflow .fmdw-piece-type strong{font-size:15px}.ops-workflow .fmdw-piece-type small{font-size:12px}}
  `;document.head.append(style);
}
function environment(ctx){
  const orgId=String(window.__APP?.userOrgId||window.Portal?.currentUser?.orgId||'');
  // Where the setup started, else where the page is now: a new project saved since then is in the route.
  const env={orgId,projectId:String(ctx.where?.projectId||window.FirstMateGuides?.where?.()?.projectId||'')};
  env.invoke=async(action,input={},key)=>{
    const result=await window.PlatformAPI.publication.invoke(orgId,action,{scope:'project',organizationId:orgId,projectId:env.projectId},input,key?{idempotencyKey:key}:{});
    return result.value??result.result??result;
  };
  return env;
}
// A new project window (not saved yet) has no project. Building its scope is the first write, so it saves the
// project there first, as a tab's or tray's first write does (ensureDraftBaseProject, then saveRemote).
async function ensureProject(env){
  if(env.projectId)return env.projectId;
  env.projectId=String(window.FirstMateGuides?.where?.()?.projectId||'');
  if(env.projectId)return env.projectId;
  const required=()=>Error(copy('gx_ops_project_required','Create or open a project first, then set up its scope of work.'));
  window.Portal?.modules?.request?.ensureProposalContext?.();
  const store=window.Portal?.ProjectStore;
  if(typeof window.ensureDraftBaseProject!=='function'||typeof store?.saveRemote!=='function')throw required();
  const draft=window.ensureDraftBaseProject({allowEmpty:true});
  if(!draft)throw required();
  const saved=await store.saveRemote(draft);
  if(!saved)throw Error(copy('gx_ops_project_save_error','The project could not be saved. Please try again.'));
  env.projectId=String(saved.id||draft.id||'');
  if(!env.projectId)throw required();
  return env.projectId;
}
// Refresh this and the top window's session, so an offer started here (Equipment) shows in both sidebars now.
async function syncSessions(){const wins=new Set([window]);try{if(window.top.location.origin===location.origin)wins.add(window.top);}catch{}await Promise.all([...wins].map(win=>win.Portal?.auth?.syncPlatformSession?.()?.catch?.(()=>null)));}
async function activate(appId,orgId){
  const offered=()=>(window.Portal?.currentUser?.appEntitlements||[]).find(entry=>entry.id===appId)?.offered;
  if(!offered())await syncSessions();
  if(!offered())return;
  await window.PlatformAPI.request(`/organizations/${encodeURIComponent(orgId)}/app-offers/${encodeURIComponent(appId)}/start`,{method:'POST',body:{}});
  await Promise.all([window.PlatformAPI.capabilities.load(orgId,{refresh:true}),window.PlatformAPI.appFlags.load(orgId,{refresh:true})]);
  await window.Portal.auth.syncPlatformSession();
  await window.FirstMateGuides?.refresh?.();
}
function setPath(target,path,value){
  const parts=String(path).split('.').filter(Boolean);if(parts.some(part=>['__proto__','constructor','prototype'].includes(part)))return;
  let at=target;for(const part of parts.slice(0,-1)){if(!at[part]||typeof at[part]!=='object')at[part]={};at=at[part];}at[parts.at(-1)]=value;
}
function pathWidget(el,ctx){
  el.innerHTML=`<div class="ops-setup ops-path"><p>${esc(copy('gx_ops_path_lead','Your scope of work sets up your materials and work order.'))}</p><div class="gxs-choices" style="--gxs-n:2"><button class="ops-choice gxs-choice" data-path="proposal"><i class="fas fa-file-signature gxs-choice-icon" aria-hidden="true"></i><span class="gxs-choice-text"><strong>${esc(copy('gx_ops_create_proposal','Create a proposal'))}</strong><small>${esc(copy('gx_ops_proposal_short','Scope, payment terms and a proposal to sign.'))}</small></span></button><button class="ops-choice gxs-choice" data-path="scope"><i class="fas fa-list-check gxs-choice-icon" aria-hidden="true"></i><span class="gxs-choice-text"><strong>${esc(copy('gx_ops_quick_scope','Just build my scope of work'))}</strong><small>${esc(copy('gx_ops_quick_short','Just the work. Add a proposal later.'))}</small></span></button></div></div>`;
  const click=event=>{const path=event.target.closest('[data-path]')?.dataset.path;if(!path)return;ctx.change({operation_path:path,...(ctx.selections.operation_path&&ctx.selections.operation_path!==path?{operations_document_id:'',operations_scope_ready:false}:{})},path==='proposal'?copy('gx_ops_create_proposal','Create a proposal'):copy('gx_ops_quick_scope','Just build my scope of work'));ctx.advance();};
  // Flows phase 4: the tiles are the page's only buttons; the sheet's footer is the step's own and hides while empty.
  ctx.footer?.();
  el.addEventListener('click',click);return {destroy(){el.removeEventListener('click',click);}};
}
// Before a first proposal, the proposal setup (GP-221): the questions the Docs tab asks before one (which kinds, how
// they are presented, prices, style, wording), played from proposal-setup.js so both run the one flow. It plays in this
// sheet's place while the organization has no proposal of its own, then goes on to the proposal; set up, it goes
// straight on. Back out of that setup's first question is back to the choice before; Back from the proposal passes
// this step the other way (once). Closed before it was finished, this page asks for it again.
const passedProposalSetup=new WeakSet();
const PROPOSAL_SETUP_MODULE='./proposal-setup.js?v=20261124-gp221';
function proposalSetupWidget(el,ctx){
  const env=environment(ctx),selections=ctx.selections,pane=el.closest('.gxs-step');
  let alive=true,done=false,playing=false,timer=0;
  const hide=hidden=>{if(pane)pane.style.visibility=hidden?'hidden':'';};
  const handle={valid:()=>done,hint:()=>copy('gx_ops_proposal_setup_hint','Set up your proposals first.'),destroy(){alive=false;clearTimeout(timer);}};
  function show(){
    if(!alive)return;hide(false);
    el.innerHTML=`<div class="ops-setup"><p>${esc(done?copy('gx_ops_proposal_setup_done','Your proposals are set up. Every proposal starts from them.'):copy('gx_ops_proposal_setup_lead','Before your first proposal, tell us how you write them: what they include, your prices and your style. Every proposal starts from it.'))}</p><p class="ops-error" role="alert"></p><div class="ops-actions"><button class="ops-btn${done?'':' primary'}" data-proposal-setup>${esc(done?copy('gx_ops_proposal_setup_again','Change how you write proposals'):copy('gx_ops_proposal_setup_start','Set up your proposals'))}</button></div></div>`;
    el.querySelector('[data-proposal-setup]').addEventListener('click',()=>{void play();});
  }
  async function play(){
    if(playing||!alive)return;playing=true;
    try{
      const setup=await import(PROPOSAL_SETUP_MODULE);
      const played=await setup.playProposalSetup(ctx.runGuide);
      if(!alive)return;
      if(played?.status==='completed'){done=true;passedProposalSetup.add(selections);ctx.change({operations_proposal_setup:true});await ctx.advance();return;}
      if(played?.status==='back'){hide(true);ctx.back?.();timer=setTimeout(show,700);return;}
      if(played?.status==='unavailable'){passedProposalSetup.add(selections);await ctx.advance();return;}
      show();
    }catch(error){show();const node=el.querySelector('.ops-error');if(node)node.textContent=error?.message||copy('gx_ops_setup_error','Could not open setup. Please try again.');}
    finally{playing=false;}
  }
  hide(true);
  el.innerHTML=`<div class="ops-loading"><span class="gxs-spin" aria-hidden="true"></span></div>`;
  // Back to here from the proposal: on to the choice before (when there is none, this page shows).
  if(passedProposalSetup.has(selections)){passedProposalSetup.delete(selections);done=true;ctx.back?.();timer=setTimeout(show,700);return handle;}
  const path=ctx.options.path||selections.operation_path||'scope';
  import(PROPOSAL_SETUP_MODULE).then(setup=>path==='proposal'&&setup.proposalSetupNeeded({guides:window.FirstMateGuides,orgId:env.orgId})).then(needed=>{
    if(!alive)return;
    if(needed){void play();return;}
    done=true;passedProposalSetup.add(selections);
    // After the press that brought it here has settled (the player counts a second press within a moment as the same one).
    timer=setTimeout(()=>{if(alive)ctx.advance();},320);
  }).catch(()=>{if(!alive)return;done=true;passedProposalSetup.add(selections);ctx.advance();});
  return handle;
}
const revisionConflict=exception=>Number(exception?.status)===409&&/revision/i.test(String(exception?.data?.code||exception?.data?.error||exception?.message||''));
// The proposal path plays the shared proposal tutorial (the Docs tab plays the same one the first time a proposal opens).
const WORKFLOW_TUTORIALS={proposal:'documents.proposal_tutorial',scope:'operations.workflow_tutorial'};
function documentWidget(el,ctx){
  const env=environment(ctx),path=ctx.options.path||ctx.selections.operation_path||'scope';
  let alive=true,documentRecord=null,handle=null,saving=null,timer=null,changed=0,saved=0,busy=false,stepState={},documentEngine=null,documentEngineHost=null;
  let values={params:{},outputs:{}};
  // Save keys are per mount: a reload starts counting again, and must never replay an earlier mount's receipt.
  const session=crypto.randomUUID().slice(0,8);
  el.innerHTML=`<div class="ops-setup"><div class="ops-workflow"><div class="ops-loading">${esc(copy('gx_operations_loading','Opening Operations…'))}</div></div><p class="ops-error" role="alert"></p><p class="ops-status" role="status"></p></div>`;
  const host=el.querySelector('.ops-workflow'),error=el.querySelector('.ops-error'),status=el.querySelector('.ops-status');
  const fail=exception=>{if(alive){error.textContent=exception?.message||copy('gx_ops_save_error','Could not save. Please try again.');status.textContent='';}};
  async function flush(){
    clearTimeout(timer);if(saving){await saving;if(saved<changed)return flush();return;}
    if(saved>=changed||!documentRecord)return;
    const revision=changed,params=structuredClone(values.params);
    const save=()=>env.invoke('operations.document.save',{document_id:documentRecord.id,expected_revision:documentRecord.revision,params,...stepState},`operations.save:${documentRecord.id}:${documentRecord.revision}:${revision}:${session}`);
    // Something else saved this document since it was read (its own Send or Present editor, the
    // document reopened after a reload, another tab): read the latest revision once and save this
    // workflow's answers over it, instead of failing every later save and preview.
    saving=save().catch(async exception=>{
      if(!revisionConflict(exception))throw exception;
      const latest=await env.invoke('operations.document.prepare',{project_id:env.projectId,path,document_id:documentRecord.id},`operations.resume:${documentRecord.id}:${crypto.randomUUID()}`);
      documentRecord=latest.document;return save();
    }).then(result=>{documentRecord=result.document;saved=revision;}).finally(()=>{saving=null;});
    await saving;if(saved<changed)return flush();
  }
  async function finish(){
    if(busy||!alive)return;busy=true;host.inert=true;error.textContent='';status.textContent=copy('gx_ops_publishing','Saving your scope of work…');
    try{
      await flush();
      // Sending/presenting uses the ordinary document host and can revise this same document.
      if(documentEngine){const latest=await env.invoke('operations.document.prepare',{project_id:env.projectId,path,document_id:documentRecord.id},`operations.resume:${documentRecord.id}:${Date.now()}`);documentRecord=latest.document;}
      const result=await env.invoke('operations.scope.complete',{document_id:documentRecord.id,expected_revision:documentRecord.revision},`operations.publish:${documentRecord.id}:${documentRecord.revision}`);
      if(!alive)return;
      documentRecord=result.document||documentRecord;
      ctx.change({operations_document_id:documentRecord.id,operations_project_id:env.projectId,operations_scope_ready:true,operation_path:path},copy('gx_ops_scope_saved','Scope of work saved'));
      await ctx.advance();
    }catch(exception){fail(exception);}finally{busy=false;if(alive)host.inert=false;}
  }
  async function openProposalAction(action){
    await flush();
    if(!documentEngine){
      documentEngineHost=document.createElement('div');documentEngineHost.hidden=true;el.append(documentEngineHost);
      let service=null;
      documentEngine=await window.FirstMateEmbeddableApps.mount(documentEngineHost,'project.documents',{orgId:env.orgId,projectId:env.projectId,project:{id:env.projectId},surface:'project_modal',active:true,params:{embed:{enabled:true,onReady:api=>{service=api;}}}});
      documentEngine.service=service;
    }
    if(!alive)return;
    const service=documentEngine.service;if(!service)throw Error(copy('gx_ops_proposal_open_error','Could not open the proposal tools. Please try again.'));
    await service.openDocument(documentRecord);
    if(action==='send')service.openSendModal(documentRecord);
    else service.openPresentation();
  }
  async function open(){
    await ensureProject(env);if(!alive)return;
    if(path==='proposal')await activate('project.docs',env.orgId);
    const previous=ctx.selections.operations_project_id===env.projectId?ctx.selections.operations_document_id:undefined;
    const [runtime,initial]=await Promise.all([workflowRuntime(),env.invoke('operations.document.prepare',{project_id:env.projectId,path,...(previous?{document_id:previous}:{})},`operations.prepare:${env.projectId}:${path}:${previous?previous+':'+crypto.randomUUID():'first'}`)]);
    // A retried first create may return its original receipt; resume the same saved instance freshly.
    const prepared=previous?initial:await env.invoke('operations.document.prepare',{project_id:env.projectId,path,document_id:initial.document.id},`operations.resume:${initial.document.id}:${crypto.randomUUID()}`);
    if(!alive)return;
    documentRecord=prepared.document;values={params:structuredClone(object(documentRecord.params)),outputs:structuredClone(object(documentRecord.outputs))};
    ctx.change({operations_document_id:documentRecord.id,operations_project_id:env.projectId,operation_path:path});
    await ctx.checkpoint?.();if(!alive)return;
    // Preparing Operations can offer optional apps. Refresh discovery before the checklist
    // needs those entries; this does not activate them or interrupt the current guide.
    await Promise.all([window.PlatformAPI.capabilities.load(env.orgId,{refresh:true}),window.PlatformAPI.appFlags.load(env.orgId,{refresh:true})]);
    await window.Portal.auth.syncPlatformSession();if(!alive)return;
    if(path==='scope'&&documentRecord.status==='completed'){
      const status=await env.invoke('operations.setup.status',{operations_document_id:documentRecord.id});
      if(status.scope_ready){ctx.change({operations_scope_ready:true});await ctx.advance();return;}
    }
    const definition=prepared.workflow?.definition||prepared.workflow;
    const fields=prepared.measurement_fields_by_piece||{};
    host.innerHTML='';
    // Flows phase 4 ("Host footer"): the workflow's Previous, Next and its deliverables (Send, Present) are the sheet's footer.
    const footer=ctx.footer?.()||null;
    // On a phone the setup's top bar carries the workflow step's title, the step numbers sit at the bottom and the
    // proposal preview stays folded to its bar until the review step (or until the person opens it).
    handle=runtime.mount(host,{workflow:definition,audience:'internal',showWorkflowTitle:false,phoneSteps:'bottom',...(footer?{footer}:{}),onStepTitle:({title})=>{if(alive)ctx.setTitle?.(title);},contract:definition.contract,state:{...values,...object(documentRecord.workflow_state),...object(prepared.workflow?.state)},scope:{project:{id:env.projectId}},labels:{finish:copy('gx_ops_finish_scope','Finish scope of work')},
      onWrite(name,value){setPath(values,name,value);changed++;clearTimeout(timer);timer=setTimeout(()=>flush().catch(fail),500);},
      onStepState(next){stepState={current_step:next.current_step,completed_steps:next.completed_steps};changed++;clearTimeout(timer);timer=setTimeout(()=>flush().catch(fail),500);ctx.syncBack?.();},
      // Previous on the first step goes back to the choice before it (FM-604).
      onBackFromFirst:()=>{if(alive&&!busy)ctx.back?.();},
      onComplete:()=>{void finish();},
      // A failed save is shown in the error line and retried on the next change; the preview still shows the saved document.
      ...(path==='proposal'?{preview:{pinned:true,collapsible:true,resolve:async()=>{await flush().catch(fail);return env.invoke('operations.document.resolve',{document_id:documentRecord.id});}}}:{}),
      services:{
        ...(path==='proposal'?{deliverables:async()=>[
          {id:'send_proposal',label:copy('gx_ops_send_proposal','Send proposal'),icon:'fa-paper-plane',run:()=>openProposalAction('send').catch(fail)},
          {id:'present_proposal',label:copy('gx_ops_present_proposal','Present'),icon:'fa-chalkboard-user',run:()=>openProposalAction('present').catch(fail)}
        ]}:{}),
        pieceCatalog:async()=>prepared.piece_catalog||prepared.pieces||[],
        measurementKeysForSelection:async selection=>[...new Set(array(selection).flatMap(piece=>array(fields[piece.template_id||piece.id]).map(field=>typeof field==='string'?field:field.key||field.id)))],
        projectMeasurements:()=>loadOperationsMeasurements(env),
        generateScopeItems:async(selection,measurements)=>array((await env.invoke('operations.scope.generate',{selection,measurements,document_id:documentRecord.id})).items),
        scopeCandidates:async(templateId,group,measurements)=>{const result=await window.PlatformAPI.publication.invoke(env.orgId,'pricebook.scope.candidates',{scope:'organization',organizationId:env.orgId},{templateId,group,measurements});return array(result.value);}
      }
    });
    ctx.syncBack?.();
    // This is the ordinary tutorial player over the ordinary workflow. It keeps the
    // work cards interactive, and a dismissed/completed walkthrough never auto-replays.
    await ctx.runGuide?.(ctx.options.tutorial||WORKFLOW_TUTORIALS[path]||WORKFLOW_TUTORIALS.scope,{keepVisible:true,replay:false});
  }
  function startupError(exception){
    fail(exception);if(!alive)return;
    host.innerHTML=`<div class="ops-loading"><button class="ops-btn" data-retry>${esc(copy('gx_ops_retry','Try again'))}</button></div>`;
    host.querySelector('[data-retry]').addEventListener('click',()=>{error.textContent='';host.innerHTML=`<div class="ops-loading">${esc(copy('gx_operations_loading','Opening Operations…'))}</div>`;void open().catch(startupError);});
  }
  open().catch(startupError);
  // The phone's back control walks the workflow's steps first, then leaves it for the choice (the sheet's Back).
  const stepsBehind=()=>Math.max(0,Number(handle?.position?.().index)||0);
  return {workflow:()=>handle,valid:()=>ctx.selections.operations_scope_ready===true,backDepth:stepsBehind,back(){if(busy)return true;if(!stepsBehind())return false;handle.back();return true;},destroy(){alive=false;clearTimeout(timer);handle?.destroy?.();documentEngine?.destroy?.();documentEngineHost?.remove();void flush().catch(()=>{});}};
}
function readyWidget(el,ctx){
  const env=environment(ctx);let alive=true,busy=false;
  const workforce=window.PlatformTerminology?.get?.('workforce.resource_group_plural','Workforce')||'Workforce';
  const cards=[{id:'suppliers',label:copy('gx_ops_suppliers','Suppliers'),minutes:5,guide:'operations.suppliers.setup',body:copy('gx_ops_suppliers_body','Choose who supplies your materials and add their costs.')},{id:'equipment',label:copy('gx_ops_equipment','Equipment'),minutes:3,guide:'equipment.setup',appId:'portal.equipment',body:copy('gx_ops_equipment_body','Connect your equipment to the work your projects require.')},{id:'workforce',label:workforce,minutes:5,guide:'operations.workforce.setup',body:copy('gx_ops_workforce_body','Add who does the work and how you pay them.')},{id:'proposals',label:copy('gx_ops_proposals','Proposals'),minutes:10,guide:'operations.proposal.setup',body:copy('gx_ops_proposals_body','Create proposals with payment terms and customer approval.')}];
  for(const card of cards){const config=array(ctx.options.setups).find(item=>item.id===card.id);if(config){card.minutes=config.minutes??card.minutes;card.guide=config.experience||card.guide;card.selections=config.selections;card.start=config.start;card.appId=config.appId||card.appId;}}
  // One card on its own (`options.card`, FM-619: a Setup tag on the Operations tab opens operations.equipment.setup, which
  // plays the equipment setup, GP-15):
  // it opens at once, without the scope check or the other cards, and leaving it finishes the setup.
  const only=cards.some(card=>card.id===ctx.options.card)?ctx.options.card:'';
  const done=()=>only?Promise.resolve(ctx.complete?.()):refresh();
  async function refresh(){
    render(await env.invoke('operations.setup.status',{operations_document_id:ctx.selections.operations_project_id===env.projectId?ctx.selections.operations_document_id:undefined}));
  }
  function render(state){
    if(!alive)return;
    if(!state.scope_ready){
      el.innerHTML=`<div class="ops-setup"><p>${esc(copy('gx_ops_scope_missing','Let’s build the scope of work for this project first. Your other project’s scope stays with that project.'))}</p><button class="ops-btn primary" data-restart>${esc(copy('gx_ops_build_scope','Build this project’s scope'))}</button></div>`;
      liftRow(el.querySelector('[data-restart]'));
      scope().querySelector('[data-restart]').addEventListener('click',()=>{ctx.change({operations_document_id:'',operations_project_id:env.projectId,operations_scope_ready:false});ctx.restart();});return;
    }
    el.innerHTML=`<div class="ops-setup ops-ready"><div class="ops-ready-lead"><strong>${esc(copy('gx_ops_rest_title','Set up the rest of your ops system'))}</strong><p>${esc(copy('gx_ops_rest_body','Each takes a few minutes. You can come back to any of them later.'))}</p></div><div class="ops-cards">${cards.map(card=>{const value=state.setup?.[card.id];const complete=value===true||value?.complete===true||value?.completed===true;return `<button class="ops-card" data-setup="${card.id}"><div class="ops-card-head"><strong>${esc(card.label)}</strong>${complete?'<span class="ops-check" aria-label="'+esc(copy('gx_ops_done','Set up'))+'">✓</span>':'<span class="ops-minutes">'+card.minutes+' '+esc(copy('gx_ops_minutes','min'))+'</span>'}</div><span>${esc(card.body)}</span></button>`;}).join('')}</div><p class="ops-error" role="alert"></p><div class="ops-actions ops-skip"><span>${esc(copy('gx_ops_skip_body','Or skip it and go straight to your materials list.'))}</span><button class="ops-btn primary" data-generate>${esc(copy('gx_ops_skip','Go to my materials list'))}</button></div></div>`;
    liftRow(el.querySelector('.ops-skip'));
    const generate=scope().querySelector('[data-generate]');
    generate.addEventListener('click',async()=>{if(busy)return;busy=true;generate.disabled=true;try{await ctx.complete({generate:true});}catch(error){showError(error);busy=false;if(alive)generate.disabled=false;}});
    el.querySelectorAll('[data-setup]').forEach(button=>button.addEventListener('click',()=>openSetup(button.dataset.setup)));
  }
  // Flows phase 4 ("Host footer"): the page's last row is the sheet's footer (its words beside its button); a page
  // without one leaves the footer empty, so it hides.
  let own=null;
  const scope=()=>own||el;
  function liftRow(node){
    own=ctx.footer?.()||null;
    if(!own)return;
    own.innerHTML='';
    if(!node)return;
    const row=node.matches?.('button')?null:node;
    if(row){[...row.children].forEach(child=>{if(child.tagName==='SPAN')child.classList.add('ops-foot-note');own.appendChild(child);});row.remove();}
    else own.appendChild(node);
  }
  function showError(error){if(alive){const node=el.querySelector('.ops-error');if(node)node.textContent=error?.message||copy('gx_ops_setup_error','Could not open setup. Please try again.');}}
  async function openSetup(id){
    if(busy)return;busy=true;
    try{
      const card=cards.find(item=>item.id===id);
      if(id==='workforce'){
        // A key of its own each time: a receipt holds the backend release and the person, so one key per organization
        // is refused after the next release or for anyone else (FM-619). Turning the apps on again changes nothing.
        await env.invoke('operations.workforce.setup.start',{},`operations.workforce.start:${env.orgId}:${crypto.randomUUID()}`);
        await Promise.all([window.PlatformAPI.capabilities.load(env.orgId,{refresh:true}),window.PlatformAPI.appFlags.load(env.orgId,{refresh:true})]);
        await window.Portal.auth.syncPlatformSession();await window.FirstMateGuides?.refresh?.();
      }
      // A setup that belongs to an app the organization was only offered (the document setup: Docs; Equipment) starts the app first.
      if(card.appId)await activate(card.appId,env.orgId);
      // The proposal setup is the one flow the Docs tab plays before a first proposal (proposal-setup.js, GP-221).
      const setup=await import(PROPOSAL_SETUP_MODULE);
      const result=card.guide===setup.PROPOSAL_SETUP?await setup.playProposalSetup(ctx.runGuide):await ctx.runGuide?.(card.guide,{...(card.selections?{selections:card.selections}:{}),...(card.start?{start:card.start}:{})});
      if(result?.status==='unavailable')throw Error(copy('gx_ops_setup_unavailable','This setup is not available for your account.'));
      await done();
    }catch(error){showError(error);}finally{busy=false;}
  }
  el.innerHTML=`<div class="ops-loading">${esc(copy('gx_ops_checking','Checking your setup…'))}</div>`;Promise.resolve(ctx.checkpoint?.()).then(syncSessions).catch(()=>null);
  if(only){el.insertAdjacentHTML('beforeend','<p class="ops-error" role="alert"></p>');void openSetup(only);}
  else refresh().catch(error=>{el.innerHTML='<p class="ops-error" role="alert"></p>';showError(error);});
  return {backDepth:()=>0,back:()=>false,destroy(){alive=false;}};
}
// Where the setup is, for a live redraw and for an issue filed from it (guided-setup.js ctx.place). The workflow keeps
// its own step on the server (onStepState), so a redraw opens on it again; the place only names it.
// GP-446: the step's pane says what this module shows, for the sheet's rules (.ops-setup-step while a page of it is on
// screen, .ops-workflow-step while the workflow is): every page here is drawn by replacing el's children.
function markStep(el){
  const pane=el.closest('.gxs-step');if(!pane)return;
  const sync=()=>{pane.classList.toggle('ops-setup-step',!!el.querySelector('.ops-setup'));pane.classList.toggle('ops-workflow-step',!!el.querySelector('.ops-workflow'));};
  new MutationObserver(sync).observe(el,{childList:true});sync();
}
export function mountWidget(id,el,ctx){installStyle();markStep(el);let handleOf=()=>null;ctx.place?.keep?.(()=>({page:id==='operations-document'?`workflow:${Number(handleOf()?.position?.().index)||0}`:id.replace('operations-','')}));if(id==='operations-document'){const widget=documentWidget(el,ctx);handleOf=()=>widget.workflow?.();return widget;}if(id==='operations-path')return pathWidget(el,ctx);if(id==='operations-proposal-setup')return proposalSetupWidget(el,ctx);if(id==='operations-document')return documentWidget(el,ctx);return readyWidget(el,ctx);}
