/* GP-694: the call tray. A call with one person (a call-list entry, a follow-up, a call back, a call from the history)
 * opens here, not in the phone (phone-tray.js): who they are and what the call is about, the number and Start call,
 * the call's script, and a Text tab with their texts. No dialer, no contacts, no voicemail: it is one call.
 * The call itself is the one call panel (calling-runtime.js), shown here the way a project window's Call tray shows it
 * (phone-tray.js projectCallHost, `focused`): controls, script player, notes and outcome are never drawn twice.
 * Without FirstMate calling (comms.voice off, GP-659) the phone is never shown and every call opens here, dialed from
 * the person's own phone, with its notes and outcome kept here. */
(function(){
  'use strict';
  const Portal=window.Portal=window.Portal||{};
  if(Portal.CallTray)return;
  const ui=Portal.CommunicationsUI;if(!ui)return;
  const {esc,icon,label,date,request}=ui;
  const terminal=new Set(['ended','canceled','failed','no_answer','busy','rejected']);
  const clean=value=>String(value??'').trim();
  const digits=value=>clean(value).replace(/\D/g,'').slice(-10);
  const phone=()=>Portal.CustomerPhone,phoneTray=()=>Portal.PhoneTray;
  const formatPhone=value=>phoneTray()?.formatPhone?.(value)||clean(value);
  const touch=()=>{try{return matchMedia('(pointer: coarse)').matches;}catch{return false;}};
  let shell,win,tray,callPane,textPane,host,who,about,notice,link=null,compact,titleEl,heading={text:'Call',name:''};
  // wanted: the input of a call asked for here, until the panel takes it; session: the call this tray holds.
  let wanted=null,session=null,adopting=false,advancing=0,hideTimer=0,textFor='',textTicket=0;
  const lists=new Map();

  function styles(){
    if(document.getElementById('fm-call-tray-styles'))return;
    const style=document.createElement('style');style.id='fm-call-tray-styles';style.textContent=`
    .fm-call-tray .fm-call-title{display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:default}
    .fm-call-tray.fm-tray-shell .fm-call-title>i,.fm-call-tray .fm-call-title>i{display:grid;place-items:center;flex:none;width:30px;height:30px;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:13px;box-shadow:0 2px 6px color-mix(in srgb,var(--primary,#d93025) 22%,transparent)}
    .fm-call-tray.fm-tray-shell[data-live=true] .fm-call-title>i{background:#12805c;box-shadow:0 0 0 3px #12b76a33}
    .fm-call-tray .fm-call-title>span{display:block;flex:1;min-width:0}
    .fm-call-tray .fm-call-title strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:650;line-height:1.25}
    .fm-call-tray[data-window=minimized] .fm-call-title{cursor:pointer}
    .fm-call-tray[data-window=minimized] .fm-call-title>i{width:24px;height:24px;font-size:11px;border-radius:7px}
    .fm-call-tray[data-window-sheet=true][data-window=fullscreen]>.fm-window-header{min-height:54px;padding-top:12px;padding-bottom:6px}
    .fm-call-tray[data-window-sheet=true] .fm-call-title strong{font-size:16px}
    .fm-call-pane{display:flex;flex-direction:column;min-height:100%}
    .fm-call-who{display:flex;align-items:center;gap:12px;padding:16px 16px 14px}
    .fm-call-avatar{display:grid;place-items:center;flex:none;width:44px;height:44px;border-radius:50%;background:color-mix(in srgb,var(--primary,#d93025) 10%,var(--fm-surface,#fff));color:var(--phone-accent);font-size:15px;font-weight:700;letter-spacing:.3px}
    .fm-call-who-text{flex:1;min-width:0}
    .fm-call-who-text strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:16px;font-weight:650;color:var(--text,#202124)}
    .fm-call-number{display:block;margin-top:2px;font-size:15px;font-weight:500;letter-spacing:.2px;color:var(--text,#202124);font-variant-numeric:tabular-nums}
    .fm-call-who-text small{display:flex;align-items:baseline;gap:6px;margin-top:4px;font-size:12px;line-height:1.4;color:var(--phone-muted);overflow-wrap:anywhere}
    .fm-call-who-text small>i{flex:none;width:12px;font-size:10px;text-align:center}
    .fm-call-tray .fm-call-who>button{flex:none;align-self:flex-start;display:grid;place-items:center;width:34px;height:34px;padding:0;border-radius:9px;color:var(--phone-muted)}
    .fm-call-tray .fm-call-who>button:hover{color:var(--phone-accent)}
    .fm-call-about{margin:0 16px 4px;padding:12px 14px;border-radius:10px;background:var(--bg,#f0f2f5)}
    .fm-call-about>span{display:block;font-size:10.5px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--phone-muted)}
    .fm-call-about>p{margin:4px 0 0;font-size:14px;line-height:1.45;font-weight:550;color:var(--text,#202124);overflow-wrap:anywhere}
    .fm-call-about>p.fm-call-note{font-size:12.5px;font-weight:400;color:var(--phone-muted);white-space:pre-line}
    .fm-call-facts{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:9px;font-size:11.5px;color:var(--phone-muted)}
    .fm-call-about>span+.fm-call-facts{margin-top:6px}
    .fm-call-facts>span{display:inline-flex;align-items:center;gap:5px;min-width:0}
    .fm-call-facts i{font-size:10px}
    .fm-call-notice{display:flex;flex-direction:column;align-items:center;gap:10px;padding:40px 22px;text-align:center;color:var(--phone-muted)}
    .fm-call-notice>i{display:grid;place-items:center;width:46px;height:46px;border-radius:14px;background:var(--bg,#f0f2f5);font-size:18px}
    .fm-call-notice strong{color:var(--text,#202124);font-size:14px}
    .fm-call-notice p{margin:0;font-size:12px;line-height:1.55;max-width:260px}
    .fm-call-tray .fm-call-notice button{margin-top:6px;min-height:36px;padding:7px 16px}
    .fm-call-host{flex:1}
    .fm-call-tray .fm-call-host .fmcp-body{padding:12px 16px 16px}
    .fm-call-tray .fm-call-host .fmcp.minimized .fmcp-body{display:block!important}
    .fm-call-tray .fm-call-host .fmcp.minimized .fmcp-footer{display:flex!important}
    .fm-call-tray .fm-call-host [data-phone=new-call]{display:none!important}
    .fm-call-tray .fm-call-host .fmcp-footer{justify-content:flex-end;padding:10px 16px 14px;border-top:0;background:transparent}
    .fm-call-tray .fm-call-host .fmcp-footer>.fmcm-help{display:none}
    .fm-call-tray .fm-call-host .fmcp-footer .fmcm-actions{width:100%;display:flex;gap:8px}
    .fm-call-tray .fm-call-host .fmcp-footer .fmcm-actions>button{flex:1}
    .fm-call-host[data-stage=ready][data-number-known=true] .fmcp-body>label.fmcm-field{display:none}
    .fm-call-host[data-stage=ready] .fmcp-body>.fmcm-help:not([data-phone-check-success]){display:none}
    .fm-call-host[data-stage=ready] .fmcm-form-grid>label:first-child{display:none}
    .fm-call-host[data-stage=ready][data-scripts=false] .fmcm-form-grid{display:none}
    .fm-call-host[data-stage=ready] .fmcm-form-grid{margin:2px 0 14px}
    .fm-call-tray .fm-call-host .fmcm-form-grid .fmcm-field{margin:0;font-size:11px;font-weight:600;color:var(--phone-muted)}
    .fm-call-tray .fm-call-host .fmcm-form-grid select{width:100%;min-height:38px;margin-top:5px;font-size:13px;font-weight:500;color:var(--text,#202124)}
    .fm-call-tray .fm-call-host .fmcp [data-phone=start]{min-height:46px;margin:0 0 4px;font-size:14px;border-radius:10px;gap:8px}
    .fm-call-extra{display:flex;flex-direction:column;align-items:center;gap:4px;margin:6px 0 2px}
    .fm-call-tray .fm-call-extra>button{display:inline-flex;align-items:center;gap:6px;min-height:34px;border:0;background:none;color:var(--phone-accent);font-size:12.5px;font-weight:600}
    .fm-call-tray .fm-call-extra>button:hover{background:none;text-decoration:underline}
    .fm-call-extra>p{margin:0;font-size:11.5px;line-height:1.5;text-align:center;color:var(--phone-muted)}
    .fm-call-text{display:flex;flex-direction:column;gap:8px}
    .fm-call-text-line{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--phone-muted)}
    .fm-call-text-line select{min-width:0;max-width:65%;min-height:30px;border:1px solid var(--phone-line);border-radius:7px;background:var(--panel,#fff);color:var(--text,#202124);font:inherit;padding:3px 6px}
    .fm-call-text-line b{font-weight:600;color:var(--text,#202124)}
    .fm-call-text .fm-phone-thread{min-height:0;flex:1}
    .fm-call-text .fm-phone-messages{max-height:none;min-height:180px;flex:1}
    .fm-call-text .fm-phone-thread-head small{font-variant-numeric:tabular-nums}
    @media(prefers-reduced-motion:reduce){.fm-call-tray *{transition:none!important;animation:none!important}}`;
    document.head.append(style);
  }

  function mount(){
    if(shell)return true;
    const windows=window.FirstMateWindows,shellApi=window.FirstMateWindowShell;
    if(!windows?.attach||!shellApi?.trayWindow||!phoneTray()?.projectCallHost)return false;
    styles();
    const main=document.querySelector('main.main')||document.querySelector('.main')||document.body;
    shell=document.createElement('aside');shell.className='fm-phone-tray fm-call-tray';shell.setAttribute('aria-label','Call');shell.hidden=true;
    const header=document.createElement('header'),title=document.createElement('div'),body=document.createElement('div');
    title.className='fm-call-title';title.tabIndex=0;title.innerHTML=`${icon('phone')}<span><strong data-call-title>Call</strong></span>`;
    titleEl=title.querySelector('[data-call-title]');
    compact=document.createElement('div');compact.className='fm-phone-compact';
    header.append(title);shell.append(header,body);main.append(shell);
    callPane=document.createElement('div');callPane.className='fm-call-pane';
    callPane.innerHTML='<section class="fm-call-who" data-call-who></section><section class="fm-call-about" data-call-about hidden></section><div class="fm-call-notice" data-call-notice role="status" hidden></div><div class="fm-call-host" data-call-host></div>';
    who=callPane.querySelector('[data-call-who]');about=callPane.querySelector('[data-call-about]');notice=callPane.querySelector('[data-call-notice]');host=callPane.querySelector('[data-call-host]');
    tray=shellApi.trayWindow({element:shell,header,title,body,label:'Call tabs',tabs:[{id:'call',label:'Call',element:callPane},{id:'text',label:'Text'}],onSelect:id=>{if(id==='text')void loadText();}});
    textPane=tray.panel('text');textPane.classList.add('fm-phone-extra','fm-call-text');
    tray.hide?.('text');
    win=windows.attach({element:shell,header,title,body:tray.body,host:main,contentTarget:main.querySelector(':scope > #mainPanels'),name:'call-tray',label:'Call',mode:'docked',resetOnHide:true,
      width:340,height:560,minWidth:280,minHeight:260,dockWidth:380,mobileFullDock:true,mobileSheet:true,sheetMinimize:live,minimizedHeight:32,allowFullscreen:false,
      topInset:()=>document.getElementById('platformTopbar')?.offsetHeight||0,
      onChange:({mode})=>{drawTitle();const state=phone()?.state,minimized=mode==='minimized';if(state&&link?.hosting&&state.minimized!==minimized){state.minimized=minimized;state.panel?.classList.toggle('minimized',minimized);}},
      onClose:close});
    header.querySelector('.fm-window-controls')?.prepend(compact);
    compact.onclick=event=>{const button=event.target.closest('[data-phone]');if(button){event.stopPropagation();void phoneTray()?.action(button.dataset.phone,button);}else win.restore();};
    // Start call uses the browser phone when calling is set up; Call from my phone logs a call made from the device.
    // Captured, so it runs before the panel starts the call (which redraws it at once).
    host.addEventListener('click',event=>{const start=event.target.closest('[data-phone=start]');if(!start||start.disabled)return;chooseMode(false);if(mode()==='external')dialFromDevice();},true);
    callPane.addEventListener('click',onClick);
    for(const name of ['fm:customer-calls:changed','fm:comms:setup-changed','fm:app-flags:updated'])window.addEventListener(name,syncText);
    window.addEventListener('fm:customer-calls:next',()=>{if(link?.hosting)advancing=Date.now();});
    return true;
  }
  // The header says where the call is; minimized, it says who it is with (the person's card is hidden then).
  function drawTitle(){if(!titleEl)return;const minimized=win?.state?.mode==='minimized';titleEl.textContent=minimized&&heading.name?heading.name:heading.text;titleBox()?.setAttribute('aria-label',minimized?`Open call${heading.name?` with ${heading.name}`:''}`:heading.text);}
  const titleBox=()=>shell?.querySelector('.fm-call-title');
  function live(){const call=phone()?.state?.call;return !!call&&!terminal.has(call.state)&&!!link?.hosting;}
  function browserReady(){return ui.voiceOn()&&phone()?.status?.settings?.enabled===true;}
  function mode(){return phone()?.state?.panel?.querySelector('[name=mode]')?.value||(browserReady()?'browser':'external');}
  function chooseMode(device){const select=phone()?.state?.panel?.querySelector('[name=mode]');if(select&&[...select.options].some(o=>o.value==='browser'))select.value=device?'external':'browser';}
  function dialNumber(){const panel=phone()?.state?.panel,value=clean(panel?.querySelector('[name=customer_number]')?.value);if(!value||value.startsWith('+'))return value;const local=value.replace(/\D/g,'');return local?`${panel.querySelector('[name=country_code]')?.value||'+1'}${local}`:'';}
  // On a phone, a call from the device opens its dialer as the call notes start (the same tap).
  function dialFromDevice(){if(touch()){const number=dialNumber();if(number)phone()?.deviceCall?.(number);}}

  function onClick(event){
    const button=event.target.closest('button');if(!button||!callPane.contains(button))return;
    if(button.dataset.callDevice!==undefined){chooseMode(true);dialFromDevice();void phoneTray()?.action('start',button);return;}
    if(button.dataset.callProject!==undefined){const id=button.dataset.callProject;if(live())win.setMode('minimized');ui.project(id);return;}
    if(button.dataset.callClose!==undefined){hide();return;}
  }

  // What this tray shows about the person: from the call once there is one, else what was asked for and the entry.
  function subject(state){
    const c=state.call,p=state.prepared||{},e=state.entry||null,project=e?.project&&typeof e.project==='object'?e.project:null;
    const number=clean(c?.customer_number||p.customer_number||e?.phone);
    const contacts=Array.isArray(project?.contacts)?project.contacts.filter(x=>x&&typeof x==='object'):[];
    const contact=(digits(number)&&contacts.find(x=>digits(x.phone||x.mobile||x.phone_number)===digits(number)))||contacts.find(x=>x.primary)||null;
    const name=clean(c?.customer_name||p.customer_name||e?.name||contact?.name);
    const address=[clean(e?.address||project?.address),[clean(e?.city||project?.city),[clean(e?.state||project?.state),clean(e?.postal_code||project?.postal_code)].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
    const generic=new Set(['','customer call',name.toLowerCase()]);
    const purpose=[c?.metadata?.purpose,p.purpose,e?.title].map(clean).find(value=>!generic.has(value.toLowerCase()))||'';
    const note=[e?.payload?.notes,e?.payload?.note,e?.metadata?.notes,e?.metadata?.description].map(clean).find(Boolean)||'';
    const blocked=clean(e?.blocked_reason);
    return {name,number,email:clean(contact?.email),address,projectId:clean(c?.project_id||p.project_id||e?.project_id),contactId:clean(c?.contact_id||p.contact_id||e?.contact_id||contact?.id),
      purpose,note,list:e?(lists.get(e.id)||(phone()?.dialer?.active?clean(phone().dialer.title):'')):'',attempts:Number(e?.attempt_count)||0,last:e?.last_attempt||null,due:clean(e?.due_at),
      numberKnown:digits(number).length>=7&&!['Missing phone number','Invalid phone number'].includes(blocked)};
  }
  function initials(name){const parts=clean(name).split(/\s+/).filter(part=>/\p{L}/u.test(part));return parts.length?(parts[0][0]+(parts.length>1?parts.at(-1)[0]:'')).toUpperCase():'';}
  function whoMarkup(person){
    const avatar=initials(person.name);
    return `<span class="fm-call-avatar" aria-hidden="true">${avatar?esc(avatar):icon('user')}</span><div class="fm-call-who-text"><strong>${esc(person.name||formatPhone(person.number)||'New call')}</strong>${person.name&&person.number?`<span class="fm-call-number">${esc(formatPhone(person.number))}</span>`:''}${person.address?`<small>${icon('location-dot')}<span>${esc(person.address)}</span></small>`:''}${person.email?`<small>${icon('envelope')}<span>${esc(person.email)}</span></small>`:''}</div>${person.projectId?`<button type="button" data-call-project="${esc(person.projectId)}" aria-label="Open project" title="Open project">${icon('folder-open')}</button>`:''}`;
  }
  function aboutMarkup(person){
    const facts=[];
    if(person.list)facts.push(`<span>${icon('list-check')}${esc(person.list)}</span>`);
    if(person.last)facts.push(`<span>${icon('clock-rotate-left')}${esc(`${person.attempts} earlier ${person.attempts===1?'call':'calls'} · ${person.last.result?.disposition?label(person.last.result.disposition):ui.callStatus(person.last)} ${date(person.last.ended_at||person.last.created_at)}`)}</span>`);
    else if(person.list)facts.push(`<span>${icon('phone')}First call</span>`);
    if(person.due)facts.push(`<span>${icon('calendar')}Due ${esc(date(person.due))}</span>`);
    if(!person.purpose&&!person.note&&!facts.length)return '';
    return `${person.purpose?`<span>Calling about</span><p>${esc(person.purpose)}</p>`:''}${person.note?`<p class="fm-call-note">${esc(person.note)}</p>`:''}${facts.length?`<div class="fm-call-facts">${facts.join('')}</div>`:''}`;
  }
  function paint(element,html){if(element.fmHtml===html)return;element.fmHtml=html;element.innerHTML=html;}

  /** Every render of the call panel while it is in this tray (phone-tray.js update). */
  function update(state){
    if(!shell)return;
    const c=state.call,person=subject(state),active=!!c&&!terminal.has(c.state),panel=state.panel;
    notice.hidden=true;who.hidden=false;
    paint(who,whoMarkup(person));
    const aboutHtml=aboutMarkup(person);paint(about,aboutHtml);about.hidden=!aboutHtml;
    heading={name:person.name||formatPhone(person.number),text:!c?'Call':c.wrap_up_state==='saved'?'Call saved':c.wrap_up_state==='processing_effects'?'Saving the call…':!active?'Call ended':c.mode==='external'?'Calling from your phone':label(c.state)};
    drawTitle();
    shell.dataset.live=String(active&&c.mode==='browser');
    shell.setAttribute('aria-label',person.name?`Call with ${person.name}`:'Call');
    // Before the call: no dialer. The number is known (else it can be typed), the script is chosen, and one tap starts it.
    host.dataset.stage=!c?'ready':active?'live':c.wrap_up_state==='saved'?'done':'wrap';
    host.dataset.numberKnown=String(person.numberKnown);
    const pick=panel?.querySelector('[name=flow_choice]');host.dataset.scripts=String((pick?.options.length||0)>1);
    const start=panel?.querySelector('[data-phone=start]');
    if(start&&!c){
      const browser=browserReady(),text=start.textContent.trim()==='Calling…'?'Calling…':browser?'Start call':'Call from my phone';
      const html=`${icon(browser?'phone':'mobile-screen-button')} ${esc(text)}`;if(start.fmLabel!==html||!start.innerHTML.includes(text)){start.fmLabel=html;start.innerHTML=html;}
      let extra=start.nextElementSibling;if(!extra?.matches?.('[data-call-extra]')){extra=document.createElement('div');extra.className='fm-call-extra';extra.dataset.callExtra='';start.after(extra);}
      paint(extra,browser?`<button type="button" data-call-device>${icon('mobile-screen-button')} Call from my phone</button>`:`<p>${esc(touch()?'Your phone dials the number. Keep your notes and the outcome here.':'Dial from your own phone. Keep your notes and the outcome here.')}</p>`);
    }
    // Minimized: who is on the call, and its controls while it is live (as the phone's minimized bar has them).
    const compactHtml=active&&c.mode==='browser'&&(!c.owner_user_id||c.owner_user_id===ui.user())?`<button data-phone="mute" aria-label="${state.muted?'Unmute':'Mute'}" title="${state.muted?'Unmute':'Mute'}" aria-pressed="${!!state.muted}" ${!state.sdkCall||state.busy?'disabled':''}>${icon(state.muted?'microphone-slash':'microphone')}</button><button data-phone="hangup" aria-label="End call" title="End call" ${state.busy?'disabled':''}>${icon('phone-slash')}</button>`:'';
    if(compact.fmHtml!==compactHtml){compact.fmHtml=compactHtml;compact.innerHTML=compactHtml;compact.querySelectorAll('button').forEach(button=>button.dataset.minimizedVisible='');}
    win.setMinimizedWidth?.(active?320:260);
    if(state.minimized&&win.state.mode!=='minimized')win.setMode('minimized');
    else if(!state.minimized&&win.state.mode==='minimized')win.restore();
    syncText();
  }

  // ── Texts with this person. Their private conversation (found by number) or a new one; texting must be set up.
  function textLines(){const status=phone()?.status||{},lines=Array.isArray(status.sms_numbers)?status.sms_numbers.filter(line=>line?.phone_number):[];return lines;}
  function textingOn(){return (typeof Portal.can!=='function'||Portal.can('comms.sms')!==false)&&textLines().length>0&&!!Portal.PhoneTexting&&!!phoneTray()?.bindTextComposer;}
  function syncText(){
    if(!tray||!link?.hosting)return;
    const state=phone()?.state,person=state&&subject(state),show=textingOn()&&!!person?.numberKnown;
    tray.hide?.('text',!show);
    if(!show&&tray.selected==='text')tray.select('call');
    if(show&&tray.selected==='text'&&textFor!==digits(person.number))void loadText();
  }
  async function loadText(force=false){
    const state=phone()?.state;if(!state||!textPane)return;
    const person=subject(state),key=digits(person.number);
    if(!force&&textFor===key&&textPane.childElementCount)return;
    textFor=key;const ticket=++textTicket;
    const lines=textLines(),status=phone()?.status||{},preferred=lines.find(line=>line.phone_number===textPane.querySelector('[name=business_number]')?.value)||lines.find(line=>line.phone_number===status.default_number)||lines[0];
    const lineHtml=lines.length>1?`<label class="fm-call-text-line">Text using<select name="business_number">${lines.map(line=>`<option value="${esc(line.phone_number)}" ${line===preferred?'selected':''}>${esc(line.label&&line.label!==line.phone_number?`${line.label} · ${formatPhone(line.phone_number)}`:formatPhone(line.phone_number))}</option>`).join('')}</select></label>`:`<div class="fm-call-text-line"><span>Text using</span><b>${esc(preferred?formatPhone(preferred.phone_number):'')}</b><input type="hidden" name="business_number" value="${esc(preferred?.phone_number||'')}"></div>`;
    textPane.innerHTML=`${lineHtml}<div class="fm-phone-thread"><div class="fm-phone-thread-head"><span><strong>${esc(person.name||formatPhone(person.number))}</strong><small>${esc(formatPhone(person.number))}</small></span><button type="button" data-text-refresh aria-label="Refresh conversation" title="Refresh conversation">${icon('rotate')}</button></div><div class="fm-phone-messages" data-text-messages role="status"><p class="fm-phone-thread-empty">Loading messages…</p></div>${phoneTray().textComposer()}<p class="fm-phone-error" data-text-error role="alert" hidden></p></div>`;
    textPane.querySelector('[data-text-refresh]').onclick=()=>void loadText(true);
    const messagesEl=textPane.querySelector('[data-text-messages]'),line=()=>textPane.querySelector('[name=business_number]')?.value||'';
    const current=()=>ticket===textTicket&&textPane.isConnected;
    let send;
    try{
      const inbox=await Portal.PhoneTexting.inbox();if(!current())return;
      let thread=(inbox.conversations||[]).find(item=>!Portal.PhoneTexting.isGroup(item)&&digits(item.contact_address)===key),messages=[];
      if(thread){const detail=await Portal.PhoneTexting.detail(thread);if(!current())return;thread=detail.thread;messages=detail.messages||[];
        send=body=>Portal.PhoneTexting.reply(thread,body,line());
        if(thread.unread_count)void request('conversation-workflow',{kind:'conversation',source_id:thread.id,revision:0,action:'read'}).catch(()=>{});}
      else{const draft=Portal.PhoneTexting.draft([{name:person.name,phone:person.number,...(person.contactId?{id:person.contactId}:{}),...(person.projectId?{project_id:person.projectId}:{})}]);send=body=>draft(body,line());}
      messagesEl.removeAttribute('role');
      messagesEl.innerHTML=messages.map(message=>`<div class="fm-phone-bubble ${message.direction==='outbound'?'outbound':''}">${Portal.PhoneTexting.messageContent(message,thread)}</div>`).join('')||`<p class="fm-phone-thread-empty">${esc(thread?'No messages yet.':`No texts with ${person.name||formatPhone(person.number)} yet.`)}</p>`;
      messagesEl.scrollTop=messagesEl.scrollHeight;
    }catch(error){if(current())messagesEl.innerHTML=`<p class="fm-phone-thread-empty">${esc(error.message)}</p>`;}
    const form=textPane.querySelector('form');
    if(form&&current())phoneTray().bindTextComposer(form,async body=>{if(!send)throw new Error('This conversation could not be loaded. Refresh and try again.');await send(body);if(current())await loadText(true);});
  }

  // ── Showing, hiding and holding the call panel (phone-tray.js projectCallHost).
  function wants(state){return !!state&&(!ui.voiceOn()||!!state.entry||!!state.prepared&&(state.prepared===wanted||state.prepared===session));}
  function placed(hosting){
    if(hosting){clearTimeout(hideTimer);advancing=0;return;}
    queueMicrotask(()=>{if(link&&!link.hosting){link.release();link=null;}});
    if(!shell||shell.hidden)return;
    const panel=phone()?.state?.panel;
    // Next contact or Skip: the list opens its next entry here; until then say so (or that the list is done).
    if(advancing&&Date.now()-advancing<2000&&(!panel||panel.hidden)){showNotice('spinner','Finding the next contact…','');clearTimeout(hideTimer);hideTimer=setTimeout(hide,10000);return;}
    hide();
  }
  function ensureLink(){return link ||= phoneTray().projectCallHost({node:host,focused:true,showing:()=>!!shell&&!shell.hidden,accepts:()=>wants(phone()?.state),placed,update});}
  function show(){
    if(!mount())return false;clearTimeout(hideTimer);
    if(shell.hidden)win.setVisible(true);else if(win.state?.mode==='minimized'&&!phone()?.state?.minimized)win.restore();
    return true;
  }
  function hide(){
    clearTimeout(hideTimer);advancing=0;session=null;
    if(!shell||shell.hidden)return;
    win.setVisible(false);textFor='';textTicket++;textPane.replaceChildren();paint(who,'');paint(about,'');about.hidden=true;notice.hidden=true;
    if(tray.selected!=='call')tray.select('call',{notify:false});
  }
  function showNotice(symbol,title,copy,action=''){
    if(!show())return;who.hidden=true;about.hidden=true;
    notice.innerHTML=`${icon(symbol)}<strong>${esc(title)}</strong>${copy?`<p>${esc(copy)}</p>`:''}${action}`;notice.hidden=false;
    heading={text:title,name:''};drawTitle();
  }
  async function close(){
    const state=phone()?.state;
    if(!link?.hosting||!state?.panel||state.panel.hidden){hide();return;}
    await phoneTray()?.action('close');
    if(state.panel.hidden||!link?.hosting)hide();
  }

  Portal.CallTray={
    /** Opens a call with one person here (CustomerPhone.open's input and options; options.list names a call list). */
    async open(input={},options={}){
      const customer=phone();if(!customer)return false;
      if(!show())return customer.open(input,options);
      if(input.entry?.id&&options.list)lists.set(input.entry.id,clean(options.list));
      wanted=input;
      try{
        const opened=await customer.open(input,options);
        if(opened!==false&&!link?.hosting)Portal.CallTray.adopt(customer.state);
        return opened;
      }finally{if(wanted===input)wanted=null;if(!link?.hosting)hide();}
    },
    /** phone-tray.js placeCall: the panel is showing with no project window holding it; take it when it is ours. */
    adopt(state=phone()?.state){
      if(adopting||!wants(state)||!state?.panel||state.panel.hidden)return false;
      adopting=true;
      try{if(!show())return false;session=state.prepared;ensureLink().claim();return !!link?.hosting;}
      finally{adopting=false;}
    },
    /** The call list has nothing more ready after Next contact or Skip on this entry (comms/workspace.js). */
    listDone(entryId=''){
      if(!advancing||!shell||shell.hidden||link?.hosting)return;
      clearTimeout(hideTimer);advancing=0;const listTitle=lists.get(entryId)||'';
      showNotice('check','That’s everyone for now',listTitle?`Nothing else on ${listTitle} is ready to call.`:'Nothing else on this list is ready to call.',`<button type="button" class="fmcm-primary" data-call-close>Close</button>`);
    }
  };
})();
