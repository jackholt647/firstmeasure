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
    .app-layout{padding:24px;max-width:800px;background:var(--panel,#fff);border:1px solid var(--border,#dadce0);border-radius:12px;margin:16px auto}.app-layout h2{font-size:20px;font-weight:600;margin:0 0 8px}.app-layout>p{font-size:13px;line-height:1.6;color:var(--muted,#5f6368)}.app-layout label{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:12px 0;border-bottom:1px solid #eaecf0}.app-layout select{font:inherit;font-size:12px;padding:9px 12px;max-width:60%;border:1px solid var(--border,#dadce0);border-radius:8px;background:var(--panel,#fff)}.app-layout button{margin-top:16px;padding:9px 14px;border:0;border-radius:8px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;cursor:pointer}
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
    return `<form class="app-layout" data-app-layout="${esc(groupId)}"><h2>App layout</h2><p>Choose where each app appears for your organization. Access permissions still apply.</p>${group.members.map(m=>`<label>${esc(m.title)}<select name="${esc(m.id)}">${[['group','In group'],['standalone','Standalone'],['both','Both'],['hidden','Hidden']].map(([v,l])=>`<option value="${v}" ${placement(groupId,m.id)===v?'selected':''}>${l}</option>`).join('')}</select></label>`).join('')}<label>Default tab<select name="default"><option value="" ${config.default===''?'selected':''}>No group (standalone apps only)</option>${group.members.map(m=>`<option value="${esc(m.id)}" ${m.id===(config.default ?? group.default)?'selected':''}>${esc(m.title)}</option>`).join('')}</select></label><button type="submit">Save layout</button><p role="status" data-layout-status></p></form>`;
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
  window.AppChrome={header,tabs,tabStrip,fitStrip,settingsTabs,registerGroup,registerSubtabs,subtabs,shownSubtabs,members,resolve,settings,openSettings,load,placement};
  window.addEventListener('fm:platform-session:updated',()=>{void load().catch(()=>{});});
  void load().catch(()=>{});
})();
