/* Shared app headers and organization-configurable groups. Placement never grants access. */
(function(){
  'use strict';
  if (window.AppChrome) return;
  const runtime = window.FirstMateEmbeddableApps;
  const esc = runtime.escapeHtml;
  const groups = new Map();
  // GP-113: an app's sub-tabs, declared once: { param, items:[{ id, title, icon, available? }] }. A group's members
  // are its parent's sub-tabs (registerGroup with `routeParam`); an app with its own view strip registers its own.
  // The Apps menu lists them under the app, and a person can pin each to the left column (left-column-pins.js).
  const subtabRegistry = new Map();
  let layouts = {}, loadedOrg = '', generation = 0;
  const org = () => String(window.__APP?.userOrgId || window.__APP?.orgId || '');
  // The project's group layout dialog. The header and tab strip are the slot library's `app_header` and `tab_strip`
  // renderers (app-slots.js, which the portal and the app manifest load with this file): AppChrome only forwards.
  const style = document.createElement('style');
  style.textContent = `
    .app-layout{padding:24px;max-width:800px;background:var(--panel,#fff);border:1px solid var(--border,#dadce0);border-radius:12px;margin:16px auto}.app-layout h2{font-size:20px;font-weight:600;margin:0 0 8px}.app-layout>p{font-size:13px;line-height:1.6;color:var(--muted,#5f6368)}.app-layout label{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:12px 0;border-bottom:1px solid var(--fm-border,#eaecf0)}.app-layout select{font:inherit;font-size:12px;padding:9px 12px;max-width:60%;border:1px solid var(--border,#dadce0);border-radius:8px;background:var(--panel,#fff)}.app-layout button{margin-top:16px;padding:9px 14px;border:0;border-radius:8px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;cursor:pointer}
    .app-layout-dialog{border:1px solid #e4e7ec;border-radius:14px;width:min(680px,calc(100vw - 40px));max-height:85vh;overflow:auto;padding:16px;font-family:inherit;font-size:14px;line-height:1.5;color:var(--text,#202124)}.app-layout-dialog::backdrop{background:rgba(16,24,40,.4)}.app-layout-dialog>[data-layout-close]{float:right;border:0;background:#f2f4f7;border-radius:8px;padding:8px 12px;cursor:pointer}
  `;
  document.head.appendChild(style);
  const chrome = () => {
    const renderers = window.AppSlots?.chrome;
    if (!renderers) throw new Error('AppChrome draws headers and tab strips through AppSlots: load app-runtime/app-slots.js too.');
    return renderers;
  };
  // strip: a tabStrip() (or tabs(...,{strip:true})), or a host an app fills with one: beside the title on a desktop,
  // full width under it on a phone (GP-63). end: a declared slot drawn in the header's tools (its `actions` are the
  // fallback until the slot's data is here).
  const header = (options) => chrome().headerHtml(options);
  // One tab strip for every app (FM-550). items: {id, title, short?, icon?, attribute?}; a tab's attribute (default
  // `attribute`) carries its id for the app's click handler, and the selected one is aria-current="page".
  const tabStrip = (options) => chrome().tabStripHtml(options);
  const fitStrip = (strip) => chrome().fitStrip(strip);
  function placement(group, id){ return layouts[group]?.members?.[id] || groups.get(group)?.members.find(member=>member.id===id)?.defaultPlacement || 'group'; }
  function members(group, context={}) {
    const definition=groups.get(group);
    if (!definition) return [];
    return definition.members.filter(member => ['group','both'].includes(placement(group,member.id)) &&
      (!member.available || member.available(context)) && runtime.evaluateAccess(definition.parent,{...context,surface:'portal_tab'}).allowed &&
      runtime.evaluateAccess(member.appId,{...context,surface:'portal_tab'}).allowed);
  }
  // GP-474: a member pinned to the left column on its own is its own app (left-column-pins.js). The group's strip,
  // default and route leave it out; opened from its pin it stands alone, with no strip. Unpinned, it is back. The
  // strip follows the order the person gave the app's views in More apps.
  const pins = () => window.FirstMateLeftColumnPins;
  const lower = (value) => String(value ?? '').toLowerCase();
  function shown(group, context={}) {
    const all=members(group,context), out=pins()?.pinnedOut?.(groups.get(group)?.parent) || new Set();
    const rest=all.filter(m=>!out.has(lower(m.id))), list=rest.length ? rest : all;
    return pins()?.orderSubviews ? pins().orderSubviews(groups.get(group)?.parent,list) : list;
  }
  function alone(group, context={}) {
    const id=pins()?.standalone?.(groups.get(group)?.parent);
    return id ? members(group,context).find(m=>lower(m.id)===id)?.id || '' : '';
  }
  // An app's own view strip (registerSubtabs): the items to draw now; none while one of them is open from its pin.
  function shownSubtabs(appId, items=[]) {
    if (pins()?.standalone?.(appId)) return [];
    const out=pins()?.pinnedOut?.(appId) || new Set(), rest=items.filter(item=>!out.has(lower(item?.id))), list=rest.length ? rest : items;
    return pins()?.orderSubviews ? pins().orderSubviews(appId,list) : list;
  }
  function resolve(group, requested, context={}) {
    const lone=alone(group,context);
    if (lone) return lone;
    const available=shown(group,context);
    return available.find(m=>m.id===requested)?.id || available.find(m=>m.id===(layouts[group]?.default || groups.get(group)?.default))?.id || available[0]?.id || '';
  }
  // options.strip: the shared tab strip (each member's icon and short label), with options.extra tabs after the
  // members (for example Settings). Without it, the header's compact pills.
  function tabs(group, selected, attribute, context={}, options={}) {
    if(alone(group,context))return '';
    if(options.strip)return tabStrip({label:groups.get(group)?.title || group,attribute,selected,
      items:[...shown(group,context).map(m=>({id:m.id,title:m.title,short:m.short,icon:m.icon})),...(options.extra || [])]});
    return `<nav class="app-tabs" aria-label="${esc(groups.get(group)?.title || group)}">${shown(group,context).map(m=>`<button type="button" ${attribute}="${esc(m.id)}" aria-current="${m.id===selected?'page':'false'}">${esc(m.title)}</button>`).join('')}</nav>`;
  }
  function settingsTabs(group,selected,attribute,back){
    return `<nav class="app-tabs" aria-label="${esc(groups.get(group)?.title)} settings"><button type="button" ${attribute}="${esc(back)}">Back</button>${(groups.get(group)?.settings || []).map(tab=>`<button type="button" ${attribute}="${esc(tab.id)}" aria-current="${selected===tab.id?'page':'false'}">${esc(tab.title)}</button>`).join('')}</nav>`;
  }
  function registerSubtabs(appId, {param, items, icon=''}={}){
    const id=String(appId || '').trim().toLowerCase();
    if (!id || !param || (typeof items!=='function' && !Array.isArray(items))) throw new Error('Sub-tabs need an app, a route param and their items.');
    subtabRegistry.set(id,{param:String(param),items,icon});
  }
  // The sub-tabs this person has now, each with the route that opens it.
  function subtabs(appId, context={}){
    const entry=subtabRegistry.get(String(appId || '').trim().toLowerCase());
    if (!entry) return [];
    const items=typeof entry.items==='function' ? entry.items(context) : entry.items;
    return (Array.isArray(items) ? items : []).filter(item=>item?.id && (!item.available || item.available(context)))
      .map(item=>({id:String(item.id),label:String(item.title || item.label || item.id),icon:item.icon || entry.icon || '',route:{[entry.param]:String(item.id)}}));
  }
  function registerGroup(definition){
    if (!definition.members.some(m=>m.id===definition.default)) throw new Error('An app group needs a declared default member.');
    const group={...definition,members:definition.members.map(m=>({...m,appId:m.appId || `${definition.parent}.${m.id}`}))};
    groups.set(group.id,group);
    if (group.routeParam) registerSubtabs(group.parent,{param:group.routeParam,icon:group.icon,items:context=>members(group.id,context)});
    const parent=runtime.getApp(group.parent);
    const originalVisible=parent?.visible;
    runtime.registerApp({...parent,visible:context=>(typeof originalVisible==='function'?originalVisible(context):originalVisible!==false) &&
      group.members.some(member=>['group','both'].includes(placement(group.id,member.id)))});
    for (const member of group.members) {
      runtime.registerApp({id:member.appId,title:member.title,icon:member.icon || group.icon,kind:'portal_tab',
        portalTabId:member.appId.replace(/^portal\./,''),surfaces:['portal_tab','app_group'],fullBleed:true,
        route:{parent:'portal',params:{...(parent?.route?.params || {}),tab:{default:member.appId.replace(/^portal\./,''),history:'push'}}},
        order:(parent?.order || 100)+group.members.indexOf(member)/100,
        // A member has no app entitlement of its own: it is its parent's, so it is offered with it, shows the parent's
        // welcome and Get Started starts the parent (GP-87: the Call center while Communications is offered).
        access:{...(parent?.access || {}),entitlementKey:group.parent},
        enabled:context=>runtime.evaluateAccess(group.parent,{...context,surface:'portal_tab'}).allowed && (!member.available || member.available(context)),
        visible:context=>context.surface==='app_group' || ['standalone','both'].includes(placement(group.id,member.id)),
        mount:context=>group.mount(member.id,context)});
    }
    return group;
  }
  async function load(){
    const organization=org(), token=++generation;
    if (organization!==loadedOrg){layouts={};loadedOrg=organization;}
    if (!organization || !window.PlatformAPI) return;
    const result=await window.PlatformAPI.request(`/organizations/${encodeURIComponent(organization)}/app-groups`);
    if(token!==generation || org()!==organization)return;
    const next=result.groups || {},changed=JSON.stringify(next)!==JSON.stringify(layouts);
    layouts=next;
    if(changed)window.dispatchEvent(new CustomEvent('fm:app-placements:updated'));
  }
  function settings(groupId){
    const group=groups.get(groupId), config=layouts[groupId] || {};
    // A part this organization or person does not have is not offered; its placement is kept as it is.
    const offered=group.members.filter(m=>!m.available || m.available({})), kept=group.members.filter(m=>!offered.includes(m));
    return `<form class="app-layout" data-app-layout="${esc(groupId)}"><h2>App layout</h2>${kept.map(m=>`<input type="hidden" name="${esc(m.id)}" value="${esc(placement(groupId,m.id))}">`).join('')}${offered.map(m=>`<label>${esc(m.title)}<select name="${esc(m.id)}">${[['group','In group'],['standalone','Standalone'],['both','Both'],['hidden','Hidden']].map(([v,l])=>`<option value="${v}" ${placement(groupId,m.id)===v?'selected':''}>${l}</option>`).join('')}</select></label>`).join('')}<label>Default tab<select name="default"><option value="" ${config.default===''?'selected':''}>No group (standalone apps only)</option>${offered.map(m=>`<option value="${esc(m.id)}" ${m.id===(config.default ?? group.default)?'selected':''}>${esc(m.title)}</option>`).join('')}</select></label><button type="submit">Save layout</button><p role="status" data-layout-status></p></form>`;
  }
  function openSettings(groupId){
    const dialog=document.createElement('dialog');
    dialog.className='app-layout-dialog';
    dialog.innerHTML=`<button type="button" data-layout-close aria-label="Close settings">Close</button>${settings(groupId)}`;
    dialog.querySelector('[data-layout-close]').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.appendChild(dialog);dialog.showModal();
  }
  document.addEventListener('click',event=>{const button=event.target.closest('[data-app-layout-open]');if(button)openSettings(button.dataset.appLayoutOpen);});
  document.addEventListener('submit',async event=>{
    const form=event.target.closest('[data-app-layout]');if(!form)return;event.preventDefault();
    const status=form.querySelector('[data-layout-status]'),button=form.querySelector('[type=submit]');
    button.disabled=true;
    try{
      const values=Object.fromEntries(new FormData(form)), {default:defaultId,...memberValues}=values;
      if(defaultId ? !['group','both'].includes(memberValues[defaultId]) : Object.values(memberValues).some(v=>['group','both'].includes(v)))throw new Error('Choose a default tab included in the group, or move all apps out of the group.');
      await window.PlatformAPI.request(`/organizations/${encodeURIComponent(org())}/app-groups/${encodeURIComponent(form.dataset.appLayout)}`,{method:'PUT',body:{default:defaultId,members:memberValues}});
      await load();status.textContent='Layout saved. Reopen the app to use the new layout.';
    }catch(error){status.textContent=error.message;}finally{button.disabled=false;}
  });
  // GP-617: every app's settings open in this one window, from a gear at the right end of the app's header: the title
  // and the tabs in one bar, the X at its end; Escape and the backdrop close it, and the app stays as it was under it.
  // Either Settings itself on one category (settingsTab and params: Settings draws its title and tabs in the bar), or
  // the app's own settings: tabs [{ id, title, icon? }] and render(body, tabId, modal), which may return { destroy }.
  // size 'small' is a form (a view's settings); 'large' (the default) is a whole app's settings. canClose(reason) may
  // return false to keep it open (Escape closing a popover inside it first, or a question about unsaved changes);
  // reason is 'escape', 'backdrop' or 'button' (the X). With animated:true the window comes and goes with a short
  // motion, and what render returned is destroyed once it is out of sight. With icon the bar is the one an agentic
  // window has (flows/agentic.js): the icon in a soft square, then the title, and no line under it.
  const settingsModalCss = `
    .fm-settings-modal-backdrop{position:fixed;inset:0;z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,.42)}
    .fm-settings-modal{position:relative;outline:0;display:flex;flex-direction:column;width:min(1280px,96vw);height:min(860px,92vh);max-height:92vh;overflow:hidden;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border:1px solid rgba(15,23,42,.12);border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28);font-family:inherit}
    .fm-settings-modal.is-small{width:min(560px,96vw);height:auto}
    .fm-settings-modal-bar{display:flex;align-items:center;gap:18px;min-height:68px;padding:12px 64px 12px 22px;border-bottom:1px solid var(--fm-border,#e4e7ec);box-sizing:border-box}
    .fm-settings-modal-title{margin:0;flex:0 0 auto;font-size:18px;line-height:1.2;font-weight:800;letter-spacing:-.2px;color:var(--fm-text,#101828)}
    .fm-settings-modal-bar.has-mark{gap:12px;min-height:62px;padding:16px 64px 8px 22px;border-bottom:0}
    .fm-settings-modal-mark{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:15px}
    .has-mark>.fm-settings-modal-title{font-size:17px;font-weight:700;letter-spacing:-.01em}
    .has-mark~.fm-settings-modal-close{top:16px;background:transparent;color:var(--fm-text-3,#667085);font-size:17px}
    .has-mark~.fm-settings-modal-close:hover{background:var(--fm-hover,rgba(15,23,42,.06))}
    .fm-settings-modal-tabs{display:flex;align-items:center;gap:4px;min-width:0;max-width:100%;padding:4px;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;background:var(--fm-surface-2,#f5f7fa);overflow-x:auto;box-sizing:border-box}
    .fm-settings-modal-tabs>button{display:inline-flex;align-items:center;gap:7px;min-height:36px;margin:0;padding:8px 13px;border:0;border-radius:999px;background:transparent;color:var(--fm-text-2,#667085);font:850 11.5px/1 inherit;white-space:nowrap;cursor:pointer}
    .fm-settings-modal-tabs>button[aria-selected="true"]{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 1px 4px rgba(16,24,40,.13)}
    .fm-settings-modal-close{position:absolute;top:17px;right:16px;z-index:4;display:inline-grid;place-items:center;width:34px;height:34px;border:0;border-radius:10px;background:var(--fm-surface-2,#f2f4f7);color:var(--fm-text-2,#344054);font-size:15px;cursor:pointer}
    .fm-settings-modal-close:hover{background:var(--fm-hover,#e4e7ec)}
    .fm-settings-modal-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:20px 22px}
    .fm-settings-modal.is-small .fm-settings-modal-body{flex:0 1 auto}
    .fm-settings-modal-bare .fm-settings-modal-body{display:flex;flex-direction:column;overflow:hidden;padding:0}
    .fm-settings-modal-bare .fm-settings-modal-close{top:14px}
    .fm-settings-modal-bare [data-settings-modal-host]{flex:1;min-height:0}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only{height:100%;padding:0}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout{display:grid;height:100%;min-height:0;grid-template-columns:auto minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);grid-template-areas:'title subtabs' 'content content';column-gap:18px;row-gap:0;overflow:hidden}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-heading{display:block;align-self:center;padding:14px 0 14px 22px}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-title{font-size:18px;letter-spacing:-.2px;color:var(--fm-text,#101828)}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-subtabs-slot{align-self:center;padding:12px 64px 12px 0}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-main{grid-area:content;grid-row:2;min-height:0;height:auto;overflow:hidden;border-top:1px solid var(--fm-border,#e4e7ec)}
    .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-main>.cs-card{height:100%;overflow-y:auto;overscroll-behavior:contain;border:0;border-radius:0;box-shadow:none;padding:20px 22px}
    .fm-settings-modal-bare .fm-settings-autosave-status{margin:0 64px 0 0}
    .fm-settings-modal-backdrop.is-animated{animation:fm-settings-modal-fade .2s ease backwards}
    .fm-settings-modal-backdrop.is-animated>.fm-settings-modal{animation:fm-settings-modal-rise .24s cubic-bezier(.22,.8,.24,1) backwards}
    .fm-settings-modal-backdrop.is-leaving{pointer-events:none;opacity:0;transition:opacity .17s ease}
    .fm-settings-modal-backdrop.is-leaving>.fm-settings-modal{transform:translateY(12px) scale(.985);transition:transform .17s ease}
    @keyframes fm-settings-modal-fade{from{opacity:0}}
    @keyframes fm-settings-modal-rise{from{transform:translateY(14px) scale(.985)}}
    .fm-settings-modal-state{display:flex;align-items:center;gap:8px;padding:24px;color:var(--fm-text-2,#667085)}
    @media(max-width:720px){
      .fm-settings-modal-backdrop{padding:0}
      .fm-settings-modal,.fm-settings-modal.is-small{width:100%;height:100%;max-height:none;border:0;border-radius:0}
      .fm-settings-modal-bar{flex-wrap:wrap;gap:10px;padding:14px 60px 12px 16px}
      .fm-settings-modal-tabs{flex:1 0 100%}
      .fm-settings-modal-close{top:13px;right:12px}
      .fm-settings-modal-bar.has-mark{min-height:54px;padding:10px 60px 8px 14px}
      .has-mark~.fm-settings-modal-close{top:10px;right:10px}
      .fm-settings-modal-body{padding:16px}
      .fm-settings-modal-bare .fm-settings-modal-close{top:10px}
      .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr);grid-template-areas:'title' 'subtabs' 'content'}
      .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-heading{padding:18px 64px 10px 16px}
      .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-subtabs-slot{padding:4px 16px 12px}
      .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-main{grid-row:3}
      .fm-settings-modal-bare .cs-wrap.embedded-tab-only .cs-layout .cs-main>.cs-card{padding:16px}
    }`;
  let settingsModalOpen = null;
  function settingsModal(options={}){
    if(!document.getElementById('fm-settings-modal-css')){const tag=document.createElement('style');tag.id='fm-settings-modal-css';tag.textContent=settingsModalCss;document.head.appendChild(tag);}
    settingsModalOpen?.close();
    const text=(key,fallback)=>globalThis.PlatformLanguage?.text?.('app-chrome',key,fallback) ?? fallback;
    const escape=esc || (value=>String(value ?? '').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`));
    const title=String(options.title || text('settings','Settings'));
    const embedded=!!options.settingsTab;
    const tabs=embedded ? [] : (Array.isArray(options.tabs) ? options.tabs : []);
    let selected=tabs.some(tab=>tab.id===options.selected) ? options.selected : (tabs[0]?.id || '');
    const back=document.createElement('div');
    const animated=options.animated===true && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    back.className=`fm-settings-modal-backdrop${animated ? ' is-animated' : ''}`;
    back.dataset.settingsModal=String(options.id || 'settings');
    const mark=/^fa-[a-z0-9-]+$/.test(String(options.icon || '')) ? `<span class="fm-settings-modal-mark" aria-hidden="true"><i class="fas ${options.icon}"></i></span>` : '';
    const tabsHtml=()=>tabs.length>1 ? `<nav class="fm-settings-modal-tabs" role="tablist" aria-label="${escape(title)}">${tabs.map(tab=>`<button type="button" role="tab" data-settings-modal-tab="${escape(tab.id)}" aria-selected="${tab.id===selected}">${tab.icon ? `<i class="fas ${escape(tab.icon)}" aria-hidden="true"></i>` : ''}${escape(tab.title)}</button>`).join('')}</nav>` : '';
    back.innerHTML=`<div class="fm-settings-modal${embedded ? ' fm-settings-modal-bare' : ''}${options.size==='small' ? ' is-small' : ''}" role="dialog" aria-modal="true" aria-label="${escape(title)}">
      ${embedded ? '' : `<div class="fm-settings-modal-bar${mark ? ' has-mark' : ''}">${mark}<h2 class="fm-settings-modal-title">${escape(title)}</h2>${tabsHtml()}</div>`}
      <button type="button" class="fm-settings-modal-close" data-settings-modal-close aria-label="${escape(text('close','Close'))}" title="${escape(text('close','Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
      <div class="fm-settings-modal-body" data-settings-modal-host></div>
    </div>`;
    const dialog=back.firstElementChild, body=back.querySelector('[data-settings-modal-host]');
    const previousFocus=document.activeElement;
    let handle=null, closed=false, registered=null;
    const drop=()=>{ try{handle?.destroy?.();}catch(error){console.error(error);} handle=null; };
    const modal={ element:back, dialog, body, get selected(){ return selected; }, close, select };
    const show=()=>{
      drop();
      body.replaceChildren();
      body.scrollTop=0;
      if(embedded){
        body.innerHTML=`<div class="fm-settings-modal-state"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${escape(text('loading','Loading…'))}</div>`;
        Promise.resolve().then(()=>{
          if(typeof runtime?.mount!=='function')throw new Error(text('unavailable','Settings could not be loaded.'));
          return runtime.mount(body,'portal.company_settings',{ surface:'portal_tab', source:String(options.source || options.id || 'app-settings-modal'), chrome:'modal',
            params:{ ...(options.params || {}), embedded:true, settingsTab:options.settingsTab }, roots:{ main:body } });
        }).then(result=>{ if(closed)result?.destroy?.(); else handle=result; })
          .catch(error=>{ if(!closed)body.innerHTML=`<div class="fm-settings-modal-state">${escape(error?.message || text('unavailable','Settings could not be loaded.'))}</div>`; });
        return;
      }
      const result=options.render?.(body,selected,modal);
      if(result && typeof result.then==='function')result.then(value=>{ if(closed)value?.destroy?.(); else if(value?.destroy)handle=value; },error=>console.error(error));
      else handle=result || null;
    };
    function select(id){
      if(!tabs.some(tab=>tab.id===id))return;
      selected=id;
      back.querySelectorAll('[data-settings-modal-tab]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.settingsModalTab===id)));
      show();
    }
    function close(){
      if(closed)return;
      closed=true;
      if(registered)window.Portal?.modals?.unregister?.(back);
      document.removeEventListener('keydown',onKey,true);
      if(animated){
        back.inert=true;
        delete back.dataset.settingsModal;
        back.classList.add('is-leaving');
        setTimeout(()=>{ drop(); back.remove(); },180);
      }else{ drop(); back.remove(); }
      if(settingsModalOpen===modal)settingsModalOpen=null;
      if(previousFocus?.isConnected)previousFocus.focus?.({ preventScroll:true });
      options.onClose?.(modal);
    }
    const allowed=(reason)=>options.canClose?.(reason,modal)!==false;
    const onKey=(event)=>{ if(event.key==='Escape' && !registered && !event.defaultPrevented && allowed('escape')){ event.preventDefault(); close(); } };
    back.addEventListener('click',(event)=>{
      if(event.target.closest('[data-settings-modal-close]')){ if(allowed('button'))close(); return; }
      const tab=event.target.closest('[data-settings-modal-tab]');
      if(tab){ if(tab.dataset.settingsModalTab!==selected){ select(tab.dataset.settingsModalTab); options.onTab?.(selected,modal); } return; }
      if(event.target===back && !registered && allowed('backdrop'))close();
    });
    document.body.appendChild(back);
    settingsModalOpen=modal;
    registered=window.Portal?.modals?.register?.(back,{ id:String(options.id || 'app-settings'), closeOnEscape:true, closeOnBackdrop:true, closePredicate:(reason)=>reason==='programmatic' || allowed(reason), onClose:close }) || null;
    if(!registered)document.addEventListener('keydown',onKey,true);
    show();
    // Focus starts in the window (Tab reaches its tabs and X) without lighting up a control's tooltip.
    dialog.tabIndex=-1;
    dialog.focus({ preventScroll:true });
    return modal;
  }
  window.AppChrome={header,tabs,tabStrip,fitStrip,settingsTabs,registerGroup,registerSubtabs,subtabs,shownSubtabs,members,resolve,settings,openSettings,settingsModal,load,placement};
  window.addEventListener('fm:platform-session:updated',()=>{void load().catch(()=>{});});
  void load().catch(()=>{});
})();
