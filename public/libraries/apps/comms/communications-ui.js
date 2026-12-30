(function(){
  'use strict';
  const Portal = window.Portal = window.Portal || {};
  if (Portal.CommunicationsUI) return;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const org = () => String(window.__APP?.userOrgId || window.__APP?.orgId || '');
  const user = () => String(window.__APP?.userId || Portal.currentUser?.id || '');
  let initialSession;const loadedAt=Date.now();
  const request = async (path, body, method) => {
    // PHP bootstrap identity can differ from the authenticated platform membership.
    if (!initialSession && Portal.auth?.syncPlatformSession) initialSession=Portal.auth.syncPlatformSession();
    if (initialSession) await initialSession;
    try{return await window.CommsAPI.customer(org(), path, body, method);}
    catch(error){
      // The legacy portal bridge may still be materializing membership records at boot.
      // Retry only a read, once; never repeat an externally visible operation here.
      if(body!==undefined||(method&&method!=='GET')||error.code!=='not_found'||Date.now()-loadedAt>8000)throw error;
      await new Promise(resolve=>setTimeout(resolve,750));
      return window.CommsAPI.customer(org(),path,body,method);
    }
  };
  const uid = () => crypto.randomUUID();
  const icon = name => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
  const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : 'No due date';
  const label = value => String(value || '').replaceAll('_',' ').replace(/^./, c => c.toUpperCase());
  // GP-8: communications.css and call-views.css (the views in workspace.js) arrive as <link>s; anything drawn with their
  // classes before they load paints unstyled. cssReady settles once both have loaded or failed (after 20 s at the most,
  // should neither event come); whenStyled(el) keeps el hidden behind an inline-styled "Loading…" until then.
  let cssLoaded=false;
  const cssSource=new URL(document.currentScript?.src || `${location.origin}/libraries/apps/comms/communications-ui.js`);
  function sheet(id,file){
    let link=document.getElementById(id);
    if (!link) {
      link = document.createElement('link'); link.id=id; link.rel='stylesheet';
      link.href=new URL(file,cssSource).href;
      document.head.append(link);
    } else if (link.sheet) return null;
    return new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);resolve(true);};
      const timer=setTimeout(done,20000);
      link.addEventListener('load',done,{once:true});link.addEventListener('error',done,{once:true});
    });
  }
  function css(){
    const waits=[sheet('fm-communications-css','communications.css?v=20261229-gp745'),sheet('fm-call-views-css','call-views.css?v=20261229-gp745')].filter(Boolean);
    if(!waits.length)return Promise.resolve(cssLoaded=true);
    return Promise.all(waits).then(()=>cssLoaded=true);
  }
  const cssReady=css();
  const loadingHtml=()=>`<div data-fmcm-css-wait role="status" style="display:flex;align-items:center;justify-content:center;gap:12px;min-height:160px;padding:24px;color:#475467;font:inherit;font-size:14px;font-weight:500"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_d2da77452877dd","Loading…") ?? "Loading…")}</span></div>`;
  function whenStyled(el){
    if(cssLoaded||!el)return;
    const display=el.style.display;el.style.display='none';el.insertAdjacentHTML('beforebegin',loadingHtml());
    const wait=el.previousElementSibling;
    void cssReady.then(()=>{wait?.remove();el.style.display=display;});
  }
  function notice(message){ Portal.ui?.showToast?.((globalThis.PlatformLanguage?.text("comms","m_643fa01aa77d59","Communications") ?? "Communications"),message,false); }
  function dialog(title, content, onSubmit, options={}){
    const el=document.createElement('dialog');el.className='fmcm-dialog';
    el.innerHTML=`<form><header><h2>${String(esc(title))}</h2><button type="button" data-close aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_3742924668fb10","Close") ?? "Close")}">${String(icon('xmark'))}</button></header><div class="fmcm-form-body">${String(content)}<p class="fmcm-error" role="alert" hidden></p></div><footer><button type="button" data-close>${(globalThis.PlatformLanguage?.htmlText("comms","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>${String(onSubmit?`<button class="fmcm-primary" type="submit">${esc(options.submit||'Save')}</button>`:'')}</footer></form>`;
    const before=document.activeElement;document.body.append(el);el.showModal();
    // It leaves the way it came in, whoever closes it: el.close() (and the el.remove() callers pair with it) plays the exit.
    const shut=HTMLDialogElement.prototype.close.bind(el),drop=Element.prototype.remove.bind(el);let leaving=false;
    const close=()=>{if(leaving)return;leaving=true;const done=()=>{shut();drop();before?.focus?.({preventScroll:true});};
      if(!cssLoaded||matchMedia('(prefers-reduced-motion: reduce)').matches)return done();
      el.classList.add('is-closing');el.inert=true;setTimeout(done,150);};
    el.close=close;el.remove=close;
    el.querySelectorAll('[data-close]').forEach(b=>b.onclick=close);
    el.addEventListener('cancel',event=>{event.preventDefault();close();});
    el.querySelector('form').onsubmit=async event=>{
      event.preventDefault();if(!onSubmit)return;
      const button=el.querySelector('[type=submit]'), error=el.querySelector('[role=alert]');button.disabled=true;button.setAttribute('aria-busy','true');error.hidden=true;
      try { await onSubmit(Object.fromEntries(new FormData(event.target)),el);close(); }
      catch(err){error.textContent=err.message;error.hidden=false;button.disabled=false;button.removeAttribute('aria-busy');}
    };
    return el;
  }
  const field=(title,name,value='',type='text',extra='')=>`<label class="fmcm-field">${esc(title)}<input aria-label="${esc(title)}" name="${esc(name)}" type="${type}" value="${esc(value)}" ${extra}></label>`;
  const area=(title,name,value='',extra='')=>`<label class="fmcm-field">${esc(title)}<textarea aria-label="${esc(title)}" name="${esc(name)}" ${extra}>${esc(value)}</textarea></label>`;
  const select=(title,name,values,selected='')=>`<label class="fmcm-field">${esc(title)}<select aria-label="${esc(title)}" name="${esc(name)}">${values.map(v=>{const [key,text]=Array.isArray(v)?v:[v,label(v)];return `<option value="${esc(key)}" ${key===selected?'selected':''}>${esc(text)}</option>`;}).join('')}</select></label>`;
  const projectField=(selected='')=>`<div data-project-picker>${field('Find a project','project_search','','search','placeholder="Search by project or customer name" autocomplete="off"')}${select('Project','project_id',[['','No project'],...(selected?[[selected,selected]]:[])],selected)}<p class="fmcm-help" data-project-status></p></div>`;
  function bindProjectPicker(el,selected=''){
    const host=el.querySelector('[data-project-picker]');if(!host)return;
    let sequence=0,timer;const input=host.querySelector('[name=project_search]'),select=host.querySelector('[name=project_id]'),status=host.querySelector('[data-project-status]');
    async function search(initial=false){const ticket=++sequence;status.textContent=(globalThis.PlatformLanguage?.text("comms","m_c38c62c76bb405","Finding projects…") ?? "Finding projects…");
      try{const data=await request(`call-context?${initial&&selected?`project_id=${encodeURIComponent(selected)}`:`query=${encodeURIComponent(input.value)}`}`);
        if(ticket!==sequence||!el.isConnected)return;const value=select.value;
        const retained=[...select.options].find(o=>o.value===value);select.innerHTML=`<option value="">${(globalThis.PlatformLanguage?.htmlText("comms","m_4e38a5f25060ba","No project") ?? "No project")}</option>`+(data.projects||[]).map(p=>`<option value="${esc(p.id)}">${esc(p.title)}</option>`).join('');
        if(value&&!data.projects.some(p=>p.id===value)&&retained)select.append(retained);select.value=value;status.textContent=data.projects.length?'':'No matching projects.';
      }catch(error){if(ticket===sequence)status.textContent=error.message;}}
    input.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>void search(),250);});void search(true);
  }
  function project(projectId,projectTab='comms',extra={}){
    if(!projectId)return;
    navigate({tab:'viewer',project:projectId,projectTab,...extra});
  }
  function navigate(patch){Portal.navigation?.push?.(patch);void Portal.navigation?.applyCurrent?.({source:'communications-link'});}
  const phoneKey=value=>{const digits=String(value||'').replace(/\D/g,'');return digits.length===10?'1'+digits:digits;};
  const groupThread=thread=>thread?.group_mms===true||thread?.metadata?.sms_group?.mode==='group_mms';
  const members=thread=>thread?.participants||[];
  const readOnlyGroup=thread=>groupThread(thread)&&(thread.read_only===true||members(thread).length>8);
  const phoneLabel=value=>Portal.PhoneTray?.formatPhone(value)||String(value||'');
  const threadTitle=thread=>groupThread(thread)?members(thread).slice(0,members(thread).length>8?2:8).map(member=>member.name||phoneLabel(member.address)).join(', ')+(members(thread).length>8?` + ${members(thread).length-2} others`:''):thread.contact_name||phoneLabel(thread.contact_address)||'Conversation';
  async function textInbox(cursor){
    const [privateInbox,groups]=await Promise.all([cursor?Promise.resolve({conversations:[]}):window.CommsAPI.inbox(org(),{channel:'sms',limit:250}),window.CommsAPI.sms.groups.list(org(),{limit:100,...(cursor?{cursor}:{})})]);
    const conversations=new Map((privateInbox.conversations||[]).map(thread=>[thread.id,thread]));
    for(const group of groups.items||[])conversations.set(group.id,{...conversations.get(group.id),...group,group_mms:true});
    return {conversations:[...conversations.values()].sort((a,b)=>String(b.last_message_at||b.updated_at||b.last_message?.created_at||'').localeCompare(String(a.last_message_at||a.updated_at||a.last_message?.created_at||''))),nextCursor:groups.nextCursor};
  }
  async function textDetail(thread){
    if(!groupThread(thread)){const result=await window.CommsAPI.conversation(org(),thread.id),detail={...thread,...result.conversation};if(groupThread(detail))return textDetail(detail);return {thread:detail,messages:(result.conversation?.messages||[]).filter(message=>message.channel==='sms')};}
    const [detail,page]=await Promise.all([window.CommsAPI.sms.groups.get(org(),thread.id),window.CommsAPI.sms.groups.messages(org(),thread.id,{limit:100})]);
    return {thread:{...thread,...detail.conversation,group_mms:true},messages:[...(page.items||[])].reverse(),nextCursor:page.nextCursor};
  }
  function threadLine(thread){return thread.local_number||thread.metadata?.sms_group?.local_number||'';}
  async function textReply(thread,body,number){
    if(readOnlyGroup(thread))throw new Error('This group is read-only. Choose a private reply to an incoming sender.');
    if(groupThread(thread))return window.CommsAPI.sms.groups.send(org(),thread.id,{text:body.text,idempotency_key:body.idempotency_key,...(body.image?{image_media_id:body.image.media_id}:{})});
    if(!number)throw new Error('Choose a text-ready company line.');
    return window.CommsAPI.reply(org(),thread.id,{...body,business_number:number});
  }
  function textDraft(contacts){let groupId='',groupSignature='';return async(body,number)=>{
    if(!number)throw new Error('Choose a text-ready company line.');
    if(contacts.length===1){const contact=contacts[0];if(contact.project_id){const sent=await window.CommsAPI.sms.send(org(),contact.project_id,{to:contact.phone,...body,business_number:number});return {...sent,id:sent.message?.conversation_id};}if(!groupId){const created=await window.CommsAPI.sms.createPrivate(org(),{address:contact.phone,name:contact.name||'',...(contact.id?{contact_id:contact.id}:{})});groupId=created.conversation.id;}const sent=await window.CommsAPI.reply(org(),groupId,{...body,business_number:number});return {...sent,id:groupId};}
    const participants=contacts.map(contact=>({address:contact.phone,name:contact.name||'',...(contact.id?{contact_id:contact.id}:{})}));
    const signature=JSON.stringify([number,participants.map(item=>phoneKey(item.address)).sort()]);
    if(!groupId||groupSignature!==signature){const created=await window.CommsAPI.sms.groups.create(org(),participants,number);groupId=created.conversation.id;groupSignature=signature;}
    const sent=await textReply({id:groupId,group_mms:true},body,number);return {...sent,id:groupId};
  };}
  function messageContent(message,thread){
    const sender=typeof message.sender==='string'?message.sender:message.sender?.address;
    const author=members(thread).find(member=>phoneKey(member.address)===phoneKey(sender));
    const mediaId=message.image_media_id||message.metadata?.sms_image?.media_id;
    const attachments=message.attachments||message.metadata?.media||[];
    const videos=attachments.filter(item=>/^video\//i.test(item.content_type||'')).filter(item=>{try{return ['https:','http:'].includes(new URL(item.url,location.origin).protocol);}catch{return false;}});
    const urls=[...(mediaId?[window.PlatformAPI.media.fileUrl(org(),mediaId)]:[]),...attachments.filter(item=>/^image\//i.test(item.content_type||'')).map(item=>item.url)].filter(url=>{try{return ['https:','http:'].includes(new URL(url,location.origin).protocol);}catch{return false;}});
    return `${groupThread(thread)&&message.direction==='inbound'?`<strong class="fm-text-author">${esc(author?.name||phoneLabel(sender)||'Participant')}</strong>`:''}<span class="fm-text-body">${esc(message.text||'')}</span>${urls.map(url=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(url)}" alt="Attached image" loading="lazy"></a>`).join('')}${videos.map(item=>`<video controls playsinline preload="metadata" aria-label="Attached video" src="${esc(item.url)}"></video>`).join('')}<small>${esc(date(message.created_at))}${message.direction==='outbound'&&message.status?' · '+esc(label(message.status)):''}</small>${message.deliveries?.length?`<details class="fm-text-deliveries"><summary>Delivery (${message.deliveries.length})</summary>${message.deliveries.map(item=>`<div>${esc(members(thread).find(member=>phoneKey(member.address)===phoneKey(item.recipient))?.name||phoneLabel(item.recipient))}: ${esc(label(item.status))}</div>`).join('')}</details>`:''}${readOnlyGroup(thread)&&message.direction==='inbound'&&sender?privateReplyButton(message,thread):''}`;
  }
  function privateReplyButton(message,thread){const sender=typeof message.sender==='string'?message.sender:message.sender?.address,name=members(thread).find(member=>phoneKey(member.address)===phoneKey(sender))?.name||phoneLabel(sender);return `<button type="button" class="fm-text-private-button" data-private-reply="${esc(message.id)}" data-private-sender="${esc(sender)}" data-private-name="${esc(name)}" aria-label="Reply privately to ${esc(name)}">${icon('reply')}<span>Reply privately to ${esc(name)}</span></button>`;}
  function readOnlyMarkup(){return '<div class="fm-text-readonly" role="status">Read-only group</div><div data-readonly-replies></div>';}
  function bindReadOnlyReplies(root,thread,messages,{isCurrent=()=>root.isConnected,onPrivateConversation}){
    const footer=root.querySelector('[data-readonly-replies]');if(!footer)return;
    const latest=[...messages].reverse().find(message=>message.direction==='inbound');
    const reset=()=>{footer.innerHTML=latest?privateReplyButton(latest,thread):'<p>No incoming sender selected.</p>';};
    function choose(event){const button=event.target.closest('[data-private-reply]');if(!button||!isCurrent())return;const id=button.dataset.privateReply,name=button.dataset.privateName;
      footer.innerHTML=`<div class="fm-text-private-head"><span><strong>Private reply to ${esc(name)}</strong><small>${esc(phoneLabel(button.dataset.privateSender))} · Only this person will receive your reply.</small></span><button type="button" data-cancel-private aria-label="Cancel private reply" title="Cancel private reply">${icon('xmark')}</button></div>${Portal.PhoneTray.textComposer()}<p class="fm-phone-error" data-text-error role="alert" hidden></p>`;
      footer.querySelector('[data-cancel-private]').onclick=reset;const form=footer.querySelector('form');form.querySelector('[data-send-text]').setAttribute('aria-label','Send private reply');form.querySelector('[data-send-text]').title='Send private reply';
      Portal.PhoneTray.bindTextComposer(form,async body=>{const result=await window.CommsAPI.sms.groups.replyPrivately(org(),thread.id,{reply_to_message_id:id,text:body.text,idempotency_key:body.idempotency_key,...(body.image?{image_media_id:body.image.media_id}:{})});if(isCurrent())await onPrivateConversation({id:result.conversation_id,contact_name:name,contact_address:result.recipient,local_number:result.local_number,project_id:thread.project_id||''});});form.elements.message.focus();
    }
    reset();footer.addEventListener('click',choose);root.querySelector('.fm-phone-messages,.fmpm-messages').onclick=choose;
  }
  function memberSummary(thread){return groupThread(thread)?`<details class="fm-text-members"><summary>${members(thread).length} participants</summary>${members(thread).map(member=>`<div><strong>${esc(member.name||phoneLabel(member.address))}</strong>${member.name?` <span>${esc(phoneLabel(member.address))}</span>`:''}</div>`).join('')}</details>`:'';}
  function lineLabel(number){const line=(Portal.CustomerPhone?.status?.numbers||[]).find(item=>phoneKey(item.phone_number)===phoneKey(number));return `Text using ${esc(line?.label||'Phone line')} (${esc(phoneLabel(number).replace(/^\((\d{3})\) /,'$1-'))})`;}
  function recipientPicker(root,{initial=[],onCompose,isCurrent=()=>root.isConnected}){
    root.classList.add('fm-text-recipient-picker');
    const selected=new Map(initial.map(contact=>[phoneKey(contact.phone),contact]));let matches=[],searchId=0,timer;
    root.innerHTML=`<div class="fm-text-recipients" aria-label="Selected recipients"></div><label class="fm-phone-search">${icon('magnifying-glass')}<input type="search" aria-label="Find a contact to text" placeholder="Name or phone number" autocomplete="off"></label><button type="button" class="fm-text-add-number" data-add-number hidden>${icon('plus')}<span></span></button><div data-text-contacts class="fm-text-contact-list"></div><p class="fm-phone-error" data-recipient-error role="alert" hidden></p><div class="fm-text-recipient-footer"><span data-recipient-count></span><button type="button" data-compose-recipients>${icon('comment-sms')} Continue</button></div>`;
    const input=root.querySelector('input'),list=root.querySelector('[data-text-contacts]'),error=root.querySelector('[data-recipient-error]'),button=root.querySelector('[data-compose-recipients]');
    function render(){root.querySelector('.fm-text-recipients').innerHTML=[...selected].map(([key,contact])=>`<button type="button" data-remove-recipient="${esc(key)}" aria-label="Remove ${esc(contact.name||phoneLabel(contact.phone))}">${esc(contact.name||phoneLabel(contact.phone))}${icon('xmark')}</button>`).join('');button.disabled=!selected.size;root.querySelector('[data-recipient-count]').textContent=`${selected.size}/8 selected`;
      list.innerHTML=matches.map((contact,index)=>`<button type="button" class="fm-phone-result" data-text-contact="${index}" aria-pressed="${selected.has(phoneKey(contact.phone))}" ${contact.phone?'':'disabled'}><span class="fm-phone-person">${icon(selected.has(phoneKey(contact.phone))?'circle-check':'user')}</span><span>${esc(contact.name||'Contact')}<small>${esc(phoneLabel(contact.phone)||'No phone number')}</small></span></button>`).join('')||'<p class="fm-phone-thread-empty">No matching contacts.</p>';}
    list.onclick=event=>{const row=event.target.closest('[data-text-contact]');if(!row)return;const contact=matches[Number(row.dataset.textContact)],key=phoneKey(contact.phone);error.hidden=true;if(selected.has(key))selected.delete(key);else if(selected.size<8)selected.set(key,contact);else{error.textContent='A group can have up to 8 recipients.';error.hidden=false;}render();};
    root.querySelector('.fm-text-recipients').onclick=event=>{const row=event.target.closest('[data-remove-recipient]');if(row){selected.delete(row.dataset.removeRecipient);render();}};
    button.onclick=()=>onCompose([...selected.values()]);
    const add=root.querySelector('[data-add-number]');
    function typedNumber(){const value=input.value.trim(),digits=value.replace(/\D/g,'');if(!/^[+\d\s().-]+$/.test(value))return '';return digits.length===10?'+1'+digits:digits.length===11&&digits[0]==='1'?'+'+digits:'';}
    function updateNumber(){const number=typedNumber();add.hidden=!number;add.querySelector('span').textContent=number?`Add ${phoneLabel(number)}`:'';add.disabled=selected.has(phoneKey(number));}
    add.onclick=()=>{const phone=typedNumber();if(!phone)return;if(selected.size>=8){error.textContent='A group can have up to 8 recipients.';error.hidden=false;return;}selected.set(phoneKey(phone),{phone,name:phoneLabel(phone)});input.value='';error.hidden=true;updateNumber();render();void load();input.focus();};
    input.onkeydown=event=>{if(event.key==='Enter'&&!add.hidden){event.preventDefault();add.click();}};
    async function load(){const id=++searchId,query=input.value;list.textContent='Loading contacts...';try{const result=await request(`voice/contacts?query=${encodeURIComponent(query)}`);if(!isCurrent()||id!==searchId||input.value!==query)return;matches=result.contacts||[];render();}catch(err){if(isCurrent()&&id===searchId)list.textContent=err.message;}}
    input.oninput=()=>{searchId++;updateNumber();clearTimeout(timer);timer=setTimeout(()=>void load(),180);};render();void load();input.focus();
  }
  Portal.PhoneTexting={isGroup:groupThread,isReadOnly:readOnlyGroup,title:threadTitle,line:threadLine,inbox:textInbox,detail:textDetail,reply:textReply,draft:textDraft,messageContent,memberSummary,lineLabel,recipientPicker,readOnlyMarkup,bindReadOnlyReplies};
  function callStatus(call){if(!call.connected_at&&call.direction==='inbound'&&['no_answer','busy','rejected'].includes(call.state))return 'Missed call';if(!call.connected_at&&call.state==='no_answer')return 'No answer';const start=Date.parse(call.connected_at||''),end=Date.parse(call.ended_at||'');if(Number.isFinite(start)&&Number.isFinite(end)&&end>=start){const seconds=Math.round((end-start)/1000);return `${Math.floor(seconds/60)}m ${String(seconds%60).padStart(2,'0')}s`;}if(call.state==='ended'&&!call.connected_at)return call.direction==='inbound'?'Missed call':'No answer';return label(call.state);}
  // Playback, speed and seeking are libraries/audio-player; the download link stays here (it fetches with the session first).
  function voicePlayer(url){return `<div class="fm-voice-player">${window.FirstMateAudioPlayer.html({url,label:'Voicemail'})}<a class="fm-voice-download" href="${esc(url)}" download="voicemail.mp3" aria-label="Download voicemail" title="Download voicemail">${icon('download')}</a></div>`;}
  function bindVoicePlayer(root){root.querySelectorAll('.fm-voice-player').forEach(player=>{const link=player.querySelector('.fm-voice-download');if(!link)return;let busy=false;link.onclick=async event=>{event.preventDefault();if(busy)return;busy=true;link.setAttribute('aria-busy','true');player.querySelector('[data-download-error]')?.remove();try{const response=await fetch(link.href,{credentials:'same-origin'});if(!response.ok)throw new Error('Recording unavailable');const blob=await response.blob(),url=URL.createObjectURL(blob),download=document.createElement('a');download.href=url;download.download=/wav/i.test(blob.type)?'voicemail.wav':'voicemail.mp3';document.body.append(download);download.click();download.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch{const error=document.createElement('small');error.dataset.downloadError='';error.setAttribute('role','alert');error.textContent='Could not download the voicemail. Please try again.';player.append(error);}finally{busy=false;link.removeAttribute('aria-busy');}};});}
  // GP-659: whether the company has FirstMate calling (comms.voice). The phone status says so once loaded, else the
  // organization's flags; unknown reads as on, as before the switch existed. Off: no Call center, no voicemail, no
  // browser phone; every call is dialed from the person's own phone and logged as an external call.
  const voiceOn=()=>{const known=Portal.CustomerPhone?.status?.voice_feature;if(typeof known==='boolean')return known;const flag=Portal.appFlags?.value?.('comms','voice',null);return typeof flag==='boolean'?flag:true;};
  // GP-695: whether FirstMate calling works right now: the switch is on and the company's browser calling is set up
  // (the phone status reads settings.enabled false while comms.voice is off). Not known yet reads as off, so nothing that
  // needs our phone (Auto dial, power dialing, taking incoming calls) shows until the status says it works.
  const callingReady=()=>voiceOn()&&Portal.CustomerPhone?.status?.settings?.enabled===true;
  // The inbox every place shares (comms/kit.js, GP-745): its files come with the first look at it, styles before anything is drawn.
  let inboxFiles=null;
  function inbox(){
    if(window.CommsKit&&window.CommsComposer)return Promise.resolve(window.CommsKit);
    const runtime=window.FirstMateEmbeddableApps;
    inboxFiles||=Promise.all([runtime.stylesheet('/libraries/apps/comms/kit.css?v=20261229-gp745',{id:'comms-kit-css'}),runtime.ensureFiles(['/libraries/apps/comms/resubscribe.js','/libraries/apps/comms/kit-composer.js','/libraries/apps/comms/kit.js']),
      // Dictation and audio notes are the reply box's buttons: they are there with it, not a moment later.
      window.FirstMateAudioNotes?null:runtime.ensureFiles(['/libraries/audio-notes/audio-notes.js']).catch(()=>null)]).then(()=>window.CommsKit).catch(error=>{inboxFiles=null;throw error;});
    return inboxFiles;
  }
  // Communications' settings (comms/settings.js): one set of pages for the window behind the gear and for Settings ›
  // Communications, with their files and what they use, the first time either opens.
  let settingsFiles=null;
  function settings(){
    const runtime=window.FirstMateEmbeddableApps;
    settingsFiles||=Promise.all([runtime.stylesheet('/libraries/apps/comms/settings.css?v=20261230-gp750',{id:'comms-settings-css'}),
      runtime.ensureFiles(['/libraries/settings-kit/kit.js']).then(()=>window.FirstMateSettingsKit.styled()).then(()=>runtime.ensureFiles(['/libraries/apps/comms/resubscribe.js','/libraries/apps/comms/settings.js'])).then(()=>runtime.ensureFiles(['/libraries/apps/comms/settings-phone.js','/libraries/apps/comms/settings-messages.js']))]).then(()=>window.FirstMateCommsSettings).catch(error=>{settingsFiles=null;throw error;});
    return settingsFiles;
  }
  Portal.CommunicationsUI={inbox,settings,voiceOn,callingReady,cssReady,cssLoaded:()=>cssLoaded,whenStyled,esc,org,user,request,uid,icon,date,label,notice,dialog,field,area,select,project,navigate,projectField,bindProjectPicker,callStatus,voicePlayer,bindVoicePlayer};
})();
