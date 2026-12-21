(function(){
  'use strict';
  const Portal=window.Portal=window.Portal||{};
  if(Portal.CommunicationsWorkspace)return;
  const ui=Portal.CommunicationsUI,phone=Portal.CustomerPhone;
  const {esc,request,uid,icon,label,date,field,area,select,dialog,empty}=ui;
  const views=[['inbox','Inbox','inbox'],['lists','Call lists','list-check'],['followups','Follow-ups','calendar-check'],['history','History','clock-rotate-left'],['center','Call center','headset']];
  const instances=new Set();
  // GP-623: the Communications settings window's tabs (the group's settings in chat/app.js); a route naming one opens it.
  const SETTINGS_TABS=[{id:'setup',title:'Phone setup',icon:'fa-phone'},{id:'layout',title:'App layout',icon:'fa-table-columns'}];
  // GP-81: what each Call Center mode showed last, for this page, per person, department and filters. A mode opens from
  // it at once and refreshes behind it; only a mode never shown before draws its layout with placeholders.
  const centerCache=new Map(),centerFields={personal:['personalCalls','centerNextCursor','centerTotal'],manager:['calls','agents','columns','centerToday'],call:['columns','scripts']};
  const canManage=status=>['manage','monitor','whisper','barge','takeover'].some(key=>status?.permissions?.[key]);
  const route=()=>Portal.navigation?.read?.()||{};
  Portal.navigation?.registerSchema?.('communicationsView',{history:'push',values:[...views.map(v=>v[0]),'setup','layout','scripts'],scopes:[{tab:'chat'}]});
  Portal.navigation?.registerSchema?.('communicationsFilter',{history:'replace',scopes:[{tab:'chat'}]});
  Portal.navigation?.registerSchema?.('communicationsEntry',{history:'push',scopes:[{tab:'chat'}]});
  // GP-113: the Call Center's views are its sub-tabs: the route's centerMode opens one, and the Apps menu lists them
  // under the Call Center to open or pin (AppChrome.registerSubtabs). Manager view is listed once this person is known
  // to have it (their phone status says so, remembered for the session).
  const CENTER_MODES=['personal','call','manager'];
  Portal.navigation?.registerSchema?.('centerMode',{history:'push',values:CENTER_MODES,scopes:[{tab:'chat.center'}]});
  const managerKey=()=>`firstmate:call-center-manager:${ui.org()}:${ui.user()}`;
  function rememberManager(status){if(!status?.permissions)return;try{sessionStorage.setItem(managerKey(),canManage(status)?'1':'0');}catch{}}
  function knownManager(){if(phone?.status?.permissions)return canManage(phone.status);try{return sessionStorage.getItem(managerKey())==='1';}catch{return false;}}
  window.AppChrome?.registerSubtabs?.('portal.chat.center',{param:'centerMode',icon:'fa-headset',items:()=>[
    {id:'personal',title:'Personal',icon:'fa-user'},{id:'call',title:'Call center',icon:'fa-headset'},
    ...(knownManager()?[{id:'manager',title:'Manager view',icon:'fa-user-tie'}]:[])]});
  // GP-474: a mode pinned to the left column on its own is its own app: opened from its pin the Call Center shows it
  // alone (no strip); otherwise the Call Center never opens on it, until it is unpinned (left-column-pins.js).
  const CENTER_APP='portal.chat.center';
  function pinnedCenterMode(state){
    const pins=window.FirstMateLeftColumnPins,lone=pins?.standalone?.(CENTER_APP);
    if(CENTER_MODES.includes(lone)){state.centerMode=lone;return;}
    const out=pins?.pinnedOut?.(CENTER_APP)||new Set();
    if(out.has(state.centerMode))state.centerMode=CENTER_MODES.find(mode=>!out.has(mode)&&(mode!=='manager'||knownManager()))||state.centerMode;
  }
  // GP-687: on a phone Communications has no header search (its own search is above the inbox list, and History and
  // Call lists have theirs): the views' tabs sit right under the title bar. Held for the tab, so it applies only while
  // that tab is the open one (Portal.topbar.hidePhoneSearch), and taken once per tab for the page.
  const searchHidden=new Set();
  function hideHeaderSearch(tab){if(!tab||searchHidden.has(tab))return;if(Portal.topbar?.hidePhoneSearch?.(tab))searchHidden.add(tab);}
  function mount(root,options={}){
    if(!options.projectId)hideHeaderSearch(options.standalone?`chat.${options.standalone}`:'chat');
    const state={root,options,view:options.projectId?'history':options.standalone || window.AppChrome.resolve('communications',route().communicationsView),columns:[],calls:[],personalCalls:[],tasks:[],agents:[],scripts:[],status:null,query:'',filter:route().communicationsFilter||'all',error:'',sequence:0,disposed:false,skipped:new Set(),cursor:'',nextCursor:'',lastEntry:'',inboxHandle:null,callId:'',callView:null,callTicket:0,callViews:0,
      centerMode:'call',centerQuery:'',centerDirection:'all',centerPeriod:'30',centerWrap:'all',centerList:'all',centerDialMode:'manual',centerSeen:new Set(),centerExpandedList:'',centerCursor:'',centerNextCursor:'',centerTotal:0,centerToday:0};
    try{state.centerMode=sessionStorage.getItem(`firstmate:call-center-mode:${ui.org()}:${ui.user()}`)||'call';}catch{}
    if(options.standalone==='center'&&!options.projectId&&CENTER_MODES.includes(route().centerMode))state.centerMode=route().centerMode;
    if(options.standalone==='center'&&!options.projectId)pinnedCenterMode(state);
    const listScroll=new Map();
    function rememberListScroll(){root.querySelectorAll('[data-list-scroll]').forEach(el=>listScroll.set(el.dataset.listScroll,el.scrollTop));}
    instances.add(state);
    const chrome=window.AppChrome;
    // FM-550: the shared tab strip carries the views. GP-63: the strip is in the header (beside the title on a desktop),
    // the standalone Call Center's too; inside Communications its views get their own row. GP-623: Settings is not a
    // view: a gear at the right end of the header opens it in the shared settings window (openSettings below).
    const settingsLabel='Communications settings';
    const subtabs='<div class="fmcm-subtabs" data-subtabs hidden></div>',centerAlone=options.standalone==='center'&&!options.projectId;
    function header(){
      const member=views.find(v=>v[0]===options.standalone);
      return chrome.header({title:options.standalone?(member?.[1] || 'Call scripts'):'Communications',icon:options.standalone?'fa-'+(member?.[2] || 'file-lines'):'fa-comments',
        strip:centerAlone?subtabs:options.standalone?'':chrome.tabs('communications',state.view,'data-view',{},{strip:true}),
        actions:`<button type="button" class="fmcm-settings-btn" data-comms-settings aria-label="${esc(settingsLabel)}" title="${esc(settingsLabel)}">${icon('gear')}</button>`});
    }
    root.innerHTML=`<div class="fmcm">${options.projectId?'':header()}${centerAlone?'':subtabs}<div class="fmcm-inbox" data-inbox hidden></div><div class="fmcm-scripts" data-scripts hidden></div><main class="fmcm-view" data-content></main></div>`;
    ui.whenStyled?.(root.firstElementChild);// GP-8: a styled "Loading…" until communications.css has loaded

    state.host=root.querySelector('[data-content]');
    root.addEventListener('click',onClick);root.addEventListener('input',onInput);root.addEventListener('change',onChange);root.addEventListener('scroll',onListBoardScroll,{capture:true,passive:true});
    function nav(view,fromRoute=false){
      // An older link to a Settings view (communicationsView 'setup' or 'layout') opens the window over the view shown,
      // and the route names that view again, so Back and a reload do not open it a second time.
      if(!options.projectId && SETTINGS_TABS.some(tab=>tab.id===view)){
        openSettings(view);
        if(state.view&&!options.standalone)setTimeout(()=>{if(!state.disposed)Portal.navigation?.replace?.({tab:'chat',communicationsView:state.view},{source:'communications-settings',ownedKeys:['communicationsView']});},0);
        if(state.view)return;
        view='';
      }
      rememberListScroll();
      if(!options.projectId)view=options.standalone || chrome.resolve('communications',view);
      state.view=view;state.cursor='';state.nextCursor='';
      root.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-current',b.dataset.view===view?'page':'false'));
      root.querySelector('[data-view][aria-current="page"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
      state.host.classList.toggle('fmcm-lists-view',view==='lists');
      root.querySelector('[data-subtabs]').hidden=view!=='center';
      const inbox=root.querySelector('[data-inbox]');inbox.hidden=view!=='inbox';state.host.hidden=view==='inbox'||view==='scripts';
      const scriptsHost=root.querySelector('[data-scripts]');scriptsHost.hidden=view!=='scripts';root.firstElementChild.classList.toggle('is-script-open',view==='scripts'&&!!state.scriptOpen);
      if(view==='scripts'&&!state.scriptsHandle)mountScripts(scriptsHost);
      state.scriptsHandle?.setActive?.(view==='scripts');
      if(view==='inbox'&&!state.inboxHandle&&options.mountInbox)state.inboxHandle=options.mountInbox(inbox,{tab:options.standalone?'chat.inbox':'chat'})||{};
      if(!fromRoute&&!options.projectId&&!options.standalone&&!Portal.navigation?.applying)Portal.navigation?.push?.({tab:'chat',communicationsView:view});
      if(view==='inbox')state.inboxHandle?.activate?.();
      void load();
    }
    state.nav=nav;
    function onInput(event){if(event.target.dataset.centerSearch!==undefined){state.centerQuery=event.target.value;clearTimeout(state.searchTimer);state.searchTimer=setTimeout(()=>{state.centerCursor='';void load();},260);return;}if(event.target.dataset.search!==undefined){state.query=event.target.value;clearTimeout(state.searchTimer);state.searchTimer=setTimeout(()=>{if(state.view==='history')void load();else render();},240);}}
    function onChange(event){if(event.target.dataset.centerDirection!==undefined){state.centerDirection=event.target.value;state.centerCursor='';void load();return;}if(event.target.dataset.centerPeriod!==undefined){state.centerPeriod=event.target.value;state.centerCursor='';void load();return;}if(event.target.dataset.centerWrap!==undefined){state.centerWrap=event.target.value;state.centerCursor='';void load();return;}if(event.target.dataset.centerList!==undefined){state.centerList=event.target.value;render();return;}if(event.target.dataset.centerDialMode!==undefined){state.centerDialMode=event.target.value;render();return;}if(event.target.dataset.department!==undefined){state.departmentId=event.target.value;state.cursor='';state.centerCursor='';void load();return;}if(event.target.dataset.filter!==undefined){state.filter=event.target.value;if(!options.projectId&&!Portal.navigation?.applying)Portal.navigation?.replace?.({communicationsFilter:state.filter});void load();}}
    async function onClick(event){
      const target=event.target.closest('button');if(!target||!root.contains(target))return;
      if(target.dataset.centerMode){state.centerMode=target.dataset.centerMode;state.centerCursor='';try{sessionStorage.setItem(`firstmate:call-center-mode:${ui.org()}:${ui.user()}`,state.centerMode);}catch{}if(centerAlone&&!Portal.navigation?.applying)Portal.navigation?.push?.({centerMode:state.centerMode},{source:'call-center-mode',ownedKeys:['centerMode']});void load();return;}
      if(target.dataset.commsSettings!==undefined){openSettings();return;}
      if(target.dataset.view){nav(target.dataset.view);return;}
      // GP-693: a pill under the phone's call lists turns the board to its list.
      if(target.dataset.listPill!==undefined){showList(target.dataset.listPill,true);return;}
      // GP-693: the call lists' Show menu (department, whose lists); it stays open while the view redraws.
      if(target.dataset.shownDepartment!==undefined){if(state.departmentId!==target.dataset.shownDepartment){state.departmentId=target.dataset.shownDepartment;state.cursor='';state.centerCursor='';void load();}return;}
      if(target.dataset.shownFilter!==undefined){const value=target.dataset.shownFilter||'all';if(value!==state.filter){state.filter=value;state.cursor='';if(!options.projectId&&!Portal.navigation?.applying)Portal.navigation?.replace?.({communicationsFilter:state.filter});void load();}return;}
      if(target.dataset.shownLists!==undefined){state.listShown=target.dataset.shownLists==='mine'?'mine':'all';render();return;}
      if(target.dataset.contactTypeFilter!==undefined&&options.contactTypes){options.contactTypes.open(target,()=>state.calls,()=>{if(!state.disposed)render();});return;}
      const action=target.dataset.action;if(!action)return;
      // GP-12: the button gives at once, and shows a spinner if what it starts takes more than a moment.
      target.disabled=true;const slow=setTimeout(()=>target.setAttribute('aria-busy','true'),120);
      // GP-155: in a project window a call opens in that window's Call tray (comms/project-call-tray.js).
      const dial=input=>options.projectId&&Portal.ProjectCallTray?Portal.ProjectCallTray.open(input):phone.open(input);
      // GP-694: a call with one known person (a follow-up, a call back, a call from the history) opens in the call tray.
      const callOne=async input=>{if(options.projectId&&Portal.ProjectCallTray)return Portal.ProjectCallTray.open(input);const tray=Portal.CallTray||await Portal.PhoneTray?.ensureCallTray?.();return tray?tray.open(input):phone.open(input);};
      try{
        if(action==='new-call')await dial({project_id:options.projectId||''});
        else if(action==='center-record')await phone.open({call_id:target.dataset.id},{artifacts:true});
        else if(action==='center-more'){state.centerCursor=state.centerNextCursor;await load(true);}
        else if(action==='center-next')await callCenterNext();
        else if(action==='center-power')await phone.startDialer({id:state.centerList,title:state.centerList==='all'?'All selected call lists':state.columns.find(c=>c.id===state.centerList)?.title||'Call list',listIds:state.centerList==='all'?state.columns.map(c=>c.id):[state.centerList],departmentId:state.departmentId||'',power:true});
        else if(action==='center-pause'){phone.pauseDialer('Power dialing paused.');render();}
        else if(action==='center-script')openScript(target.dataset.id);
        else if(action==='center-supervise')await managerSupervise(target.dataset.id,target.dataset.mode);
        else if(action==='center-list-toggle'){state.centerExpandedList=state.centerExpandedList===target.dataset.id?'':target.dataset.id;render();}
        else if(action==='center-remove-lead')dialog('Remove lead',`<p>Remove ${esc(target.dataset.name||'this lead')} from this call list?</p>`,async()=>{await request(`call-list-entries/${encodeURIComponent(target.dataset.id)}`,undefined,'DELETE');await load();},{submit:'Remove lead'});
        else if(action==='phone-menu')phoneMenu();
        else if(action==='comms-setup'){
          const windows=[window];try{if(window.top!==window&&window.top.location.origin===window.location.origin)windows.push(window.top);}catch{}
          windows.forEach(win=>{win.__fmCommsSetupStart='phone';});target.disabled=true;
          // GP-147: the Call center has its own setup (texts and calls, no email); Communications' views play comms.setup.
          const setupId=options.standalone==='center'||state.view==='center'?'comms.call_center_setup':'comms.setup';
          try{const outcome=await window.FirstMateGuides?.play?.(setupId,{replay:true,launch:true});const note=target.parentElement?.querySelector('[data-setup-note]');if(outcome?.status==='unavailable'&&note)note.textContent=(globalThis.PlatformLanguage?.text("comms","m_4ead439d2495be","Ask someone who manages company settings to set this up.") ?? "Ask someone who manages company settings to set this up.");}
          catch{/* the setup reports its own errors */}
          finally{windows.forEach(win=>{win.__fmCommsSetupStart='';});if(target.isConnected)target.disabled=false;}
          void load();}
        else if(action==='open-call')await callOne({call_id:target.dataset.id});
        else if(action==='select-call'){state.callId=target.dataset.id;render();await openCall(state.callId);}
        else if(action==='close-call'){state.callId='';state.callView=null;state.callTicket++;render();}
        else if(action==='call-back'){const call=state.callView?.detail?.call||state.calls.find(c=>c.id===state.callId);if(call)await callOne({project_id:options.projectId||call.project_id||'',customer_name:call.customer_name||'',customer_number:call.customer_number||'',contact_id:call.contact_id||''});}
        else if(action==='auto-list'){const column=state.columns.find(c=>c.id===target.dataset.id);if(column)await phone.startDialer({...column,departmentId:state.departmentId});}
        else if(action==='start-list'){const column=state.columns.find(c=>c.id===target.dataset.id);const entry=column?.tasks.find(t=>t.ready&&!state.skipped.has(t.id));if(entry)await openEntry(entry);}
        else if(action==='open-entry'){const entry=state.columns.flatMap(c=>c.tasks).find(t=>t.id===target.dataset.id);if(entry)await openEntry(entry);}
        else if(action==='project')ui.project(target.dataset.id);
        else if(action==='new-list')newList();
        else if(action==='list-settings')await editList(state.columns.find(c=>c.id===target.dataset.id));
        else if(action==='workflow-settings')ui.navigate({tab:'company_settings',sub:'calls',settingsEntity:target.dataset.id?`call-list:${target.dataset.id}`:null});
        else if(action==='add-entry')addEntry(target.dataset.id);
        else if(action==='new-followup')newFollowUp();
        else if(action==='task-call'){const task=state.tasks.find(t=>t.id===target.dataset.id);const followup=task?.metadata?.follow_up||{};await callOne({project_id:task.project_id||'',customer_number:followup.phone||'',contact_id:followup.contact_id||'',purpose:task.title,source_node_ids:[task.id]});}
        else if(action==='task-complete'){await request(`follow-ups/${encodeURIComponent(target.dataset.id)}/actions`,{action:'complete'});await load();}
        else if(action==='task-snooze')snooze(target.dataset.id);
        else if(action==='reload')await load();
        else if(action==='more'){state.cursor=state.nextCursor;await load(true);}
        else if(action==='edit-script')openScript(target.dataset.id);
        else if(action==='development-onboard'){await request('voice/development/onboard',{});await window.AppChrome?.load?.();await load();}
        else if(action==='provision'){await request('voice/provision',{});await load();}
        else if(action==='bind-number')bindNumber();
        else if(action==='assign-number')assignNumber(target.dataset.id);
        else if(action==='disconnect-number')disconnectNumber(target.dataset.id);
        else if(action==='save-settings')await saveSettings();
        else if(action==='diagnose'){target.textContent=(globalThis.PlatformLanguage?.text("comms","m_13c6fe332383ab","Checking microphone and network…") ?? "Checking microphone and network…");const result=await phone.diagnose();state.diagnostic=result.result;render();}
        else if(action==='connect'){await phone.connect();await load();}
        else if(action==='disconnect'){await phone.disconnect();await load();}
        else if(action==='devices')await phone.devices();
        else if(action==='available'){await phone.availability(!phone.takingCalls);await load();}
        else if(action==='agent-up'||action==='agent-down'){const row=target.closest('[data-agent-row]'),sibling=action==='agent-up'?row.previousElementSibling:row.nextElementSibling;if(sibling){if(action==='agent-up')sibling.before(row);else sibling.after(row);}}
      }catch(error){state.error=error.message;showError();}
      finally{clearTimeout(slow);target.removeAttribute('aria-busy');if(target.isConnected)target.disabled=false;}
    }
    // GP-694: a call-list entry opens in the call tray (comms/call-tray.js): this person, this call, no dialer.
    const openOne=async(input,openOptions)=>{const tray=Portal.CallTray||await Portal.PhoneTray?.ensureCallTray?.();return tray?tray.open(input,openOptions):phone.open(input,openOptions);};
    if(!options.projectId)void Portal.PhoneTray?.ensureCallTray?.();
    async function openEntry(entry,fromRoute=false){
      const column=state.columns.find(c=>c.tasks.some(t=>t.id===entry.id));
      if(await openOne({entry,project_id:entry.project_id,entry_id:entry.id},{fromRoute,list:column?.title||''})===false)return;
      state.lastEntry=entry.id;state.listId=column?.id;
      if(!fromRoute&&!Portal.navigation?.applying)Portal.navigation?.push?.({communicationsEntry:entry.id,customerCall:null});}
    async function callCenterNext(){
      const lists=state.centerList==='all'?state.columns:state.columns.filter(c=>c.id===state.centerList);
      const entry=lists.flatMap(c=>c.tasks||[]).find(e=>e.ready&&!state.centerSeen.has(e.id));
      if(!entry){state.error='No ready leads in the selected lists. New leads will appear here automatically.';showError();return;}
      const column=lists.find(c=>(c.tasks||[]).some(t=>t.id===entry.id));
      if(await openOne({entry,entry_id:entry.id,project_id:entry.project_id},{list:column?.title||''})!==false){state.centerSeen.add(entry.id);render();}
    }
    async function managerSupervise(callId,mode){
      const call=state.calls.find(c=>c.id===callId),allowed=call?.supervision?.permissions||{};
      if(!allowed[mode])throw new Error('You do not have permission to use this control on this call.');
      const run=async()=>{if(await phone.open({call_id:callId})===false)return;await phone.supervise(mode);await load(false,true);};
      if(mode==='takeover')dialog('Take over this call','<p>You will become the caller. Your teammate will leave the call after your connection is confirmed.</p>',run,{submit:'Take over'});
      else await run();
    }
    async function load(append=false,silent=false){
      const sequence=++state.sequence;state.error='';state.loading=false;
      state.sessionScope=`${ui.org()}:${ui.user()}`;
      if(!state.view){state.host.innerHTML=empty('No grouped apps','Use Communications settings to choose tabs.');return;}
      if(state.view==='inbox'){void phone.refreshStatus().then(updatePhone).catch(()=>{});return;}
      if(state.view==='scripts')return;
      const reuseLists=state.view==='lists'&&state.listScope===state.sessionScope,center=state.view==='center';
      if(reuseLists)render();
      if(center&&!append&&!silent){
        state.status=state.status||phone.status||null;
        rememberManager(state.status);
        if(state.centerMode==='manager'&&state.status?.permissions&&!canManage(state.status))state.centerMode='call';
        const cached=!state.centerCursor&&centerCache.get(centerKey());
        if(cached)Object.assign(state,cached);state.centerPending=!cached;render();
      }
      if(!silent)state.host.setAttribute('aria-busy','true');state.loading=true;
      if(!append&&!silent&&!reuseLists&&!center){state.arrive=true;state.host.innerHTML=`<div class="fmcm-empty" role="status">${(globalThis.PlatformLanguage?.htmlText("comms","m_55449dc99935d5","Loading communications…") ?? "Loading communications…")}</div>`;}
      try{
        const view=state.view;let result;
        if(view==='lists'){result=await request('call-lists/queue'+(state.departmentId?'?department_id='+encodeURIComponent(state.departmentId):''));}
        else if(view==='followups'){result=await request(`follow-ups?department_id=${encodeURIComponent(state.departmentId||'')}&owner=${state.filter==='mine'?'mine':''}${options.projectId?`&project_id=${encodeURIComponent(options.projectId)}`:''}`);}
        else if(view==='history'){
          const params={department_id:state.departmentId||'',limit:'50',query:state.query,project_id:options.projectId||'',...(state.filter==='wrap_up'?{wrap_up_state:'needs_wrap_up'}:{}),...(state.filter==='mine'?{owner_user_id:ui.user()}:{}),cursor:state.cursor};
          result=await request(`calls?${Object.entries(params).filter(([,v])=>v).map(([k,v])=>`${k}=${encodeURIComponent(v)}`).join('&')}`);
        }else if(view==='center'){
          // GP-81: the phone status is fetched beside the mode's data, not before it. Only Manager view waits for one (it
          // says whether the person may see it) when none is known yet.
          const statusRun=phone.refreshStatus();statusRun.catch(()=>{});
          if(state.centerMode==='manager'){
            const known=phone.status?.permissions?phone.status:await statusRun;
            if(sequence!==state.sequence||state.disposed)return;
            if(!canManage(known))state.centerMode='call';
          }
          const department=state.departmentId?`department_id=${encodeURIComponent(state.departmentId)}`:'';
          if(state.centerMode==='personal'){
            const since=state.centerPeriod==='all'?'':new Date(Date.now()-Number(state.centerPeriod)*86400000).toISOString();
            const params={owner_user_id:ui.user(),limit:'50',query:state.centerQuery,department_id:state.departmentId||'',direction:state.centerDirection==='all'?'':state.centerDirection,created_after:since,wrap_up_state:state.centerWrap==='needs_wrap_up'?'needs_wrap_up':'',cursor:state.centerCursor};
            result=await request(`calls?${Object.entries(params).filter(([,value])=>value).map(([key,value])=>`${key}=${encodeURIComponent(value)}`).join('&')}`);
          }else if(state.centerMode==='manager'){
            const [live,lists,today]=await Promise.all([request(`voice/center${department?'?'+department:''}`),request(`call-lists/queue${department?'?'+department:''}`),request(`calls?created_after=${encodeURIComponent(new Date(Date.now()-86400000).toISOString())}&limit=1${department?'&'+department:''}`)]);
            result={...live,columns:lists.columns||[],can_manage_departments:lists.can_manage_departments,center_today:today.total||0};
          }else{
            const [lists,scripts]=await Promise.all([request(`call-lists/queue${department?'?'+department:''}`),callScripts()]);
            result={...lists,scripts:scripts.scripts.filter(s=>s.published_version>0)};state.canEditScripts=scripts.can_edit;
          }
          const status=await statusRun;
          if(sequence!==state.sequence||state.disposed)return;
          state.status=status;
          if(state.centerMode==='manager'&&!canManage(status)){state.centerMode='call';return load(false,silent);}
        }
        if(sequence!==state.sequence||state.disposed)return;
        if(result.department_context)state.departmentContext=result.department_context;
        state.canManageDepartments=!!result.can_manage_departments;
        if(view==='lists'){state.columns=result.columns||[];state.listScope=state.sessionScope;}
        else if(view==='followups')state.tasks=result.tasks||[];
        else if(view==='history'){state.calls=append?[...state.calls,...result.calls]:result.calls||[];state.nextCursor=result.next_cursor||'';}
        else if(view==='center'){
          if(state.centerMode==='personal'){state.personalCalls=append?[...state.personalCalls,...(result.calls||[])]:result.calls||[];state.centerNextCursor=result.next_cursor||'';state.centerTotal=result.total||0;}
          else if(state.centerMode==='manager'){state.calls=result.calls||[];state.agents=result.agents||[];state.columns=result.columns||[];state.centerToday=result.center_today||0;}
          else{state.columns=result.columns||[];state.scripts=result.scripts||[];}
          if(!append&&!state.centerCursor)rememberCenter();
          state.centerPending=false;
        }
        if(!silent)state.host.setAttribute('aria-busy','false');render();
        if(state.arrive){state.arrive=false;const host=state.host;host.classList.remove('fmcm-arrive');void host.offsetWidth;host.classList.add('fmcm-arrive');setTimeout(()=>host.classList.remove('fmcm-arrive'),500);}// GP-12: rows move in over "Loading…"
        if(view==='center')updatePhone();else void phone.refreshStatus().then(updatePhone).catch(()=>{});
        if(view==='lists'&&!route().customerCall){const current=route();let entry=state.columns.flatMap(c=>c.tasks).find(t=>t.id===current.communicationsEntry);
          if(!entry&&current.callQueue){const column=state.columns.find(c=>c.id===current.callQueue||c.key===current.callQueue);entry=column?.tasks[Math.max(0,Math.min(Number(current.callIndex)||0,(column?.tasks.length||1)-1))];
            if(entry&&!Portal.navigation?.applying)Portal.navigation?.replace?.({communicationsEntry:entry.id,callQueue:null,callIndex:null,callStep:null});}
          if(entry&&phone.currentEntry!==entry.id)await openEntry(entry,true);
        }
      }catch(error){if(sequence!==state.sequence)return;state.centerPending=false;
        // A background refresh that fails keeps what is shown; the next tick tries again.
        if(silent&&!state.host.querySelector(':scope>.fmcm-empty'))return;
        state.host.setAttribute('aria-busy','false');state.error=error.message;state.host.innerHTML=empty('Could not load this view',error.message,`<button data-action="reload">${(globalThis.PlatformLanguage?.htmlText("comms","m_ef39ad5e614a24","Try again") ?? "Try again")}</button>`);}
      finally{if(sequence===state.sequence)state.loading=false;}
    }
    state.load=load;
    function centerKey(){return [ui.org(),ui.user(),state.centerMode,state.departmentId||'',...(state.centerMode==='personal'?[state.centerQuery,state.centerPeriod,state.centerDirection,state.centerWrap]:[])].join('\u0001');}
    function rememberCenter(){
      const key=centerKey(),fields=centerFields[state.centerMode]||centerFields.call;
      centerCache.delete(key);centerCache.set(key,Object.fromEntries([...fields,'departmentContext','canManageDepartments'].map(name=>[name,state[name]])));
      while(centerCache.size>24)centerCache.delete(centerCache.keys().next().value);
    }
    // GP-81: the shape of a list whose rows have not arrived yet (a mode's first visit on this page).
    function placeholder(text){return `<div class="fmcc-skeleton"${text?` role="status" aria-label="${esc(text)}"`:' aria-hidden="true"'}><i></i><i></i><i></i></div>`;}
    // GP-401: a view is drawn by patching it (PlatformUI.patchChildren, docs/architecture/incremental-refresh.md), so the
    // 5-second refresh changes only the rows that changed (matched by data-row) and an open select, scroll or the focused
    // search survive it. Clicks are delegated from root, so nothing needs binding. Without the helper it is replaced.
    function paint(host,html){const patch=window.PlatformUI?.patchChildren;if(!patch){host.innerHTML=html;return;}patch(host,html,{key:node=>node.dataset?.row||null});}
    function updatePhone(){if(phone.diagnostic&&state.diagnostic!==phone.diagnostic){state.diagnostic=phone.diagnostic;render();}
      // The phone button changes only when taking calls does (GP-401: not redrawn on every refresh).
      if(options.projectId&&state.view==='history'&&state.callsSetup!==undefined&&state.callsSetup!==callsState())render();const button=root.querySelector('[data-phone-status]');if(button&&button.dataset.phoneStatus!==(phone.takingCalls?'available':'off'))button.outerHTML=phoneButton();

      if(phone.status?.permissions){const hide=!(phone.status.permissions.manage||state.canManageDepartments);root.querySelectorAll('[data-action="new-list"],[data-action="list-settings"]').forEach(b=>{if(b.hidden!==hide)b.hidden=hide;});}
      const call=phone.currentCall,signature=call?`${call.id}:${call.revision}`:'';
      if(signature&&state.lastCallChange!==signature){state.lastCallChange=signature;if(['history','followups','lists','center'].includes(state.view)&&(!options.projectId||call.project_id===options.projectId)){clearTimeout(state.changeTimer);state.changeTimer=setTimeout(()=>{if(state.disposed)return;void load(false,true);if(options.projectId&&state.callId===call.id)void openCall(call.id,true);},250);}}
    }
    function showError(){let host=root.querySelector('[data-workspace-error]');if(!host){host=document.createElement('p');host.className='fmcm-error';host.dataset.workspaceError='';host.setAttribute('role','alert');state.host.prepend(host);}host.textContent=state.error;}
    // GP-623: Communications settings open in the shared settings window over the app (AppChrome.settingsModal), as
    // every app's gear does; closing it leaves the view as it was. Phone setup is Phone Settings, the same page as
    // Settings › Phone Settings (GP-79), taken down when the window closes or switches tab; App layout is the group's form.
    function openSettings(tab){
      if(state.disposed)return;
      if(state.settingsWindow){if(tab)state.settingsWindow.select(tab);return;}
      const modal=chrome.settingsModal({id:'communications-settings',title:settingsLabel,selected:tab||'setup',tabs:SETTINGS_TABS,
        render:(body,id)=>{
          if(id==='layout'){body.innerHTML=`<div class="fmcm-layout-settings">${chrome.settings('communications')}</div>`;return null;}
          const pane=document.createElement('div');pane.className='fmcm-phone-settings';pane.dataset.phoneSettings='';body.append(pane);
          const kit=window.FirstMateSmsRegistration;
          if(!kit?.mountPhoneSettings){pane.innerHTML=empty('Phone Settings could not load','Refresh the page and try again.');return null;}
          return kit.mountPhoneSettings(pane,{orgId:ui.org()});
        },
        onClose:()=>{if(state.settingsWindow===modal)state.settingsWindow=null;}});
      state.settingsWindow=modal;
    }
    function toolbar(title,action='',filters=false){return `<div class="fmcm-toolbar${title?'':' fmcm-toolbar-bare'}">${title?`<h3>${String(title)}</h3>`:''}${state.departmentContext?.show_selector?`<select data-department aria-label="${esc(state.departmentContext.department_label||'Department')}"><option value="">All available ${esc((state.departmentContext.departments_label||'Departments').toLowerCase())}</option>${state.departmentContext.departments.map(d=>`<option value="${esc(d.id)}" ${state.departmentId===d.id?"selected":""}>${esc(d.label)}</option>`).join("")}</select>`:""}${String(['lists','followups','history'].includes(state.view)&&!options.projectId?`<input class="fmcm-search" type="search" data-search placeholder="${((v0) => globalThis.PlatformLanguage?.htmlText("comms","m_eb57b9fe518a5c",`Search ${v0}…`,{v0}) ?? `Search ${v0}…`)(state.view==='lists'?'contacts':state.view==='history'?'calls':'follow-ups')}" value="${esc(state.query)}" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_f45808974d5c6c",`Search ${v2}`,{v2}) ?? `Search ${v2}`)(state.view)}">`:'')}${String(filters?`<select data-filter aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_86e8933389c299","Filter communications") ?? "Filter communications")}"><option value="all" ${state.filter==='all'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_ba4c0181dbbab5","Everyone") ?? "Everyone")}</option><option value="mine" ${state.filter==='mine'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_b67cf521d59f4e","Assigned to me") ?? "Assigned to me")}</option>${state.view==='history'?`<option value="wrap_up" ${state.filter==='wrap_up'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_54e60445f18e2e","Needs wrap-up") ?? "Needs wrap-up")}</option>`:''}</select>`:'')}${String(action)}${['center','lists','history'].includes(state.view)?callActions():''}</div>`;}
    // GP-693: Call lists, Follow-ups, History and Call scripts have one header each, with no title (the tab names the
    // view): what is shown is the one Show menu (PlatformScheduleHeader's, as on the schedules: departments, then the
    // view's own choices; add a section there, never another select), a search where the view has one, then its buttons.
    function showMenu(label,section){
      const header=window.PlatformScheduleHeader,context=state.departmentContext,sections=[];
      if(context?.show_selector)sections.push({title:context.departments_label||'Departments',radio:true,items:[{label:`All available ${(context.departments_label||'Departments').toLowerCase()}`,on:!state.departmentId,attrs:'data-shown-department=""'},...context.departments.map(d=>({label:d.label,on:state.departmentId===d.id,attrs:`data-shown-department="${esc(d.id)}"`}))]});
      if(section)sections.push(section);
      if(!header?.menuHtml||!sections.length)return '';
      const narrowed=!!state.departmentId||!!section?.items?.some(item=>item.on&&item.narrows);
      return header.menuHtml({key:`comms-${state.view}-show`,align:'left',label,summary:'Show',icon:'fa-filter',active:narrowed,body:sections.map((s,index)=>`${index?'<hr>':''}${header.menuSectionHtml(s)}`).join('')});
    }
    function whoseSection(title){return {title,radio:true,items:[{label:'Everyone',on:state.filter!=='mine'&&!(state.view==='history'&&state.filter==='wrap_up'),attrs:'data-shown-filter="all"'},{label:'Assigned to me',on:state.filter==='mine',narrows:true,attrs:'data-shown-filter="mine"'},...(state.view==='history'?[{label:'Needs wrap-up',on:state.filter==='wrap_up',narrows:true,attrs:'data-shown-filter="wrap_up"'}]:[])]};}
    function searchBox(){return `<input class="fmcm-search" type="search" data-search placeholder="${((v0) => globalThis.PlatformLanguage?.htmlText("comms","m_eb57b9fe518a5c",`Search ${v0}…`,{v0}) ?? `Search ${v0}…`)(state.view==='history'?'calls':'follow-ups')}" value="${esc(state.query)}" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_f45808974d5c6c",`Search ${v2}`,{v2}) ?? `Search ${v2}`)(state.view)}">`;}
    function viewToolbar({menu='',search='',actions=''}={}){return `<div class="fmcm-toolbar fmcm-toolbar-bare fmcm-view-toolbar">${menu}${search}${actions?`<span class="fmcm-view-actions">${actions}</span>`:''}</div>`;}
    function listsToolbar(){
      return viewToolbar({menu:showMenu('Call lists to show',{title:'Lists',radio:true,items:[{label:'All lists',on:state.listShown!=='mine',attrs:'data-shown-lists="all"'},{label:'Assigned to me',on:state.listShown==='mine',narrows:true,attrs:'data-shown-lists="mine"'}]}),actions:`<button data-action="new-list">${icon('plus')} New list</button>${callActions()}`});
    }
    // GP-693: a follow-up says what kind it is. A door follow-up (canvassing's "Follow up" at a door) shows a door,
    // "Follow up on door", the address and the date, not the rule's title and message; its buttons stack on the right.
    function followUpRow(task){
      const metadata=task.metadata||{},f=metadata.follow_up||{},tags=[...(metadata.type_tags||[]),...(metadata.tags||[])];
      const door=f.channel==='door'||tags.includes('canvassing');
      const kind=door?'door-closed':f.channel==='email'?'envelope':f.channel==='sms'?'comment-sms':f.channel==='call'?'phone':'list-check';
      const overdue=task.due_at&&Date.parse(task.due_at)<Date.now();
      const title=door?'Follow up on door':String(task.title||'');
      const place=door?String(metadata.address||String(task.title||'').replace(/^\s*follow[ -]?up\s*:\s*/i,'')).trim():'';
      const when=`${esc(date(task.due_at))}${overdue?` <span class="fmcm-overdue">Overdue</span>`:''}`;
      const first=!door&&f.channel==='call'?`<button data-action="task-call" data-id="${esc(task.id)}" aria-label="Call" title="Call">${icon('phone')}</button>`:task.project_id?`<button data-action="project" data-id="${esc(task.project_id)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_27136d1254783a","Open project") ?? "Open project")}" title="${(globalThis.PlatformLanguage?.htmlText("comms","m_27136d1254783a","Open project") ?? "Open project")}">${icon('folder-open')}</button>`:'';
      return `<div class="fmcm-list-item fmcm-followup-row" data-row="${esc(task.id)}"><div class="fmcm-avatar">${icon(kind)}</div><div class="fmcm-item-text"><strong>${esc(title)}</strong>${place?`<span class="fmcm-followup-place">${esc(place)}</span>`:''}<small>${when}</small>${!door&&task.description?`<p>${esc(String(task.description).slice(0,180))}</p>`:''}</div><div class="fmcm-row-actions">${first}<button data-action="task-snooze" data-id="${esc(task.id)}" title="Reschedule" aria-label="${((v7) => globalThis.PlatformLanguage?.htmlText("comms","m_70df731bc79164",`Reschedule ${v7}`,{v7}) ?? `Reschedule ${v7}`)(esc(title))}">${icon('clock')}</button><button data-action="task-complete" data-id="${esc(task.id)}" title="Complete" aria-label="${((v10) => globalThis.PlatformLanguage?.htmlText("comms","m_45b9849b3948b4",`Complete ${v10}`,{v10}) ?? `Complete ${v10}`)(esc(title))}">${icon('check')}</button></div></div>`;
    }
    // GP-693: on a phone the lists are one at a time, side by side in a board that scrolls a list at a time (as the
    // CRM board does), with a pill per list under it like a project's Stages; the pills follow the board and a tap on
    // one turns to it. On a wider screen the board does not scroll sideways and the pills are not shown.
    function listBoard(){return state.host.querySelector(':scope>.fmcm-list-board');}
    function listIndex(board){const cards=board.querySelectorAll(':scope>.fmcm-grid>.fmcm-list-card');const step=cards.length>1?cards[1].offsetLeft-cards[0].offsetLeft:board.clientWidth;return {cards,index:Math.max(0,Math.min(cards.length-1,Math.round(board.scrollLeft/Math.max(1,step))))};}
    function syncListPills(){
      const strip=state.host.querySelector(':scope>.fmcm-list-pills');if(!strip)return;let active=null;
      strip.querySelectorAll('[data-list-pill]').forEach(pill=>{const on=pill.dataset.listPill===state.activeList;if(on)active=pill;if(pill.getAttribute('aria-selected')!==String(on)){pill.setAttribute('aria-selected',String(on));pill.tabIndex=on?0:-1;}});
      if(!active||strip.scrollWidth<=strip.clientWidth)return;
      const left=active.offsetLeft-strip.offsetLeft,want=Math.max(0,left-(strip.clientWidth-active.offsetWidth)/2);
      if(Math.abs(strip.scrollLeft-want)>1)strip.scrollTo({left:want,behavior:'smooth'});
    }
    function onListBoardScroll(event){
      const board=event.target;if(!board?.classList?.contains('fmcm-list-board')||board.scrollWidth<=board.clientWidth)return;
      const {cards,index}=listIndex(board),id=cards[index]?.dataset.row;
      if(id&&id!==state.activeList){state.activeList=id;syncListPills();}
    }
    function showList(id,smooth){
      const board=listBoard(),card=board&&[...board.querySelectorAll(':scope>.fmcm-grid>.fmcm-list-card')].find(c=>c.dataset.row===id);if(!card)return;
      state.activeList=id;syncListPills();
      if(board.scrollWidth<=board.clientWidth)return;
      const left=card.offsetLeft-board.querySelector(':scope>.fmcm-grid').offsetLeft;
      if(Math.abs(board.scrollLeft-left)>1)board.scrollTo({left,behavior:smooth?'smooth':'instant'});
    }
    function listPills(columns){
      if(columns.length<2)return '';
      return `<nav class="fmcm-list-pills" role="tablist" aria-label="Call lists">${columns.map(column=>{const on=column.id===state.activeList,ready=column.tasks.filter(t=>t.ready&&!state.skipped.has(t.id)).length;return `<button type="button" role="tab" data-row="pill:${esc(column.id)}" data-list-pill="${esc(column.id)}" aria-selected="${on}" tabindex="${on?0:-1}" title="${esc(column.title)}"><span>${esc(column.title)}</span><span class="fmcm-list-pill-count">${ready}</span></button>`;}).join('')}</nav>`;
    }
    // One way to start a call (FM-491): the phone opens to dial or to log a call made elsewhere.
    // FM-511: in a project's Comms tab New call is an icon.
    // FM-536: the phone connects by itself when you call, so nothing shows a connection state. A project's calls
    // show only New call; the call workspace keeps one button for taking incoming calls, audio and setup.
    function callActions(){return `<span class="fmcm-call-actions">${options.projectId||!ui.voiceOn()?'':phoneButton()}${options.projectId?callsState()!=='ready'?'':`<button class="fmcm-primary fmcm-icon-button" data-action="new-call" aria-label="New call" title="New call">${icon('phone')}</button>`:`<button class="fmcm-primary fmcm-new-call" data-action="new-call" aria-label="New call">${icon('phone')}<span class="fmcm-button-words">New call</span></button>`}</span>`;}
    // FM-588: a project's Calls offer New call only once calls work (voice/status `channels`, comms/setup.ts
    // phoneChannels); until then they say where setup stands. Nothing is offered before the status is known.
    function callsState(){return options.projectId?(phone.status?(phone.status.channels?.calls||'ready'):'unknown'):'ready';}
    // FM-594: the same panel as the project's Texts (CommunicationsUI.setupPanel); with no calls it stands alone, as Texts does.
    function callsSetupHtml(calls){
      const status=callsState();if(['ready','unknown'].includes(status))return '';
      const button=status!=='pending'&&typeof window.FirstMateGuides?.play==='function'?{label:`${(globalThis.PlatformLanguage?.htmlText("comms","m_00f67583b123a0","Continue setup") ?? "Continue setup")}`,attrs:'data-action="comms-setup"',note:'data-setup-note'}:null;
      const copy=status==='pending'?{icon:'hourglass-half',title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_748e352ef077a9","Calls are pending approval") ?? "Calls are pending approval")}`,body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_7bff6794554ee0","Calls start once your phone registration is approved. This can take a few days, so check back later.") ?? "Calls start once your phone registration is approved. This can take a few days, so check back later.")}`}
        :status==='attention'?{icon:'triangle-exclamation',title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_c86359d50b2274","Phone registration needs changes") ?? "Phone registration needs changes")}`,body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_eded85269964ec","Carriers did not approve your phone registration. Continue setup to fix it and send it again.") ?? "Carriers did not approve your phone registration. Continue setup to fix it and send it again.")}`}
        :{icon:'phone',title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_cf18ee3aa79b4e","Calls are not set up yet") ?? "Calls are not set up yet")}`,body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_cd72267b997a5b","Finish setting up texts and calls to call customers from their project.") ?? "Finish setting up texts and calls to call customers from their project.")}`};
      const panel=ui.setupPanel({status,...copy,attrs:`data-calls-setup="${status}"`,button});
      return calls.length?panel:`<div class="fmcm-setup-page">${panel}</div>`;
    }
    function phoneButton(){const status=phone.takingCalls?'Taking calls':'Not taking calls',tone=phone.takingCalls?'available':'off';return `<button type="button" class="fmcm-phone-status" data-action="phone-menu" data-phone-status="${tone}" aria-label="Incoming calls: ${esc(status)}. Incoming calls and audio devices" title="Incoming calls: ${esc(status)}. Incoming calls and audio devices">${icon('headset')}<i class="fmcm-phone-dot" aria-hidden="true"></i><span>${esc(status)}</span></button>`;}
    function matches(value){return !state.query||JSON.stringify(value).toLowerCase().includes(state.query.toLowerCase());}
    function centerDepartmentPicker(){const context=state.departmentContext;return context?.show_selector?`<label class="fmcc-department"><span>${esc(context.department_label||'Department')}</span><select data-department><option value="">All available ${esc((context.departments_label||'departments').toLowerCase())}</option>${context.departments.map(d=>`<option value="${esc(d.id)}" ${state.departmentId===d.id?'selected':''}>${esc(d.label)}</option>`).join('')}</select></label>`:'';}
    // GP-80: the app header and the view strip already name the Call Center and its view, so a view opens at its
    // content; only the department picker, when there is a choice, sits above it.
    function centerTop(){const picker=centerDepartmentPicker();return picker?`<div class="fmcc-top">${picker}</div>`:'';}
    // The Call Center's views, and Settings when it stands alone, as the shared tab strip under the header (FM-550).
    function centerTabs(){
      const canManage=['manage','monitor','whisper','barge','takeover'].some(key=>state.status?.permissions?.[key]);
      const modes=[{id:'personal',title:'Personal',icon:'fa-user'},{id:'call',title:'Call center',short:'Calls',icon:'fa-headset'},
        ...(canManage?[{id:'manager',title:'Manager view',short:'Manager',icon:'fa-user-tie'}]:[])];
      const shown=chrome.shownSubtabs?chrome.shownSubtabs(CENTER_APP,modes):modes;
      if(!shown.length)return '';
      return chrome.tabStrip({label:'Call Center view',attribute:'data-center-mode',selected:state.centerMode,items:shown});
    }
    function renderPersonal(){
      const calls=state.personalCalls;
      const filters=`<div class="fmcc-filters"><label class="fmcc-search">Search calls<input type="search" data-center-search placeholder="Name, number or notes" value="${esc(state.centerQuery)}"></label><label>When<select data-center-period>${[['7','Past 7 days'],['30','Past 30 days'],['90','Past 90 days'],['all','All time']].map(([value,title])=>`<option value="${value}" ${state.centerPeriod===value?'selected':''}>${title}</option>`).join('')}</select></label><label>Direction<select data-center-direction><option value="all">All calls</option><option value="outbound" ${state.centerDirection==='outbound'?'selected':''}>Outgoing</option><option value="inbound" ${state.centerDirection==='inbound'?'selected':''}>Incoming</option></select></label><label>Status<select data-center-wrap><option value="all">All outcomes</option><option value="needs_wrap_up" ${state.centerWrap==='needs_wrap_up'?'selected':''}>Needs outcome</option></select></label></div>`;
      const pending=state.centerPending;
      const rows=pending?'':calls.map(c=>{const duration=c.connected_at&&c.ended_at?Math.max(0,Math.floor((Date.parse(c.ended_at)-Date.parse(c.connected_at))/1000)):0;return `<article class="fmcc-history-row" data-row="${esc(c.id)}"><div class="fmcc-history-icon">${icon(c.direction==='inbound'?'phone-volume':'phone')}</div><div class="fmcc-history-main"><strong>${esc(c.customer_name||c.customer_number||'Unknown caller')}</strong><small>${esc(c.customer_number||'')} · ${esc(date(c.created_at))} · ${esc(label(c.direction))}${duration?` · ${Math.floor(duration/60)}m ${duration%60}s`:''}</small><span>${esc(label(c.result?.disposition||c.state||'Call'))}${c.wrap_up_state==='needs_wrap_up'?' · Needs outcome':''}</span></div><div class="fmcc-row-actions"><button data-action="open-call" data-id="${esc(c.id)}">Details</button>${c.mode==='browser'&&state.status?.permissions?.recordings?`<button data-action="center-record" data-id="${esc(c.id)}">Recording & transcript</button>`:''}</div></article>`;}).join('');
      return `<section class="fmcc-section">${filters}<div class="fmcc-history">${pending?placeholder('Loading your calls…'):rows||empty('No matching calls','Try another search or date range. Calls you make will appear here.')}</div>${!pending&&state.centerNextCursor?'<div class="fmcc-more"><button data-action="center-more">Load more calls</button></div>':''}</section>`;
    }
    function renderCaller(){
      const columns=state.columns,pending=state.centerPending;
      if(state.centerList!=='all'&&!columns.some(c=>c.id===state.centerList))state.centerList='all';
      const selected=state.centerList==='all'?columns:columns.filter(c=>c.id===state.centerList);
      const ready=selected.flatMap(c=>(c.tasks||[]).filter(t=>t.ready).map(t=>({...t,listTitle:c.title})));
      const dialer=phone.dialer||{},current=phone.currentCall;
      const canAdvance=!current||(['ended','canceled','failed','busy','no_answer','rejected'].includes(current.state)&&(!phone.status?.settings?.require_disposition||current.wrap_up_state==='saved'));
      const controls=`<div class="fmcc-dial-controls"><label>Lead list<select data-center-list><option value="all">All call lists</option>${columns.map(c=>`<option value="${esc(c.id)}" ${state.centerList===c.id?'selected':''}>${esc(c.title)}</option>`).join('')}</select></label><label>Dialing<select data-center-dial-mode><option value="manual" ${state.centerDialMode==='manual'?'selected':''}>Manual · Call Next</option><option value="power" ${state.centerDialMode==='power'?'selected':''}>Power dial</option></select></label>${state.centerDialMode==='power'?(dialer.active?'<button data-action="center-pause">Pause dialing</button>':`<button class="fmcm-primary" data-action="center-power" ${selected.length?'':'disabled'}>Start power dialing</button>`):`<button class="fmcm-primary" data-action="center-next" ${ready.some(t=>!state.centerSeen.has(t.id))&&canAdvance?'':'disabled'}>Call Next</button>`}<button class="fmcc-new-call" data-action="new-call">${icon('phone')} New call</button></div>`;
      const queue=ready.slice(0,30).map((e,i)=>`<div class="fmcc-lead" data-row="${esc(e.id)}"><span class="fmcc-position">${i+1}</span><div><strong>${esc(e.name||e.title||e.phone)}</strong><small>${esc(e.listTitle)} · ${esc(e.phone||'No number')}${e.title&&e.title!==e.name?' · '+esc(e.title):''}</small></div><button data-action="open-entry" data-id="${esc(e.id)}" aria-label="Open ${esc(e.name||e.title||'lead')}">${icon('arrow-right')}</button></div>`).join('');
      const scripts=state.scripts.map(s=>`<article class="fmcc-script" data-row="${esc(s.id)}"><div><strong>${esc(s.name)}</strong><small>${esc(s.description||'')}</small></div><button data-action="center-script" data-id="${esc(s.id)}">${esc(state.canEditScripts?'Open script':'Preview')}</button></article>`).join('');
      return `<section class="fmcc-section">${state.status&&!state.status.settings?.enabled?`<p class="fmcc-notice">Browser calling is off. You can still review leads and log calls with an external phone.${state.status?.permissions?.manage&&window.FirstMateGuides?.play?' <button data-action="comms-setup">Set up texts and calls</button>':''}</p>`:''}${controls}<div class="fmcc-columns"><div class="fmcc-stack"><section class="fmcc-card"><header><h4>Next leads</h4><span>${pending?'':`${ready.length} ready`}</span></header>${pending?placeholder('Loading leads…'):queue||empty('No leads ready','New leads from the selected lists will appear here.')}</section></div><div class="fmcc-stack">${current?`<section class="fmcc-card fmcc-current"><header><h4>Current call</h4><span>${esc(label(current.state))}</span></header><strong>${esc(current.customer_name||current.customer_number)}</strong><p>${esc(current.customer_number||'')}</p><button data-action="open-call" data-id="${esc(current.id)}">Open phone and notes</button></section>`:''}<section class="fmcc-card"><header><h4>Call scripts</h4><span>${pending?'':`${state.scripts.length} published`}</span></header>${pending?placeholder():scripts||empty('No published scripts','Published scripts will appear here and in the phone workspace.')}</section></div></div></section>`;
    }
    function renderManager(){
      const pending=state.centerPending;
      const live=state.calls.filter(c=>!['created','ended','failed','canceled','no_answer','busy','rejected'].includes(c.state));
      const connected=live.filter(c=>['connected','held'].includes(c.state)).length,waiting=live.filter(c=>c.state==='queued').length,available=state.agents.filter(a=>a.availability==='available').length;
      const stats=[['Calls · 24 hours',state.centerToday],['Connected now',connected],['Waiting',waiting],['Available reps',available]].map(([name,value])=>`<div class="fmcc-stat"><span>${name}</span><strong>${pending?'–':value}</strong></div>`).join('');
      const agents=state.agents.map(a=>{const call=live.find(c=>c.owner_user_id===a.user_id),permissions=call?.supervision?.permissions||{},session=call?.supervision?.session;return `<article class="fmcc-agent" data-row="${esc(a.user_id)}"><div class="fmcc-person"><span class="fmcc-avatar">${esc((a.name||'?').charAt(0).toUpperCase())}</span><div><strong>${esc(a.name||a.user_id)}</strong><small>${call?`${esc(label(call.state))} · ${esc(call.customer_name||call.customer_number)}`:a.availability==='available'?'Ready for calls':esc(label(a.availability||'offline'))}</small></div></div>${call?`<div class="fmcc-row-actions">${[['monitor','Listen'],['whisper','Whisper'],['barge','Barge in'],['takeover','Take over']].filter(([mode])=>permissions[mode]).map(([mode,title])=>`<button data-action="center-supervise" data-id="${esc(call.id)}" data-mode="${mode}" ${session?.mode===mode&&session?.state==='active'?'disabled':''}>${title}</button>`).join('')}<button data-action="open-call" data-id="${esc(call.id)}">Call details</button></div>`:''}</article>`;}).join('');
      const lists=state.columns.map(c=>`<article class="fmcc-manager-list" data-row="${esc(c.id)}"><div class="fmcc-managed-list"><div><strong>${esc(c.title)}</strong><small>${(c.tasks||[]).filter(t=>t.ready).length} ready · ${(c.tasks||[]).length} total leads</small></div><div class="fmcc-row-actions"><button data-action="center-list-toggle" data-id="${esc(c.id)}" aria-expanded="${state.centerExpandedList===c.id}">${state.centerExpandedList===c.id?'Hide leads':'View leads'}</button><button data-action="add-entry" data-id="${esc(c.key||c.id)}">Add lead</button><button data-action="list-settings" data-id="${esc(c.id)}">Manage list</button></div></div>${state.centerExpandedList===c.id?`<div class="fmcc-managed-leads">${(c.tasks||[]).map(e=>`<div class="fmcc-managed-lead" data-row="${esc(e.id)}"><div><strong>${esc(e.name||e.title||e.phone||'Lead')}</strong><small>${esc(e.phone||'No phone number')} · ${esc(e.ready?'Ready':e.blocked_reason||'Not ready')}</small></div><button data-action="center-remove-lead" data-id="${esc(e.id)}" data-name="${esc(e.name||e.title||'this lead')}">Remove</button></div>`).join('')||empty('No leads in this list','Add a lead to start the queue.')}</div>`:''}</article>`).join('');
      return `<section class="fmcc-section"><div class="fmcc-stats">${stats}</div><div class="fmcc-columns"><section class="fmcc-card"><header><h4>Callers</h4><div class="fmcc-head-tools"><span>${pending?'':`${state.agents.length} on roster`}</span><button data-action="reload">${icon('rotate-right')} Refresh</button></div></header>${pending?placeholder('Loading your team…'):agents||empty('No callers connected','Callers appear here while they are on a call or taking incoming calls.')}</section><section class="fmcc-card"><header><h4>Leads and call lists</h4><button data-action="new-list">${icon('plus')} New list</button></header>${pending?placeholder():lists||empty('No call lists','Create a list to organize leads for your team.')}</section></div></section>`;
    }
    function renderCenter(){
      const active=document.activeElement,searchActive=active?.matches?.('[data-center-search]'),cursor=searchActive?active.selectionStart:0;
      const tabs=centerTabs(),tabsHost=root.querySelector('[data-subtabs]');
      if(state.centerTabs!==tabs){state.centerTabs=tabs;tabsHost.innerHTML=tabs;}
      tabsHost.hidden=false;
      paint(state.host,`<div class="fmcc">${centerTop()}${state.centerMode==='personal'?renderPersonal():state.centerMode==='manager'?renderManager():renderCaller()}</div>`);
      if(searchActive&&document.activeElement!==active){const input=state.host.querySelector('[data-center-search]');input?.focus();try{input?.setSelectionRange(cursor,cursor);}catch{}}
      if(state.error)showError();
    }
    function render(){
      if(state.disposed)return;rememberListScroll();const active=document.activeElement,searchActive=active?.matches?.('[data-search]'),cursor=active?.selectionStart;
      if(state.view==='center'){renderCenter();return;}
      if(state.view==='lists'){
        const me=ui.user(),columns=state.columns.filter(c=>state.listShown!=='mine'||c.owner_user_id===me||(c.assigned_user_ids||[]).includes(me));
        if(!columns.some(c=>c.id===state.activeList))state.activeList=(columns.find(c=>c.tasks.length)||columns[0])?.id||'';
        paint(state.host,listsToolbar()+
          (columns.length?`<div class="fmcm-list-board" data-list-scroll="${esc(`${ui.org()}:${ui.user()}:board`)}"><div class="fmcm-grid">${columns.map(column=>{
            const tasks=column.tasks,ready=column.tasks.filter(t=>t.ready&&!state.skipped.has(t.id));
            return `<section class="fmcm-card fmcm-list-card" data-row="${esc(column.id)}"><header class="fmcm-card-head"><div style="flex:1"><h3>${String(esc(column.title))}</h3><p>${((v1,v2) => globalThis.PlatformLanguage?.htmlText("comms","m_d3b8cb9990bba7",`${v1} ready · ${v2} total`,{v1,v2}) ?? `${v1} ready · ${v2} total`)(ready.length,column.tasks.length)}</p></div><button data-action="list-settings" data-id="${String(esc(column.id))}" aria-label="${((v4) => globalThis.PlatformLanguage?.htmlText("comms","m_671f27428fb7bd",`${v4} settings`,{v4}) ?? `${v4} settings`)(esc(column.title))}">${String(icon('ellipsis'))}</button><button class="fmcm-primary" data-action="start-list" data-id="${String(esc(column.id))}" ${String(ready.length?'':'disabled')}>${(globalThis.PlatformLanguage?.htmlText("comms","m_8c347cfda41716","Start list") ?? "Start list")}</button><button data-action="auto-list" data-id="${esc(column.id)}" ${ready.length?'':'disabled'} title="Automatically call each ready contact after saving required outcomes">Auto dial</button></header>
            <div class="fmcm-list-entries" data-list-scroll="${String(esc(`${ui.org()}:${ui.user()}:list:${column.id}`))}" tabindex="0" role="region" aria-label="${((v9) => globalThis.PlatformLanguage?.htmlText("comms","m_639f349e5dfac8",`${v9} contacts`,{v9}) ?? `${v9} contacts`)(esc(column.title))}">${String(tasks.length?tasks.map(entry=>`<div class="fmcm-list-item fmcm-call-row" data-row="${esc(entry.id)}"><div class="fmcm-avatar">${icon(entry.blocked_reason?'circle-exclamation':'user')}</div><div class="fmcm-item-text"><strong title="${esc(entry.name||entry.title)}">${esc(entry.name||entry.title)}</strong><small title="${esc(entry.title)} · ${esc(entry.phone)}">${((v5,v6,v7) => globalThis.PlatformLanguage?.htmlText("comms","m_40cff21caa1d37",`${v5} · ${v6} attempts${v7}`,{v5,v6,v7}) ?? `${v5} · ${v6} attempts${v7}`)(esc(entry.phone||'No phone number'),entry.attempt_count||0,entry.title&&entry.title!==entry.name?` · ${esc(entry.title)}`:'')}</small>${entry.blocked_reason?`<span class="fmcm-pill warn">${esc(entry.blocked_reason)}</span>`:state.skipped.has(entry.id)?`<span class="fmcm-pill">${(globalThis.PlatformLanguage?.htmlText("comms","m_b5fb8bf1811355","Skipped this session") ?? "Skipped this session")}</span>`:''}</div><button data-action="open-entry" data-id="${esc(entry.id)}" aria-label="${['Missing phone number','Invalid phone number'].includes(entry.blocked_reason)?'Correct phone for':'Open'} ${esc(entry.name)}" ${entry.ready||['Missing phone number','Invalid phone number'].includes(entry.blocked_reason)?'':'disabled'}>${icon(['Missing phone number','Invalid phone number'].includes(entry.blocked_reason)?'pen':'arrow-right')}</button>${entry.project_id?`<button class="fmcm-hide-small" data-action="project" data-id="${esc(entry.project_id)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_27136d1254783a","Open project") ?? "Open project")}">${icon('folder-open')}</button>`:''}</div>`).join(''):empty('You’re caught up','New work will appear here when it is ready.'))}
            </div><footer class="fmcm-list-footer"><button data-action="add-entry" data-id="${String(esc(column.key||column.id))}">${((v12) => globalThis.PlatformLanguage?.htmlText("comms","m_32d81f3d2b37f9",`${v12} Add contact`,{v12}) ?? `${v12} Add contact`)(icon('plus'))}</button></footer></section>`;
          }).join('')}</div></div>${listPills(columns)}`:state.columns.length?empty('No lists assigned to you','Lists shared with you that name no one are under All lists.',`<button data-shown-lists="all" class="fmcm-primary">Show all lists</button>`):empty('Your call lists live here','Create a list, or enable a call workflow to populate one automatically.',`<button data-action="new-list" class="fmcm-primary">${(globalThis.PlatformLanguage?.htmlText("comms","m_934c739a8e0929","Create a call list") ?? "Create a call list")}</button>`)));
        showList(state.activeList,false);
      }else if(state.view==='followups'){
        const tasks=state.tasks.filter(matches);paint(state.host,viewToolbar({menu:showMenu('Follow-ups to show',whoseSection('Follow-ups')),search:searchBox(),actions:'<button data-action="new-followup">'+icon('plus')+' Follow-up</button>'})+
          (tasks.length?`<section class="fmcm-card">${tasks.map(followUpRow).join('')}</section>`:empty('Nothing slipping through','Follow-ups created during calls also appear in your shared work queue.')));
      }else if(state.view==='history'){
        state.callsSetup=callsState();const setup=callsSetupHtml(state.calls);
        const alone=setup&&!state.calls.length&&state.filter==='all'&&!state.departmentId;
        if(options.projectId&&!alone){projectCalls(setup);}else
        paint(state.host,(alone?'':options.projectId?toolbar('','',true):viewToolbar({menu:showMenu('Calls to show',whoseSection('Calls')),search:searchBox()}))+setup+(setup&&!state.calls.length?'':historyTable(state.calls))+(state.nextCursor?`<div style="text-align:center;margin-top:20px"><button data-action="more">${(globalThis.PlatformLanguage?.htmlText("comms","m_167eca98b30dd7","Load more calls") ?? "Load more calls")}</button></div>`:''));
      }
      root.querySelectorAll('[data-list-scroll]').forEach(el=>{el.scrollTop=listScroll.get(el.dataset.listScroll)||0;});
      if(searchActive&&document.activeElement!==active){const input=root.querySelector('[data-search]');input?.focus();try{input?.setSelectionRange(cursor,cursor);}catch{}}
      if(state.error)showError();
    }
    // GP-11: a project's Calls look like its Email and Texts (comms/project.js .fmco-split): the calls on the left, the
    // selected call's details, outcome, recording and transcript on the right. Below 900px the list and the call take
    // turns (thread-mode), as a text thread does. The Communications app's own call history stays a table.
    function projectCalls(setup){
      const ready=callsState()==='ready',selected=state.callId,types=options.contactTypes||null;
      const filters=`<div class="fmco-call-filters">${state.departmentContext?.show_selector?`<select data-department aria-label="${esc(state.departmentContext.department_label||'Department')}"><option value="">All available ${esc((state.departmentContext.departments_label||'Departments').toLowerCase())}</option>${state.departmentContext.departments.map(d=>`<option value="${esc(d.id)}" ${state.departmentId===d.id?'selected':''}>${esc(d.label)}</option>`).join('')}</select>`:''}<select data-filter aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_86e8933389c299","Filter communications") ?? "Filter communications")}"><option value="all" ${state.filter==='all'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_ba4c0181dbbab5","Everyone") ?? "Everyone")}</option><option value="mine" ${state.filter==='mine'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_b67cf521d59f4e","Assigned to me") ?? "Assigned to me")}</option><option value="wrap_up" ${state.filter==='wrap_up'?'selected':''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_54e60445f18e2e","Needs wrap-up") ?? "Needs wrap-up")}</option></select>${types&&state.calls.length?types.buttonHtml(state.calls):''}</div>`;
      // GP-233: the project's contact-type filter (comms/project.js gives it): calls with a supplier, a lead, a customer...
      const shownCalls=types?state.calls.filter(c=>types.shown(c)):state.calls;
      const rows=shownCalls.map(c=>{const missed=callMissed(c),length=callLength(c),needs=c.wrap_up_state==='needs_wrap_up';
        return `<button type="button" class="fmco-thread-row fmco-call-row${c.id===selected?' active':''}" data-action="select-call" data-id="${esc(c.id)}" data-row="${esc(c.id)}"><span class="fmco-thread-subject"><i class="fa-solid fa-${missed?'phone-slash':c.direction==='inbound'?'phone-volume':'phone'} fmco-call-ico${missed?' missed':''}" aria-hidden="true"></i><span>${esc(c.customer_name||c.customer_number||'Unknown caller')}</span></span><span class="fmco-thread-meta"><span>${esc(callResult(c))}${length?` · ${esc(length)}`:''}</span><span>${esc(date(c.created_at))}</span></span>${needs?`<span class="fmco-call-flag">Needs outcome</span>`:''}</button>`;}).join('');
      const list=`${ready?`<button type="button" class="fmco-btn primary" data-action="new-call" style="justify-content:center">${icon('phone')} New call</button>`:setup}${filters}${rows||`<div class="fmco-empty"><i class="fa-solid fa-phone"></i><p>${state.query||state.filter!=='all'||state.departmentId||shownCalls.length<state.calls.length?'No calls match.':'No calls yet.'}</p></div>`}${state.nextCursor?`<button type="button" class="fmco-btn" data-action="more" style="justify-content:center">${(globalThis.PlatformLanguage?.htmlText("comms","m_167eca98b30dd7","Load more calls") ?? "Load more calls")}</button>`:''}`;
      let split=state.host.querySelector(':scope>.fmco-split[data-project-calls]');
      if(!split){state.host.innerHTML=`<div class="fmco-split" data-project-calls style="height:100%"><div class="fmco-list-col" data-call-list data-list-scroll="${esc(`${ui.org()}:${ui.user()}:project-calls:${options.projectId}`)}"></div><div class="fmco-thread-view" data-call-detail></div></div>`;split=state.host.firstElementChild;}
      const column=split.querySelector('[data-call-list]'),top=column.scrollTop;paint(column,list);if(column.scrollTop!==top)column.scrollTop=top;
      split.classList.toggle('thread-mode',!!selected);
      callPane();
    }
    const motion=(node,name)=>{if(!node)return;node.classList.remove(name);void node.offsetWidth;node.classList.add(name);clearTimeout(node.__fmcmMotion);node.__fmcmMotion=setTimeout(()=>node.classList.remove(name),600);};
    const callLength=call=>{const start=Date.parse(call.connected_at||''),end=Date.parse(call.ended_at||'');if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return '';const seconds=Math.round((end-start)/1000);return `${Math.floor(seconds/60)}m ${String(seconds%60).padStart(2,'0')}s`;};
    // A call logged from another phone has no connection times; its outcome says whether anyone answered.
    const callMissed=call=>call.result?.disposition?['no_answer','busy'].includes(call.result.disposition):call.mode==='browser'&&!call.connected_at&&['ended','no_answer','busy','rejected','canceled','failed'].includes(call.state);
    function callResult(call){if(call.result?.disposition)return label(call.result.disposition);if(callMissed(call))return call.direction==='inbound'?'Missed call':'No answer';return label(call.state||'Call');}
    // The right-hand pane draws only when what it shows changed, so a list refresh never stops a recording that is playing.
    function callPane(){
      const pane=state.host.querySelector('[data-call-detail]');if(!pane)return;
      const view=state.callView||{},key=state.callId?`${state.callId}:${view.version||0}`:'';
      if(pane.dataset.shown===key)return;pane.dataset.shown=key;
      // GP-12: another call moves in (on a phone it slides over the list, which slides back on Close); a call's details
      // fade in over its "Loading call…". comms/project.js styles fmco-enter / fmco-back / fmco-fill.
      const callKey=state.callId||'',first=pane.dataset.call===undefined;
      if(!first)motion(pane.dataset.call!==callKey?(callKey?pane:state.host.querySelector('[data-call-list]')):pane,pane.dataset.call!==callKey?(callKey?'fmco-enter':'fmco-back'):'fmco-fill');
      pane.dataset.call=callKey;
      if(!state.callId){pane.innerHTML=`<div class="fmco-empty" style="margin:auto"><i class="fa-solid fa-phone"></i><p>Select a call to see its details, recording and transcript.</p></div>`;return;}
      const listed=state.calls.find(c=>c.id===state.callId)||{},call=view.detail?.call||listed;
      const name=call.customer_name||call.customer_number||'Unknown caller',close=`<button type="button" class="fmco-btn" data-action="close-call" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_3742924668fb10","Close") ?? "Close")}" title="${(globalThis.PlatformLanguage?.htmlText("comms","m_3742924668fb10","Close") ?? "Close")}">${icon('xmark')}</button>`;
      const head=`<div class="fmco-thread-head"><div style="min-width:0"><div class="fmco-thread-title"><i class="fa-solid fa-${call.direction==='inbound'?'phone-volume':'phone'}" style="margin-right:7px;color:#667085"></i>${esc(name)}</div><div class="fmco-recipient-summary">${esc([call.customer_number,call.created_at&&date(call.created_at),call.direction&&label(call.direction)].filter(Boolean).join(' · '))}</div></div><div class="fmco-call-actions">${call.customer_number&&callsState()==='ready'?`<button type="button" class="fmco-btn primary" data-action="call-back" aria-label="Call back" title="Call back">${icon('phone')}<span>Call back</span></button>`:''}${call.id?`<button type="button" class="fmco-btn" data-action="open-call" data-id="${esc(call.id)}" aria-label="Open in the phone" title="Open in the phone">${icon('arrow-up-right-from-square')}</button>`:''}${close}</div></div>`;
      if(view.error){pane.innerHTML=head+`<div class="fmco-empty" style="margin:auto"><i class="fa-solid fa-triangle-exclamation"></i><p>Could not open this call. ${esc(view.error)}</p></div>`;return;}
      if(!view.detail){pane.innerHTML=head+`<div class="fmco-empty" style="margin:auto" role="status"><i class="fa-solid fa-circle-notch fa-spin"></i><p>Loading call…</p></div>`;return;}
      const length=callLength(call),needs=call.wrap_up_state==='needs_wrap_up';
      const fact=(title,value)=>value?`<div><dt>${title}</dt><dd>${esc(value)}</dd></div>`:'';
      const facts=`<dl class="fmco-call-facts">${fact((globalThis.PlatformLanguage?.htmlText("comms","m_fc3186dc27cdbe","Outcome") ?? "Outcome"),callResult(call))}${fact('Duration',length||(call.mode==='browser'?'Not connected':''))}${fact((globalThis.PlatformLanguage?.htmlText("comms","m_90a0d0ca71d266","Next step") ?? "Next step"),call.wrap_up_state==='saved'?label(call.result?.next_action||'none'):'')}${fact('Phone',call.mode==='browser'?'FirstMate phone':'External phone')}${fact('From',call.direction==='inbound'?call.customer_number:call.business_number)}${fact('To',call.direction==='inbound'?call.business_number:call.customer_number)}</dl>`;
      const wrap=needs?`<div class="fmco-call-needs"><span>${icon('circle-exclamation')} This call needs an outcome.</span><button type="button" class="fmco-btn" data-action="open-call" data-id="${esc(call.id)}">Add outcome</button></div>`:'';
      const notes=call.notes||call.result?.notes;
      const artifacts=view.artifacts,recordings=(artifacts||[]).filter(a=>['recording','voicemail'].includes(a.kind)),transcripts=(artifacts||[]).filter(a=>a.kind==='transcript');
      const policy=call.metadata?.policy||{},media=id=>window.CommsAPI.customerUrl(ui.org(),`calls/${encodeURIComponent(call.id)}/artifacts/${encodeURIComponent(id)}/media`);
      const recording=artifacts===null?`<p class="fmco-call-note">${esc(view.artifactError||'You do not have access to recordings and transcripts.')}</p>`
        :recordings.length?recordings.map(a=>a.state==='ready'?`<div class="fmco-call-media">${window.FirstMateAudioPlayer.html({url:media(a.id),label:label(a.kind)})}<small>${esc(label(a.kind))}${a.expires_at?` · Available until ${esc(date(a.expires_at))}`:''}</small></div>`:`<p class="fmco-call-note">${esc(label(a.kind))}: ${esc(label(a.state))}</p>`).join('')
        :`<p class="fmco-call-note">${call.mode!=='browser'?'Calls made on another phone are not recorded.':policy.recording_enabled===false?'Recording was off for this call.':call.mode==='browser'&&call.metadata?.consent?.state!=='granted'?'This call was not recorded. Recording needs the caller’s consent.':'No recording is kept for this call.'}</p>`;
      const transcript=artifacts===null?'':transcripts.length?transcripts.map(a=>`<div class="fmco-call-transcript">${esc(a.data?.text||(a.state==='ready'?'':'Transcription in progress…'))}</div>`).join('')
        :`<p class="fmco-call-note">${call.mode!=='browser'?'Transcripts come from recorded calls.':policy.transcription_enabled===false?'Transcription was off for this call.':recordings.length?'No transcript yet. It appears here once the recording has been processed.':'Transcripts come from recorded calls.'}</p>`;
      pane.innerHTML=head+`<div class="fmco-call-body">${wrap}${facts}<section><h4 class="fmco-section-title">Notes</h4><p class="fmco-call-text">${esc(notes||'No notes saved.')}</p></section><section><h4 class="fmco-section-title">Recording</h4>${recording}</section>${artifacts===null?'':`<section><h4 class="fmco-section-title">Transcript</h4>${transcript}</section>`}</div>`;
    }
    function showCall(view){state.callView={...view,version:++state.callViews};callPane();}
    async function openCall(id,silent=false){
      const ticket=++state.callTicket;
      if(!silent||state.callView?.id!==id)showCall({id});
      const [detail,artifacts]=await Promise.allSettled([request(`calls/${encodeURIComponent(id)}`),request(`calls/${encodeURIComponent(id)}/artifacts`)]);
      if(ticket!==state.callTicket||state.disposed||state.callId!==id)return;
      if(detail.status==='rejected'){if(!silent)showCall({id,error:detail.reason?.message||''});return;}
      const view={id,detail:detail.value,artifacts:artifacts.status==='fulfilled'?artifacts.value.artifacts||[]:null,artifactError:artifacts.status==='rejected'?artifacts.reason?.message||'':''};
      const signature=JSON.stringify([view.detail.call,view.artifacts,view.artifactError]);
      if(silent&&state.callView?.signature===signature)return;
      showCall({...view,signature});
      if(!silent&&view.detail.call?.direction==='inbound')void request('conversation-workflow',{kind:'call',source_id:id,revision:0,action:'read'}).catch(()=>{});
    }
    function historyTable(calls){return calls.length?`<div class="fmcm-table-wrap"><table><thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("comms","m_46c8aea84388c3","Contact") ?? "Contact")}</th><th>${(globalThis.PlatformLanguage?.htmlText("comms","m_493159f7771ebc","When") ?? "When")}</th><th>${(globalThis.PlatformLanguage?.htmlText("comms","m_fc3186dc27cdbe","Outcome") ?? "Outcome")}</th><th>${(globalThis.PlatformLanguage?.htmlText("comms","m_90a0d0ca71d266","Next step") ?? "Next step")}</th><th><span class="sr-only">${(globalThis.PlatformLanguage?.htmlText("comms","m_c25cc66b28cc9d","Open") ?? "Open")}</span></th></tr></thead><tbody>${String(calls.map(c=>`<tr data-row="${esc(c.id)}"><td><strong>${esc(c.customer_name||c.customer_number)}</strong><small>${esc(c.customer_number)} · ${c.mode==='browser'?'FirstMate phone':'External phone'}</small></td><td>${esc(date(c.created_at))}<small>${esc(label(c.direction))}</small></td><td><span class="fmcm-pill ${c.wrap_up_state==='needs_wrap_up'?'warn':''}">${esc(label(c.result?.disposition||c.state))}</span></td><td>${esc(c.wrap_up_state==='saved'?label(c.result?.next_action||'none'):label(c.wrap_up_state))}</td><td><button data-action="open-call" data-id="${esc(c.id)}" aria-label="${((v9) => globalThis.PlatformLanguage?.htmlText("comms","m_311782bd3f826d",`Open call with ${v9}`,{v9}) ?? `Open call with ${v9}`)(esc(c.customer_name))}">${icon('arrow-right')}</button></td></tr>`).join(''))}</tbody></table></div>`:empty('A shared record of every call','Logged calls, browser calls, recordings, and follow-ups appear here.');}
    function departmentFields(ids=[]){return state.departmentContext?.show_selector?`<fieldset><legend>${esc(state.departmentContext.departments_label||'Departments')}</legend><p class="fmcm-help">Leave unselected to share with everyone who has access.</p>${state.departmentContext.departments.map(d=>`<label class="fmcm-check"><input type="checkbox" data-owning-department="${esc(d.id)}" ${ids.includes(d.id)?'checked':''}>${esc(d.label)}</label>`).join('')}</fieldset>`:'';}
    function selectedDepartments(el,prior=[]){return state.departmentContext?.show_selector?[...el.querySelectorAll('[data-owning-department]:checked')].map(e=>e.dataset.owningDepartment):(prior.length?prior:(state.departmentContext?.member_department_ids?.length?state.departmentContext.member_department_ids:state.departmentContext?.department_ids?.length===1?state.departmentContext.department_ids:[]));}
    function newList(){const key=`manual-${uid()}`;const el=dialog('Create a call list',field('List name','title','','text','required maxlength="180"')+area('Description','description')+departmentFields(),async data=>{await request('call-lists',{...data,key,department_ids:selectedDepartments(el)});await load();},{submit:'Create list'});}
    async function editList(column){if(!column)return;const people=(await request('voice/people')).people||[];
      const el=dialog('Call list settings',field('List name','title',column.title,'text','required')+area('Description','description',column.description||'')+select('Status','status',['active','archived'],column.status||'active')+departmentFields(column.metadata?.department_ids||[])+
        `<fieldset><legend>${(globalThis.PlatformLanguage?.htmlText("comms","m_4339fa0422c9b9","Assigned teammates") ?? "Assigned teammates")}</legend><p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_fac24432acbb6b","Leave unselected to use the list’s role access.") ?? "Leave unselected to use the list’s role access.")}</p>${String(people.map(p=>`<label class="fmcm-check"><input type="checkbox" data-assignee="${esc(p.id)}" ${(column.assigned_user_ids||[]).includes(p.id)?'checked':''}>${esc(p.name)}</label>`).join(''))}</fieldset><button type="button" data-advanced-list>${(globalThis.PlatformLanguage?.htmlText("comms","m_5c2f38d18a2962","Role access and follow-up rules") ?? "Role access and follow-up rules")}</button>`,
        async data=>{await request('call-lists',{...data,key:column.key||column.id,department_ids:selectedDepartments(el,column.metadata?.department_ids||[]),assigned_user_ids:[...el.querySelectorAll('[data-assignee]:checked')].map(e=>e.dataset.assignee)});await load();});
      el.querySelector('[data-advanced-list]').onclick=()=>{el.close();el.remove();ui.navigate({tab:'company_settings',sub:'calls',settingsEntity:`call-list:${column.key||column.id}`});};
    }
    function addEntry(key){const operation=uid();const el=dialog('Add a contact to this list',field('Name','name','','text','required')+field('Phone number','phone','','tel','required')+field('Reason for calling','title','','text','required')+ui.projectField(),async data=>{await request(`call-lists/${encodeURIComponent(key)}/entries`,{...data,operation_id:operation});await load();},{submit:'Add to list'});ui.bindProjectPicker(el);}
    function newFollowUp(){const operation=uid();const el=dialog('Create follow-up',field('What needs to happen?','title','','text','required')+field('Due at (your local time)','due_at','','datetime-local','required')+select('Channel','channel',['call','email','sms'])+field('Phone number','phone','','tel')+ui.projectField(options.projectId||'')+departmentFields(),async data=>{await request('follow-ups',{...data,department_ids:selectedDepartments(el),due_at:new Date(data.due_at).toISOString(),timezone:Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone,operation_id:operation});await load();},{submit:'Create follow-up'});ui.bindProjectPicker(el,options.projectId||'');}
    function snooze(id){dialog('Reschedule follow-up',field('New due date (your local time)','due_at','','datetime-local','required'),async data=>{await request(`follow-ups/${encodeURIComponent(id)}/actions`,{action:'snooze',due_at:new Date(data.due_at).toISOString()});await load();});}
    /** Call scripts are the organization's `call` flows. */
    async function callScripts(){
      const flows=window.FirstMateFlows;if(!flows?.api)return {scripts:[],can_edit:false};
      const result=await flows.api('/flows');
      return {scripts:(result.flows||[]).filter(f=>f.kind==='call'&&!f.archived),can_edit:!!result.can_edit};
    }
    /**
     * Call scripts are workflows (comms/calls/script-workflows.ts): this view is Templates' workflows list and editor with
     * only call scripts in it (documents/studio.js, embed collection call_script). Scripts that were flows before become
     * workflows the first time someone who may edit them opens it.
     */
    async function mountScripts(host){
      state.scriptsHandle={setActive(){},destroy(){}};
      host.innerHTML=`<div class="fmcm-empty" role="status">${esc(globalThis.PlatformLanguage?.text("comms","call_scripts_loading","Loading call scripts…") ?? "Loading call scripts…")}</div>`;
      try{
        const app=await window.FirstMateEmbeddableApps?.prepare?.('documents.studio');
        if(state.disposed)return;
        if(typeof app?.mount!=='function')throw new Error('The script editor did not load.');
        await convertFlowScripts().catch(error=>console.warn('Call scripts could not be converted',error));
        if(state.disposed)return;
        host.innerHTML='';
        state.scriptsHandle=app.mount({root:host,panelRoot:host,roots:{main:host},orgId:ui.org(),instanceId:'call-scripts',params:{embed:{collection:'call_script',
          // GP-708: an open script takes the whole space, the header included, as a workspace does in Templates; its own
          // row has the way back to the list.
          onEditing(open){state.scriptOpen=!!open;root.firstElementChild?.classList.toggle('is-script-open',!!open&&state.view==='scripts');}}}})||{};
        if(state.openScriptId){state.scriptsHandle.open?.(state.openScriptId);state.openScriptId='';}
      }catch(error){state.scriptsHandle=null;host.innerHTML=empty('Call scripts could not load',error.message||'');}
    }
    /** A call script made in the flow editor (a `call` flow no workflow compiled) becomes a call script workflow under its id. */
    async function convertFlowScripts(){
      // The flow library loads when something first needs it (docs/architecture/lazy-apps.md).
      const flows=window.FirstMateFlows||await Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateFlows')).catch(()=>null)||window.FirstMateFlows,docs=window.DocumentsAPI,editor=window.FMWorkflowEditor;
      if(!flows?.api||!docs?.workflows||!editor?.stepFromLines)return;
      const [list,scripts]=await Promise.all([flows.api('/flows'),docs.workflows.list(ui.org(),{purpose:'call_script'})]);
      if(!list?.can_edit||!scripts?.can_edit)return;
      const made=new Set((scripts.workflows||[]).map(w=>String(w.id)));
      for(const head of (list.flows||[]).filter(f=>f.kind==='call'&&!f.archived&&!made.has(String(f.id)))){
        const flow=(await flows.api(`/flows/${encodeURIComponent(head.id)}?latest=1`).catch(()=>null))?.flow;
        const def=flow?.definition;
        if(!def||def.metadata?.call_script_workflow)continue;
        const id=String(head.id).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'').slice(0,96);
        if(made.has(id))continue;
        const INPUT={text:'text',paragraph:'text',number:'number',money:'currency',percent:'percent',date:'date',select:'select',multi:'multi_select',yes_no:'boolean',phone:'text',email:'text',address:'text'};
        const item=(block,kind)=>({kind,label:block.label||block.key,...(block.input==='paragraph'?{presentation:{multiline:true}}:{}),writes:`params.${String(block.key||block.id).replace(/[^A-Za-z0-9_]/g,'_')}`,required:block.required===true,
          ...(block.placeholder?{placeholder:block.placeholder}:{}),...(block.description?{description:block.description}:{}),
          ...((block.options||[]).length?{options:block.options.map(o=>({value:String(o.value??o.id),label:o.label||String(o.id)}))}:{})});
        const lines=block=>block.kind==='say'||block.kind==='note'?(block.text?[{say:block.text}]:[])
          :block.kind==='ask'?[{item:item(block,INPUT[block.input]||'text')}]
          :block.kind==='choice'?[{item:item(block,'select')}]
          :block.kind==='group'?(block.blocks||[]).flatMap(lines):[];
        // The flow's steps in the order a call meets them (from its start), then any it never reaches.
        const byId=new Map((def.steps||[]).map(step=>[step.id,step])),order=[];
        for(let at=def.start;at&&byId.has(at)&&!order.includes(at);){order.push(at);const next=byId.get(at).next;at=typeof next==='string'?next:'';}
        for(const step of def.steps||[])if(!order.includes(step.id))order.push(step.id);
        const steps=order.map(stepId=>byId.get(stepId)).map(step=>editor.stepFromLines({id:step.id,title:step.title||'',lines:(step.blocks||[]).flatMap(lines)}));
        await docs.workflows.create(ui.org(),{purpose:'call_script',id,name:def.name||head.name||'Call script',description:def.description||'',
          definition:{schema_version:1,name:def.name||head.name||'Call script',contract:{params:{},outputs:{}},steps}});
        // Published under another id: the old flow stops being offered in calls.
        if(id!==String(head.id))await flows.api(`/flows/${encodeURIComponent(head.id)}/archive`,{method:'POST',body:{archived:true}}).catch(()=>null);
        made.add(id);
      }
    }
    /** Opens a script: in Call scripts for whoever may edit them, else plays its published version in preview. */
    async function openScript(id){
      if(!id)return;
      if(state.canEditScripts&&!options.projectId&&!options.standalone){state.openScriptId=id;if(state.scriptsHandle?.open){state.scriptsHandle.open(id);state.openScriptId='';}nav('scripts');return;}
      // The flow editor waits until one opens (docs/architecture/lazy-apps.md); if it cannot load, the preview below.
      const result=await window.FirstMateFlows.api(`/flows/${encodeURIComponent(id)}${state.canEditScripts?'?latest=1':''}`);
      const el=dialog(result.flow.name,'<div data-flow-preview></div>',async()=>{},{submit:'Close'});
      window.FirstMateFlows.preview(el.querySelector('[data-flow-preview]'),result.flow.definition);
    }
    function phoneMenu(){
      const el=dialog('Your phone',`<p>Calls connect when you place them. Take incoming calls to have customers' calls ring here while this page is open.</p><div class="fmcm-actions"><button type="button" data-menu="open">Open phone</button><button type="button" data-menu="availability">${phone.takingCalls?'Stop taking calls':'Take incoming calls'}</button><button type="button" data-menu="devices">Audio devices</button><button type="button" data-menu="setup">Phone setup</button></div><p data-menu-error role="alert"></p>`,null);
      el.querySelectorAll('[data-menu]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{if(button.dataset.menu==='setup')openSettings('setup');else if(button.dataset.menu==='availability')await phone.availability(!phone.takingCalls);else await phone[button.dataset.menu]();el.close();el.remove();updatePhone();}catch(error){el.querySelector('[data-menu-error]').textContent=error.message;button.disabled=false;}});
    }
    function check(title,name,checked){return `<label class="fmcm-check"><input type="checkbox" name="${name}" ${checked?'checked':''}><span>${esc(title)}</span></label>`;}
    function renderSetup(){
      const status=state.status||{},s=status.settings||{},e=status.environment||{},numbers=status.numbers||[];
      const people=[...(status.people||[])].sort((a,b)=>{const ai=(s.agent_user_ids||[]).indexOf(a.id),bi=(s.agent_user_ids||[]).indexOf(b.id);return (ai<0?999:ai)-(bi<0?999:bi);});
      const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
      state.host.innerHTML=`<div class="fmcm-settings">${String(toolbar('Phone setup'))}
      <section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_27a74827c916e1","Optional phone service") ?? "Optional phone service")}</h3><p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_488f31dde12aa2","Call lists, notes, scripts, and follow-ups work with any phone. FirstMate phone adds browser calling through Telnyx.") ?? "Call lists, notes, scripts, and follow-ups work with any phone. FirstMate phone adds browser calling through Telnyx.")}</p>
      <div class="fmcm-actions"><span class="fmcm-pill ${String(e.mode==='live'?'good':'warn')}">${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_c491c358e0bb9e",`Server voice: ${v2}`,{v2}) ?? `Server voice: ${v2}`)(esc(e.mode||'disabled'))}</span>${String(e.api_key_configured!==undefined?`<span class="fmcm-pill ${e.api_key_configured?'good':'warn'}">${((v1) => globalThis.PlatformLanguage?.htmlText("comms","m_7e2b833eb93e72",`API key ${v1}`,{v1}) ?? `API key ${v1}`)(e.api_key_configured?'configured':'missing')}</span><span class="fmcm-pill ${e.webhook_key_configured&&e.public_https?'good':'warn'}">${((v3) => globalThis.PlatformLanguage?.htmlText("comms","m_c44348f334815f",`Webhook ${v3}`,{v3}) ?? `Webhook ${v3}`)(e.webhook_key_configured&&e.public_https?'ready':'needs configuration')}</span>`:'')}</div>
      <p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_4d6f9a4a1b8c1e","Preparing voice creates an isolated application, outbound policy, and staff connection. Connecting a number changes its voice route and preserves SMS.") ?? "Preparing voice creates an isolated application, outbound policy, and staff connection. Connecting a number changes its voice route and preserves SMS.")}</p><button data-action="provision">${((v4) => globalThis.PlatformLanguage?.htmlText("comms","m_53a2809d14da3c",`${v4} Prepare Telnyx voice`,{v4}) ?? `${v4} Prepare Telnyx voice`)(icon('wand-magic-sparkles'))}</button></section>
      <section><h3>My default number</h3>${select('Use this line for calls and texts','default_number',[['','Company main'],...numbers.filter(n=>n.status==='active'&&(!n.assigned_user_id||n.assigned_user_id===ui.user())).map(n=>[n.phone_number,`${n.assigned_user_id?'My line':'Company main'} · ${n.label||n.phone_number} (${n.phone_number})`])],status.default_number||'')}<button type="button" data-save-default>Save my default</button><p class="fmcm-help" data-default-error role="alert" hidden></p></section>
      <section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_0c1a17bbc88885","Business numbers") ?? "Business numbers")}</h3>${String(numbers.length?numbers.map(n=>`<div class="fmcm-list-item"><div class="fmcm-item-text"><strong>${esc(n.label||n.phone_number)}</strong><small>${esc(n.phone_number)} · ${esc(n.assigned_user_id?(status.people||[]).find(p=>p.id===n.assigned_user_id)?.name||'Assigned line':'Company main')}</small></div><span class="fmcm-pill">${esc(n.status)}</span>${n.status==='active'?`<button data-action="assign-number" data-id="${esc(n.phone_number)}">Assign</button><button data-action="disconnect-number" data-id="${esc(n.phone_number)}">${(globalThis.PlatformLanguage?.htmlText("comms","m_48df9cc7d2597f","Disconnect voice") ?? "Disconnect voice")}</button>`:''}</div>`).join(''):`<p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_f40a10e6605e49","Connect an existing Telnyx number owned by your organization.") ?? "Connect an existing Telnyx number owned by your organization.")}</p>`)}<button data-action="bind-number">${((v6) => globalThis.PlatformLanguage?.htmlText("comms","m_1f6adeba252673",`${v6} Connect a number`,{v6}) ?? `${v6} Connect a number`)(icon('plus'))}</button></section>
      <form data-settings><section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_1557d518038c80","Routing and availability") ?? "Routing and availability")}</h3><div class="fmcm-form-grid">${String(field('Timezone','timezone',s.timezone||Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone))}${String(select('Ring order','routing',['longest_idle','sequential'],s.routing))}</div>
      <fieldset><legend>${(globalThis.PlatformLanguage?.htmlText("comms","m_1a7cb5c6971e74","Incoming call team") ?? "Incoming call team")}</legend><p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_d6ca65bdf8533e","Select the teammates who receive calls. Leave all unselected to include every available phone in the number’s branch. Arrow order applies to sequential routing.") ?? "Select the teammates who receive calls. Leave all unselected to include every available phone in the number’s branch. Arrow order applies to sequential routing.")}</p><div>${String(people.map(p=>`<div class="fmcm-actions" data-agent-row><label class="fmcm-check" style="flex:1"><input type="checkbox" data-ring-agent="${esc(p.id)}" ${(s.agent_user_ids||[]).includes(p.id)?'checked':''}>${esc(p.name)}</label><button type="button" data-action="agent-up" aria-label="${((v3) => globalThis.PlatformLanguage?.htmlText("comms","m_87b6348e540fe4",`Move ${v3} earlier`,{v3}) ?? `Move ${v3} earlier`)(esc(p.name))}">${icon('arrow-up')}</button><button type="button" data-action="agent-down" aria-label="${((v5) => globalThis.PlatformLanguage?.htmlText("comms","m_652b4c40c034df",`Move ${v5} later`,{v5}) ?? `Move ${v5} later`)(esc(p.name))}">${icon('arrow-down')}</button></div>`).join(''))}</div></fieldset>
      <h4>${(globalThis.PlatformLanguage?.htmlText("comms","m_2d7d6bdd2a2ecc","Business hours") ?? "Business hours")}</h4><p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_70f52158fab20d","Closed days use your fallback. Times use the organization timezone.") ?? "Closed days use your fallback. Times use the organization timezone.")}</p>${String(weekdays.map((day,i)=>{const h=(s.business_hours||[]).find(h=>h.day===i);return `<div class="fmcm-actions" style="margin-bottom:8px"><label class="fmcm-check" style="min-width:110px"><input type="checkbox" name="day_${i}" ${h?'checked':''}>${day}</label><input aria-label="${((v3) => globalThis.PlatformLanguage?.htmlText("comms","m_dafd667b9462d6",`${v3} opening time`,{v3}) ?? `${v3} opening time`)(day)}" type="time" name="open_${i}" value="${h?.open||'08:00'}"><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_e39395bde94565","to") ?? "to")}</span><input aria-label="${((v6) => globalThis.PlatformLanguage?.htmlText("comms","m_71fcc7bfe28d9c",`${v6} closing time`,{v6}) ?? `${v6} closing time`)(day)}" type="time" name="close_${i}" value="${h?.close||'17:00'}"></div>`;}).join(''))}
      ${String(area('Closed dates (YYYY-MM-DD, one per line)','holidays',(s.holidays||[]).join('\n')))}${String(area('Greeting','greeting',s.greeting||''))}
      <div class="fmcm-form-grid">${String(select('When nobody answers','fallback',['voicemail','forward'],s.fallback))}${String(field('Forwarding number (international format)','overflow_number',s.overflow_number||'','tel'))}</div>${String(area('Voicemail greeting','voicemail_greeting',s.voicemail_greeting||''))}
      <div class="fmcm-form-grid">${String(field('Maximum wait (seconds)','max_wait_seconds',s.max_wait_seconds||60,'number','min="10" max="600"'))}${String(field('Ring each teammate (seconds)','ring_seconds',s.ring_seconds||25,'number','min="10" max="60"'))}</div></section>
      <section><h3>Post-call disposition</h3>${String(check('Require a disposition after each call','require_disposition',s.require_disposition)+field('Time before taking another call (seconds)','wrap_up_seconds',s.wrap_up_seconds??30,'number','min="0" max="300"'))}<p class="fmcm-help">Call notes save automatically. When required, teammates save a call outcome before starting another call.</p></section>
      <section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_19f75324f6cb22","Recording and notes") ?? "Recording and notes")}</h3>${String(check('Allow recording after explicit caller consent','recording_enabled',s.recording_enabled))}${String(check('Transcribe recorded calls','transcription_enabled',s.transcription_enabled))}${String(check('Transcribe voicemails','voicemail_transcription_enabled',s.voicemail_transcription_enabled))}${String(area('Recording permission script','disclosure',s.disclosure||''))}${String(field('Retain recordings and transcripts for (days)','recording_retention_days',s.recording_retention_days||30,'number','min="1" max="365"'))}${String(check('Our organization has reviewed its recording and retention policy','recording_policy_confirmed',s.recording_policy_confirmed))}</section>
      <section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_203ef2fce06a2a","Calling limits and service location") ?? "Calling limits and service location")}</h3><div class="fmcm-form-grid">${String(field('Concurrent calls','max_concurrent_calls',s.max_concurrent_calls||3,'number','min="1" max="25"'))}${String(field('Maximum call length (minutes)','max_call_minutes',s.max_call_minutes||60,'number','min="1" max="180"'))}${String(field('Daily outbound attempts','daily_call_limit',s.daily_call_limit||250,'number','min="1"'))}${String(field('Provider daily spend limit (USD)','daily_spend_limit',s.daily_spend_limit||'25.00','text','pattern="[0-9]+\\.[0-9]{2}"'))}</div>${String(field('Allowed country codes (comma-separated)','allowed_destination_countries',(s.allowed_destination_countries||['US','CA']).join(', ')))}${String(field('Allowed dialing prefixes (comma-separated)','allowed_country_prefixes',(s.allowed_country_prefixes||['+1']).join(', ')))}
      ${String(area('Service location','service_location',s.service_location||''))}
      <p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_465765caadb944","This beta is a business calling workspace. Emergency short codes are blocked; staff must have another phone for emergency calls. A service address here does not provision E911.") ?? "This beta is a business calling workspace. Emergency short codes are blocked; staff must have another phone for emergency calls. A service address here does not provision E911.")}</p>${String(check('Our staff have an alternate emergency phone and understand this limitation','emergency_policy_confirmed',s.emergency_policy_confirmed))}</section>
      <div class="fmcm-savebar">${String(check('Enable FirstMate phone','enabled',s.enabled))}<button type="button" class="fmcm-primary" data-action="save-settings">${(globalThis.PlatformLanguage?.htmlText("comms","m_ebb3dc9393fdde","Save phone settings") ?? "Save phone settings")}</button></div></form>
      <section style="margin-top:20px"><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_193eea3f642d34","Check this device") ?? "Check this device")}</h3><p class="fmcm-help">${(globalThis.PlatformLanguage?.htmlText("comms","m_8054d5573d66db","Test microphone access, WebRTC connectivity, latency, jitter, and packet loss. Run this on each device and after changing networks. A download speed alone cannot establish call quality.") ?? "Test microphone access, WebRTC connectivity, latency, jitter, and packet loss. Run this on each device and after changing networks. A download speed alone cannot establish call quality.")}</p><div class="fmcm-actions"><button data-action="devices">${((v33) => globalThis.PlatformLanguage?.htmlText("comms","m_5f5f009b9554cf",`${v33} Audio devices`,{v33}) ?? `${v33} Audio devices`)(icon('headphones'))}</button><button data-action="diagnose">${((v34) => globalThis.PlatformLanguage?.htmlText("comms","m_ffc254959a9da9",`${v34} Run call readiness check`,{v34}) ?? `${v34} Run call readiness check`)(icon('gauge-high'))}</button></div>${String(state.diagnostic?`<p class="fmcm-pill ${state.diagnostic.verdict==='ready'?'good':'warn'}">${esc(label(state.diagnostic.verdict))}</p><p class="fmcm-help">${esc(state.diagnostic.reason)}</p>`:'')}</section></div>`;
      // GP-659: without FirstMate calling (comms.voice) Phone setup keeps only the person's default line, used for texts,
      // and says how calls work instead: from each person's own phone, with call lists, notes, scripts and follow-ups.
      if(status.voice_feature===false){
        state.host.querySelectorAll('.fmcm-settings>section,.fmcm-settings>form').forEach(el=>{if(!el.querySelector('[name=default_number]'))el.hidden=true;});
        state.host.querySelector('.fmcm-settings>section:not([hidden])')?.insertAdjacentHTML('beforebegin',`<div class="fmcc-notice" data-voice-off><strong>FirstMate calling is off.</strong> Call lists, call notes, scripts and follow-ups work from each person's own phone. To call from the browser on company numbers, turn on FirstMate Calling under Communications in Settings › Apps.</div>`);
      }
      const connection=state.host.querySelector('.fmcm-settings>section');
      if(connection){
        connection.querySelector('h3').textContent=s.enabled?'Your phone service':'Connect your business phone';
        const help=connection.querySelector('.fmcm-help');if(help)help.textContent=s.enabled?'Manage your business line and how your team handles calls.':'Set up browser calling for your team. Call lists, scripts, and notes are available while you get connected.';
        const details=document.createElement('details');details.className='fmcm-connection-details';details.innerHTML='<summary>Connection details</summary>';
        [...connection.children].filter(el=>el.matches('.fmcm-actions')||el.matches('.fmcm-help')&&el!==help).forEach(el=>details.append(el));
        connection.append(details);
        const prepare=connection.querySelector('[data-action=provision]');if(prepare){prepare.classList.add('fmcm-primary');prepare.innerHTML=icon('phone')+' '+(s.enabled?'Check phone connection':'Prepare phone connection');if(status.development?.onboarded)prepare.hidden=true;}
        if(status.development?.onboarded)state.host.querySelectorAll('[data-action=bind-number],[data-action=disconnect-number],[data-action=assign-number]').forEach(el=>el.hidden=true);
      }
      void Portal.PhoneTray?.developmentSetup(state.host.querySelector('.fmcm-settings'),(_development,completed)=>{if(completed)void load();});
      state.host.querySelector('[data-save-default]').onclick=async event=>{event.target.disabled=true;const error=state.host.querySelector('[data-default-error]');error.hidden=true;try{await request('voice/default-number',{phone_number:state.host.querySelector('[name=default_number]').value},'PUT');await phone.refreshStatus();Portal.ui?.showToast?.('Phone','Default number saved',true);}catch(err){error.textContent=err.message;error.hidden=false;}finally{event.target.disabled=false;}};
      if(status.health){const h=status.health;state.host.querySelector('.fmcm-settings').insertAdjacentHTML('beforeend',`<section><h3>${(globalThis.PlatformLanguage?.htmlText("comms","m_ee829779b54061","Voice health") ?? "Voice health")}</h3><p class="fmcm-pill ${String(h.healthy?'good':'warn')}">${String(h.healthy?'No operations need attention':'Operations need attention')}</p><p class="fmcm-help">${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_cf30e8806ef1f1",`${v2} operations pending. Usage below is the provider’s reported cost for the last 24 hours.`,{v2}) ?? `${v2} operations pending. Usage below is the provider’s reported cost for the last 24 hours.`)(h.pending?.count||0)}</p>${String((h.usage_last_24_hours||[]).map(u=>`<p>${((v0,v1,v2) => globalThis.PlatformLanguage?.htmlText("comms","m_bb149956784ab5",`${v0} ${v1} · ${v2} billed legs`,{v0,v1,v2}) ?? `${v0} ${v1} · ${v2} billed legs`)(esc(u.currency||'Currency unavailable'),Number(u.reported_amount).toFixed(4),u.legs)}</p>`).join(''))}${String((h.resources||[]).map(r=>`<p class="fmcm-error">${esc(label(r.kind))}: ${esc(label(r.status))}</p>`).join(''))}${String((h.attention||[]).map(j=>`<div class="fmcm-list-item"><div class="fmcm-item-text"><strong>${esc(label(j.kind))}</strong><small>${esc(label(j.state))} · ${esc(date(j.updated_at))}</small></div>${j.call_id?`<button data-action="open-call" data-id="${esc(j.call_id)}">${(globalThis.PlatformLanguage?.htmlText("comms","m_375702deaa1da5","Review call") ?? "Review call")}</button>`:''}</div>`).join(''))}</section>`);}
      if(status.permissions?.manage===false){state.host.querySelectorAll('[data-settings] input,[data-settings] textarea,[data-settings] select,[data-settings] button,[data-action=provision],[data-action=bind-number],[data-action=disconnect-number],[data-action=assign-number]').forEach(el=>{el.disabled=true;el.title=(globalThis.PlatformLanguage?.text("comms","m_975950db9a76be","A communications manager manages organization phone settings.") ?? "A communications manager manages organization phone settings.");});}
    }
    async function saveSettings(){const form=root.querySelector('[data-settings]');if(!form.reportValidity())return;const data=Object.fromEntries(new FormData(form)),s={...state.status.settings};
      for(const key of ['timezone','routing','greeting','voicemail_greeting','fallback','overflow_number','disclosure','service_location','daily_spend_limit'])s[key]=data[key];
      for(const key of ['max_wait_seconds','ring_seconds','wrap_up_seconds','recording_retention_days','max_concurrent_calls','max_call_minutes','daily_call_limit'])s[key]=Number(data[key]);
      s.agent_user_ids=[...form.querySelectorAll('[data-ring-agent]:checked')].map(el=>el.dataset.ringAgent);
      for(const key of ['require_disposition','enabled','recording_enabled','transcription_enabled','voicemail_transcription_enabled','recording_policy_confirmed','emergency_policy_confirmed'])s[key]=data[key]==='on';
      s.business_hours=Array.from({length:7},(_,day)=>({day,open:data[`open_${day}`],close:data[`close_${day}`]})).filter(h=>data[`day_${h.day}`]==='on');
      s.holidays=String(data.holidays||'').split('\n').map(v=>v.trim()).filter(Boolean);s.allowed_destination_countries=String(data.allowed_destination_countries).split(',').map(v=>v.trim().toUpperCase()).filter(Boolean);s.allowed_country_prefixes=String(data.allowed_country_prefixes).split(',').map(v=>v.trim()).filter(Boolean);
      await request('voice/settings',s,'PUT');await load();Portal.ui?.showToast?.((globalThis.PlatformLanguage?.text("comms","m_2a6c715b7c1f1e","Phone settings saved") ?? "Phone settings saved"),(globalThis.PlatformLanguage?.text("comms","m_a2757124592ffb","Your routing and recording settings are updated.") ?? "Your routing and recording settings are updated."),true);
    }
    function bindNumber(){dialog('Connect a business number',select('Telnyx number from your SMS setup','phone_number',[['','Choose an owned number'],...(state.status?.available_numbers||[]).map(n=>[n,n])])+field('Label','label','Main office')+field('Branch ID','branch_id',window.__APP?.branchId||'default')+select('Assign to','assigned_user_id',[['','Company main'],...(state.status?.people||[]).map(p=>[p.id,p.name])])+check('Replace this number’s existing voice route, if it has one','confirm_routing_change',false),async data=>{if(!data.phone_number)throw new Error('Choose an organization-owned number. Add one in SMS setup if this list is empty.');await request('voice/numbers',{...data,confirm_routing_change:data.confirm_routing_change==='on'});await load();},{submit:'Connect voice'});}
    function assignNumber(number){const current=(state.status?.numbers||[]).find(n=>n.phone_number===number);dialog('Assign business line',select('Line owner','assigned_user_id',[['','Company main'],...(state.status?.people||[]).map(p=>[p.id,p.name])],current?.assigned_user_id||''),async data=>{await request(`voice/numbers/${encodeURIComponent(number)}/assignment`,{assigned_user_id:data.assigned_user_id},'PUT');await load();},{submit:'Save assignment'});}
    function disconnectNumber(number){dialog('Disconnect voice',`<p>${((v0) => globalThis.PlatformLanguage?.htmlText("comms","m_fce6f5da417d22",`Restore the previous voice route for ${v0}? SMS and number ownership are preserved.`,{v0}) ?? `Restore the previous voice route for ${v0}? SMS and number ownership are preserved.`)(esc(number))}</p>`,async()=>{await request(`voice/numbers/${encodeURIComponent(number)}`,undefined,'DELETE');await load();},{submit:'Disconnect voice'});}
    const onNext=async event=>{if(!state.lastEntry||state.lastEntry!==event.detail.entry_id)return;if(event.detail.skip)state.skipped.add(event.detail.entry_id);state.columns=(await request('call-lists/queue')).columns||[];if(state.view==='lists')render();const tasks=state.columns.find(c=>c.id===state.listId)?.tasks||[],entry=tasks.find(t=>t.ready&&!state.skipped.has(t.id)&&t.id!==event.detail.entry_id);if(entry)await openEntry(entry);else{state.lastEntry='';Portal.CallTray?.listDone?.(event.detail.entry_id);Portal.navigation?.replace?.({customerCall:null,communicationsEntry:null});}};
    const onSession=()=>{if(!state.disposed&&(state.error||state.sessionScope!==`${ui.org()}:${ui.user()}`))void load();};
    window.addEventListener('fm:platform-session:updated',onSession);
    // GP-676: the agent set texting up beside this page (the setup it opened had already handed over): draw what is on now.
    const onSetup=()=>{if(!state.disposed)void load(false,true);};window.addEventListener('fm:comms:setup-changed',onSetup);
    window.addEventListener('fm:customer-calls:next',onNext);window.addEventListener('fm:customer-calls:changed',updatePhone);
    const onLayout=()=>{if(options.projectId)return;root.querySelectorAll('.fmcm>:is([data-app-header],app-tab-strip)').forEach(el=>el.remove());root.querySelector('.fmcm').insertAdjacentHTML('afterbegin',header());if(centerAlone){const before=state.centerMode;pinnedCenterMode(state);state.centerTabs='';if(before!==state.centerMode){state.centerCursor='';void load();}else if(state.view==='center')render();}if(!options.standalone)nav(chrome.resolve('communications',route().communicationsView),true);};
    window.addEventListener('fm:app-placements:updated',onLayout);
    window.addEventListener('fm:app-subviews:updated',onLayout);
    let active=true,ticks=0;
    // GP-81: a refresh never starts over a load still on its way (a slow answer would be dropped every 5 s, forever).
    const timer=setInterval(()=>{ticks++;if(active&&!state.disposed&&!state.loading&&!document.hidden&&!root.contains(document.activeElement)&&state.view!=='inbox'&&(state.view==='center'||ticks%6===0))void load(false,true);},5000);
    nav(state.view,true);
    if(!options.projectId&&!options.standalone&&SETTINGS_TABS.some(tab=>tab.id===route().communicationsView))nav(route().communicationsView,true);
    function search(query){query=String(query||'');if(query===state.query)return;state.query=query;state.cursor='';clearTimeout(state.searchTimer);state.searchTimer=setTimeout(()=>{if(!state.disposed)void load(false,true);},240);}
    return {refresh:load,search,redraw(){if(!state.disposed&&state.view==='history')render();},setActive(value){active=!!value;if(active&&state.view==='inbox')state.inboxHandle?.activate?.();},destroy(){if(phone.dialer?.active)phone.pauseDialer('Automatic dialing paused when you left the workspace.');window.removeEventListener('fm:app-placements:updated',onLayout);window.removeEventListener('fm:app-subviews:updated',onLayout);state.disposed=true;state.sequence++;state.settingsWindow?.close();clearInterval(timer);clearTimeout(state.searchTimer);clearTimeout(state.changeTimer);state.inboxHandle?.destroy?.();state.scriptsHandle?.destroy?.();instances.delete(state);root.removeEventListener('click',onClick);root.removeEventListener('input',onInput);root.removeEventListener('change',onChange);window.removeEventListener('fm:platform-session:updated',onSession);window.removeEventListener('fm:comms:setup-changed',onSetup);window.removeEventListener('fm:customer-calls:next',onNext);window.removeEventListener('fm:customer-calls:changed',updatePhone);}};
  }
  Portal.navigation?.registerHandler?.('communications-workspace',{priority:420,apply:route=>{for(const state of instances){
    // A Call Center sub-tab (pinned, or from the Apps menu) switches the open Call Center's view.
    if(state.options.standalone==='center'&&!state.options.projectId&&route.tab==='chat.center'&&CENTER_MODES.includes(route.centerMode)&&route.centerMode!==state.centerMode){const before=state.centerMode;state.centerMode=route.centerMode;pinnedCenterMode(state);if(state.centerMode!==before){state.centerCursor='';void state.load();}continue;}
    if(state.options.projectId||state.options.standalone)continue;if(route.tab!=='chat')continue;const target=route.communicationsView||window.AppChrome.resolve('communications');if(target!==state.view)state.nav(target,true);else if(target==='lists'&&route.communicationsEntry&&route.communicationsEntry!==phone.currentEntry)void state.load();}}});
  Portal.CommunicationsWorkspace={mount};
})();
