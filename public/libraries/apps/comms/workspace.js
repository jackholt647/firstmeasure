/* Calls in Communications (GP-749): the views Communications draws under its own header. Nothing here has a header or a
 * title of its own.
 *
 *   Portal.CommunicationsWorkspace
 *     mountView(root, 'lists' | 'manager', options)  a view -> { destroy, update(options), context(), refresh() }
 *     mountCall(root, { callId, projectId, onBack, onChange, callBack })  one call, for a conversation pane
 *     mountScripts(root, { onEditing })              call scripts, for a settings window
 *     callBack({ call | callId, projectId })         opens the call panel for whoever that call was with
 *     canManage()                                    whether Manager view shows (window event fm:comms:manager-changed)
 *     resolveRoute(route)                            what an older link opens: { view, inboxView?, entry? }
 *     mount(root, options)                           the older shell (header, tabs, a project's Calls), over the same views
 *
 * docs/architecture/communications-calls.md. The call itself is the call panel (call-tray.js, calling-runtime.js): these
 * views open it and never draw call controls. Everything works without FirstMate calling (comms.voice): the panel logs a
 * call made on the person's own phone, and what needs our phone (automatic dialing, Manager view) is not shown.
 */
(function(){
  'use strict';
  const Portal=window.Portal=window.Portal||{};
  if(Portal.CommunicationsWorkspace)return;
  const ui=Portal.CommunicationsUI,phone=Portal.CustomerPhone;
  const {esc,request,uid,icon,label,date,dialog}=ui;
  const t=(key,fallback,values)=>{const out=globalThis.PlatformLanguage?.text?.('comms',key,fallback,values)??fallback;return values?String(out).replace(/\{(\w+)\}/g,(whole,name)=>values[name]??whole):String(out);};
  const LIVE=new Set(['agent_connecting','dialing','ringing','queued','connected','held']);
  const TERMINAL=new Set(['ended','canceled','failed','busy','no_answer','rejected']);
  const FIXABLE=['Missing phone number','Invalid phone number'];
  const reduced=()=>{try{return matchMedia('(prefers-reduced-motion:reduce)').matches;}catch{return false;}};
  const clean=value=>String(value??'').trim();
  const route=()=>Portal.navigation?.read?.()||{};
  const formatPhone=value=>Portal.PhoneTray?.formatPhone?.(value)||clean(value);
  const notify=message=>ui.notice?ui.notice(message):undefined;
  const scope=()=>`${ui.org()}:${ui.user()}`;
  const canSupervise=status=>['manage','monitor','whisper','barge','takeover'].some(key=>status?.permissions?.[key]);
  const initials=name=>{const parts=clean(name).split(/\s+/).filter(part=>/\p{L}/u.test(part));return parts.length?(parts[0][0]+(parts.length>1?parts.at(-1)[0]:'')).toUpperCase():'';};
  const avatar=(name,extra='')=>`<span class="fmcv-avatar${extra}" aria-hidden="true">${esc(initials(name))||icon('user')}</span>`;

  Portal.navigation?.registerSchema?.('communicationsEntry',{history:'push',scopes:[{tab:'chat'}]});

  // ── Shared pieces ────────────────────────────────────────────────────────────────────────────────────────────────
  const clock=seconds=>{const value=Math.max(0,Math.floor(seconds)),h=Math.floor(value/3600),m=Math.floor(value%3600/60),s=String(value%60).padStart(2,'0');return h?`${h}:${String(m).padStart(2,'0')}:${s}`:`${m}:${s}`;};
  const DAY=/^(\d{4})-(\d{2})-(\d{2})$/;
  const asDate=value=>{const day=DAY.exec(clean(value));return day?new Date(+day[1],+day[2]-1,+day[3]):new Date(value);};
  const sameDay=(a,b)=>a.toDateString()===b.toDateString();
  /** A day without a time is that day anywhere; one with a time is shown in the person's own. */
  function dayParts(value){
    const at=asDate(value);if(!Number.isFinite(+at))return ['',''];
    const now=new Date(),tomorrow=new Date(now);tomorrow.setDate(now.getDate()+1);
    const day=sameDay(at,now)?t('calls_today','Today'):sameDay(at,tomorrow)?t('calls_tomorrow','Tomorrow'):at.toLocaleDateString([],{month:'short',day:'numeric',...(at.getFullYear()!==now.getFullYear()?{year:'numeric'}:{weekday:'short'})});
    return [day,DAY.test(clean(value))?'':`, ${at.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}`];
  }
  const dayText=value=>dayParts(value).join('');
  /** The same with its time apart: a narrow row shows the day alone. */
  const dayChip=value=>{const [day,time]=dayParts(value);return `<span>${esc(day)}${time?`<span class="fmcv-time">${esc(time)}</span>`:''}</span>`;};
  function overdue(entry){if(!entry.due_at||entry.upcoming)return false;const today=new Date();today.setHours(0,0,0,0);return asDate(entry.due_at)<today;}
  function paint(host,html){const patch=window.PlatformUI?.patchChildren;if(patch)patch(host,html,{key:node=>node.dataset?.row||null});else host.innerHTML=html;}
  /** Rows that leave a list close before the list is patched; new ones open (`fmcv-in`). A different list is drawn at once. */
  async function paintRows(host,html,still){
    if(!still||reduced()||!host.animate){paint(host,html);return;}
    const next=document.createElement('template');next.innerHTML=html;
    const keep=new Set([...next.content.querySelectorAll('[data-row]')].map(row=>row.dataset.row)),had=new Set();
    const leaving=[...host.querySelectorAll(':scope>[data-row]')].filter(row=>{had.add(row.dataset.row);return !keep.has(row.dataset.row);}).slice(0,8);
    const ticket=host.__fmcvPaint=(host.__fmcvPaint||0)+1;
    if(leaving.length)await Promise.all(leaving.map(row=>{const height=row.offsetHeight;row.style.overflow='hidden';return row.animate([{height:`${height}px`,opacity:1},{height:'0px',opacity:0}],{duration:170,easing:'ease'}).finished.catch(()=>{});}));
    if(ticket!==host.__fmcvPaint||!host.isConnected)return;
    paint(host,html);
    if(had.size)host.querySelectorAll(':scope>[data-row]').forEach(row=>{if(!had.has(row.dataset.row))row.classList.add('fmcv-in');});
  }
  const empty=(name,title,action='')=>`<div class="fmcv-empty" data-row="empty"><span>${icon(name)}</span><strong>${esc(title)}</strong>${action}</div>`;
  const failed=action=>empty('triangle-exclamation',t('calls_failed','Couldn’t load'),`<button type="button" class="fmcv-btn" data-act="${action}">${icon('rotate-right')}<span>${esc(t('calls_retry','Try again'))}</span></button>`);
  const skeleton=rows=>`<div class="fmcv-skeleton" role="status" aria-label="${esc(t('calls_loading','Loading'))}" data-row="skeleton">${'<i></i>'.repeat(rows)}</div>`;
  /** Reveals or hides a block: its height and opacity move both ways. */
  function reveal(el,open){
    if(!el||el.classList.contains('is-open')===open)return;
    el.classList.toggle('is-open',open);el.inert=!open;
  }
  /** A button shows it is working while what it started is slow. */
  async function busy(button,work){if(!button)return work();button.setAttribute('aria-busy','true');button.disabled=true;try{return await work();}finally{button.removeAttribute('aria-busy');button.disabled=false;}}
  /** Runs while the page is looked at; returns what stops it. */
  function poll(ms,run){
    const attention=window.PlatformAttention;if(attention?.every){const watch=attention.every(ms,run,{onShow:true});return ()=>watch?.stop?.();}
    const id=setInterval(()=>{if(!document.hidden)run();},ms);return ()=>clearInterval(id);
  }
  async function confirmed(message,okLabel,title){return window.PlatformUI?.confirm?!!(await window.PlatformUI.confirm(message,{title,okLabel,danger:true})):!!window.confirm(message);}

  // One menu at a time, under its button: a list of actions, or the call lists. It fades both ways, and Escape, a click
  // elsewhere or a scroll under it closes it.
  let menu=null;
  function closeMenu(focus=false){
    if(!menu)return;const {el,button,off}=menu;menu=null;off();
    button.setAttribute('aria-expanded','false');if(focus)button.focus({preventScroll:true});
    el.classList.add('is-closing');el.inert=true;setTimeout(()=>el.remove(),reduced()?0:130);
  }
  function openMenu(button,html,{onPick,wide=false,name=''}={}){
    if(menu?.button===button){closeMenu(true);return;}
    closeMenu();
    const el=document.createElement('div');el.className=`fmcv-menu${wide?' wide':''}`;el.setAttribute('role','menu');el.setAttribute('aria-label',name||button.getAttribute('aria-label')||button.textContent.trim());
    el.innerHTML=html;(button.closest('dialog')||document.body).append(el);
    button.setAttribute('aria-expanded','true');
    const place=()=>{const at=button.getBoundingClientRect(),width=el.offsetWidth,height=el.offsetHeight,view=document.documentElement.clientWidth;
      const left=at.left+width>view-8?at.right-width:at.left,below=at.bottom+6+height<=innerHeight-8||at.top<height+14;
      el.style.left=`${Math.round(Math.max(8,Math.min(left,view-width-8)))}px`;el.style.top=`${Math.round(below?at.bottom+6:at.top-6-height)}px`;el.dataset.above=String(!below);};
    place();
    const items=()=>[...el.querySelectorAll('button:not([disabled]),select')];
    const outside=event=>{if(!el.contains(event.target)&&!button.contains(event.target))closeMenu();};
    const scrolled=event=>{if(!el.contains(event.target)&&event.target.contains?.(button))closeMenu();};
    const key=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)||event.target.matches?.('select'))return;
      const list=items(),index=list.indexOf(document.activeElement);event.preventDefault();
      list[event.key==='Home'?0:event.key==='End'?list.length-1:(index+(event.key==='ArrowDown'?1:-1)+list.length)%list.length]?.focus({preventScroll:false});
    };
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key,true);document.addEventListener('scroll',scrolled,true);window.addEventListener('resize',place);
    menu={el,button,off(){document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key,true);document.removeEventListener('scroll',scrolled,true);window.removeEventListener('resize',place);}};
    el.addEventListener('click',event=>{const picked=event.target.closest('button');if(!picked)return;const stay=picked.dataset.stay!==undefined;if(!stay)closeMenu(true);onPick?.(picked.dataset,picked);});
    (el.querySelector('[aria-checked=true]')||items()[0])?.focus({preventScroll:true});
    return el;
  }
  const menuItem=(act,name,symbol,{danger=false,checked=null,attrs=''}={})=>`<button type="button" role="${checked===null?'menuitem':'menuitemradio'}" data-act="${act}"${checked===null?'':` aria-checked="${checked}"`}${danger?' data-danger':''} ${attrs}>${icon(symbol)}<span>${esc(name)}</span>${checked?icon('check'):''}</button>`;

  /** Opens the call panel for one person or one call: in a project window that window's Call tray, else the call tray. */
  async function openPanel(input,{projectId='',...options}={}){
    if(projectId&&Portal.ProjectCallTray)return Portal.ProjectCallTray.open(input);
    const tray=Portal.CallTray||await Portal.PhoneTray?.ensureCallTray?.();
    return tray?tray.open(input,options):phone.open(input,options);
  }
  async function callBack({call,callId,projectId=''}={}){
    if(!call&&callId)call=(await request(`calls/${encodeURIComponent(callId)}`)).call;
    if(!call)return false;
    return openPanel({project_id:projectId||call.project_id||'',customer_name:call.customer_name||'',customer_number:call.customer_number||'',contact_id:call.contact_id||''},{projectId});
  }

  // Whether Manager view shows: FirstMate calling is on and this person may supervise. Their phone status says so;
  // remembered for the session, so a tab does not appear a moment after the page.
  const managerKey=()=>`firstmate:comms-manager:${scope()}`;
  let managerKnown=null;
  function canManage(){
    if(!ui.voiceOn())return false;
    if(phone?.status?.permissions)return canSupervise(phone.status);
    try{return sessionStorage.getItem(managerKey())==='1';}catch{return false;}
  }
  function noteManager(){
    if(!phone?.status?.permissions)return;
    const may=canManage();try{sessionStorage.setItem(managerKey(),may?'1':'0');}catch{}
    if(managerKnown!==may){managerKnown=may;window.dispatchEvent(new CustomEvent('fm:comms:manager-changed',{detail:{canManage:may}}));}
  }
  managerKnown=canManage();
  window.addEventListener('fm:customer-calls:changed',noteManager);window.addEventListener('fm:app-flags:updated',noteManager);

  // The department a view shows, when the person works in several.
  function departmentSelect(context,selected){
    if(!context?.show_selector)return '';
    return `<label class="fmcv-department"><span class="fmcv-sr">${esc(context.department_label||t('calls_department','Department'))}</span><select data-department><option value="">${esc(t('calls_all_departments','All {name}',{name:(context.departments_label||'departments').toLowerCase()}))}</option>${context.departments.map(d=>`<option value="${esc(d.id)}" ${selected===d.id?'selected':''}>${esc(d.label)}</option>`).join('')}</select></label>`;
  }

  // ── Call lists ───────────────────────────────────────────────────────────────────────────────────────────────────
  // One list picker (a rail when there is room, a menu when there is not), the people in the list, and Start calling.
  // The buttons are the slot comms.lists.toolbar.
  const MODES=[['one','calls_mode_one','One by one','fa-user'],['auto','calls_mode_auto','Auto dial','fa-forward'],['power','calls_mode_power','Power dial','fa-bolt']];
  const modeWords=id=>{const mode=MODES.find(m=>m[0]===id)||MODES[0];return {label:t(mode[1],mode[2]),icon:mode[3]};};
  const LISTS_SLOT='comms.lists.toolbar',listViews=new Map(),listCache=new Map();let viewCount=0;
  const viewOf=context=>listViews.get(context?.comms?.view_id);
  const slotContent=(symbol,text)=>`<i class="fas ${esc(symbol)}" aria-hidden="true"></i><span class="fm-slot-label">${esc(text)}</span>`;
  let slotsReady=false;
  function registerSlots(){
    if(slotsReady||!window.AppSlots?.handler)return;slotsReady=true;
    const act=(id,name,state,extra={})=>window.AppSlots.handler(id,{state:context=>viewOf(context)?.[state]?.()||{hidden:true},run:context=>viewOf(context)?.act(name),...extra});
    act('comms.list_start','start','startState',{content:(_context,item,{label:text,state})=>slotContent(state.symbol||item.icon||'fa-phone',text)});
    act('comms.list_add_person','add','addState');
    act('comms.list_edit','edit','editState');
    window.AppSlots.handler('comms.list_mode',{state:context=>viewOf(context)?.modeState()||{hidden:true},run:(context,_item,event)=>viewOf(context)?.pickMode(event?.target?.closest?.('button')),
      content:(_context,item,{label:text,state})=>slotContent(state.symbol||item.icon||'fa-user',text)});
  }
  function mountLists(root,options){
    registerSlots();
    const id=`lists-${++viewCount}`,state={columns:[],loaded:false,error:'',query:'',listId:'',department:options.departmentId||'',context:null,manage:false,skipped:new Set(),seen:new Set(),lastEntry:'',mode:'one',sequence:0,loading:false,disposed:false,entry:options.entry||''};
    const remember=(key,value)=>{try{if(value===undefined)return sessionStorage.getItem(`firstmate:call-lists:${key}:${scope()}`)||'';sessionStorage.setItem(`firstmate:call-lists:${key}:${scope()}`,value);}catch{}return '';};
    state.listId=options.listId||remember('list');state.mode=MODES.some(m=>m[0]===remember('mode'))?remember('mode'):'one';
    const el=document.createElement('section');el.className='fmcv fmcv-lists';el.dataset.commsView='lists';el.setAttribute('aria-label',t('calls_lists','Call lists'));
    el.innerHTML=`<nav class="fmcv-rail" data-rail aria-label="${esc(t('calls_lists','Call lists'))}"></nav><div class="fmcv-main"><div class="fmcv-bar" data-bar hidden><button type="button" class="fmcv-picker" data-act="pick-list" aria-haspopup="menu" aria-expanded="false"><span data-picker-name></span><em data-picker-count></em>${icon('chevron-down')}</button><div class="fmcv-tools" data-tools></div><label class="fmcv-search" data-search-box hidden>${icon('magnifying-glass')}<input type="search" data-search autocomplete="off" placeholder="${esc(t('calls_search','Search'))}" aria-label="${esc(t('calls_search_people','Search people'))}"></label></div><div class="fmcv-people" data-people tabindex="-1"></div></div>`;
    root.replaceChildren(el);ui.whenStyled?.(el);
    const rail=el.querySelector('[data-rail]'),bar=el.querySelector('[data-bar]'),people=el.querySelector('[data-people]'),tools=el.querySelector('[data-tools]'),search=el.querySelector('[data-search]');
    let slot=null,shownList=null,toolsDrawn='',toolsTimer=0;

    const column=()=>state.columns.find(c=>c.id===state.listId)||null;
    const chosen=()=>state.listId==='all'?state.columns:[column()].filter(Boolean);
    const entries=()=>chosen().flatMap(c=>c.tasks||[]);
    const find=entryId=>{for(const c of state.columns){const entry=(c.tasks||[]).find(e=>e.id===entryId);if(entry)return {entry,column:c};}return null;};
    const ready=list=>(list.tasks||[]).filter(e=>e.ready&&!state.skipped.has(e.id)).length;
    const mayManage=()=>!!(phone?.status?.permissions?.manage||state.manage);
    const mode=()=>ui.callingReady()?state.mode:'one';
    const dialing=()=>!!phone?.dialer?.active;
    const next=()=>entries().find(e=>e.ready&&!state.skipped.has(e.id)&&!state.seen.has(e.id));
    /** One call at a time: the last one is over, with its outcome when the company requires one. */
    const free=()=>{const call=phone?.currentCall;return !call||TERMINAL.has(call.state)&&(!phone.status?.settings?.require_disposition||call.wrap_up_state==='saved');};

    const api={
      startState:()=>dialing()?{label:t('calls_pause','Pause'),symbol:'fa-pause'}:{label:state.seen.size&&mode()==='one'?t('calls_next','Next'):t('calls_start','Start calling'),symbol:'fa-phone',disabled:!free()||(mode()==='one'?!next():!chosen().length)},
      modeState:()=>!ui.callingReady()?{hidden:true}:{label:modeWords(state.mode).label,symbol:modeWords(state.mode).icon,disabled:dialing()},
      addState:()=>state.listId&&state.listId!=='all'?{}:{hidden:true},
      editState:()=>state.listId&&state.listId!=='all'&&mayManage()?{}:{hidden:true},
      act:name=>act(name),pickMode,openRoute(){state.lastEntry='';openWanted();}
    };
    listViews.set(id,api);

    function rows(){
      const wanted=state.query.trim().toLowerCase(),match=e=>!wanted||[e.name,e.phone,formatPhone(e.phone),e.title,e.address].some(value=>clean(value).toLowerCase().includes(wanted));
      const all=entries().filter(match),now=all.filter(e=>!e.upcoming),later=all.filter(e=>e.upcoming),many=state.listId==='all';
      const titles=many?new Map(state.columns.flatMap(c=>(c.tasks||[]).map(e=>[e.id,c.title]))):null;
      const row=entry=>{
        const fix=FIXABLE.includes(entry.blocked_reason),blocked=!!entry.blocked_reason&&!entry.upcoming,name=entry.name||entry.title||formatPhone(entry.phone)||t('calls_unknown','Unknown'),current=phone?.currentEntry===entry.id;
        const last=entry.last_attempt,lastText=last?`${last.result?.disposition?outcomeOf(last.result.disposition).label:ui.callStatus(last)} ${dayText(last.ended_at||last.created_at)}`:'';
        const about=[entry.title&&entry.title!==name?entry.title:'',many?titles.get(entry.id):'',lastText].filter(Boolean).join(' · ');
        const chip=blocked?`<span class="fmcv-chip" data-tone="warn">${esc(entry.blocked_reason)}</span>`:state.skipped.has(entry.id)?`<span class="fmcv-chip">${esc(t('calls_skipped','Skipped'))}</span>`:entry.due_at?`<span class="fmcv-chip"${overdue(entry)?' data-tone="warn"':''}>${icon('clock')}${dayChip(entry.due_at)}</span>`:'';
        const off=!(entry.ready||fix||entry.upcoming);
        return `<article class="fmcv-row${current?' is-current':''}" data-row="${esc(entry.id)}"><button type="button" class="fmcv-row-main" data-act="open-entry" data-id="${esc(entry.id)}" ${off?'disabled':''} aria-label="${esc(t('calls_call_name','Call {name}',{name}))}">${avatar(entry.name)}<span class="fmcv-row-text"><strong>${esc(name)}</strong><small>${esc([formatPhone(entry.phone),about].filter(Boolean).join(' · '))}</small></span>${chip}<span class="fmcv-go" aria-hidden="true">${icon(fix?'pen':'phone')}</span></button><button type="button" class="fmcv-icon" data-act="entry-menu" data-id="${esc(entry.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('calls_more_name','More for {name}',{name}))}">${icon('ellipsis')}</button></article>`;
      };
      if(!all.length)return wanted?empty('magnifying-glass',t('calls_no_matches','No matches')):empty('user-check',t('calls_nobody','Nobody to call'),state.listId!=='all'?`<button type="button" class="fmcv-btn primary" data-act="add">${icon('user-plus')}<span>${esc(t('calls_add_person','Add person'))}</span></button>`:'');
      return now.map(row).join('')+(later.length?`<h4 class="fmcv-group" data-row="later">${esc(t('lists_upcoming','Upcoming'))}<em>${later.length}</em></h4>${later.map(row).join('')}`:'');
    }
    /** Lists this person owns or is named on come first. */
    function ordered(){const me=ui.user(),mine=c=>c.owner_user_id===me||(c.assigned_user_ids||[]).includes(me);return [...state.columns.filter(mine),...state.columns.filter(c=>!mine(c))];}
    function listItems(){
      const item=(value,name,count,symbol)=>`<button type="button" role="menuitemradio" class="fmcv-list" data-act="list" data-id="${esc(value)}" data-row="${esc(value)}" aria-checked="${state.listId===value}">${icon(symbol)}<span>${esc(name)}</span><em data-ready="${count>0}">${count}</em></button>`;
      return (state.columns.length>1?item('all',t('calls_all_lists','All lists'),state.columns.reduce((sum,c)=>sum+ready(c),0),'layer-group'):'')+ordered().map(c=>item(c.id,c.title,ready(c),'list-check')).join('')+
        (mayManage()?`<button type="button" class="fmcv-list quiet" data-act="new" data-row="new">${icon('plus')}<span>${esc(t('calls_new_list','New list'))}</span></button>`:'');
    }
    function drawTools(){
      const calling=String(ui.callingReady());if(el.dataset.calling!==calling)el.dataset.calling=calling;
      if(slot){
        // Only when a button changes, and never under an open menu of the slot: a refresh would close it.
        const comms={view_id:id,ready:entries().filter(e=>e.ready).length,calling:ui.callingReady()},drawn=JSON.stringify([comms,api.startState(),api.modeState(),api.addState(),api.editState()]);
        clearTimeout(toolsTimer);if(drawn===toolsDrawn)return;
        if(tools.querySelector('[aria-expanded=true]')&&!menu){toolsTimer=setTimeout(()=>{if(!state.disposed)drawTools();},400);return;}
        toolsDrawn=drawn;slot.update({comms});return;
      }
      if(window.AppSlots?.has?.(LISTS_SLOT)){tools.innerHTML='<app-slot></app-slot>';slot=window.AppSlots.mount(tools.firstElementChild,LISTS_SLOT,{context:{comms:{view_id:id,ready:0,calling:ui.callingReady()}}});return;}
      // Until the slot's buttons arrive (or where they are not declared): the same actions, plainly.
      const button=(name,symbol,text,value,primary)=>value.hidden?'':`<button type="button" class="fmcv-btn${primary?' primary':''}" data-act="${name}" aria-label="${esc(text)}" ${value.disabled?'disabled':''}>${icon(symbol)}<span>${esc(text)}</span></button>`;
      const start=api.startState();
      paint(tools,button('start',start.symbol.replace('fa-',''),start.label,start,true)+button('add','user-plus',t('calls_add_person','Add person'),api.addState())+button('edit','pen',t('calls_edit_list','Edit list'),api.editState()));
    }
    function draw(){
      if(state.disposed)return;
      const none=state.loaded&&!state.columns.length;
      el.classList.toggle('is-bare',!state.loaded||none);bar.hidden=!state.loaded||none;
      if(state.error&&!state.loaded){paint(people,failed('reload'));return;}
      if(!state.loaded){paint(people,skeleton(6));return;}
      if(state.listId!=='all'&&!column()||state.listId==='all'&&state.columns.length<2)state.listId=(ordered().find(ready)||ordered()[0])?.id||'';
      if(none){paint(people,empty('list-check',t('calls_no_lists','No call lists'),mayManage()?`<button type="button" class="fmcv-btn primary" data-act="new">${icon('plus')}<span>${esc(t('calls_new_list','New list'))}</span></button>`:''));shownList=null;return;}
      paint(rail,departmentSelect(state.context,state.department)+listItems());
      const count=chosen().reduce((sum,c)=>sum+ready(c),0),name=state.listId==='all'?t('calls_all_lists','All lists'):column()?.title||'';
      const nameEl=el.querySelector('[data-picker-name]'),countEl=el.querySelector('[data-picker-count]');
      if(nameEl.textContent!==name)nameEl.textContent=name;if(countEl.textContent!==String(count))countEl.textContent=String(count);
      const long=entries().length>8||!!state.query,box=el.querySelector('[data-search-box]');if(box.hidden===long)box.hidden=!long;
      drawTools();
      const same=shownList===state.listId;
      if(!same&&shownList!==null&&!reduced()){people.classList.remove('fmcv-swap');void people.offsetWidth;people.classList.add('fmcv-swap');people.scrollTop=0;}
      shownList=state.listId;void paintRows(people,rows(),same&&!state.query);
      options.onContext?.(context());
    }
    async function load(){
      const sequence=++state.sequence,key=()=>`${scope()}:${state.department}`;
      if(!state.loaded&&listCache.has(key())){Object.assign(state,listCache.get(key()),{loaded:true});draw();}
      state.loading=true;
      try{
        const result=await request('call-lists/queue'+(state.department?`?department_id=${encodeURIComponent(state.department)}`:''));
        if(sequence!==state.sequence||state.disposed)return;
        const read={columns:result.columns||[],context:result.department_context||null,manage:!!result.can_manage_departments};
        Object.assign(state,read,{loaded:true,error:''});listCache.set(key(),read);
        draw();openWanted();
      }catch(error){if(sequence===state.sequence&&!state.disposed){state.error=error.message||'error';if(!state.loaded)draw();}}
      finally{if(sequence===state.sequence)state.loading=false;}
    }
    /** The person an address names (communicationsEntry, or an older callQueue link) opens once its list is here. */
    function openWanted(){
      const at=route();let wanted=state.entry||at.communicationsEntry||'';
      if(!wanted&&at.callQueue){const c=state.columns.find(list=>list.id===at.callQueue||list.key===at.callQueue),tasks=c?.tasks||[];wanted=tasks[Math.max(0,Math.min(Number(at.callIndex)||0,tasks.length-1))]?.id||'';
        if(wanted&&!Portal.navigation?.applying)Portal.navigation?.replace?.({communicationsEntry:wanted,callQueue:null,callIndex:null,callStep:null});}
      state.entry='';if(!wanted||at.customerCall||phone?.currentEntry===wanted||state.lastEntry===wanted)return;
      const found=find(wanted);if(found)void openEntry(found,true);
    }
    /** What was just saved shows at once; the read that follows corrects it. */
    function known(change){state.sequence++;state.columns=change(state.columns);draw();void load();}
    async function openEntry({entry,column:from},fromRoute=false){
      if(await openPanel({entry,project_id:entry.project_id,entry_id:entry.id},{fromRoute,list:from?.title||''})===false)return false;
      state.lastEntry=entry.id;state.lastList=state.listId;
      if(!fromRoute&&!Portal.navigation?.applying)Portal.navigation?.push?.({communicationsEntry:entry.id,customerCall:null});
      draw();return true;
    }
    async function start(){
      if(dialing()){phone.pauseDialer();draw();return;}
      if(!free())return;
      if(mode()==='one'){
        const entry=next();if(!entry)return;
        const found=find(entry.id);if(await openEntry(found))state.seen.add(entry.id);draw();return;
      }
      const lists=chosen();
      await phone.startDialer({id:state.listId,title:state.listId==='all'?t('calls_all_lists','All lists'):column()?.title||'',listIds:lists.map(c=>c.id),departmentId:state.department,power:mode()==='power'});
      draw();
    }
    function pickMode(button){
      const anchor=button?.isConnected?button:tools.querySelector('[data-slot-item=mode],[data-slot-more]');if(!anchor)return;
      openMenu(anchor,MODES.map(([value,key,text,symbol])=>menuItem('mode',t(key,text),symbol.replace('fa-',''),{checked:state.mode===value,attrs:`data-value="${value}"`})).join(''),{name:t('calls_mode','Dialing'),onPick:data=>{state.mode=data.value;remember('mode',data.value);draw();}});
    }
    function choose(listId){state.listId=listId;state.seen.clear();state.query='';search.value='';remember('list',listId);draw();}
    function entryMenu(button,entryId){
      const found=find(entryId);if(!found)return;const {entry}=found;
      openMenu(button,[entry.ready||entry.upcoming?menuItem('call',t('calls_call','Call'),'phone'):'',menuItem('due',t('calls_reschedule','Reschedule'),'clock'),entry.project_id?menuItem('project',t('calls_open_project','Open project'),'folder-open'):'',mayManage()?menuItem('remove',t('calls_remove','Remove'),'trash',{danger:true}):''].join(''),{onPick:data=>{
        if(data.act==='call')void run(()=>openEntry(found));else if(data.act==='due')dueDialog(entry);else if(data.act==='project')ui.project(entry.project_id);else if(data.act==='remove')void run(()=>removeEntry(entry));}});
    }
    async function removeEntry(entry){
      const name=entry.name||entry.title||formatPhone(entry.phone);
      if(!await confirmed(t('calls_remove_ask','Remove {name} from this list?',{name}),t('calls_remove','Remove'),t('calls_remove_person','Remove person')))return;
      await request(`call-list-entries/${encodeURIComponent(entry.id)}`,undefined,'DELETE');
      known(columns=>columns.map(c=>({...c,tasks:(c.tasks||[]).filter(e=>e.id!==entry.id)})));
    }
    function dueDialog(entry){
      const at=DAY.test(entry.due_at||'')?new Date(`${entry.due_at}T09:00`):entry.due_at?new Date(entry.due_at):new Date(Date.now()+86400000),local=Number.isFinite(+at)?new Date(+at-at.getTimezoneOffset()*60000).toISOString().slice(0,16):'';
      dialog(t('calls_reschedule','Reschedule'),ui.field(t('calls_when','When'),'due_at',local,'datetime-local','required'),async data=>{const due=new Date(data.due_at).toISOString();await request(`call-list-entries/${encodeURIComponent(entry.id)}/due`,{due_at:due});known(columns=>columns.map(c=>({...c,tasks:(c.tasks||[]).map(e=>e.id===entry.id?{...e,due_at:due}:e)})));},{submit:t('calls_save','Save')});
    }
    function addDialog(){
      const list=column();if(!list)return;const operation=uid();let picked=null,ticket=0,timer=0;
      const form=dialog(t('calls_add_person','Add person'),`<div class="fmcv-suggest-field">${ui.field(t('calls_name','Name'),'name','','text','required autocomplete="off" autofocus')}<div class="fmcv-suggest" data-suggest role="listbox" hidden></div></div>${ui.field(t('calls_phone','Phone'),'phone','','tel','required autocomplete="off"')}${ui.field(t('calls_about','About'),'title')}${ui.field(t('calls_when','When'),'due_at','','datetime-local')}`,async data=>{
        const person={name:data.name,phone:data.phone,title:data.title||data.name,due_at:data.due_at?new Date(data.due_at).toISOString():'',project_id:picked?.project_id||''};
        const {entry}=await request(`call-lists/${encodeURIComponent(list.key||list.id)}/entries`,{...person,contact_id:picked?.id||'',operation_id:operation});
        known(columns=>entry?.id?columns.map(c=>c.id===list.id?{...c,tasks:[...(c.tasks||[]).filter(e=>e.id!==entry.id),{...person,id:entry.id,upcoming:!!person.due_at&&new Date(person.due_at)>new Date()}]}:c):columns);
      },{submit:t('calls_add','Add')});
      const name=form.querySelector('[name=name]'),number=form.querySelector('[name=phone]'),host=form.querySelector('[data-suggest]');let contacts=[];
      const hide=()=>{host.hidden=true;host.replaceChildren();};
      name.addEventListener('input',()=>{picked=null;clearTimeout(timer);const query=name.value.trim(),mine=++ticket;if(query.length<2){hide();return;}
        timer=setTimeout(async()=>{const result=await request(`voice/contacts?query=${encodeURIComponent(query)}`).catch(()=>null);if(mine!==ticket||!form.isConnected)return;contacts=(result?.contacts||[]).slice(0,5);
          if(!contacts.length){hide();return;}host.innerHTML=contacts.map((contact,index)=>`<button type="button" role="option" data-contact="${index}">${avatar(contact.name)}<span><strong>${esc(contact.name)}</strong><small>${esc(formatPhone(contact.phone))}</small></span></button>`).join('');host.hidden=false;},180);});
      host.addEventListener('click',event=>{const button=event.target.closest('[data-contact]');if(!button)return;picked=contacts[Number(button.dataset.contact)];ticket++;name.value=picked.name;number.value=picked.phone;hide();form.querySelector('[name=title]').focus();});
    }
    /** A list's name, its departments and the people it is shared with. */
    async function listDialog(list){
      const team=list?(await request('voice/people')).people||[]:[],departments=state.context?.show_selector?state.context.departments:[],has=list?.metadata?.department_ids||[];
      const pick=(kind,items,on)=>`<div class="fmcv-picks">${items.map(item=>`<label class="fmcv-pick"><input type="checkbox" data-${kind}="${esc(item.id)}" ${on.includes(item.id)?'checked':''}><span>${icon('check')}${esc(item.name||item.label)}</span></label>`).join('')}</div>`;
      const block=(title,html)=>`<fieldset class="fmcv-field"><legend>${esc(title)}</legend>${html}</fieldset>`;
      const form=dialog(list?t('calls_edit_list','Edit list'):t('calls_new_list','New list'),ui.field(t('calls_name','Name'),'title',list?.title||'','text','required maxlength="180" autofocus')+
        (departments.length?block(state.context.departments_label||t('calls_departments','Departments'),pick('owning-department',departments,has)):'')+(team.length?block(t('calls_people','People'),pick('assignee',team,list.assigned_user_ids||[])):''),async data=>{
        const checked=name=>[...form.querySelectorAll(`[data-${name}]:checked`)].map(input=>input.getAttribute(`data-${name}`));
        const context=state.context,owning=departments.length?checked('owning-department'):has.length?has:context?.member_department_ids?.length?context.member_department_ids:context?.department_ids?.length===1?context.department_ids:[];
        const saved=await request('call-lists',{key:list?.key||list?.id||`manual-${uid()}`,title:data.title,description:list?.description||'',department_ids:owning,...(list?{status:list.status||'active',assigned_user_ids:checked('assignee')}:{})});
        const now=saved.call_list;if(!list&&now?.id){state.listId=now.id;remember('list',now.id);}
        known(columns=>!now?.id?columns:list?columns.map(c=>c.id===list.id?{...c,title:data.title}:c):[...columns.filter(c=>c.id!==now.id),{id:now.id,key:now.key,title:data.title,owner_user_id:ui.user(),tasks:[]}]);
      },{submit:list?t('calls_save','Save'):t('calls_create','Create')});
      if(!list)return;
      const footer=form.querySelector('footer');
      footer.insertAdjacentHTML('afterbegin',`<button type="button" class="fmcv-danger" data-delete-list aria-label="${esc(t('calls_delete_list','Delete list'))}" title="${esc(t('calls_delete_list','Delete list'))}">${icon('trash')}</button><button type="button" data-list-rules title="${esc(t('calls_rules_tip','Who may call it and when to try again'))}">${icon('sliders')} ${esc(t('calls_rules','Rules'))}</button><span class="fmcv-spacer"></span>`);
      footer.querySelector('[data-list-rules]').onclick=()=>{form.close();ui.navigate({tab:'company_settings',sub:'calls',settingsEntity:`call-list:${list.key||list.id}`});};
      footer.querySelector('[data-delete-list]').onclick=()=>void run(async()=>{
        if(!await confirmed(t('calls_delete_ask','Delete {name}?',{name:list.title}),t('calls_delete','Delete'),t('calls_delete_list','Delete list')))return;
        await request('call-lists',{key:list.key||list.id,title:list.title,description:list.description||'',department_ids:has,status:'archived'});form.close();state.listId='';known(columns=>columns.filter(c=>c.id!==list.id));});
    }
    async function run(work){try{return await work();}catch(error){notify(error.message);return undefined;}}
    function act(name){
      if(name==='start')return run(start);if(name==='add')return addDialog();if(name==='edit')return run(()=>listDialog(column()));if(name==='new')return run(()=>listDialog(null));
      if(name==='reload'){state.error='';draw();return load();}
    }
    function onClick(event){
      const button=event.target.closest('[data-act]');if(!button||!el.contains(button))return;const {act:name,id:value}=button.dataset;
      if(name==='list')choose(value);
      else if(name==='pick-list'){const box=openMenu(button,departmentSelect(state.context,state.department)+listItems(),{wide:true,name:t('calls_lists','Call lists'),onPick:data=>data.act==='list'?choose(data.id):act(data.act)});box?.addEventListener('change',onChange);}
      else if(name==='open-entry'){const found=find(value);if(found)void run(()=>busy(button,()=>openEntry(found)));}
      else if(name==='entry-menu')entryMenu(button,value);
      else void act(name);
    }
    function onChange(event){if(event.target.dataset.department===undefined)return;state.department=event.target.value;closeMenu();state.loaded=listCache.has(`${scope()}:${state.department}`);if(state.loaded)Object.assign(state,listCache.get(`${scope()}:${state.department}`));draw();void load();}
    const onSearch=()=>{state.query=search.value;draw();};
    el.addEventListener('click',onClick);el.addEventListener('change',onChange);search.addEventListener('input',onSearch);
    // Next contact and Skip in the call panel: the next person of the list opens there.
    const onNext=async event=>{
      const {entry_id:from,skip}=event.detail||{};if(!state.lastEntry||state.lastEntry!==from||dialing())return;
      if(skip)state.skipped.add(from);state.seen.add(from);
      await load();
      const list=state.lastList==='all'?state.columns:state.columns.filter(c=>c.id===state.lastList),entry=list.flatMap(c=>c.tasks||[]).find(e=>e.ready&&!state.skipped.has(e.id)&&e.id!==from);
      if(entry){state.seen.add(entry.id);await run(()=>openEntry(find(entry.id)));}
      else{state.lastEntry='';Portal.CallTray?.listDone?.(from);Portal.navigation?.replace?.({customerCall:null,communicationsEntry:null});}
    };
    let changeTimer=0,lastCall='';
    const onCalls=()=>{if(state.disposed)return;draw();const call=phone?.currentCall,signature=call?`${call.id}:${call.revision}`:'';if(signature&&signature!==lastCall){lastCall=signature;clearTimeout(changeTimer);changeTimer=setTimeout(()=>void load(),250);}};
    const onSession=()=>{if(state.disposed)return;state.loaded=false;void load();},onSetup=()=>{if(!state.disposed)void load();};
    const onSlots=()=>{if(!state.disposed&&state.loaded&&!slot&&window.AppSlots?.has?.(LISTS_SLOT)){tools.replaceChildren();drawTools();}};
    window.addEventListener('fm:customer-calls:next',onNext);window.addEventListener('fm:customer-calls:changed',onCalls);window.addEventListener('fm:platform-session:updated',onSession);window.addEventListener('fm:comms:setup-changed',onSetup);
    void Promise.resolve(window.AppSlots?.ready).then(onSlots).catch(()=>{});
    const stop=poll(30000,()=>{if(!state.loading&&!menu)void load();});
    void Portal.PhoneTray?.ensureCallTray?.();
    function context(){const list=state.listId==='all'?t('calls_all_lists','All lists'):column()?.title||'',current=find(phone?.currentEntry)?.entry;return {view:'call lists',list,list_id:state.listId,people:String(entries().length),ready:String(chosen().reduce((sum,c)=>sum+ready(c),0)),person:current?.name||'',call:callState()};}
    draw();void load();void phone?.refreshStatus?.().then(()=>{noteManager();draw();}).catch(()=>{});
    return {context,refresh:load,
      update(change={}){if(change.departmentId!==undefined&&change.departmentId!==state.department)state.department=change.departmentId;if(change.listId)choose(change.listId);if(change.entry!==undefined)state.entry=change.entry;void load();},
      destroy(){state.disposed=true;state.sequence++;listViews.delete(id);stop();clearTimeout(changeTimer);clearTimeout(toolsTimer);closeMenu();
        if(phone?.dialer?.active)phone.pauseDialer();
        window.removeEventListener('fm:customer-calls:next',onNext);window.removeEventListener('fm:customer-calls:changed',onCalls);window.removeEventListener('fm:platform-session:updated',onSession);window.removeEventListener('fm:comms:setup-changed',onSetup);el.remove();}};
  }
  const callState=()=>{const call=phone?.currentCall;return call&&!TERMINAL.has(call.state)?`${label(call.state)}: ${call.customer_name||formatPhone(call.customer_number)}`:'';};

  // ── Manager view ─────────────────────────────────────────────────────────────────────────────────────────────────
  // Who is on, what they are on, and Listen, Whisper, Barge in and Take over beside each live call. Only for people who may
  // supervise, and only with FirstMate calling (canManage()).
  const SUPERVISE=[['monitor','calls_listen','Listen','ear-listen'],['whisper','calls_whisper','Whisper','comment-dots'],['barge','calls_barge','Barge in','users'],['takeover','calls_takeover','Take over','right-left']];
  const managerCache=new Map();
  function mountManager(root,options){
    const state={calls:[],agents:[],today:0,context:null,department:options.departmentId||'',loaded:false,error:'',sequence:0,loading:false,disposed:false,busy:''};
    const el=document.createElement('section');el.className='fmcv fmcv-manager';el.dataset.commsView='manager';el.setAttribute('aria-label',t('calls_manager','Manager view'));
    el.innerHTML='<div class="fmcv-bar" data-bar hidden></div><div class="fmcv-people" data-people></div>';
    root.replaceChildren(el);ui.whenStyled?.(el);
    const bar=el.querySelector('[data-bar]'),people=el.querySelector('[data-people]');
    const live=()=>state.calls.filter(c=>LIVE.has(c.state));
    const since=call=>Date.parse(call.connected_at||call.created_at||'')||0;
    const timer=call=>since(call)?`<time data-since="${since(call)}">${clock((Date.now()-since(call))/1000)}</time>`:'';
    const who=call=>call.customer_name||formatPhone(call.customer_number)||t('calls_unknown','Unknown');
    function controls(call){
      const may=call.supervision?.permissions||{},session=call.supervision?.session,on=session&&!['ended','failed','taken_over'].includes(session.state)?session.mode:'';
      return SUPERVISE.filter(([mode])=>may[mode]&&call.owner_user_id!==ui.user()).map(([mode,key,text,symbol])=>`<button type="button" class="fmcv-btn" data-act="supervise" data-id="${esc(call.id)}" data-mode="${mode}" aria-pressed="${on===mode}" aria-label="${esc(t(key,text))}" title="${esc(t(key,text))}" ${on===mode||state.busy?'disabled':''}>${icon(symbol)}<span>${esc(t(key,text))}</span></button>`).join('')+
        (on?`<button type="button" class="fmcv-btn" data-act="supervise" data-id="${esc(call.id)}" data-mode="leave" aria-label="${esc(t('calls_leave','Leave'))}" title="${esc(t('calls_leave','Leave'))}">${icon('arrow-right-from-bracket')}<span>${esc(t('calls_leave','Leave'))}</span></button>`:'');
    }
    function row(key,name,call,presence){
      const about=call?`<span class="fmcv-live"><i></i>${esc(label(call.state))}</span> ${esc(who(call))} ${timer(call)}`:esc(presence==='available'?t('calls_available','Available'):label(presence||'offline'));
      const main=`${avatar(name,call?' on-call':presence==='available'?' available':'')}<span class="fmcv-row-text"><strong>${esc(name)}</strong><small>${about}</small></span>`;
      return `<article class="fmcv-row" data-row="${esc(key)}">${call?`<button type="button" class="fmcv-row-main" data-act="open-call" data-id="${esc(call.id)}" aria-label="${esc(t('calls_open_call_name','Open call with {name}',{name:who(call)}))}">${main}</button><span class="fmcv-actions">${controls(call)}</span>`:`<div class="fmcv-row-main">${main}</div>`}</article>`;
    }
    function rows(){
      const calls=live(),waiting=calls.filter(c=>c.state==='queued'),taken=new Set(waiting.map(c=>c.id));
      const team=state.agents.map(agent=>{const call=calls.find(c=>c.owner_user_id===agent.user_id&&!taken.has(c.id));if(call)taken.add(call.id);return {key:agent.user_id,name:agent.name||agent.user_id,call,presence:agent.availability};})
        .sort((a,b)=>Number(!!b.call)-Number(!!a.call)||Number(b.presence==='available')-Number(a.presence==='available')||a.name.localeCompare(b.name));
      const others=calls.filter(c=>!taken.has(c.id)).map(c=>({key:c.id,name:c.metadata?.actor_name||t('calls_teammate','Teammate'),call:c}));
      const queue=waiting.length?`<h4 class="fmcv-group" data-row="waiting">${esc(t('calls_waiting','Waiting'))}<em>${waiting.length}</em></h4>${waiting.map(c=>`<article class="fmcv-row" data-row="${esc(c.id)}"><button type="button" class="fmcv-row-main" data-act="open-call" data-id="${esc(c.id)}">${avatar(c.customer_name)}<span class="fmcv-row-text"><strong>${esc(who(c))}</strong><small>${esc(c.customer_name?formatPhone(c.customer_number):'')} ${timer(c)}</small></span></button></article>`).join('')}<h4 class="fmcv-group" data-row="team">${esc(t('calls_team','Team'))}</h4>`:'';
      const all=[...team.filter(p=>p.call),...others,...team.filter(p=>!p.call)];
      if(!all.length&&!waiting.length)return empty('headset',t('calls_nobody_on','Nobody on'),ui.callingReady()&&!phone.takingCalls?`<button type="button" class="fmcv-btn primary" data-act="take">${icon('phone')}<span>${esc(t('calls_take','Take calls'))}</span></button>`:'');
      return queue+all.map(p=>row(p.key,p.name,p.call,p.presence)).join('');
    }
    function draw(){
      if(state.disposed)return;
      if(!canManage()){bar.hidden=true;paint(people,empty('user-tie',t('calls_not_available','Not available')));return;}
      if(!state.loaded){bar.hidden=true;paint(people,state.error?failed('reload'):skeleton(5));return;}
      const calls=live(),stats=[['phone',calls.filter(c=>['connected','held'].includes(c.state)).length,t('calls_on_call','On a call')],['hourglass-half',calls.filter(c=>c.state==='queued').length,t('calls_waiting','Waiting')],['circle-check',state.agents.filter(a=>a.availability==='available').length,t('calls_available','Available')],['clock-rotate-left',state.today,t('calls_last_day','Last 24 hours')]];
      bar.hidden=false;paint(bar,`<div class="fmcv-stats">${stats.map(([symbol,value,name])=>`<span data-row="${symbol}" title="${esc(name)}">${icon(symbol)}<strong>${value}</strong><em>${esc(name)}</em></span>`).join('')}</div>${departmentSelect(state.context,state.department)}`);
      void paintRows(people,rows(),true);options.onContext?.(context());
    }
    async function load(){
      const sequence=++state.sequence,key=`${scope()}:${state.department}`;
      if(!state.loaded&&managerCache.has(key)){Object.assign(state,managerCache.get(key),{loaded:true});draw();}
      state.loading=true;
      try{
        if(!phone.status?.permissions){await phone.refreshStatus();noteManager();}
        if(!canManage()){draw();return;}
        const department=state.department?`department_id=${encodeURIComponent(state.department)}`:'';
        const [center,today]=await Promise.all([request(`voice/center${department?`?${department}`:''}`),request(`calls?created_after=${encodeURIComponent(new Date(Date.now()-86400000).toISOString())}&limit=1${department?`&${department}`:''}`)]);
        if(sequence!==state.sequence||state.disposed)return;
        const known={calls:center.calls||[],agents:center.agents||[],today:today.total||0,context:center.department_context||null};
        Object.assign(state,known,{loaded:true,error:''});managerCache.set(key,known);draw();
      }catch(error){if(sequence===state.sequence&&!state.disposed){state.error=error.message||'error';if(!state.loaded)draw();}}
      finally{if(sequence===state.sequence)state.loading=false;}
    }
    async function supervise(callId,mode){
      const call=state.calls.find(c=>c.id===callId);if(!call||mode!=='leave'&&!call.supervision?.permissions?.[mode])return;
      if(mode==='takeover'&&!await confirmed(t('calls_takeover_ask','Take over the call with {name}?',{name:who(call)}),t('calls_takeover','Take over'),t('calls_takeover','Take over')))return;
      state.busy=callId;draw();
      try{if(await phone.open({call_id:callId})!==false){await phone.supervise(mode);await load();}}finally{state.busy='';draw();}
    }
    async function onClick(event){
      const button=event.target.closest('[data-act]');if(!button)return;const {act,id,mode}=button.dataset;
      try{
        if(act==='open-call')await(options.onCall?options.onCall(id):openPanel({call_id:id}));
        else if(act==='supervise')await supervise(id,mode);
        else if(act==='take'){button.disabled=true;await phone.availability(true);await load();}
        else if(act==='reload'){state.error='';draw();await load();}
      }catch(error){button.disabled=false;notify(error.message);}
    }
    const onChange=event=>{if(event.target.dataset.department===undefined)return;state.department=event.target.value;state.loaded=false;void load();};
    el.addEventListener('click',onClick);el.addEventListener('change',onChange);
    let changeTimer=0;const onCalls=()=>{clearTimeout(changeTimer);changeTimer=setTimeout(()=>{if(!state.disposed)void load();},250);};
    window.addEventListener('fm:customer-calls:changed',onCalls);window.addEventListener('fm:platform-session:updated',onCalls);
    // A refresh never starts over a load still on its way: a slow answer would be dropped every 5 seconds, forever.
    const stop=poll(5000,()=>{if(!state.loading)void load();});
    const stopClock=poll(1000,()=>{const now=Date.now();el.querySelectorAll('time[data-since]').forEach(node=>{const text=clock((now-Number(node.dataset.since))/1000);if(node.textContent!==text)node.textContent=text;});});
    function context(){return {view:'manager view',on_call:String(live().filter(c=>['connected','held'].includes(c.state)).length),waiting:String(live().filter(c=>c.state==='queued').length),available:String(state.agents.filter(a=>a.availability==='available').length),call:callState()};}
    draw();void load();
    return {context,refresh:load,update(change={}){if(change.departmentId!==undefined&&change.departmentId!==state.department){state.department=change.departmentId;state.loaded=false;}void load();},
      destroy(){state.disposed=true;state.sequence++;stop();stopClock();clearTimeout(changeTimer);window.removeEventListener('fm:customer-calls:changed',onCalls);window.removeEventListener('fm:platform-session:updated',onCalls);el.remove();}};
  }

  // ── One call ─────────────────────────────────────────────────────────────────────────────────────────────────────
  // For a conversation's pane. Whoever mounts it draws the header (who it is, Call, Resolve, more); this draws how it went,
  // what was recorded, the notes and what comes next.
  const OUTCOMES=[['answered','calls_outcome_answered','Answered','phone','good'],['voicemail','calls_outcome_voicemail','Left voicemail','voicemail',''],['no_answer','calls_outcome_no_answer','No answer','phone-slash',''],['busy','calls_outcome_busy','Busy','phone-slash',''],
    ['callback','calls_outcome_callback','Call back','reply',''],['wrong_number','calls_outcome_wrong_number','Wrong number','user-xmark',''],['do_not_call','calls_outcome_do_not_call','Do not call','ban','bad'],['technical_failure','calls_outcome_failed','Didn’t connect','triangle-exclamation','']];
  function outcomeOf(value){const found=OUTCOMES.find(o=>o[0]===value);return found?{label:t(found[1],found[2]),icon:found[3],tone:found[4]}:{label:label(value||''),icon:'phone',tone:''};}
  const connectedFor=call=>{const from=Date.parse(call.connected_at||''),to=Date.parse(call.ended_at||'');return Number.isFinite(from)&&Number.isFinite(to)&&to>from?(to-from)/1000:0;};
  /** A call logged from the person's own phone has no connection times: its outcome says whether anyone answered. */
  const missed=call=>call.result?.disposition?['no_answer','busy'].includes(call.result.disposition):call.mode==='browser'&&!call.connected_at&&TERMINAL.has(call.state);
  function resultOf(call){
    if(call.result?.disposition)return outcomeOf(call.result.disposition);
    if(LIVE.has(call.state)||call.state==='created')return {label:label(call.state==='created'?'started':call.state),icon:'phone',tone:'live'};
    if(missed(call))return call.direction==='inbound'?{label:t('calls_missed','Missed'),icon:'phone-slash',tone:'bad'}:outcomeOf('no_answer');
    return {label:t('calls_ended','Ended'),icon:'phone',tone:''};
  }
  function mountCall(root,options={}){
    const state={id:options.callId||'',call:null,detail:null,artifacts:null,follow:null,error:'',ticket:0,disposed:false,outcome:'',due:'',picks:new Set(),revision:0,notes:'',dirty:false,saving:null,saveTimer:0,planned:'',following:false,busy:false};
    const el=document.createElement('section');el.className='fmcv fmcv-call';el.dataset.commsView='call';el.setAttribute('aria-label',t('calls_call','Call'));
    el.innerHTML='<div class="fmcv-call-body" data-body></div>';root.replaceChildren(el);ui.whenStyled?.(el);
    const body=el.querySelector('[data-body]');
    const path=(suffix='')=>`calls/${encodeURIComponent(state.id)}${suffix}`;
    const mediaUrl=artifact=>window.CommsAPI.customerUrl(ui.org(),path(`/artifacts/${encodeURIComponent(artifact.id)}/media`));
    const needsOutcome=()=>state.call?.wrap_up_state==='needs_wrap_up'||state.call?.wrap_up_state==='draft'&&(state.call.mode==='external'||TERMINAL.has(state.call.state));
    const settled=()=>['saved','processing_effects'].includes(state.call?.wrap_up_state);

    /** When to call again: the company's quick choices, or a time of one's own. */
    function whenChoices(name,selected){
      const quick=state.follow?.quick_options||[],own=!!selected&&!quick.some(q=>q.due_at===selected);
      const local=value=>{const at=asDate(value);return Number.isFinite(+at)?new Date(+at-at.getTimezoneOffset()*60000).toISOString().slice(0,16):'';};
      return `<div class="fmcv-choices" role="group" aria-label="${esc(t('calls_follow_up','Follow up'))}">${quick.map(q=>`<button type="button" class="fmcv-choice" data-act="${name}" data-due="${esc(q.due_at)}" aria-pressed="${selected===q.due_at}">${esc(q.label)}</button>`).join('')}<label class="fmcv-choice fmcv-choice-date" data-on="${own}">${icon('calendar')}<span>${esc(own?dayText(selected):t('calls_pick_time','Pick a time'))}</span><input type="datetime-local" data-picker-near data-due-input="${name}" aria-label="${esc(t('calls_pick_time','Pick a time'))}" value="${own?esc(local(selected)):''}"></label></div>`;
    }
    function outcomeForm(){
      if(!needsOutcome())return '';
      const work=(state.detail?.work||[]).filter(node=>!['completed','canceled','skipped'].includes(node.status));
      return `<section class="fmcv-outcome-form" data-row="outcome"><div class="fmcv-choices" role="group" aria-label="${esc(t('calls_outcome','Outcome'))}">${OUTCOMES.map(([value,key,text,symbol])=>`<button type="button" class="fmcv-choice" data-act="outcome" data-value="${value}" aria-pressed="${state.outcome===value}">${icon(symbol)}${esc(t(key,text))}</button>`).join('')}</div>
        <div class="fmcv-reveal${state.outcome?' is-open':''}" data-reveal="outcome"><div><div class="fmcv-outcome-next">${work.map(node=>`<label class="fmcv-pick"><input type="checkbox" data-work="${esc(node.id)}" ${state.picks.has(node.id)?'checked':''}><span>${icon('check')}${esc(node.title||t('linked_todo','Linked to-do'))}</span></label>`).join('')}<span class="fmcv-line"><b>${esc(t('calls_follow_up','Follow up'))}</b>${whenChoices('due',state.due)}</span><button type="button" class="fmcv-btn primary" data-act="save-outcome" ${state.busy?'disabled aria-busy="true"':''}><span>${esc(t('calls_save','Save'))}</span></button></div></div></div></section>`;
    }
    function media(){
      const list=state.artifacts||[],audio=list.filter(a=>['recording','voicemail'].includes(a.kind)),words=list.filter(a=>a.kind==='transcript');
      if(!audio.length&&!words.length)return '';
      const pending=(symbol,text,key)=>`<p class="fmcv-pending" data-row="${esc(key)}">${icon(symbol)}${esc(text)}</p>`;
      return `<div class="fmcv-media" data-row="media">${audio.map(a=>a.state==='ready'?`<div class="fmcv-player" data-row="${esc(a.id)}" ${a.expires_at?`title="${esc(t('calls_kept_until','Kept until {date}',{date:dayText(a.expires_at)}))}"`:''}>${a.kind==='voicemail'?`<b>${icon('voicemail')}${esc(t('calls_voicemail','Voicemail'))}</b>`:''}${window.FirstMateAudioPlayer?.html({url:mediaUrl(a),label:a.kind==='voicemail'?t('calls_voicemail','Voicemail'):t('calls_recording','Recording')})||''}</div>`:a.state==='failed'?pending('triangle-exclamation',t('calls_recording_failed','Recording failed'),a.id):pending('circle-notch fa-spin',t('calls_recording_pending','Preparing recording'),a.id)).join('')}${words.map(a=>a.data?.text?`<div class="fmcv-transcript" data-row="${esc(a.id)}"><p>${esc(a.data.text)}</p></div>`:a.state==='ready'||a.state==='failed'?'':pending('circle-notch fa-spin',t('calls_transcribing','Transcribing'),a.id)).join('')}</div>`;
    }
    function top(){
      const call=state.call,result=resultOf(call),seconds=connectedFor(call),active=LIVE.has(call.state),script=call.result?.flow_outcome?.label;
      const facts=[dayText(call.created_at),seconds?clock(seconds):'',call.direction==='inbound'?t('calls_incoming','Incoming'):t('calls_outgoing','Outgoing'),formatPhone(call.customer_number),script].filter(Boolean);
      const planned=state.planned||(call.result?.next_action==='follow_up'?call.result.due_at:'');
      return `<header class="fmcv-call-top" data-row="top"><span class="fmcv-result" data-tone="${result.tone}">${icon(result.icon)}</span><span class="fmcv-row-text"><strong>${esc(result.label)}</strong><small>${facts.map(fact=>`<span>${esc(fact)}</span>`).join('')}</small></span>${planned?`<span class="fmcv-chip fmcv-planned" data-tone="info" title="${esc(t('calls_follow_up','Follow up'))}">${icon('clock')}${esc(dayText(planned))}</span>`:''}<span class="fmcv-actions">${planned?'':settled()&&state.follow?`<button type="button" class="fmcv-btn" data-act="follow" aria-expanded="${state.following}" aria-label="${esc(t('calls_follow_up','Follow up'))}">${icon('clock')}<span>${esc(t('calls_follow_up','Follow up'))}</span></button>`:''}${active?`<button type="button" class="fmcv-btn primary" data-act="open">${icon('phone')}<span>${esc(t('calls_open','Open'))}</span></button>`:options.callBack!==false&&call.customer_number?`<button type="button" class="fmcv-btn primary" data-act="call-back" aria-label="${esc(t('calls_call_back','Call back'))}">${icon('phone')}<span>${esc(t('calls_call_back','Call back'))}</span></button>`:''}</span></header>
        <div class="fmcv-reveal${state.following&&!planned?' is-open':''}" data-row="follow" data-reveal="follow"><div>${settled()?whenChoices('follow-due',''):''}</div></div>`;
    }
    function draw(){
      if(state.disposed)return;
      if(state.error&&!state.call){paint(body,failed('reload'));return;}
      if(!state.call){paint(body,skeleton(3));return;}
      const side=media();
      paint(body,`${top()}${outcomeForm()}<div class="fmcv-call-cols" data-row="cols" data-media="${!!side}">${side}<label class="fmcv-notes" data-row="notes" data-patch-opaque><textarea data-notes placeholder="${esc(t('calls_notes','Notes'))}" aria-label="${esc(t('calls_notes','Notes'))}" maxlength="100000"></textarea><span class="fmcv-saved" data-saved role="status"></span></label></div>`);
      const input=body.querySelector('[data-notes]');if(input&&!state.dirty&&document.activeElement!==input&&input.value!==state.notes)input.value=state.notes;
      body.querySelectorAll('[data-reveal]').forEach(node=>{node.inert=!node.classList.contains('is-open');});
      options.onContext?.(context());
    }
    function take(call){const changed=!state.call||state.call.revision!==call.revision;state.call=call;state.revision=Number(call.revision)||0;if(!state.dirty)state.notes=call.notes||call.result?.notes||'';return changed;}
    async function load({quiet=false}={}){
      const ticket=++state.ticket,id=state.id;if(!id)return;
      const [detail,artifacts,follow]=await Promise.allSettled([request(path()),request(path('/artifacts')),state.follow&&quiet?Promise.resolve(state.follow):request(path('/follow-up-options'))]);
      if(ticket!==state.ticket||state.disposed||state.id!==id)return;
      if(detail.status==='rejected'){if(!quiet){state.error=detail.reason?.message||'error';draw();}return;}
      const before=JSON.stringify([state.call,state.artifacts]);
      state.error='';state.detail=detail.value;take(detail.value.call);state.artifacts=artifacts.status==='fulfilled'?artifacts.value.artifacts||[]:[];if(follow.status==='fulfilled')state.follow=follow.value;
      if(quiet&&before===JSON.stringify([state.call,state.artifacts]))return;
      draw();
      if(!quiet&&state.call.direction==='inbound')void request('conversation-workflow',{kind:'call',source_id:id,revision:0,action:'read'}).then(()=>options.onChange?.({call:state.call,read:true})).catch(()=>{});
    }
    // Notes save themselves a moment after the typing stops, and before anything else that writes the call.
    function saved(text,symbol){const note=body.querySelector('[data-saved]');if(!note)return;note.innerHTML=text?`${symbol?icon(symbol):''}${esc(text)}`:'';note.dataset.on=String(!!text);if(text&&symbol==='check')setTimeout(()=>{if(note.isConnected&&!state.dirty)note.dataset.on='false';},1600);}
    /** The words belong to the call they were typed on, also when another call is chosen before they are saved. */
    async function saveNotes(){
      clearTimeout(state.saveTimer);const before=state.saving;
      if(!state.dirty||!state.call){await before;return;}
      const id=state.id,notes=state.notes,revision=state.revision,own=`calls/${encodeURIComponent(id)}`,here=()=>state.id===id;state.dirty=false;
      const send=at=>request(`${own}/draft`,{revision:at,notes},'PATCH');
      const saving=state.saving=(async()=>{
        await before;
        try{
          let result;
          try{result=await send(here()?state.revision:revision);}
          catch(error){if(error.status!==409&&error.statusCode!==409&&!/revision|conflict/i.test(error.code||''))throw error;result=await send(Number((await request(own)).call?.revision)||0);}
          if(!here())return;take(result.call);if(!state.dirty)saved(t('calls_saved','Saved'),'check');options.onChange?.({call:state.call});
        }catch(error){
          if(!here()){notify(t('calls_not_saved','Not saved'));return;}
          if(!state.dirty){state.notes=notes;state.dirty=true;}saved(t('calls_not_saved','Not saved'),'triangle-exclamation');
        }
      })();
      await saving;if(state.saving===saving)state.saving=null;
    }
    async function saveOutcome(){
      if(!state.outcome||state.busy)return;state.busy=true;draw();
      try{
        await saveNotes();const nodes=[...state.picks],call=state.call;
        const result=await request(path('/wrap-up'),{operation_id:state.operation||=uid(),revision:state.revision,disposition:state.outcome,notes:state.notes,next_action:state.due?'follow_up':nodes.length?'complete':'none',due_at:state.due,channel:'call',source_node_ids:nodes,...(state.due?{title:t('calls_call_name','Call {name}',{name:call.customer_name||formatPhone(call.customer_number)})}:{})});
        state.operation='';take(result.call);state.busy=false;draw();options.onChange?.({call:state.call});setTimeout(()=>{if(!state.disposed)void load({quiet:true});},1500);
      }catch(error){state.busy=false;draw();notify(error.message);if(/revision|conflict|already/i.test(error.code||''))void load({quiet:true});}
    }
    /** After the outcome is saved, calling again is a to-do on the calling list, as a follow-up saved with it would be. */
    async function followUp(due){
      const call=state.call;if(!due||state.busy)return;state.busy=true;
      try{
        await window.PlatformAPI.request(`/v1/work/organizations/${encodeURIComponent(ui.org())}/todos`,{method:'POST',body:{kind:'follow_up',id:`call_follow_up_${call.id}`,channel:'call',title:t('calls_call_name','Call {name}',{name:call.customer_name||formatPhone(call.customer_number)}),body:state.notes,due_at:due,project_id:call.project_id||'',
          metadata:{follow_up:{call_id:call.id,contact_id:call.contact_id||'',contact_name:call.customer_name||'',phone:call.customer_number||'',purpose:call.metadata?.purpose||'',completion_policy:'explicit'}}}});
        state.planned=due;state.following=false;options.onChange?.({call,followUp:due});
      }catch(error){notify(error.message);}finally{state.busy=false;draw();}
    }
    function setReveal(name,open){reveal(body.querySelector(`[data-reveal="${name}"]`),open);}
    async function onClick(event){
      const button=event.target.closest('[data-act]');if(!button||!el.contains(button))return;const {act,value,due}=button.dataset;
      try{
        if(act==='reload'){state.error='';draw();await load();}
        else if(act==='call-back')await busy(button,()=>callBack({call:state.call,projectId:options.projectId}));
        else if(act==='open')await openPanel({call_id:state.id},{projectId:options.projectId});
        else if(act==='outcome'){state.outcome=state.outcome===value?'':value;const hint=state.follow?.suggestions?.[value]?.due_at;state.due=state.outcome?hint||'':'';draw();}
        else if(act==='due'){state.due=state.due===due?'':due;draw();}
        else if(act==='save-outcome')await saveOutcome();
        else if(act==='follow'){state.following=!state.following;button.setAttribute('aria-expanded',String(state.following));setReveal('follow',state.following);}
        else if(act==='follow-due')await followUp(due);
      }catch(error){notify(error.message);}
    }
    function onChange(event){
      const input=event.target;
      if(input.dataset.work){if(input.checked)state.picks.add(input.dataset.work);else state.picks.delete(input.dataset.work);}
      else if(input.dataset.dueInput&&input.value){const due=new Date(input.value).toISOString();if(input.dataset.dueInput==='due'){state.due=due;draw();}else void followUp(due);}
    }
    function onInput(event){if(event.target.dataset.notes===undefined)return;state.notes=event.target.value;state.dirty=true;saved('');clearTimeout(state.saveTimer);state.saveTimer=setTimeout(()=>void saveNotes(),700);}
    const onBlur=event=>{if(event.target.dataset?.notes!==undefined&&state.dirty)void saveNotes();};
    el.addEventListener('click',onClick);el.addEventListener('change',onChange);el.addEventListener('input',onInput);el.addEventListener('focusout',onBlur);
    // A live call, or a recording on its way, is read again until it settles.
    const stop=poll(8000,()=>{if(!state.call||state.dirty||state.busy)return;if(LIVE.has(state.call.state)||state.call.wrap_up_state==='processing_effects'||(state.artifacts||[]).some(a=>!['ready','failed'].includes(a.state)))void load({quiet:true});});
    const onCalls=()=>{const call=phone?.currentCall;if(call?.id===state.id&&call.revision!==state.revision&&!state.dirty)void load({quiet:true});};
    window.addEventListener('fm:customer-calls:changed',onCalls);
    function context(){const call=state.call;return {view:'call',call_id:state.id,person:call?.customer_name||formatPhone(call?.customer_number),outcome:call?resultOf(call).label:'',needs_outcome:needsOutcome()?'yes':'no',when:call?.created_at||''};}
    draw();void load();
    return {context,refresh:()=>load({quiet:true}),
      update(change={}){
        for(const key of ['onChange','onContext','callBack','projectId'])if(change[key]!==undefined)options[key]=change[key];
        if(!change.callId||change.callId===state.id)return void load({quiet:true});
        void saveNotes();state.ticket++;Object.assign(state,{id:change.callId,call:null,detail:null,artifacts:null,follow:null,error:'',outcome:'',due:'',planned:'',following:false,busy:false,notes:'',dirty:false,operation:''});state.picks.clear();
        body.replaceChildren();if(!reduced()){body.classList.remove('fmcv-swap');void body.offsetWidth;body.classList.add('fmcv-swap');}draw();void load();
      },
      destroy(){void saveNotes();state.disposed=true;state.ticket++;stop();window.removeEventListener('fm:customer-calls:changed',onCalls);el.remove();}};
  }

  // ── Call scripts ─────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Call scripts are workflows (comms/calls/script-workflows.ts): Templates' workflows list and editor with only call
   * scripts in it (documents/studio.js, embed collection call_script). Scripts that were flows before become workflows the
   * first time someone who may edit them opens it. onEditing(open) says a script is open, which takes the whole space.
   */
  function mountScripts(root,options={}){
    let handle=null,gone=false,active=true;
    const host=document.createElement('div');host.className='fmcv-scripts';root.replaceChildren(host);
    async function open(){
      host.innerHTML=skeleton(5);
      try{
        const app=await window.FirstMateEmbeddableApps?.prepare?.('documents.studio');
        if(gone)return;if(typeof app?.mount!=='function')throw new Error('The script editor did not load.');
        await convertFlowScripts().catch(error=>console.warn('Call scripts could not be converted',error));
        if(gone)return;host.innerHTML='';
        handle=app.mount({root:host,panelRoot:host,roots:{main:host},orgId:ui.org(),instanceId:'call-scripts',params:{embed:{collection:'call_script',onEditing:value=>options.onEditing?.(!!value)}}})||{};
        handle.setActive?.(active);if(options.scriptId)handle.open?.(options.scriptId);
      }catch(error){handle=null;if(!gone)host.innerHTML=failed('reload-scripts');}
    }
    host.addEventListener('click',event=>{if(event.target.closest('[data-act=reload-scripts]'))void open();});
    ui.whenStyled?.(host);void open();
    return {open:id=>handle?.open?.(id),setActive(value){active=!!value;handle?.setActive?.(active);},destroy(){gone=true;handle?.destroy?.();host.remove();}};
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

  // ── Where an older link goes ─────────────────────────────────────────────────────────────────────────────────────
  /** History is the inbox's Calls, the Call center is Call lists and Manager view, scripts are in the settings window. */
  function resolveRoute(at=route()){
    const view=clean(at.communicationsView),mode=clean(at.centerMode),entry=clean(at.communicationsEntry);
    const lists={view:'lists',...(entry?{entry}:{})},calls={view:'inbox',inboxView:'calls'};
    if(view==='scripts')return {view:'scripts'};
    if(view==='history')return calls;
    if(view==='center'||at.tab==='chat.center'||mode)return mode==='manager'&&canManage()?{view:'manager'}:mode==='personal'?calls:lists;
    if(view==='manager')return canManage()?{view:'manager'}:lists;
    if(view==='lists'||entry||at.callQueue)return lists;
    return {view:'inbox'};
  }

  // ── The older shell ──────────────────────────────────────────────────────────────────────────────────────────────
  // chat/app.js and comms/project.js still mount this until the Communications page (GP-745) draws the views itself: a header
  // with the views' tabs, or a project's list of calls, over the views above. Remove it with its last caller.
  const SETTINGS_TABS=[{id:'setup',title:t('calls_phone_setup','Phone setup'),icon:'fa-phone'},{id:'layout',title:t('calls_app_layout','App layout'),icon:'fa-table-columns'}];
  const SHELL_VIEWS=['inbox','lists','history','center'];
  Portal.navigation?.registerSchema?.('communicationsView',{history:'push',values:[...SHELL_VIEWS,'setup','layout','scripts'],scopes:[{tab:'chat'}]});
  Portal.navigation?.registerSchema?.('communicationsFilter',{history:'replace',scopes:[{tab:'chat'}]});
  Portal.navigation?.registerSchema?.('centerMode',{history:'push',values:['personal','call','manager'],scopes:[{tab:'chat.center'}]});
  const shells=new Set();
  /** The calls of a project (or of everyone), and the one chosen beside them. */
  function mountCalls(root,options){
    const state={calls:[],cursor:'',query:'',filter:'all',callId:'',pane:null,loaded:false,error:'',sequence:0,disposed:false},types=options.contactTypes||null;
    root.innerHTML=`<div class="fmcv fmcv-calls" data-project-calls><div class="fmcv-main"><div class="fmcv-bar" data-bar></div><div class="fmcv-people" data-call-list></div></div><div class="fmcv-pane" data-call-detail></div></div>`;
    const split=root.firstElementChild,bar=split.querySelector('[data-bar]'),list=split.querySelector('[data-call-list]'),pane=split.lastElementChild;ui.whenStyled?.(split);
    function draw(){
      if(state.disposed)return;
      bar.hidden=!state.loaded;if(!state.loaded){paint(list,state.error?failed('reload'):skeleton(5));return;}
      const shown=types?state.calls.filter(call=>types.shown(call)):state.calls;
      paint(bar,`<select data-filter aria-label="${esc(t('calls_filter','Calls shown'))}">${[['all','calls_everyone','Everyone'],['mine','calls_mine','Mine'],['wrap_up','calls_needs_outcome','Needs outcome']].map(([value,key,text])=>`<option value="${value}" ${state.filter===value?'selected':''}>${esc(t(key,text))}</option>`).join('')}</select>${types&&state.calls.length?types.buttonHtml(state.calls):''}<button type="button" class="fmcv-btn primary" data-act="new-call">${icon('phone')}<span>${esc(t('calls_new_call','New call'))}</span></button>`);
      void paintRows(list,shown.map(call=>{const result=resultOf(call),seconds=connectedFor(call),open=['needs_wrap_up'].includes(call.wrap_up_state);
        return `<article class="fmcv-row${call.id===state.callId?' is-current':''}" data-row="${esc(call.id)}"><button type="button" class="fmcv-row-main" data-act="select" data-id="${esc(call.id)}" aria-current="${call.id===state.callId}"><span class="fmcv-result" data-tone="${missed(call)?'bad':''}">${icon(missed(call)?'phone-slash':call.direction==='inbound'?'phone-volume':'phone')}</span><span class="fmcv-row-text"><strong>${esc(call.customer_name||formatPhone(call.customer_number)||t('calls_unknown','Unknown'))}</strong><small>${esc([result.label,seconds?clock(seconds):'',dayText(call.created_at)].filter(Boolean).join(' · '))}</small></span>${open?`<span class="fmcv-chip" data-tone="warn">${esc(t('calls_needs_outcome','Needs outcome'))}</span>`:''}</button></article>`;}).join('')+
        (shown.length?'':empty('phone',state.query||state.filter!=='all'||state.calls.length?t('calls_no_matches','No matches'):t('calls_none','No calls')))+
        (state.cursor?`<button type="button" class="fmcv-btn fmcv-more" data-act="more" data-row="more">${esc(t('calls_more','More'))}</button>`:''),true);
      split.classList.toggle('is-open',!!state.callId);
    }
    async function load(more=false){
      const sequence=++state.sequence,params={limit:'50',query:state.query,project_id:options.projectId||'',cursor:more?state.cursor:'',...(state.filter==='mine'?{owner_user_id:ui.user()}:state.filter==='wrap_up'?{wrap_up_state:'needs_wrap_up'}:{})};
      try{const result=await request(`calls?${Object.entries(params).filter(([,value])=>value).map(([key,value])=>`${key}=${encodeURIComponent(value)}`).join('&')}`);if(sequence!==state.sequence||state.disposed)return;
        state.calls=more?[...state.calls,...result.calls||[]]:result.calls||[];state.cursor=result.next_cursor||'';state.loaded=true;state.error='';draw();}
      catch(error){if(sequence===state.sequence&&!state.disposed){state.error=error.message;if(!state.loaded)draw();}}
    }
    function select(id){
      state.callId=id;draw();
      if(!id){const old=state.pane;state.pane=null;setTimeout(()=>{old?.destroy();if(!state.callId)pane.replaceChildren();},reduced()?0:200);return;}
      const call=state.calls.find(item=>item.id===id)||{};
      pane.innerHTML=`<header class="fmcv-pane-head"><strong>${esc(call.customer_name||formatPhone(call.customer_number)||t('calls_unknown','Unknown'))}</strong><button type="button" class="fmcv-icon" data-act="close" aria-label="${esc(t('calls_close','Close'))}">${icon('xmark')}</button></header><div class="fmcv-pane-body" data-one></div>`;
      state.pane?.destroy();state.pane=mountCall(pane.querySelector('[data-one]'),{callId:id,projectId:options.projectId,onChange:()=>void load()});
    }
    const onClick=event=>{
      if(event.target.closest('[data-contact-type-filter]')&&types){types.open(event.target.closest('button'),()=>state.calls,draw);return;}
      const button=event.target.closest('[data-act]');if(!button||button.closest('.fmcv-call'))return;const {act,id}=button.dataset;
      if(act==='new-call')void busy(button,()=>openPanel({project_id:options.projectId||''},{projectId:options.projectId})).catch(error=>notify(error.message));
      else if(act==='select')select(id);else if(act==='close')select('');else if(act==='more')void load(true);else if(act==='reload')void load();
    };
    const onChange=event=>{if(event.target.dataset.filter===undefined)return;state.filter=event.target.value;void load();};
    root.addEventListener('click',onClick);root.addEventListener('change',onChange);
    let timer=0;const later=()=>{clearTimeout(timer);timer=setTimeout(()=>{if(!state.disposed)void load();},250);};
    window.addEventListener('fm:customer-calls:changed',later);const stop=poll(30000,()=>void load());
    draw();void load();
    return {redraw:draw,refresh:load,search(query){query=String(query||'');if(query===state.query)return;state.query=query;later();},
      destroy(){state.disposed=true;stop();clearTimeout(timer);state.pane?.destroy();window.removeEventListener('fm:customer-calls:changed',later);root.removeEventListener('click',onClick);root.removeEventListener('change',onChange);}};
  }
  // GP-687: on a phone Communications has no header search (its views have their own); held once per tab for the page.
  const searchHidden=new Set();
  function hideHeaderSearch(tab){if(!searchHidden.has(tab)&&Portal.topbar?.hidePhoneSearch?.(tab))searchHidden.add(tab);}
  function mount(root,options={}){
    if(options.projectId)return mountCalls(root,options);
    hideHeaderSearch(options.standalone?`chat.${options.standalone}`:'chat');
    const chrome=window.AppChrome,alone=options.standalone||'';
    const state={view:'',handle:null,inbox:null,active:true,settings:null};
    const words={inbox:['Communications','comments'],lists:[t('calls_lists','Call lists'),'list-check'],history:[t('calls_calls','Calls'),'clock-rotate-left'],center:[t('calls_center','Call center'),'headset'],scripts:[t('calls_scripts','Call scripts'),'file-lines']};
    const settingsLabel=t('calls_settings','Communications settings');
    const header=()=>chrome.header({title:alone?words[alone]?.[0]||'':'Communications',icon:`fa-${alone?words[alone]?.[1]||'comments':'comments'}`,strip:alone==='center'&&canManage()?chrome.tabStrip({label:words.center[0],attribute:'data-center-mode',selected:route().centerMode==='manager'?'manager':'call',items:[{id:'call',title:words.lists[0],icon:'fa-list-check'},{id:'manager',title:t('calls_manager','Manager view'),icon:'fa-user-tie'}]}):alone?'':chrome.tabs('communications',state.view,'data-view',{},{strip:true}),
      actions:`<button type="button" class="fmcm-settings-btn" data-comms-settings aria-label="${esc(settingsLabel)}" title="${esc(settingsLabel)}">${icon('gear')}</button>`});
    root.innerHTML=`<div class="fmcm">${header()}<div class="fmcm-inbox" data-inbox hidden></div><main class="fmcm-shell-view" data-content></main></div>`;
    const frame=root.firstElementChild,content=root.querySelector('[data-content]'),inbox=root.querySelector('[data-inbox]');ui.whenStyled?.(frame);
    function redrawHeader(){root.querySelectorAll('.fmcm>:is([data-app-header],app-tab-strip)').forEach(node=>node.remove());frame.insertAdjacentHTML('afterbegin',header());}
    function show(view,fromRoute=false){
      if(SETTINGS_TABS.some(tab=>tab.id===view)){// an older link to a settings view: its window, over the view that was there
        openSettings(view);const under=state.view||chrome.resolve('communications');if(!alone)Portal.navigation?.replace?.({tab:'chat',communicationsView:under});if(state.view)return;view='';}
      view=alone||chrome.resolve('communications',view);
      if(view===state.view&&view!=='center')return;state.view=view;
      root.querySelectorAll('[data-view]').forEach(button=>button.setAttribute('aria-current',button.dataset.view===view?'page':'false'));
      inbox.hidden=view!=='inbox';content.hidden=view==='inbox';
      state.handle?.destroy?.();state.handle=null;content.replaceChildren();
      if(view==='inbox'){state.inbox||=options.mountInbox?.(inbox,{tab:alone?'chat.inbox':'chat'})||{};state.inbox.activate?.();}
      else if(view==='scripts')state.handle=mountScripts(content,{onEditing:open=>frame.classList.toggle('is-script-open',open)});
      else if(view==='history')state.handle=mountCalls(content,{});
      else if(view==='center'&&route().centerMode==='manager'&&canManage())state.handle=mountView(content,'manager');
      else state.handle=mountView(content,'lists');
      if(!fromRoute&&!alone&&!Portal.navigation?.applying)Portal.navigation?.push?.({tab:'chat',communicationsView:view});
    }
    function openSettings(tab){
      if(state.settings){if(tab)state.settings.select(tab);return;}
      const modal=chrome.settingsModal({id:'communications-settings',title:settingsLabel,selected:tab||'setup',tabs:SETTINGS_TABS,onClose:()=>{if(state.settings===modal)state.settings=null;},
        render:(body,id)=>{
          if(id==='layout'){body.innerHTML=`<div class="fmcm-layout-settings">${chrome.settings('communications')}</div>`;return null;}
          const pane=document.createElement('div');pane.className='fmcm-phone-settings';pane.dataset.phoneSettings='';body.append(pane);
          return window.FirstMateSmsRegistration?.mountPhoneSettings?.(pane,{orgId:ui.org()})||null;
        }});
      state.settings=modal;
    }
    const onClick=event=>{const button=event.target.closest('button');if(!button)return;
      if(button.dataset.view)show(button.dataset.view);else if(button.dataset.commsSettings!==undefined)openSettings();
      else if(button.dataset.centerMode){Portal.navigation?.push?.({centerMode:button.dataset.centerMode},{source:'call-center-mode',ownedKeys:['centerMode']});state.view='';show('center',true);redrawHeader();}};
    const onLayout=()=>{redrawHeader();if(!alone)show(route().communicationsView,true);};
    root.addEventListener('click',onClick);window.addEventListener('fm:app-placements:updated',onLayout);window.addEventListener('fm:app-subviews:updated',onLayout);
    const shell={options,show,state};shells.add(shell);show(alone||route().communicationsView,true);
    return {refresh:()=>state.handle?.refresh?.(),setActive(value){state.active=!!value;if(value&&state.view==='inbox')state.inbox?.activate?.();},
      destroy(){shells.delete(shell);state.settings?.close();state.handle?.destroy?.();state.inbox?.destroy?.();root.removeEventListener('click',onClick);window.removeEventListener('fm:app-placements:updated',onLayout);window.removeEventListener('fm:app-subviews:updated',onLayout);}};
  }
  function mountView(root,view,options={}){return view==='manager'?mountManager(root,options):mountLists(root,options);}
  // Back and Forward, and links followed while a page is open: the shell's view, and the person a list address names.
  Portal.navigation?.registerHandler?.('communications-workspace',{priority:420,apply:at=>{
    for(const {options,show,state} of shells)if(!options.standalone&&at.tab==='chat'){const view=at.communicationsView||window.AppChrome.resolve('communications');if(view!==state.view)show(view,true);}
    if(at.communicationsEntry&&at.communicationsEntry!==phone?.currentEntry)for(const view of listViews.values())view.openRoute?.();
  }});
  Portal.CommunicationsWorkspace={mountView,mountCall,mountScripts,callBack,canManage,resolveRoute,mount};
})();
