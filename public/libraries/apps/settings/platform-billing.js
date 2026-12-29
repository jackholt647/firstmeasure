(function(root){
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const currencyMoney=(c,currency='USD',digits=2)=>{const value=new Intl.NumberFormat('en-US',{style:'currency',currency}).format(Number(c)/10**digits);return currency==='USD'?value+' USD':value;};
  const money=currencyMoney;
  const rateText=(r,p)=>new Intl.NumberFormat(undefined,{style:'currency',currency:p.currency||'USD',currencyDisplay:'code',maximumFractionDigits:6}).format(r.unit_price_micros/1e6);
  const fxText=(minor,data)=>data?.exchange?.rate>0?'Approximately '+currencyMoney(minor/10**(data.minor_digits??2)*data.exchange.rate*100,data.exchange.currency)+' · exchange rate at payment may differ.':'';
  const date=v=>v?new Date(v).toLocaleString():'—';
  const planKey=p=>p.product_id+':'+(p.plan_key||'default');
  const highlights=p=>(p.highlights||[]).length?'<ul>'+p.highlights.map(h=>'<li>'+esc(h)+'</li>').join('')+'</ul>':'';
  const priceText=p=>`${currencyMoney(p.monthly_cents,p.currency,p.minor_digits)} / month${p.rates.length?' + usage':''}`;
  const apiFor=org=>(path='',method='GET',body)=>root.PlatformAPI.request(`${root.PlatformAPI.baseUrl().replace(/\/platform\/?$/,'/platform-billing')}/organizations/${encodeURIComponent(org)}${path}`,{method,body});
  function configured(group,flag){
    const flags=root.PlatformAPI?.appFlags;
    return flags?.has?.('platform','expanded_access')===true && (flags.current?.()?.available?.[group]?.[flag]===true || flags.has?.(group,flag)===true);
  }
  function stripeUrl(value){
    const url=new URL(value);
    if(url.protocol!=='https:'||!['checkout.stripe.com','invoice.stripe.com','pay.stripe.com','billing.stripe.com'].includes(url.hostname))throw new Error('Unexpected checkout URL.');
    return url.href;
  }
  function isEnabled(options={}){
    const flags=root.PlatformAPI?.appFlags;
    const has=options.has||((group,flag)=>flags?.has?.(group,flag)===true);
    const definitions=options.definitions||flags?.current?.()?.definitions||root.Portal?.appFlags?.current?.()?.definitions||[];
    return has('platform','expanded_access') && has('platform','platform_billing') && definitions.some(d=>
      d.type==='boolean' && d.key!=='platform.platform_billing' && d.key!=='platform.expanded_access' &&
      d.requires?.includes('platform.expanded_access') && (has(d.group,d.flag)||configured(d.group,d.flag)));
  }
  // GP-218: the plan picker and the review step share one look with the setup wizards (FirstMateSetupWizard): the
  // picker is a two-step wizard, review() on its own is a sheet with the wizard's head and foot (a bottom sheet on a
  // phone). Nothing here sets a font family: the platform font comes from the element rules in /fonts.css.
  const isCurrentPlan=(data,p)=>data.subscriptions.some(s=>s.price.id===p.id&&(!s.ends_at||s.ends_at>new Date().toISOString()));
  const amountText=(c,currency='USD',digits=2)=>new Intl.NumberFormat('en-US',{style:'currency',currency}).format(Number(c)/10**digits);
  function productPlans(data,productId){
    const latest=new Map();for(const p of data.prices)if(p.published&&p.product_id===productId&&(!latest.has(planKey(p))||latest.get(planKey(p)).version<p.version))latest.set(planKey(p),p);
    return [...latest.values()].sort((a,b)=>a.monthly_cents-b.monthly_cents);
  }
  // What every plan says is listed once under the plans; each plan keeps only what sets it apart.
  const sharedHighlights=plans=>plans.length<2?[]:(plans[0].highlights||[]).filter(h=>plans.every(p=>(p.highlights||[]).includes(h)));
  function plansHtml(data,plans,selected){
    const shared=sharedHighlights(plans);
    return `<div class="pbx"><div class="pbx-intro"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_43e7f4383c5542","Choose a plan") ?? "Choose a plan")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_e2ba2502af1eaa","Pick the plan that fits. You can change or cancel it any time from Billing.") ?? "Pick the plan that fits. You can change or cancel it any time from Billing.")}</p></div>
      ${plans.length?`<div class="pbx-plans" role="radiogroup" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_c4e00a356e9faa","Plans") ?? "Plans")}">${plans.map(p=>{const current=isCurrentPlan(data,p),own=(p.highlights||[]).filter(h=>!shared.includes(h));return `<label class="pbx-plan${p.id===selected?' selected':''}${current?' current':''}"><input type="radio" name="pbx-plan" value="${esc(p.id)}" ${p.id===selected?'checked':''} ${current||!data.can_manage?'disabled':''}><span class="pbx-radio" aria-hidden="true"></span><span class="pbx-plan-main"><span class="pbx-plan-name">${esc(p.name)}${current?`<span class="pbx-badge">${(globalThis.PlatformLanguage?.htmlText("settings","m_4dd0cd91ec78fa","Current plan") ?? "Current plan")}</span>`:''}</span>${p.description?`<span class="pbx-plan-desc">${esc(p.description)}</span>`:''}${own.length?`<span class="pbx-points">${own.map(h=>`<span><i class="fas fa-check" aria-hidden="true"></i>${esc(h)}</span>`).join('')}</span>`:''}</span><span class="pbx-price"><strong>${esc(amountText(p.monthly_cents,p.currency,p.minor_digits))}</strong><small>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_ed4e2bf8cfc39e",`${v0} / month`,{v0}) ?? `${v0} / month`)(esc(p.currency||'USD'))}${p.rates.length?(globalThis.PlatformLanguage?.htmlText("settings","m_4e21b794828edf"," + usage") ?? " + usage"):''}</small>${fxText(p.monthly_cents,{...p,exchange:data.exchange})?`<small>${esc(fxText(p.monthly_cents,{...p,exchange:data.exchange}))}</small>`:''}</span></label>`;}).join('')}</div>`:`<div class="pbx-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_88b6fb7b2f6258","No plans are available yet.") ?? "No plans are available yet.")}</div>`}
      ${shared.length?`<div class="pbx-included"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_a1dee24e6554c4","Every plan includes") ?? "Every plan includes")}</h4>${shared.map(h=>`<div><i class="fas fa-check" aria-hidden="true"></i>${esc(h)}</div>`).join('')}</div>`:''}
      ${!data.can_manage?`<div class="pbx-note"><i class="fas fa-lock" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_52528484a2cb0a","Ask a billing administrator to change your plan.") ?? "Ask a billing administrator to change your plan.")}</div>`:''}</div>`;
  }
  function bindPlans(container,onSelect){
    container.querySelectorAll('input[name="pbx-plan"]').forEach(input=>input.addEventListener('change',()=>{
      container.querySelectorAll('.pbx-plan').forEach(label=>label.classList.toggle('selected',label.contains(input)));onSelect(input.value);
    }));
  }
  function quoteHtml(q,icon){
    const money=c=>currencyMoney(c,q.price.currency,q.price.minor_digits);
    return `<div class="pbx"><div class="pbx-intro"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_09f7bd2e5f2a19","Review and pay") ?? "Review and pay")}</h3></div>
      <div class="pbx-summary"><div class="pbx-summary-head"><span class="pbx-icon"><i class="fas ${esc(icon||'fa-receipt')}" aria-hidden="true"></i></span><div><strong>${q.replaces_id?'Change to':'Add'} ${esc(q.price.name)}</strong>${q.price.description?`<small>${esc(q.price.description)}</small>`:''}</div></div>
        <div class="pbx-lines">${q.items.map(item=>`<div class="pbx-line"><span>${esc(item.name)}${item.added?`<span class="pbx-badge green">${(globalThis.PlatformLanguage?.htmlText("settings","m_7d171830df3356","Adding") ?? "Adding")}</span>`:''}</span><span>${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_e416185c2f3c2d",`${v2} / mo`,{v2}) ?? `${v2} / mo`)(money(item.monthly_cents))}</span></div>`).join('')}
        <div class="pbx-line muted"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_334bbeef8983a4","Current monthly total") ?? "Current monthly total")}</span><span>${money(q.current_monthly_cents)}</span></div>
        <div class="pbx-line total"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_c9fdb9f6691261","New monthly total") ?? "New monthly total")}</span><span>${money(q.new_monthly_cents)}</span></div>
        ${q.credit_cents?`<div class="pbx-line muted"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_317fc5761f1086","Account credit applied") ?? "Account credit applied")}</span><span>−${money(q.credit_cents)}</span></div>`:''}</div></div>
      <div class="pbx-due"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_cdfc8d57323e8a","Due today") ?? "Due today")}</h4><small>${q.subscription_id?`Prorated to ${esc(new Date(q.renewal_at).toLocaleDateString())}, minus your current plan.`:q.price.monthly_cents?'First month. Renews monthly.':'Nothing to pay today.'}</small></div><strong>${money(q.due_now_cents)}</strong></div>
      ${fxText(q.due_now_cents,{...q.price,exchange:q.exchange})?`<p class="pbx-fine">${esc(fxText(q.due_now_cents,{...q.price,exchange:q.exchange}))}</p>`:''}
      ${q.future_credit_cents?`<p class="pbx-fine">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_b92d0e5b299359",`${v0} credit will apply to future automatic charges.`,{v0}) ?? `${v0} credit will apply to future automatic charges.`)(money(q.future_credit_cents))}</p>`:''}
      ${q.price.rates.length?`<details class="pbx-details"><summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_754dd129516941","Included usage & additional charges") ?? "Included usage & additional charges")}</summary>${q.price.rates.map(r=>`<p>${((v0,v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("settings","m_451fd3e6236867",`${v0}: ${v1} included; ${v2} per ${v3}.`,{v0,v1,v2,v3}) ?? `${v0}: ${v1} included; ${v2} per ${v3}.`)(esc(r.meter),esc(r.included.toLocaleString()),esc(rateText(r,q.price)),esc(r.unit_quantity.toLocaleString()))}</p>`).join('')}<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_892ed269e11560","Usage is billed separately after each calendar month.") ?? "Usage is billed separately after each calendar month.")}</p></details>`:''}
      <div class="pbx-secure"><i class="fas fa-lock" aria-hidden="true"></i><span>${((v13) => globalThis.PlatformLanguage?.text("settings","m_0d0374e3402907",`Renews until cancelled. ${v13}`,{v13}) ?? `Renews until cancelled. ${v13}`)(q.subscription_id?'Confirming charges your saved payment method.':'Payment is handled securely by Stripe.')}</span></div>
      <div class="pbx-status" role="status" aria-live="polite" data-pbx-status></div></div>`;
  }
  const acceptLabel=q=>q.subscription_id?(q.due_now_cents?'Pay '+currencyMoney(q.due_now_cents,q.price.currency,q.price.minor_digits)+' & confirm':'Confirm change'):q.price.monthly_cents?'Continue to checkout':'Confirm & add';
  // GP-253: where Stripe's checkout comes back to. `returnSetup` (a setup's experience id): the page this person is on,
  // which reopens that setup where it was (guided-experiences.js `setup_return`); without it, Settings › Billing. In the
  // Android app Stripe opens in the phone's browser: its return opens the app again (/v1/mobile/return), and this page,
  // still there, sees the person come back (leaveForStripe) and checks the payment. The server takes only portal paths.
  const inAndroidApp=()=>/ FirstMateMobile\//.test(root.navigator?.userAgent||'')&&/Android/i.test(root.navigator?.userAgent||'');
  function checkoutBack(returnSetup){
    const back=inAndroidApp()?{app:'android'}:{};
    if(!/^[a-z0-9_.-]{1,80}$/i.test(returnSetup||''))return back;
    let page=root;try{if(root.top&&root.top!==root&&root.top.location.origin===root.location.origin)page=root.top;}catch{}
    const url=new URL(page.location.href);
    for(const key of ['billing_checkout','billing_checkout_cancelled','billing_portal','setup_return'])url.searchParams.delete(key);
    url.searchParams.set('setup_return',returnSetup);
    return url.pathname.startsWith('/portal/')?{...back,return_to:url.pathname+url.search}:back;
  }
  // Resolves true once the plan is paid; a new subscription leaves for Stripe's checkout instead.
  async function acceptQuote(api,q,orgId,returnSetup){
    const result=await api('/subscription-checkouts','POST',{quote_id:q.id,accept_terms:true,...checkoutBack(returnSetup)});
    if(result.paid){await root.PlatformAPI.appFlags?.load?.(orgId,{refresh:true});return true;}
    if(result.url){await leaveForStripe(result.url);if(!await checkoutPaid(api,result.purchase_id))return false;await root.PlatformAPI.appFlags?.load?.(orgId,{refresh:true});return true;}
    throw new Error('Payment is processing. Check its status in Billing.');
  }
  // Paid somewhere this page did not see (the phone's browser): ask Stripe through the refresh, then look for the plan.
  async function checkoutPaid(api,id){
    if(!id)return false;
    try{await api('/subscription-checkouts/refresh','POST');return ((await api()).subscriptions||[]).some(s=>s.request_key===id);}catch{return false;}
  }
  // GP-228: going to Stripe usually unloads this page. When it does not (Back restores it from the back/forward cache,
  // or the phone app opened Stripe in the browser and the person came back), this resolves false so the review gets
  // its buttons back: accepting the same review again reopens the same checkout, and starting another replaces it.
  // Stripe Checkout does not run inside a frame (it stays on its loading skeleton), and this script is also loaded in
  // the project window's frame (comms setup): always send the whole page.
  function leaveForStripe(value){
    const url=stripeUrl(value);
    let page=root;try{if(root.top&&root.top!==root&&root.top.location.origin===root.location.origin)page=root.top;}catch{}
    return new Promise(resolve=>{
      let hidden=false;
      const done=()=>{root.removeEventListener('pageshow',shown);document.removeEventListener('visibilitychange',visible);resolve(false);};
      const shown=event=>{if(event.persisted)done();};
      const visible=()=>{if(document.visibilityState==='hidden')hidden=true;else if(hidden)done();};
      root.addEventListener('pageshow',shown);document.addEventListener('visibilitychange',visible);
      page.location.assign(url);
    });
  }
  // GP-253: this page is Stripe's return to a setup (not Settings › Billing): the checkout it came back from, once.
  // Resolves null when it is not, else { id, paid, cancelled } after asking Stripe (the refresh); the address loses the
  // checkout's parameters at once, so a reload does not ask again.
  async function returned(orgId){
    let page=root;try{if(root.top&&root.top!==root&&root.top.location.origin===root.location.origin)page=root.top;}catch{}
    const url=new URL(page.location.href),id=url.searchParams.get('billing_checkout')||'',cancelled=url.searchParams.get('billing_checkout_cancelled')==='1';
    if(!/^[0-9a-f-]{36}$/i.test(id))return null;
    url.searchParams.delete('billing_checkout');url.searchParams.delete('billing_checkout_cancelled');page.history.replaceState(page.history.state,'',url.href);
    const api=apiFor(orgId);
    if(cancelled){await api('/subscription-checkouts/'+encodeURIComponent(id)+'/cancel','POST').catch(()=>{});return {id,paid:false,cancelled:true};}
    const paid=await checkoutPaid(api,id);
    if(paid)await root.PlatformAPI.appFlags?.load?.(orgId,{refresh:true});
    return {id,paid,cancelled:false};
  }
  // Stripe's own back link (cancel_url) returns with billing_checkout_cancelled: that checkout is over (GP-228).
  async function cancelReturned(api,id){
    if(new URLSearchParams(root.location.search).get('billing_checkout_cancelled')!=='1'||!/^[0-9a-f-]{36}$/i.test(id||''))return;
    await api('/subscription-checkouts/'+encodeURIComponent(id)+'/cancel','POST').catch(()=>{});
  }
  const returnedText='Your checkout is still open. Continue to checkout to finish paying, or choose again to start over.';
  // A checkout or plan change that is still waiting for payment blocks a new one: show it right there, to resume or cancel.
  const pendingCode=error=>['billing_checkout_pending','billing_payment_pending'].includes(error?.data?.code||error?.data?.error);
  async function pendingHtml(api,error){
    const purchases=pendingCode(error)?((await api().catch(()=>null))?.purchases||[]):[];
    return `<div class="pbx"><div class="pbx-status" role="status">${esc(error.message||'Could not load checkout.')}</div>${purchases.map(p=>`<div class="pbx-pending"><span><strong>${esc(p.name)}</strong><small>Payment pending</small></span><span class="pbx-pending-actions"><button type="button" class="pbs-btn" data-pbx-abandon="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_6a2fe69eaafe9f","Cancel checkout") ?? "Cancel checkout")}</button><button type="button" class="pbs-btn primary" data-pbx-resume="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_05745195593c90","Resume checkout") ?? "Resume checkout")}</button></span></div>`).join('')}</div>`;
  }
  function bindPending(container,api,retry){
    const run=async(button,work)=>{container.querySelectorAll('[data-pbx-resume],[data-pbx-abandon]').forEach(b=>b.disabled=true);
      try{await work();}catch(error){const status=container.querySelector('.pbx-status');if(status)status.textContent=error.message||'Could not update the checkout.';container.querySelectorAll('[data-pbx-resume],[data-pbx-abandon]').forEach(b=>b.disabled=false);}};
    container.querySelectorAll('[data-pbx-resume]').forEach(b=>b.onclick=()=>run(b,async()=>{const r=await api('/subscription-checkouts','POST',{quote_id:b.dataset.pbxResume,accept_terms:true,...checkoutBack()});if(r.url)await leaveForStripe(r.url);retry();}));
    container.querySelectorAll('[data-pbx-abandon]').forEach(b=>b.onclick=()=>run(b,async()=>{await api('/subscription-checkouts/'+encodeURIComponent(b.dataset.pbxAbandon)+'/cancel','POST');retry();}));
  }
  // A modal sheet in the setup wizard's look: head (icon, title, close), a scrolling body and a foot of actions.
  function sheet({title,icon,busy=()=>false,onClose}){
    styles();
    const dialog=document.createElement('dialog');dialog.className='pbs';dialog.setAttribute('aria-label',title);dialog.setAttribute('data-settings-autosave','off');
    dialog.innerHTML=`<div class="pbs-head"><span class="pbs-badge"><i class="fas ${esc(icon)}" aria-hidden="true"></i><span>${esc(title)}</span></span><button type="button" class="pbs-close" data-pbs-close aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}" title="${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}"><span aria-hidden="true">&times;</span></button></div><div class="pbs-body" data-pbs-body></div><div class="pbs-foot" data-pbs-foot></div>`;
    document.body.appendChild(dialog);
    let open=true;const close=value=>{if(!open)return;open=false;dialog.close();dialog.remove();onClose?.(value);};
    dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy())close(false);});
    dialog.addEventListener('click',event=>{if(event.target===dialog&&!busy())close(false);});
    dialog.querySelector('[data-pbs-close]').onclick=()=>{if(!busy())close(false);};
    dialog.showModal();
    return {dialog,body:dialog.querySelector('[data-pbs-body]'),foot:dialog.querySelector('[data-pbs-foot]'),close};
  }
  async function review(options){
    styles();const api=apiFor(options.orgId);
    return new Promise(resolve=>{
      let busy=false;
      const view=sheet({title:options.title||(globalThis.PlatformLanguage?.text("settings","m_d415cf4e344c03","Review subscription") ?? "Review subscription"),icon:options.icon||'fa-receipt',busy:()=>busy,onClose:resolve});
      const back=`<button type="button" class="pbs-btn" data-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button>`;
      const load=()=>{
      view.body.innerHTML=`<div class="pbx-loading" role="status"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_75b110aecca554","Loading your totals…") ?? "Loading your totals…")}</div>`;
      view.foot.innerHTML=back;view.foot.querySelector('[data-back]').onclick=()=>view.close(false);
      void api('/subscription-quotes','POST',{price_id:options.priceId}).then(({quote:q})=>{
        if(!view.dialog.isConnected)return;
        view.body.innerHTML=quoteHtml(q,options.icon);
        view.foot.innerHTML=`${back}<button type="button" class="pbs-btn primary" data-accept>${esc(acceptLabel(q))}</button>`;
        view.foot.querySelector('[data-back]').onclick=()=>view.close(false);
        view.foot.querySelector('[data-accept]').onclick=async()=>{
          if(busy)return;busy=true;view.dialog.querySelectorAll('button').forEach(b=>b.disabled=true);
          try{if(await acceptQuote(api,q,options.orgId,options.returnSetup)){busy=false;view.close(true);}else view.body.querySelector('[data-pbx-status]').textContent=returnedText;}
          catch(error){view.body.querySelector('[data-pbx-status]').textContent=error.message||'Could not complete checkout.';}
          finally{busy=false;if(view.dialog.isConnected)view.dialog.querySelectorAll('button').forEach(b=>b.disabled=false);}
        };
      }).catch(async error=>{const html=await pendingHtml(api,error);if(!view.dialog.isConnected)return;view.body.innerHTML=html;bindPending(view.body,api,load);});
      };
      load();
    });
  }
  // Reusable entry point for app setup. Adding a catalog product automatically
  // gives that capability the same review and payment flow.
  async function setup(host,options){
    if(!isEnabled())return false;
    if(options.canView===false){
      if(options.capabilityKeys.every(key=>root.PlatformAPI.appFlags.has(...key.split('.'))))return false;
      host.innerHTML=`<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_ae828baf3cc69f","Ask a billing administrator to add this subscription before continuing setup.") ?? "Ask a billing administrator to add this subscription before continuing setup.")}</div>`;return true;
    }
    const data=await apiFor(options.orgId)();
    const latest=new Map();for(const p of data.prices)if(p.published&&(!latest.has(planKey(p))||latest.get(planKey(p)).version<p.version))latest.set(planKey(p),p);
    const required=[...latest.values()].find(p=>options.capabilityKeys.includes(p.capability_key)&&p.require_subscription&&(p.monthly_cents||p.rates.some(r=>r.unit_price_micros))&&!data.subscriptions.some(s=>s.product_id===p.product_id&&(!s.ends_at||s.ends_at>new Date().toISOString())&&(!s.stripe_subscription_id||(s.paid_through||'')>new Date().toISOString())));
    if(!required)return false;
    styles();host.innerHTML=`<div class="pb" data-settings-autosave="off"><div class="pb-card"><h3>${esc(required.name)}</h3><p>${esc(required.description)}</p><strong>${esc(priceText(required))}</strong><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_7be6a892721197","Review your updated subscription to continue setup.") ?? "Review your updated subscription to continue setup.")}</p><div class="pb-actions">${data.can_manage?`<button class="primary" data-setup-checkout>${(globalThis.PlatformLanguage?.htmlText("settings","m_2eb7f2575b528b","Review & add") ?? "Review & add")}</button>`:`<span>${(globalThis.PlatformLanguage?.htmlText("settings","m_c26a9e0e8e1cee","Ask a billing administrator to add this subscription.") ?? "Ask a billing administrator to add this subscription.")}</span>`}</div><div class="pb-status" role="status"></div></div></div>`;
    host.querySelector('[data-setup-checkout]')?.addEventListener('click',async event=>{event.currentTarget.disabled=true;try{if(await review({orgId:options.orgId,priceId:required.id}))await options.onReady?.();}finally{if(host.isConnected)host.querySelector('[data-setup-checkout]')?.removeAttribute('disabled');}});
    return true;
  }
  // Settings › Billing › Storage › Get more storage (and any other product's plans): choose a plan, then review and pay.
  async function choose(options){
    styles();const api=apiFor(options.orgId),data=await api();
    const plans=productPlans(data,options.productId),title=options.title||(globalThis.PlatformLanguage?.text("settings","m_43e7f4383c5542","Choose a plan") ?? "Choose a plan"),icon=options.icon||'fa-credit-card';
    const selectable=plans.filter(p=>!isCurrentPlan(data,p));
    const state={priceId:data.can_manage?(selectable[0]?.id||''):'',quote:null,acceptError:'',busy:false,result:false};
    if(!root.FirstMateSetupWizard?.open)return new Promise(resolve=>{
      const view=sheet({title,icon,onClose:value=>resolve(value===true)});
      view.body.innerHTML=plansHtml(data,plans,state.priceId);
      view.foot.innerHTML=`<button type="button" class="pbs-btn primary" data-pbx-next ${state.priceId?'':'disabled'}>${(globalThis.PlatformLanguage?.htmlText("settings","m_5ca097b55b40ec","Review plan") ?? "Review plan")}</button>`;
      bindPlans(view.body,id=>{state.priceId=id;view.foot.querySelector('[data-pbx-next]').disabled=false;});
      view.foot.querySelector('[data-pbx-next]').onclick=async()=>{view.close('next');resolve(await review({orgId:options.orgId,priceId:state.priceId,icon}));};
    });
    const loadQuote=ctx=>{
      const priceId=state.priceId;state.quote={priceId,q:null,error:''};
      api('/subscription-quotes','POST',{price_id:priceId}).then(({quote})=>{if(state.quote?.priceId===priceId)state.quote.q=quote;},async error=>{const html=await pendingHtml(api,error);if(state.quote?.priceId===priceId){state.quote.error=error.message||'Could not load checkout.';state.quote.html=html;}}).finally(()=>{if(state.quote?.priceId===priceId&&ctx.stepId==='review')ctx.refresh();});
    };
    return new Promise(resolve=>{
      root.FirstMateSetupWizard.open({
        id:'platform-billing-plans',title,icon,
        subtitle:ctx=>ctx.stepId==='review'?(globalThis.PlatformLanguage?.text("settings","m_09f7bd2e5f2a19","Review and pay") ?? "Review and pay"):(globalThis.PlatformLanguage?.text("settings","m_43e7f4383c5542","Choose a plan") ?? "Choose a plan"),
        closeRoute:()=>{},
        canClose:()=>!state.busy,
        stepNavigable:id=>id==='plan'||!!state.priceId,
        railNote:'<i class="fas fa-lock"></i> '+(globalThis.PlatformLanguage?.htmlText("settings","m_347a1f3e7b5234","Payments are handled securely by Stripe. Plans renew monthly until cancelled.") ?? "Payments are handled securely by Stripe. Plans renew monthly until cancelled."),
        onClose:()=>resolve(state.result),
        steps:[
          {id:'plan',label:(globalThis.PlatformLanguage?.text("settings","m_43e7f4383c5542","Choose a plan") ?? "Choose a plan"),status:ctx=>ctx.stepId==='review'?'done':null,
            render:(container)=>{container.innerHTML=plansHtml(data,plans,state.priceId);bindPlans(container,id=>{state.priceId=id;const next=container.closest('.fm-wizard')?.querySelector('[data-pbx-next]');if(next)next.disabled=false;});},
            renderFooter:(actions,ctx)=>{actions.innerHTML=`<button type="button" class="fm-wizard-btn primary" data-pbx-next ${state.priceId?'':'disabled'}>${(globalThis.PlatformLanguage?.htmlText("settings","m_b402e11eed74c1","Review plan ") ?? "Review plan ")}<i class="fas fa-arrow-right" aria-hidden="true"></i></button>`;actions.querySelector('[data-pbx-next]').onclick=()=>{if(state.quote?.error)state.quote=null;state.acceptError='';ctx.goTo('review');};}},
          {id:'review',label:(globalThis.PlatformLanguage?.text("settings","m_3d94747cd1fad9","Review & pay") ?? "Review & pay"),
            render:(container,ctx)=>{
              if(state.quote?.priceId!==state.priceId)loadQuote(ctx);
              const {q,error,html}=state.quote;
              container.innerHTML=q?quoteHtml(q,icon):error?html:`<div class="pbx-loading" role="status"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_75b110aecca554","Loading your totals…") ?? "Loading your totals…")}</div>`;
              const status=container.querySelector('[data-pbx-status]');if(status&&q)status.textContent=state.acceptError||'';
              if(error)bindPending(container,api,()=>{state.quote=null;ctx.refresh();});
            },
            renderFooter:(actions,ctx)=>{
              const q=state.quote?.q;
              actions.innerHTML=`<button type="button" class="fm-wizard-btn" data-pbx-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button>${q?`<button type="button" class="fm-wizard-btn primary" data-pbx-accept>${esc(acceptLabel(q))} <i class="fas fa-arrow-right" aria-hidden="true"></i></button>`:''}`;
              actions.querySelector('[data-pbx-back]').onclick=()=>ctx.goTo('plan');
              actions.querySelector('[data-pbx-accept]')?.addEventListener('click',async()=>{
                if(state.busy)return;state.busy=true;ctx.root.querySelectorAll('button').forEach(b=>b.disabled=true);
                state.acceptError='';
                try{if(await acceptQuote(api,q,options.orgId,options.returnSetup)){state.result=true;state.busy=false;ctx.close({reason:'button',force:true});return;}state.acceptError=returnedText;}
                catch(error){state.acceptError=error.message||'Could not complete checkout.';}
                state.busy=false;ctx.refresh();
              });
            }}
        ]
      });
    });
  }
  function styles(){
    if(document.getElementById('platform-billing-css'))return;
    const style=document.createElement('style');style.id='platform-billing-css';style.textContent=`
      .pb{color:var(--fm-text,#182230);font-family:inherit;font-size:13px;line-height:1.5;max-width:1240px;margin:auto}.pb *{box-sizing:border-box;font-family:inherit}.pb h2,.pb h3,.pb h4{margin:0 0 6px}.pb p{margin:4px 0 14px;color:var(--fm-text-3,#667085)}.pb-head,.pb-row{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.pb-head{margin-bottom:20px}.pb nav{display:flex;gap:6px;flex-wrap:wrap;margin:20px 0}.pb button{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,white);color:var(--fm-text-2,#344054);padding:9px 13px;font:inherit;font-size:12px;font-weight:600;cursor:pointer}.pb button.active,.pb button.primary{background:#182230;color:white;border-color:#182230}.pb button:disabled{opacity:.45;cursor:default}.pb-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.pb-card{border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);border-radius:12px;padding:20px;margin-bottom:14px}.pb-card strong.total{display:block;font-size:28px;letter-spacing:-.03em}.pb small{color:var(--fm-text-3,#667085)}.pb-tag{display:inline-block;border-radius:20px;padding:3px 9px;background:var(--fm-surface-3,#f2f4f7);font-size:11px}.pb-tag.green{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}.pb-table{overflow:auto}.pb table{width:100%;border-collapse:collapse;text-align:left;font-size:12px}.pb th{color:var(--fm-text-3,#667085);font-weight:600;background:var(--fm-surface-2,#f9fafb)}.pb td,.pb th{padding:12px;border-bottom:1px solid var(--fm-border,#eaecf0);vertical-align:top}.pb label{display:grid;gap:5px;font-size:12px;color:var(--fm-text-2,#475467)}.pb input,.pb select,.pb textarea{width:100%;padding:10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:7px;background:var(--fm-surface,white);color:var(--fm-text,#182230);font:inherit}.pb input[type=checkbox]{width:auto}.pb-form{display:grid;grid-template-columns:1fr 1fr;gap:14px}.pb-wide{grid-column:1/-1}.pb-rate{display:grid;grid-template-columns:2fr 1fr 1fr 1fr auto;gap:8px;margin:12px 0;align-items:end}.pb-empty{padding:36px;text-align:center;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:12px;color:var(--fm-text-3,#667085)}.pb-status{min-height:22px;color:var(--fm-danger,#b42318)}.pb-note{padding:12px 16px;border-radius:9px;background:var(--fm-surface-2,#f8fafc);margin-bottom:14px}.pb dialog{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:14px;max-width:600px;width:calc(100% - 24px);padding:24px}.pb dialog::backdrop{background:#10182888}.pb details{margin-top:12px}.pb summary{cursor:pointer;font-weight:600}.pb-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}.pb progress{width:100%;accent-color:#344054}@media(max-width:700px){.pb-grid,.pb-form{grid-template-columns:1fr}.pb-rate{grid-template-columns:1fr 1fr}.pb-rate label:first-child{grid-column:1/-1}.pb-card{padding:15px}.pb-head h2{font-size:20px}}
      .pbx{display:grid;gap:16px;color:var(--fm-text,#101828);font-size:13px;line-height:1.5}.pbx *{box-sizing:border-box}
      .pbx-intro h3{margin:0;color:var(--fm-text,#101828);font-size:20px;font-weight:800;letter-spacing:-.01em}.pbx-intro p{margin:4px 0 0;color:var(--fm-text-3,#667085);font-size:13px}
      .pbx-plans{display:grid;gap:10px}
      .pbx-plan{position:relative;display:grid;grid-template-columns:22px minmax(0,1fr) auto;align-items:start;gap:14px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);padding:16px 18px;cursor:pointer;transition:border-color .15s,box-shadow .15s}
      .pbx-plan:hover{border-color:var(--fm-border-strong,#d0d5dd);box-shadow:0 4px 14px rgba(15,23,42,.06)}
      .pbx-plan.selected{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.1)}
      .pbx-plan.current{cursor:default;background:var(--fm-surface-2,#f8fafc)}.pbx-plan:has(>input:disabled):not(.current){cursor:default}
      .pbx-plan input{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
      .pbx-plan:has(>input:focus-visible){outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
      .pbx-radio{display:grid;place-items:center;width:20px;height:20px;margin-top:2px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff)}
      .pbx-plan.selected .pbx-radio{border-color:var(--primary-readable,var(--primary,#d93025))}
      .pbx-plan.selected .pbx-radio::after{content:"";width:10px;height:10px;border-radius:999px;background:var(--primary-readable,var(--primary,#d93025))}
      .pbx-plan.current .pbx-radio{border-color:var(--fm-success-line,#86efac);background:var(--fm-success-soft,#dcfce7)}
      .pbx-plan-main{display:grid;gap:4px;min-width:0}
      .pbx-plan-name{display:flex;align-items:center;flex-wrap:wrap;gap:8px;color:var(--fm-text,#101828);font-size:15px;font-weight:800}
      .pbx-plan-desc{color:var(--fm-text-3,#667085);font-size:12px;line-height:1.45}
      .pbx-points{display:grid;gap:3px;margin-top:4px;color:var(--fm-text-2,#344054);font-size:12px}
      .pbx-points span,.pbx-included div{display:flex;align-items:baseline;gap:8px}
      .pbx-points i,.pbx-included i{flex:0 0 auto;color:var(--primary-readable,var(--primary,#d93025));font-size:10px}
      .pbx-price{display:grid;justify-items:end;gap:1px;text-align:right;white-space:nowrap}
      .pbx-price strong{color:var(--fm-text,#101828);font-size:20px;font-weight:800;letter-spacing:-.02em;line-height:1.2}
      .pbx-price small{color:var(--fm-text-3,#667085);font-size:11px;white-space:normal;max-width:180px}
      .pbx-badge{display:inline-flex;align-items:center;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);padding:2px 8px;color:var(--fm-text-2,#344054);font-size:10px;font-weight:800;letter-spacing:.02em}
      .pbx-plan.current .pbx-badge,.pbx-badge.green{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
      .pbx-included{display:grid;gap:6px;border-radius:12px;background:var(--fm-surface-2,#f8fafc);border:1px solid var(--fm-border,#eaecf0);padding:14px 16px;color:var(--fm-text-2,#344054);font-size:12px}
      .pbx-included h4{margin:0 0 2px;color:var(--fm-text,#101828);font-size:12px;font-weight:800}
      .pbx-note,.pbx-secure{display:flex;align-items:baseline;gap:9px;color:var(--fm-text-3,#667085);font-size:12px}
      .pbx-note{border-radius:12px;background:var(--fm-warning-soft,#fffaeb);border:1px solid var(--fm-warning-line,#fedf89);padding:12px 14px;color:var(--fm-warning,#93370d)}
      .pbx-empty{border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:14px;padding:32px;text-align:center;color:var(--fm-text-3,#667085)}
      .pbx-loading{display:flex;align-items:center;justify-content:center;gap:10px;min-height:200px;color:var(--fm-text-3,#667085);font-size:13px}
      .pbx-summary{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);overflow:hidden}
      .pbx-summary-head{display:flex;align-items:flex-start;gap:12px;padding:16px 18px;border-bottom:1px solid var(--fm-border,#eaecf0)}
      .pbx-summary-head>div{display:grid;gap:3px;min-width:0}.pbx-summary-head strong{color:var(--fm-text,#101828);font-size:15px;font-weight:800}.pbx-summary-head small{color:var(--fm-text-3,#667085);font-size:12px;line-height:1.45}
      .pbx-icon{display:grid;place-items:center;flex:0 0 36px;width:36px;height:36px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:15px}
      .pbx-lines{display:grid;gap:8px;padding:14px 18px}
      .pbx-line{display:flex;align-items:center;justify-content:space-between;gap:12px;color:var(--fm-text-2,#344054);font-size:13px}.pbx-line>span:first-child{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.pbx-line>span:last-child{white-space:nowrap}
      .pbx-line.muted{color:var(--fm-text-3,#667085)}.pbx-line.total{padding-top:8px;border-top:1px dashed var(--fm-border,#e4e7ec);color:var(--fm-text,#101828);font-weight:800}
      .pbx-due{display:flex;align-items:center;justify-content:space-between;gap:16px;border-radius:14px;background:rgba(var(--primary-rgb,217,48,37),.06);border:1px solid rgba(var(--primary-rgb,217,48,37),.18);padding:16px 18px}
      .pbx-due>div{display:grid;gap:3px}.pbx-due h4{margin:0;color:var(--fm-text,#101828);font-size:14px;font-weight:800}.pbx-due small{color:var(--fm-text-3,#667085);font-size:12px;line-height:1.45}
      .pbx-due strong{color:var(--fm-text,#101828);font-size:24px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
      .pbx-fine{margin:0;color:var(--fm-text-3,#667085);font-size:12px}
      .pbx-details{border:1px solid var(--fm-border,#eaecf0);border-radius:12px;padding:12px 14px;color:var(--fm-text-2,#344054);font-size:12px}.pbx-details summary{cursor:pointer;font-weight:800}.pbx-details p{margin:6px 0 0;color:var(--fm-text-3,#667085)}
      .pbx-secure i{color:var(--fm-success,#12b76a)}
      .pbx-status{color:var(--fm-danger,#b42318);font-size:12px;font-weight:700}.pbx-status:empty{display:none}
      .pbx-pending{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;border:1px solid var(--fm-warning-line,#fedf89);border-radius:14px;background:var(--fm-warning-soft,#fffaeb);padding:14px 16px}
      .pbx-pending>span:first-child{display:grid;gap:2px;min-width:0}.pbx-pending strong{color:var(--fm-text,#101828);font-size:14px;font-weight:800}.pbx-pending small{color:var(--fm-warning,#93370d);font-size:12px}
      .pbx-pending-actions{display:flex;gap:8px;flex-wrap:wrap}.pbx-pending .pbs-btn{flex:0 0 auto;min-height:38px;padding:8px 14px}
      [data-fm-wizard="platform-billing-plans"].fm-wizard-backdrop{align-items:center}
      [data-fm-wizard="platform-billing-plans"] .fm-wizard{box-sizing:border-box;width:min(1000px,100%);height:min(760px,100%)}
      [data-fm-wizard="platform-billing-plans"] .fm-wizard-pane{padding:24px 28px}
      [data-fm-wizard="platform-billing-plans"] .fm-wizard-rail-foot{font-size:11px}
      .pbs{box-sizing:border-box;width:min(620px,calc(100% - 32px));max-width:none;max-height:min(760px,calc(100% - 32px));margin:auto;padding:0;border:1px solid rgba(15,23,42,.12);border-radius:18px;background:var(--fm-surface,#fff);box-shadow:0 28px 90px rgba(15,23,42,.3);color:var(--fm-text,#101828);overflow:hidden}
      .pbs[open]{display:flex;flex-direction:column}.pbs *{box-sizing:border-box}
      .pbs::backdrop{background:rgba(15,23,42,.46);backdrop-filter:blur(5px)}
      /* The same head as the setup wizard's and a guided setup's: the step as a pill, an X (GP-223). */
      .pbs-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:0 0 auto;min-height:58px;padding:12px 12px 8px 20px}
      .pbs-badge{display:inline-flex;align-items:center;gap:7px;min-width:0;max-width:100%;border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.08);padding:5px 11px;color:var(--primary,#d93025);font-size:12px;font-weight:700;line-height:1.5;white-space:nowrap}
      .pbs-badge span{min-width:0;overflow:hidden;text-overflow:ellipsis}
      .pbs-close{display:inline-grid;place-items:center;flex:0 0 36px;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:var(--fm-text-2,#475467);cursor:pointer;transition:background .15s,color .15s}
      .pbs-close:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
      .pbs-close:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .pbs-close span{font-size:24px;line-height:1;font-weight:400}
      .pbs-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:20px 22px}
      .pbs-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;padding:12px 18px;border-top:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface,#fff)}
      .pbs-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:42px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);padding:0 16px;color:var(--fm-text-2,#344054);font-size:13px;font-weight:700;cursor:pointer}
      .pbs-btn.primary{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--primary-readable,var(--primary,#d93025));color:#fff}
      .pbs-btn:disabled{opacity:.5;cursor:default}
      @media(max-width:860px){
        [data-fm-wizard="platform-billing-plans"] .fm-wizard{width:100%;height:100%;border:0}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-pane{padding:18px 16px}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-foot{padding:10px 14px calc(10px + var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)))}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-foot-note:empty{display:none}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-foot-actions{flex:1 1 auto;flex-wrap:nowrap}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-foot-actions>button{flex:1 1 0;min-width:0;min-height:48px;border-radius:12px;font-size:14px}
        [data-fm-wizard="platform-billing-plans"] .fm-wizard-foot-actions>button.primary{flex-grow:2}
      }
      @media(max-width:640px){
        .pbx-intro h3{font-size:18px}
        .pbx-plan{grid-template-columns:22px minmax(0,1fr);gap:10px 12px;padding:14px}
        .pbx-price{grid-column:2;justify-items:start;text-align:left;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px}
        .pbx-price small{max-width:none}
        .pbx-due{padding:14px}.pbx-due strong{font-size:21px}
        .pbs{width:100%;max-width:100%;max-height:calc(100% - 24px - var(--fm-window-safe-top,env(safe-area-inset-top,0px)));margin:auto 0 0;border-radius:20px 20px 0 0;border-bottom:0}
        .pbs[open]{animation:pbs-up .22s ease-out}
        .pbs-head{position:relative;min-height:62px;padding-top:16px}
        .pbs-head::before{content:"";position:absolute;top:6px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:999px;background:#d0d5dd}
        .pbs-body{padding:16px}
        .pbs-foot{padding:10px 14px calc(10px + var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)))}
        .pbs-btn{flex:1 1 0;min-width:0;min-height:48px;border-radius:12px;font-size:14px}.pbs-btn.primary{flex-grow:2}
      }
      @keyframes pbs-up{from{transform:translateY(40px);opacity:.4}to{transform:none;opacity:1}}
    `;document.head.appendChild(style);
  }
  async function mount(host,options={}){
    if(!host)return;styles();
    const token={};host._billingMount=token;
    let data,view=options.adminOnly?'catalog':'overview',period=new Date().toISOString().slice(0,7),busy=false;
    let org=options.orgId;
    const money=(amount,currency=data?.currency,digits=data?.minor_digits)=>currencyMoney(amount,currency,digits);
    const api=(path='',method='GET',body)=>root.PlatformAPI.request(`${root.PlatformAPI.baseUrl().replace(/\/platform\/?$/,'/platform-billing')}/organizations/${encodeURIComponent(org)}${path}`,{method,body});
    const active=()=>host.isConnected&&host._billingMount===token;
    async function load(){data=await api(`?period=${period}`);if(active())render();}
    async function act(operation){if(busy)return;busy=true;host.querySelectorAll('button').forEach(b=>b.disabled=true);try{await operation();await load();}catch(e){if(active()){render();host.querySelector('.pb-status').textContent=e.message||'Could not save billing changes.';}}finally{busy=false;}}
    function rates(p){return p.rates.map(r=>`<div>${((v0,v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("settings","m_9fe7492b2d1d8a",`${v0}: ${v1} included; ${v2} per ${v3}`,{v0,v1,v2,v3}) ?? `${v0}: ${v1} included; ${v2} per ${v3}`)(esc(data.meters.find(m=>m.id===r.meter)?.label||r.meter),esc(r.included.toLocaleString()),esc(rateText(r,p)),esc(r.unit_quantity.toLocaleString()))}</div>`).join('');}
    function lines(items){return `<div class="pb-table"><table><thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2dd4ecff1c5d6c","Charge") ?? "Charge")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_1dbf339f899922","Measured quantity") ?? "Measured quantity")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_f02be43cb91cd2","Included") ?? "Included")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2b8c3448fa87a1","Amount") ?? "Amount")}</th></tr></thead><tbody>${items.map(l=>`<tr><td>${esc(l.label)}<br><small>${esc(l.price_id)}</small></td><td>${esc(l.quantity)}</td><td>${esc(l.included)}</td><td>${money(l.amount_cents)}</td></tr>`).join('')}</tbody></table></div>`;}
    function render(){
      const catalogPrices=data.catalog_prices||data.prices;
      const latest=new Map();for(const p of data.prices)if(p.published && (!latest.has(planKey(p))||latest.get(planKey(p)).version<p.version))latest.set(planKey(p),p);
      const subscriptions=data.subscriptions.filter(s=>!s.ends_at||s.ends_at>new Date().toISOString());
      host.innerHTML=`<div class="pb" data-settings-autosave="off"><header class="pb-head"><div><h2>${options.adminOnly?'Billing administration':'Subscriptions & usage'}</h2><p>${options.adminOnly?'Manage pricing and commercial access.':'Subscriptions, usage and storage for your organization.'}</p></div><button data-refresh>${(globalThis.PlatformLanguage?.htmlText("settings","m_5217669f556cbd","Refresh usage & payments") ?? "Refresh usage & payments")}</button></header>
        <div class="pb-status" role="status" aria-live="polite"></div>
        ${(data.purchases||[]).map(p=>`<div class="pb-note pb-row"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_ffbe4a2f9aa9ea",`${v0} · Payment pending`,{v0}) ?? `${v0} · Payment pending`)(esc(p.name))}</span><div class="pb-actions"><button data-resume="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_05745195593c90","Resume checkout") ?? "Resume checkout")}</button><button data-abandon="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_6a2fe69eaafe9f","Cancel checkout") ?? "Cancel checkout")}</button></div></div>`).join('')}
        <nav aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_0505ca3d8eb5ef","Billing views") ?? "Billing views")}">${(options.adminOnly?(data.operator?[['catalog','Pricing catalog'],['account','Account controls']]:[]):[['overview','Overview'],['subscriptions','Subscriptions'],['invoices','Invoices'],...(data.operator?[['catalog','Pricing catalog'],['account','Account controls']]:[])]).map(([id,label])=>`<button data-view="${id}" class="${view===id?'active':''}">${label}</button>`).join('')}</nav>
        ${view==='overview'?`<div class="pb-row"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_0046334b86727f","Current charges") ?? "Current charges")}</h3><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_12d50764e4cc8d","Billing month") ?? "Billing month")}<input type="month" data-period value="${period}"></label></div><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_0b03fbf3d6be5c","Monthly subscriptions renew until cancelled. Subscription fees are paid in advance. Usage is invoiced after each UTC calendar month.") ?? "Monthly subscriptions renew until cancelled. Subscription fees are paid in advance. Usage is invoiced after each UTC calendar month.")}</p>
        <div class="pb-grid"><div class="pb-card"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_73dcf45557c06c","Estimated charges to date") ?? "Estimated charges to date")}</small><strong class="total">${money(data.estimate.total_cents)}</strong><small>${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_fdea3e96458f2e",`${v2} · before tax`,{v2}) ?? `${v2} · before tax`)(esc(period))}</small></div><div class="pb-card"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_1bd1280139dec2","Monthly subscription") ?? "Monthly subscription")}</small><strong class="total">${money(subscriptions.filter(s=>!s.ends_at).reduce((total,s)=>total+s.price.monthly_cents,0))}</strong><small>${((v4) => globalThis.PlatformLanguage?.htmlText("settings","m_7bc0c63829d4ef",`${v4} subscriptions · usage billed separately`,{v4}) ?? `${v4} subscriptions · usage billed separately`)(subscriptions.length)}</small></div><div class="pb-card"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_50f65ea023b1f8","Stored media") ?? "Stored media")}</small><strong class="total">${data.storage?(Number(data.storage.quantity)/1073741824).toFixed(2)+' GiB':'Not measured'}</strong><small>${data.storage?'Measured '+esc(date(data.storage.occurred_at)):'Enable monitoring to start storage snapshots.'}</small></div></div>
        <div class="pb-note">${((v7) => globalThis.PlatformLanguage?.htmlText("settings","m_bf4efcfe808da6",`${v7} Storage charges use the time-weighted average of retained media, including generated renditions.`,{v7}) ?? `${v7} Storage charges use the time-weighted average of retained media, including generated renditions.`)(data.sync?`Usage updated ${esc(date(data.sync.at))}${data.sync.error?' · '+esc(data.sync.error):data.sync.complete?'':' · Catch-up in progress'}`:'Usage collection begins when monitoring or a subscription is activated.')}</div>
        ${data.estimate.lines.length?`<div class="pb-card">${lines(data.estimate.lines)}</div>`:`<div class="pb-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_a39b1dd4537af5","No platform charges for this period. Features without a published paid price remain free.") ?? "No platform charges for this period. Features without a published paid price remain free.")}</div>`}
        ${data.late_usage.length?`<div class="pb-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_2b41caabb7575a","Additional usage arrived after this invoice closed. An operator can review an adjustment; the issued invoice stays fixed.") ?? "Additional usage arrived after this invoice closed. An operator can review an adjustment; the issued invoice stays fixed.")}</div>`:''}`:''}
        ${view==='subscriptions'?`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_11fe5f1cf9f759","Your subscriptions") ?? "Your subscriptions")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_20514b78cbb3fe","Activating a subscription accepts its listed monthly and usage prices. Cancelling preserves access through the paid period.") ?? "Activating a subscription accepts its listed monthly and usage prices. Cancelling preserves access through the paid period.")}</p>${data.subscriptions.map(s=>`<div class="pb-card pb-row"><div><h4>${esc(s.price.name)}</h4><div>${esc(priceText(s.price))} <span class="pb-tag">${esc(s.price.id)}</span></div><small>${((v3,v4) => globalThis.PlatformLanguage?.htmlText("settings","m_b9212a81675232",`Started ${v3}${v4}`,{v3,v4}) ?? `Started ${v3}${v4}`)(esc(date(s.starts_at)),s.ends_at?' · Ends '+esc(date(s.ends_at)):'')}</small>${rates(s.price)}</div>${!s.ends_at?`<button data-cancel="${esc(s.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_7955d897b871f4","Cancel renewal") ?? "Cancel renewal")}</button>`:''}</div>`).join('')||`<div class="pb-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_819228d75540c2","No subscriptions yet.") ?? "No subscriptions yet.")}</div>`}<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_55d9856d6193bd","Available subscriptions") ?? "Available subscriptions")}</h3>${[...latest.values()].filter(p=>p.published).map(p=>`<div class="pb-card pb-row"><div><h4>${esc(p.name)}</h4><p>${esc(p.description)}</p><strong>${esc(priceText(p))}</strong><small>${esc(fxText(p.monthly_cents,{...p,exchange:data.exchange}))}</small>${rates(p)}</div><button data-subscribe="${esc(p.id)}" ${subscriptions.some(s=>s.product_id===p.product_id)?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_2eb7f2575b528b","Review & add") ?? "Review & add")}</button></div>`).join('')||`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_48541eb57111b7","No paid products have been published.") ?? "No paid products have been published.")}</p>`}`:''}
        ${view==='invoices'?`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_74b68c454b06a0","Invoices") ?? "Invoices")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_43cb49958e46e0","Subscription payments appear below. Usage invoices close 72 hours after month end.") ?? "Subscription payments appear below. Usage invoices close 72 hours after month end.")}</p>${(data.recurring_invoices||[]).sort((a,b)=>b.created_at.localeCompare(a.created_at)).map(i=>`<div class="pb-card"><div class="pb-row"><div><h4>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_8e96075e6e6ba2",`Subscription · ${v0}`,{v0}) ?? `Subscription · ${v0}`)(esc(new Date(i.created_at).toLocaleDateString()))}</h4><span class="pb-tag ${i.status==='paid'?'green':''}">${esc(i.status)}</span></div><strong>${currencyMoney(i.total_cents,i.currency,i.minor_digits)}</strong>${i.url?`<button data-native-invoice="${esc(i.url)}">${i.status==='open'?'Complete payment':'View receipt'}</button>`:''}</div><details><summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_85b72121315715","View charges") ?? "View charges")}</summary>${i.lines.map(l=>`<div class="pb-row"><span>${esc(l.label)}</span><strong>${money(l.amount_cents)}</strong></div>`).join('')}</details></div>`).join('')}${data.invoices.map(i=>`<div class="pb-card"><div class="pb-row"><div><h4>${esc(i.period)}</h4><span class="pb-tag ${i.status==='paid'?'green':''}">${esc(i.status)}</span></div><strong>${currencyMoney(i.total_cents,i.currency,i.minor_digits)}</strong>${i.status==='open'?`<small>${(globalThis.PlatformLanguage?.htmlText("settings","m_ed5dd86bc49fce","Collected automatically from your subscription payment method.") ?? "Collected automatically from your subscription payment method.")}</small>`:''}</div><details><summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_85b72121315715","View charges") ?? "View charges")}</summary>${lines(i.lines)}</details></div>`).join('')||`<div class="pb-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_6551a3a3cb9454","Your issued invoices will appear here.") ?? "Your issued invoices will appear here.")}</div>`}`:''}
        ${view==='catalog'?`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_bfc26d73cc2169","Pricing catalog") ?? "Pricing catalog")}</h3><button data-standard-catalog>${(globalThis.PlatformLanguage?.htmlText("settings","m_4c0ad3fe7d6590","Install standard offers") ?? "Install standard offers")}</button><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_2a303bd2dff33a","Connect any eligible app or feature to a price. Publish a new version to offer new prices; existing subscriptions retain their accepted version.") ?? "Connect any eligible app or feature to a price. Publish a new version to offer new prices; existing subscriptions retain their accepted version.")}</p>${catalogPrices.map(p=>`<div class="pb-card pb-row"><div><h4>${esc(p.name)} <span class="pb-tag">v${p.version} · ${p.published?'Published':'Draft'}</span></h4><small>${esc(p.capability_key)}</small><div>${esc(priceText(p))}</div>${rates(p)}</div>${!p.published?`<button data-publish="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_d478c25755d7b2","Publish price") ?? "Publish price")}</button>`:''}</div>`).join('')}
        <form class="pb-card" data-price-form><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_ffc31714e77445","Create a price version") ?? "Create a price version")}</h3><div class="pb-form"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_8fd0bf675dbb09","Product ID") ?? "Product ID")}<input name="product_id" required pattern="[a-z][a-z0-9_-]{1,63}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c288aa14c0940e","agents") ?? "agents")}"></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_a708d5bea521df","Plan key") ?? "Plan key")}<input name="plan_key" required pattern="[a-z0-9_-]{1,40}" value="default"></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_7a4ba138f3b6f4","Display name") ?? "Display name")}<input name="name" required maxlength="100" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_a629ad49887645","AI agents") ?? "AI agents")}"></label><label class="pb-wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_cbcbe99f6ca982","Feature or app") ?? "Feature or app")}<select name="capability_key">${data.capabilities.map(c=>`<option value="${esc(c.key)}">${esc(c.label)} · ${esc(c.key)}</option>`).join('')}</select></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_aa136ecb65672f","Description") ?? "Description")}<textarea name="description" maxlength="1000"></textarea></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_7a9c4ac8f4d33c","Highlights (one per line)") ?? "Highlights (one per line)")}<textarea name="highlights"></textarea></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_db46fe507bb7cc","Included outgoing SMS") ?? "Included outgoing SMS")}<input type="number" name="sms_messages" min="0" step="1"></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_1a4da31e4feffd","Storage allowance (GB)") ?? "Storage allowance (GB)")}<input type="number" name="storage_gb" min="0" step="1"></label><label><span><input name="placeholder" type="checkbox">${(globalThis.PlatformLanguage?.htmlText("settings","m_d3f316d81bcdf4"," Placeholder offer") ?? " Placeholder offer")}</span></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_eba1e35456b2e3","Monthly price (USD)") ?? "Monthly price (USD)")}<input name="monthly" type="number" min="0" max="1000000" step="0.01" value="0" required></label><label class="pb-wide"><span><input type="checkbox" name="require_subscription" checked>${(globalThis.PlatformLanguage?.htmlText("settings","m_22b82705c2f085"," Require an active subscription when commercial access checks are enabled") ?? " Require an active subscription when commercial access checks are enabled")}</span></label></div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_29f4c62e9cdbfd","Usage prices") ?? "Usage prices")}</h4><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_35288aadd41483","For storage, use 1073741824 units to price a GiB-month. An empty usage list and a $0 monthly price makes this product free.") ?? "For storage, use 1073741824 units to price a GiB-month. An empty usage list and a $0 monthly price makes this product free.")}</p><label class="pb-wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_c1b46ec140ff0f","Regional price overrides (JSON, optional)") ?? "Regional price overrides (JSON, optional)")}<textarea name="regional_prices" rows="5" placeholder='${(globalThis.PlatformLanguage?.htmlText("settings","m_187ce4ba70d089","&#123;\"international\":&#123;\"EUR\":&#123;\"monthly_cents\":6000,\"rates\":[]&#125;&#125;&#125;") ?? "&#123;\"international\":&#123;\"EUR\":&#123;\"monthly_cents\":6000,\"rates\":[]&#125;&#125;&#125;")}'></textarea></label><div data-rates></div><button type="button" data-add-rate>${(globalThis.PlatformLanguage?.htmlText("settings","m_47d50fce42474c","Add usage price") ?? "Add usage price")}</button><div class="pb-actions"><button class="primary" type="submit">${(globalThis.PlatformLanguage?.htmlText("settings","m_79283af42d24b8","Save draft price") ?? "Save draft price")}</button></div></form>`:''}
        ${view==='account'?`<div class="pb-card"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_c187167ff5c140","Account controls") ?? "Account controls")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_4918b0be6a1ff3","Start collecting usage before enabling subscription requirements. Commercial access checks apply only to published paid products.") ?? "Start collecting usage before enabling subscription requirements. Commercial access checks apply only to published paid products.")}</p><div class="pb-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_1e8ccb9a680234","Access checks: ") ?? "Access checks: ")}<strong>${data.account.enforce?'Enabled':'Disabled'}</strong></span><button data-enforce>${data.account.enforce?'Disable access checks':'Enable access checks'}</button><button data-monitor>${(globalThis.PlatformLanguage?.htmlText("settings","m_95b1630a335e24","Start usage monitoring") ?? "Start usage monitoring")}</button></div></div><form class="pb-card" data-close-form><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_75e3876e493f83","Close a billing period") ?? "Close a billing period")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_f60fd07a7aa58f","The month must have ended at least 72 hours ago. This creates an immutable invoice and never charges a card automatically.") ?? "The month must have ended at least 72 hours ago. This creates an immutable invoice and never charges a card automatically.")}</p><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_28f3688fd7ff27","Period") ?? "Period")}<input type="month" name="period" required value="${period}"></label><div class="pb-actions"><button type="submit">${(globalThis.PlatformLanguage?.htmlText("settings","m_bbb89e49fa1636","Create invoice") ?? "Create invoice")}</button></div></form><div class="pb-card"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_6d11996dad789d","Audit history") ?? "Audit history")}</h3>${(data.audit||[]).map(a=>`<p>${esc(date(a.at))} · ${esc(a.action)}</p>`).join('')||`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_1df8644ce6c2a7","No billing changes yet.") ?? "No billing changes yet.")}</p>`}</div>`:''}
      </div>`;
      host.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;render();});
      host.querySelector('[data-period]')?.addEventListener('change',e=>{period=e.target.value;void act(async()=>{});});
      host.querySelector('[data-refresh]').onclick=()=>act(()=>api('/refresh','POST'));
      host.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>{if(root.confirm((globalThis.PlatformLanguage?.text("settings","m_57775577ead172","Stop renewing this subscription? Access continues through the paid period.") ?? "Stop renewing this subscription? Access continues through the paid period.")))act(()=>api(`/subscriptions/${encodeURIComponent(b.dataset.cancel)}/cancel`,'POST'));});
      host.querySelectorAll('[data-publish]').forEach(b=>b.onclick=()=>{if(root.confirm((globalThis.PlatformLanguage?.text("settings","m_e98db3897003bb","Publish this price for new subscriptions? Existing subscriptions keep their current price.") ?? "Publish this price for new subscriptions? Existing subscriptions keep their current price.")))act(()=>api(`/prices/${encodeURIComponent(b.dataset.publish)}/publish`,'POST'));});
      host.querySelectorAll('[data-subscribe]').forEach(b=>b.onclick=()=>act(async()=>{await review({orgId:org,priceId:b.dataset.subscribe});}));
      host.querySelectorAll('[data-resume]').forEach(b=>b.onclick=()=>act(async()=>{const r=await api('/subscription-checkouts','POST',{quote_id:b.dataset.resume,accept_terms:true});if(r.url)await leaveForStripe(r.url);}));
      host.querySelectorAll('[data-abandon]').forEach(b=>b.onclick=()=>act(()=>api(`/subscription-checkouts/${b.dataset.abandon}/cancel`,'POST')));
      host.querySelectorAll('[data-native-invoice]').forEach(b=>b.onclick=()=>root.location.assign(stripeUrl(b.dataset.nativeInvoice)));
      host.querySelectorAll('[data-pay]').forEach(b=>b.onclick=()=>act(async()=>{const r=await api(`/invoices/${b.dataset.pay}/checkout`,'POST');if(r.url){const url=new URL(r.url);if(url.protocol!=='https:'||url.hostname!=='checkout.stripe.com')throw new Error('Unexpected checkout URL.');root.location.assign(url.href);}}));
      host.querySelector('[data-monitor]')?.addEventListener('click',()=>act(async()=>{await api('/account','PUT',{enforce:data.account.enforce});await api('/refresh','POST');}));
      host.querySelector('[data-enforce]')?.addEventListener('click',()=>{if(root.confirm(((v0) => globalThis.PlatformLanguage?.text("settings","m_51a3ef54ba0061",`${v0} subscription access checks for this organization?`,{v0}) ?? `${v0} subscription access checks for this organization?`)(data.account.enforce?'Disable':'Enable')))act(()=>api('/account','PUT',{enforce:!data.account.enforce}));});
      host.querySelector('[data-close-form]')?.addEventListener('submit',e=>{e.preventDefault();act(()=>api('/invoices','POST',{period:new FormData(e.target).get('period')}));});
      host.querySelector('[data-standard-catalog]')?.addEventListener('click',()=>act(()=>api('/catalog/install','POST')));
      const form=host.querySelector('[data-price-form]');
      host.querySelector('[data-add-rate]')?.addEventListener('click',()=>{
        const row=document.createElement('div');row.className='pb-rate';row.innerHTML=`<label>${(globalThis.PlatformLanguage?.htmlText("settings","m_a12f560889ce22","Meter") ?? "Meter")}<select data-meter aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_a12f560889ce22","Meter") ?? "Meter")}">${data.meters.map(m=>`<option value="${m.id}">${esc(m.label)}</option>`).join('')}</select></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_ec57809801b61f","Included units") ?? "Included units")}<input data-included type="number" min="0" step="1" value="0" required></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_45fd3c4ac31814","Units per price") ?? "Units per price")}<input data-units type="number" min="1" step="1" value="1" required></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_1eabfa8ed82ac8","Price (USD)") ?? "Price (USD)")}<input data-price type="number" min="0" step="0.000001" value="0" required></label><button type="button" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_fc5e46cba959fe","Remove usage price") ?? "Remove usage price")}">${(globalThis.PlatformLanguage?.htmlText("settings","m_f643f568915438","Remove") ?? "Remove")}</button>`;row.querySelector('button').onclick=()=>row.remove();form.querySelector('[data-rates]').appendChild(row);
      });
      form?.addEventListener('submit',e=>{e.preventDefault();const f=new FormData(form);const rates=[...form.querySelectorAll('.pb-rate')].map(r=>({meter:r.querySelector('[data-meter]').value,included:Number(r.querySelector('[data-included]').value),unit_quantity:Number(r.querySelector('[data-units]').value),unit_price_micros:Math.round(Number(r.querySelector('[data-price]').value)*1e6)}));act(()=>api('/prices','POST',{product_id:f.get('product_id'),plan_key:f.get('plan_key'),highlights:String(f.get('highlights')||'').split('\n').map(s=>s.trim()).filter(Boolean),placeholder:f.has('placeholder'),allowances:{...(f.get('sms_messages')!==''?{sms_messages:Number(f.get('sms_messages'))}:{}),...(f.get('storage_gb')!==''?{storage_bytes:Number(f.get('storage_gb'))*1e9}:{})},name:f.get('name'),description:f.get('description'),capability_key:f.get('capability_key'),monthly_cents:Math.round(Number(f.get('monthly'))*100),currency:'USD',require_subscription:f.has('require_subscription'),rates,...(String(f.get('regional_prices')||'').trim()?{regional_prices:JSON.parse(String(f.get('regional_prices')))}:{})}));});
      if(data.operator && view==='catalog') {
        const controls=document.createElement('div');controls.className='pb-card';
        controls.innerHTML=`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_f0de74b17f859a","Regional billing policy") ?? "Regional billing policy")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_3a00715d1111b6","Configure the market multiplier and currencies available to new organizations.") ?? "Configure the market multiplier and currencies available to new organizations.")}</p><button data-regional>${(globalThis.PlatformLanguage?.htmlText("settings","m_6e8309d51ae065","Manage regional billing") ?? "Manage regional billing")}</button>`;
        host.querySelector('.pb').appendChild(controls);
        controls.querySelector('[data-regional]').onclick=async()=>{
          const request=(method='GET',body)=>root.PlatformAPI.request(root.PlatformAPI.baseUrl().replace(/\/platform\/?$/,'/firstmeasure/admin/prices/commercial'),{method,body});
          try{
            const policy=await request();
            controls.innerHTML=`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_f0de74b17f859a","Regional billing policy") ?? "Regional billing policy")}</h3><form data-regional-form><div class="pb-form"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_7448034d805deb","International price multiplier") ?? "International price multiplier")}<input name="multiplier" type="number" min="0.01" max="20" step="0.01" value="${policy.config.multipliers.international}" required></label><label class="pb-wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_1bfc539d2ad88b","Supported currencies") ?? "Supported currencies")}<textarea name="currencies" rows="8" required>${esc(JSON.stringify(policy.config.currencies,null,2))}</textarea></label></div><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_877aadc6eb8ff2","US and Canada retain the base price. Currency report multipliers set fixed report prices; they are not exchange rates. Other subscription currencies need explicit catalog prices. Existing subscriptions keep their accepted prices.") ?? "US and Canada retain the base price. Currency report multipliers set fixed report prices; they are not exchange rates. Other subscription currencies need explicit catalog prices. Existing subscriptions keep their accepted prices.")}</p><button type="submit">${(globalThis.PlatformLanguage?.htmlText("settings","m_a1ca402b1ad594","Save regional billing policy") ?? "Save regional billing policy")}</button><div role="status" class="pb-status"></div></form>`;
            const form=controls.querySelector('form');form.onsubmit=async event=>{
              event.preventDefault();const button=form.querySelector('button');button.disabled=true;
              try{const fields=new FormData(form);const saved=await request('PUT',{revision:policy.revision,config:{...policy.config,multipliers:{domestic:1,international:Number(fields.get('multiplier'))},currencies:JSON.parse(fields.get('currencies'))}});policy.revision=saved.revision;form.querySelector('[role=status]').textContent=(globalThis.PlatformLanguage?.text("settings","m_79ccf58a15a88d","Policy saved. Open ordering pages must reload before placing an order.") ?? "Policy saved. Open ordering pages must reload before placing an order.");}
              catch(error){form.querySelector('[role=status]').textContent=error.message||'Policy could not be saved.';}finally{button.disabled=false;}
            };
          }catch(error){controls.querySelector('p').textContent=error.message||'Regional billing settings are unavailable.';}
        };
      }
      if(data.can_manage===false) host.querySelectorAll('[data-refresh],[data-cancel],[data-subscribe],[data-pay],[data-resume],[data-abandon]').forEach(b=>b.hidden=true);
      if(data.operator && view==='account') {
        const controls=document.createElement('div');controls.innerHTML=`<form class="pb-card" data-org-form><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_84b7f792c9d048","Organization") ?? "Organization")}</h3><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_8262d62dde3d4a","Organization ID") ?? "Organization ID")}<input name="org" value="${esc(org)}" required></label><div class="pb-actions"><button type="submit">${(globalThis.PlatformLanguage?.htmlText("settings","m_bc24047aff79fe","Open billing account") ?? "Open billing account")}</button></div></form><form class="pb-card" data-adjust-form><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_607f2b3fcfa636","Credit or adjustment") ?? "Credit or adjustment")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_8686ec279dc3a5","Use a negative amount for a credit. Adjustments require a reason and apply to an open billing period.") ?? "Use a negative amount for a credit. Adjustments require a reason and apply to an open billing period.")}</p><div class="pb-form"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_28f3688fd7ff27","Period") ?? "Period")}<input type="month" name="period" value="${period}" required></label><label>${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_76f91f8d71c2f5",`Amount (${v2})`,{v2}) ?? `Amount (${v2})`)(esc(data.currency))}<input name="amount" type="number" step="0.01" required></label><label class="pb-wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_6480ed19528b5a","Reason") ?? "Reason")}<input name="reason" maxlength="500" required></label></div><div class="pb-actions"><button type="submit">${(globalThis.PlatformLanguage?.htmlText("settings","m_cfc5256b7bc95f","Record adjustment") ?? "Record adjustment")}</button></div></form>`;
        host.querySelector('.pb').appendChild(controls);
        controls.querySelector('[data-org-form]').onsubmit=e=>{e.preventDefault();const next=String(new FormData(e.target).get('org')).trim();act(async()=>{const old=org;org=next;try{await load();}catch(error){org=old;throw error;}});};
        controls.querySelector('[data-adjust-form]').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);act(()=>api('/adjustments','POST',{period:f.get('period'),amount_cents:Math.round(Number(f.get('amount'))*10**(data.minor_digits??2)),reason:f.get('reason'),request_key:crypto.randomUUID()}));};
      }
    }
    host.innerHTML=`<div class="pb-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_a2ae1475bafbe3","Loading platform billing…") ?? "Loading platform billing…")}</div>`;
    try{await load();
      const returningId=new URLSearchParams(root.location.search).get('billing_checkout')||new URLSearchParams(root.location.search).get('billing_portal');
      if(data.can_manage && returningId){
        await cancelReturned(api,returningId);await api('/subscription-checkouts/refresh','POST');await root.PlatformAPI.appFlags?.load?.(org,{refresh:true});await load();
        if(active())host.querySelector('.pb-status').textContent=data.subscriptions.some(s=>s.request_key===returningId)?'Payment confirmed. Your subscription is ready.':(data.purchases||[]).some(p=>p.id===returningId)?'Checkout is not complete yet. Resume payment below.':'Checkout ended without activating a subscription.';
        const url=new URL(root.location.href);url.searchParams.delete('billing_checkout');url.searchParams.delete('billing_checkout_cancelled');url.searchParams.delete('billing_portal');root.history.replaceState(root.history.state,'',url.href);
      }
    }catch(e){if(active())host.innerHTML=`<div class="pb-status" role="alert">${esc(e.message)}</div>`;}
  }
  // A common statement model. Credit movements and cash payments are separate units.
  function statementRows(period, ledger, data, describe = row => ({title:row.reason || 'Measurement credit',detail:''})) {
    const rows = ledger.map((row,index) => {
      const info=describe(row), meta=row.meta||{}, reason=String(row.reason||'');
      const purchase=/^stripe_|^credits?_purchase$|^credits_loaded$/.test(reason) && Number(row.delta)>0 && !/refund/.test(reason);
      const cents=meta.amount_total??row.amount_total??meta.amount_cents;
      const dollars=meta.paid_dollars??row.paid_dollars??meta.charged_dollars;
      const paid=!purchase?null:cents!=null?Number(cents):dollars!=null?Math.round(Number(dollars)*100):reason==='stripe_auto_topup'?Math.round(Number(row.delta)*100):null;
      return {id:'credit-'+(row.id||index),at:row.ts||row.ts_utc||row.created_at,service:'credits',title:info.title,detail:info.detail,
        currency:String(meta.credit_currency||meta.currency||'USD').toUpperCase(),minor_digits:meta.minor_digits??2,credit_display:meta.credit_display||'currency',
        status:'Posted',paymentUnknown:purchase&&paid==null,paid:paid==null?null:Number(paid),due:0,credits:Number(row.delta)||0,balance:row.balance_after,lines:[]};
    });
    for (const [service, invoices] of [['subscriptions',data.recurring_invoices||[]],['usage',data.invoices||[]]]) {
      for (const invoice of invoices) rows.push({id:service+'-'+invoice.id,at:invoice.created_at,service,
        title:service==='subscriptions'?'Subscription invoice':'Usage invoice',detail:invoice.period?'Service month '+invoice.period:(invoice.lines||[]).map(l=>l.label).join(' · '),
        currency:invoice.currency||'USD',minor_digits:invoice.minor_digits??2,status:invoice.status,paid:invoice.amount_paid_cents>0?invoice.amount_paid_cents:invoice.status==='paid'?(invoice.amount_paid_cents??invoice.total_cents):null,
        due:invoice.status==='open'?Math.max(0,invoice.amount_remaining_cents??(invoice.total_cents-(invoice.amount_paid_cents||0))):0,credits:null,lines:invoice.lines||[],invoice});
    }
    return rows.filter(row=>String(row.at||'').slice(0,7)===period).sort((a,b)=>String(b.at).localeCompare(String(a.at))||a.id.localeCompare(b.id));
  }
  function statementCsv(rows) {
    const cell=value=>'"'+(typeof value==='number'?String(value):String(value??'').replace(/^(?:\s*[=+@\-]|[\t\r])/,"'$&")).replace(/"/g,'""')+'"';
    return [['Date (UTC)','Service','Transaction','Details','Status','Currency','Paid','Due','Measurement credit change','Credit balance','Credit display'],
      ...rows.map(r=>[r.at,r.service,r.title,r.detail,r.status,r.currency,r.paid==null?'':(r.paid/10**(r.minor_digits??2)).toFixed(r.minor_digits??2),r.due?(r.due/10**(r.minor_digits??2)).toFixed(r.minor_digits??2):'',r.credits??'',r.balance??'',r.credit_display||''])]
      .map(row=>row.map(cell).join(',')).join('\r\n');
  }
  function workspaceStyles(){
    if(document.getElementById('billing-workspace-css'))return;
    const style=document.createElement('style');style.id='billing-workspace-css';style.textContent=`
      /* Same look as the newer Settings tabs (Notifications): 10px cards, rectangular 34px buttons (GP-224). */
      .bw{container-type:inline-size;container-name:billing;display:grid;gap:16px;width:100%;min-width:0;color:var(--fm-text,#182230);font-size:13px;line-height:1.5}.bw *{box-sizing:border-box}.bw h2{font-size:20px;letter-spacing:-.02em;margin:0}.bw h3{font-size:14px;font-weight:700;margin:0}.bw h4{margin:0;font-size:13px;font-weight:600}.bw p{margin:4px 0;color:var(--fm-text-3,#667085)}.bw small{font-size:12px;color:var(--fm-text-3,#667085)}
      .bw button,.bw select,.bw input{font:inherit}
      .bw button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;cursor:pointer;background:var(--fm-surface,#fff);border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;padding:0 12px;color:var(--fm-text-2,#344054);font-size:13px;font-weight:600;line-height:1;white-space:nowrap;box-shadow:0 1px 2px rgba(16,24,40,.05)}.bw button:hover{background:var(--fm-surface-2,#f9fafb)}.bw button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .bw button.primary{background:var(--primary-readable,var(--primary,#d93025));color:var(--on-primary,#fff);border-color:transparent}.bw button.primary:hover{filter:brightness(.94)}.bw button:disabled{opacity:.5;cursor:default}
      .bw button.link{height:auto;border:0;padding:2px 0;background:none;box-shadow:none;color:var(--primary-readable,var(--primary,#d93025))}.bw button.link:hover{background:none;text-decoration:underline;text-underline-offset:3px}
      .bw-head,.bw-row{display:flex;justify-content:space-between;align-items:center;gap:16px}.bw-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .bw-admin{display:flex;justify-content:flex-end}
      .bw [role=status]:empty{display:none}
      .bw-summary,.bw-section,.bw-statement{border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);min-width:0}
      .bw-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}.bw-summary.bw-platform-only{grid-template-columns:repeat(2,minmax(0,1fr))}
      .bw-metric{padding:14px 16px;border-left:1px solid var(--fm-border,#eaecf0);min-width:0}.bw-metric:first-child{border-left:0}
      .bw-metric strong{display:block;font-size:22px;font-weight:700;letter-spacing:-.02em;line-height:1.25;margin:4px 0 2px;font-variant-numeric:tabular-nums}
      .bw-metric .bw-row{align-items:center;flex-wrap:wrap;gap:8px}.bw-metric p{margin:0}
      .bw-main{display:grid;grid-template-columns:minmax(0,2fr) minmax(240px,1fr);gap:16px;align-items:start}
      .bw-section{padding:0 16px 14px}
      .bw-section>.bw-row:first-child,.bw-section>h3:first-child{min-height:52px;margin:0 -16px 12px;padding:8px 16px;border-bottom:1px solid var(--fm-border,#eaecf0)}.bw-section>h3:first-child{display:flex;align-items:center}
      .bw-section>p{margin:0 0 8px}
      .bw-aside>div[style]{margin-top:14px!important}.bw-aside h4{margin-top:0}.bw-aside button:not(.link){margin-top:8px}
      .bw-subscription{padding:12px 0;border-top:1px solid var(--fm-border,#eaecf0)}
      .bw-subscription .bw-row{align-items:start}.bw-subscription .bw-actions{justify-content:flex-end;margin-top:6px}
      .bw-amount{white-space:nowrap;font-variant-numeric:tabular-nums}
      .bw-usage{margin-top:8px;padding-top:10px;border-top:1px solid var(--fm-border,#eaecf0)}
      .bw-usage summary{font-weight:600;cursor:pointer;color:var(--fm-text-2,#475467);font-size:12px}
      .bw-usage .bw-row{padding:8px 0;border-bottom:1px solid var(--fm-border,#f2f4f7)}
      .bw-statement{padding:0 16px 14px}
      .bw-statement-head{display:flex;justify-content:space-between;gap:12px 18px;align-items:center;flex-wrap:wrap;margin:0 -16px;padding:10px 16px;border-bottom:1px solid var(--fm-border,#eaecf0)}.bw-statement-head p{margin:0}
      .bw select,.bw input[type=month]{height:34px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,white);padding:0 10px;color:var(--fm-text-2,#344054);font-size:13px;min-width:0}
      .bw-statement-head [data-prev],.bw-statement-head [data-next]{width:34px;padding:0;font-size:16px}
      .bw-stats{display:flex;gap:32px;flex-wrap:wrap;margin:14px 0;background:var(--fm-surface-2,#f9fafb);border:1px solid var(--fm-border,#f2f4f7);border-radius:8px;padding:10px 14px}
      .bw-stats strong{display:block;font-size:16px;font-variant-numeric:tabular-nums}
      .bw-table{width:100%;overflow:auto}
      .bw table{width:100%;border-collapse:collapse;text-align:left;font-size:12px}
      .bw th{font-weight:600;color:var(--fm-text-3,#667085);background:var(--fm-surface-2,#f9fafb);white-space:nowrap}
      .bw td,.bw th{padding:10px;border-bottom:1px solid var(--fm-border,#eaecf0);vertical-align:top}
      .bw td:last-child,.bw th:last-child{text-align:right}.bw td[colspan]{text-align:left}
      .bw td small{display:block;max-width:440px;overflow-wrap:anywhere}
      .bw-tag{font-size:11px;text-transform:capitalize;color:var(--fm-text-2,#475467)}
      .bw-empty{padding:16px 0;color:var(--fm-text-3,#667085)}
      .bw-error{color:var(--fm-danger,#b42318);margin:0}
      .bw-notice{padding:10px 0;border-top:1px solid var(--fm-border,#eaecf0)}
      .bw dialog{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;padding:20px;width:min(680px,calc(100% - 24px));max-height:90vh;overflow:auto;color:var(--fm-text,#182230)}
      .bw dialog::backdrop{background:#10182888}
      .bw dialog .bw-head{margin-bottom:16px}
      .bw dialog .bl-card{border:0;box-shadow:none;border-radius:0;padding:0;margin:0;background:none}
      .bw dialog .bl-h,.bw dialog .bl-sub{display:none}
      .bw dialog .bl-pill{background:none;border:0;padding:0;border-radius:0}
      .bw dialog .bl-summary,.bw dialog .bl-toggleLine,.bw dialog .bl-moneyWrap,.bw dialog .bl-money{border-radius:4px}
      .bw dialog .cs-btn{box-shadow:none}
      .bw dialog .bl-toggleLine{background:none}
      .bw [hidden]{display:none!important}
      @media(max-width:1050px){.bw-main{grid-template-columns:minmax(0,1.5fr) minmax(220px,1fr)}.bw-metric strong{font-size:20px}}
      @container billing (max-width:650px){.bw-summary,.bw-summary.bw-platform-only{grid-template-columns:1fr}.bw-metric{border-left:0;border-top:1px solid var(--fm-border,#eaecf0)}.bw-metric:first-child{border-top:0}.bw-main{grid-template-columns:1fr}.bw-stats{gap:16px}.bw-actions{gap:6px}.bw td,.bw th{padding:10px 8px}.bw table{min-width:620px}.bw dialog{padding:16px}.bw-statement-head>.bw-actions{width:100%}.bw-statement-head input{flex:1}.bw-subscription .bw-row{flex-wrap:wrap}}
    `;document.head.appendChild(style);
  }
  async function mountWorkspace(host,options={}){
    workspaceStyles();const token={};host._billingMount=token;
    const api=apiFor(options.orgId), currentMonth=new Date().toISOString().slice(0,7);
    let period=currentMonth,filter='all',data=null,ledger=[],errors=[],rows=[],generation=0,busy=false,notice='';
    const active=()=>host.isConnected&&host._billingMount===token;
    const subscriptions=()=> (data?.subscriptions||[]).filter(s=>!s.ends_at||s.ends_at>new Date().toISOString());
    const money=(amount,currency=data?.currency,digits=data?.minor_digits)=>currencyMoney(amount,currency,digits);
    const amount=(value,view)=>root.PlatformCommerce.credit(value,view);
    const titleMonth=()=>new Date(period+'-02T12:00:00Z').toLocaleDateString(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
    function modal(title,body){
      const dialog=document.createElement('dialog');dialog.setAttribute('aria-label',title);dialog.innerHTML=`<header class="bw-head"><h3>${esc(title)}</h3><button data-close aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_e04be768b157e8",`Close ${v1}`,{v1}) ?? `Close ${v1}`)(esc(title))}">${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}</button></header><div data-body>${body}</div>`;host.querySelector('.bw').appendChild(dialog);
      dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();return dialog;
    }
    async function load(){
      const run=++generation,selected=period;
      host.setAttribute('aria-busy','true');host.querySelectorAll('button').forEach(button=>button.disabled=true);
      const results=await Promise.allSettled([api('?period='+selected),options.credits?options.credits.statement(Number(selected.slice(5)),Number(selected.slice(0,4))):Promise.resolve({ok:true,transactions:[]})]);
      if(!active()||run!==generation)return;
      errors=[];data=results[0].status==='fulfilled'?results[0].value:null;
      if(!data)errors.push('Subscriptions and usage could not be loaded. Refresh to try again.');
      const credit=results[1].status==='fulfilled'?results[1].value:null;
      ledger=credit?.ok?(credit.transactions||credit.ledger||[]):[];
      if(!credit?.ok)errors.push('Measurement-credit statement could not be loaded. Totals are incomplete.');
      rows=statementRows(period,ledger,data||{},options.credits?.describe);render();host.removeAttribute('aria-busy');
    }
    async function act(operation){
      if(busy)return;busy=true;host.querySelectorAll('button').forEach(b=>b.disabled=true);
      try{await operation();await load();}catch(error){notice=error.message||'Could not complete this action.';render();}finally{busy=false;}
    }
    function renderStatement(){
      const visible=rows.filter(row=>filter==='all'||row.service===filter);
      const paid=rows.reduce((sum,r)=>sum+(r.paid||0),0),due=rows.reduce((sum,r)=>sum+(r.due||0),0),creditDelta=rows.reduce((sum,r)=>sum+(r.credits||0),0);
      const totals=field=>{const grouped=new Map();for(const r of rows){if(r[field]){const key=r.currency+':'+r.minor_digits;grouped.set(key,(grouped.get(key)||0)+r[field]);}}return [...grouped].map(([key,total])=>{const [currency,digits]=key.split(':');return currencyMoney(total,currency,Number(digits));}).join(' + ')||money(0);};
      const target=host.querySelector('[data-statement]');
      target.innerHTML=`<div class="bw-stats"><div><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_bd818a5e5f4d49","Payments on listed transactions") ?? "Payments on listed transactions")}</small><strong>${totals('paid')}</strong></div><div><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_29a86d561bae71","Outstanding invoices") ?? "Outstanding invoices")}</small><strong>${totals('due')}</strong></div>${options.credits?`<div><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_30ae8c014e6dad","Net measurement-credit change") ?? "Net measurement-credit change")}</small><strong>${amount(creditDelta)}</strong></div>`:''}</div>
        <div class="bw-row" style="margin-bottom:12px"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_4d3e744a1bff39","Billing history ") ?? "Billing history ")}<small>${((v3) => globalThis.PlatformLanguage?.htmlText("settings","m_5185a97f408eb0",`· ${v3} transactions`,{v3}) ?? `· ${v3} transactions`)(visible.length)}</small></h4><label><span class="sr-only">${(globalThis.PlatformLanguage?.htmlText("settings","m_7408201dc6f98b","Filter history") ?? "Filter history")}</span><select aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_7408201dc6f98b","Filter history") ?? "Filter history")}" data-filter><option value="all">${(globalThis.PlatformLanguage?.htmlText("settings","m_fdb66863dffa2b","All services") ?? "All services")}</option>${options.credits?`<option value="credits">${(globalThis.PlatformLanguage?.htmlText("settings","m_1f74dd24cb4d00","Measurement credits") ?? "Measurement credits")}</option>`:''}<option value="subscriptions">${(globalThis.PlatformLanguage?.htmlText("settings","m_cfebd1997b223d","Subscriptions") ?? "Subscriptions")}</option><option value="usage">${(globalThis.PlatformLanguage?.htmlText("settings","m_55e0f53ef0171a","Usage") ?? "Usage")}</option></select></label></div>
        <div class="bw-table"><table><thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2a0b11100c22a4","Date") ?? "Date")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_5694d10a9d286e","Transaction") ?? "Transaction")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_1352cafa75b8da","Status") ?? "Status")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_022d07c06e2c19","Paid / due") ?? "Paid / due")}</th>${options.credits?`<th>${(globalThis.PlatformLanguage?.htmlText("settings","m_25defdf23c11ab","Credit change") ?? "Credit change")}</th>`:''}<th></th></tr></thead><tbody>${visible.map(r=>`<tr><td class="bw-amount">${esc(new Date(r.at).toLocaleDateString(undefined,{month:'short',day:'numeric',timeZone:'UTC'}))}</td><td><strong>${esc(r.title)}</strong><small>${esc(r.detail)}</small><small>${r.service==='credits'?'Measurement credits':r.service==='subscriptions'?'Subscriptions':'Usage'}</small></td><td><span class="bw-tag">${esc(r.status)}</span></td><td class="bw-amount">${r.paid!=null?currencyMoney(r.paid,r.currency,r.minor_digits)+(r.due?'<small>'+currencyMoney(r.due,r.currency,r.minor_digits)+' due</small>':''):r.due?currencyMoney(r.due,r.currency,r.minor_digits)+' due':r.paymentUnknown?'Not recorded':'—'}</td>${options.credits?`<td class="bw-amount">${r.credits==null?'—':(r.credits>0?'+':'')+amount(r.credits,{currency:r.currency,credit_display:r.credit_display})}</td>`:''}<td>${r.invoice?`<button class="link" data-invoice="${esc(r.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_b3ecc234f63212","Details") ?? "Details")}</button>`:''}</td></tr>`).join('')||`<tr><td colspan="6"><div class="bw-empty">${errors.length?'Some billing records are unavailable.':'No transactions for this month'+(filter==='all'?'': ' and service')+'.'}</div></td></tr>`}</tbody></table></div><p style="margin-top:10px"><small>${((v7,v8) => globalThis.PlatformLanguage?.htmlText("settings","m_8c72cd101c49c5",`Transactions posted in ${v7} (UTC). Credit changes are prepaid balance movements. Usage estimates are billed after month end.${v8}`,{v7,v8}) ?? `Transactions posted in ${v7} (UTC). Credit changes are prepaid balance movements. Usage estimates are billed after month end.${v8}`)(esc(titleMonth()),rows.some(r=>r.paymentUnknown)?' Older purchases without a recorded payment amount are excluded from payment totals.':'')}</small></p>`;
      target.querySelector('[data-filter]').value=filter;target.querySelector('[data-filter]').onchange=e=>{filter=e.target.value;renderStatement();};
      target.querySelectorAll('[data-invoice]').forEach(button=>button.onclick=()=>{
        const row=rows.find(r=>r.id===button.dataset.invoice),invoice=row.invoice;
        const dialog=modal(row.title,`<p>${esc(row.detail)} · ${esc(row.status)}</p>${row.lines.map(line=>`<div class="bw-row bw-subscription"><span>${esc(line.label)}</span><strong>${currencyMoney(line.amount_cents,invoice.currency,invoice.minor_digits)}</strong></div>`).join('')}<div class="bw-row bw-subscription"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_9403c7637d4905","Total") ?? "Total")}</strong><strong>${currencyMoney(invoice.total_cents,invoice.currency,invoice.minor_digits)}</strong></div>${invoice.url?`<button class="primary" data-receipt>${(globalThis.PlatformLanguage?.htmlText("settings","m_f13f26c1a045c0","View invoice / receipt") ?? "View invoice / receipt")}</button>`:row.service==='usage'&&row.due?`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_bb6c9ee9e35fe4","Charged automatically to your subscription payment method.") ?? "Charged automatically to your subscription payment method.")}</p>`:''}`);
        dialog.querySelector('[data-receipt]')?.addEventListener('click',()=>{try{root.location.assign(stripeUrl(invoice.url));}catch(e){notice=e.message;dialog.close();render();}});
        dialog.querySelector('[data-pay]')?.addEventListener('click',()=>{dialog.close();void act(async()=>{const result=await api('/invoices/'+encodeURIComponent(invoice.id)+'/checkout','POST');root.location.assign(stripeUrl(result.url));});});
      });
    }
    function render(){
      if(!active())return;
      const subs=subscriptions(),monthly=subs.filter(s=>!s.ends_at).reduce((sum,s)=>sum+s.price.monthly_cents,0),credit=options.credits?.settings();
      host.innerHTML=`<div class="bw" data-settings-autosave="off">${data?.operator?`<div class="bw-admin"><button class="link" data-admin>${(globalThis.PlatformLanguage?.htmlText("settings","m_605c6b5b605fa3","Billing administration") ?? "Billing administration")}</button></div>`:''}
      <div role="status" aria-live="polite">${errors.map(error=>`<p class="bw-error">${esc(error)}</p>`).join('')}${notice?`<p>${esc(notice)}</p>`:''}</div>
      <div class="bw-summary ${!options.credits?'bw-platform-only':''}">${options.credits?`<div class="bw-metric"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_1f74dd24cb4d00","Measurement credits") ?? "Measurement credits")}</small><div class="bw-row"><strong class="credits-val-target">—</strong><button data-buy-credits="settings_billing">${(globalThis.PlatformLanguage?.htmlText("settings","m_a3144fad58241a","Add credit") ?? "Add credit")}</button></div><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_244d61bf046fac","Available for measurement orders") ?? "Available for measurement orders")}</small></div>`:''}<div class="bw-metric"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_2b5261457a8d7a","Monthly subscriptions") ?? "Monthly subscriptions")}</small><strong>${data?money(monthly):'Unavailable'}</strong><small>${((v6) => globalThis.PlatformLanguage?.htmlText("settings","m_e310fe51f920db",`${v6} active · usage billed separately`,{v6}) ?? `${v6} active · usage billed separately`)(subs.length)}</small><p><small>${esc(fxText(monthly,data))}</small></p></div><div class="bw-metric"><small>${((v8) => globalThis.PlatformLanguage?.htmlText("settings","m_4665688fc0741b",`${v8} usage`,{v8}) ?? `${v8} usage`)(esc(titleMonth()))}</small><strong>${data?money(data.estimate.total_cents):'Unavailable'}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_9b61fbe267eb3e","Estimate to date · before tax") ?? "Estimate to date · before tax")}</small></div></div>
      <div class="bw-main"><section class="bw-section"><div class="bw-row"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_cfebd1997b223d","Subscriptions") ?? "Subscriptions")}</h3>${data?.can_manage?`<button data-add>${(globalThis.PlatformLanguage?.htmlText("settings","m_00e8b97d36a6f6","Add subscription") ?? "Add subscription")}</button>`:''}</div><p><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_f7342795a4cb3b","Basic AI") ?? "Basic AI")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_a3bacf54d894ca"," · Included free") ?? " · Included free")}</p>${subs.map(s=>`<div class="bw-subscription"><div class="bw-row"><div><h4>${esc(s.price.name)}</h4><p>${esc(s.price.description||'')}</p><small>${s.ends_at?'Access until '+esc(date(s.ends_at)):s.paid_through?'Renews '+esc(new Date(s.paid_through).toLocaleDateString()):'Renews monthly'}${s.price.rates.length?' · Includes usage pricing':''}</small></div><div style="text-align:right"><strong class="bw-amount">${currencyMoney(s.price.monthly_cents,s.price.currency,s.price.minor_digits)}<small>${(globalThis.PlatformLanguage?.htmlText("settings","m_597ab49831da50"," / mo") ?? " / mo")}</small></strong>${data.can_manage?`<div class="bw-actions">${!s.ends_at?`<button class="link" data-change="${esc(s.product_id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_41a735201029e0","Change plan") ?? "Change plan")}</button><button class="link" data-cancel="${esc(s.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_7955d897b871f4","Cancel renewal") ?? "Cancel renewal")}</button>`:`<button class="link" data-renew="${esc(s.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_c485f14d425751","Resume renewal") ?? "Resume renewal")}</button>`}</div>`:''}</div></div>${s.price.rates.length?`<details class="bw-usage"><summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_9a8564cbc0bf4d","Included usage & rates") ?? "Included usage & rates")}</summary>${s.price.rates.map(r=>`<p>${((v0,v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("settings","m_8627da27267494",`${v0}: ${v1} included; ${v2} per ${v3} units.`,{v0,v1,v2,v3}) ?? `${v0}: ${v1} included; ${v2} per ${v3} units.`)(esc(data.meters.find(m=>m.id===r.meter)?.label||r.meter),esc(r.included),esc(rateText(r,s.price)),esc(r.unit_quantity))}</p>`).join('')}</details>`:''}</div>`).join('')||'<p class="bw-empty">'+(data?'No active subscriptions.':'Subscriptions unavailable.')+'</p>'}
      ${data?.sms_allowance?`<div class="bw-notice"><strong>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_957a6f6c7658ee",`SMS · ${v0} / ${v1} messages`,{v0,v1}) ?? `SMS · ${v0} / ${v1} messages`)(data.sms_allowance.used.toLocaleString(),data.sms_allowance.limit.toLocaleString())}</strong><p>${data.sms_allowance.paused?'Sending paused. Upgrade your SMS plan or wait for renewal.':'Allowance renews '+esc(new Date(data.sms_allowance.renews_at).toLocaleDateString())+'. No overage charges.'}</p></div>`:''}
      ${(data?.purchases||[]).map(p=>`<div class="bw-notice bw-row"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_ffbe4a2f9aa9ea",`${v0} · Payment pending`,{v0}) ?? `${v0} · Payment pending`)(esc(p.name))}</span>${data.can_manage?`<div class="bw-actions"><button data-resume="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_05745195593c90","Resume checkout") ?? "Resume checkout")}</button><button data-abandon="${esc(p.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button></div>`:''}</div>`).join('')}
      <details class="bw-usage"><summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_373932e9a22962","Usage & storage") ?? "Usage & storage")}</summary>${data?.storage_allowance!=null?`<p>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_d1b297470a5dd9",`${v0} GB storage allowance`,{v0}) ?? `${v0} GB storage allowance`)((data.storage_allowance/1e9).toLocaleString())}</p>`:''}${data?.storage?`<p>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_500d4ee8f1c260",`${v0} GiB stored · measured ${v1}`,{v0,v1}) ?? `${v0} GiB stored · measured ${v1}`)((Number(data.storage.quantity)/1073741824).toFixed(2),esc(date(data.storage.occurred_at)))}</p>`:`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_b40f1424846f60","Storage has not been measured yet.") ?? "Storage has not been measured yet.")}</p>`}${(data?.estimate.lines||[]).map(line=>`<div class="bw-row"><div>${esc(line.label)}<small>${((v1,v2) => globalThis.PlatformLanguage?.htmlText("settings","m_9a425b6a25c93c",` · ${v1} units · ${v2} included`,{v1,v2}) ?? ` · ${v1} units · ${v2} included`)(esc(line.quantity),esc(line.included))}</small></div><strong>${money(line.amount_cents)}</strong></div>`).join('')||`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_40871c5251aafa","No metered charges for this month.") ?? "No metered charges for this month.")}</p>`}${data?.sync?`<p><small>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_09201a93bdd513",`Updated ${v0}${v1}`,{v0,v1}) ?? `Updated ${v0}${v1}`)(esc(date(data.sync.at)),data.sync.error?' · '+esc(data.sync.error):data.sync.complete?'':' · Catch-up in progress')}</small></p>`:''}${data?.late_usage?.length?`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_3d4e0ef315c2f5","Late usage is awaiting an operator adjustment.") ?? "Late usage is awaiting an operator adjustment.")}</p>`:''}</details></section>
      <aside class="bw-section bw-aside">${credit?`<div class="bw-row"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_8f492e9d154d37","Credit auto top-up") ?? "Credit auto top-up")}</h3><button class="link" data-topup>${(globalThis.PlatformLanguage?.htmlText("settings","m_0e74f1bca1ead4","Manage") ?? "Manage")}</button></div><h4>${credit.enabled?'On':'Off'}</h4><p>${credit.enabled?'Add '+amount(credit.amount)+' when credits fall below '+amount(credit.threshold)+'.':'Add measurement credits automatically when your balance runs low.'}</p><div style="margin-top:20px"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_37d817d2c9cda7","Credit payment method") ?? "Credit payment method")}</h4><p>${esc(credit.card||'No saved card')}</p></div>`:`<h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_e533bb7d7acf97","Payment timing") ?? "Payment timing")}</h3>`}<div style="margin-top:20px"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_085b72234b8e09","Subscription payment method") ?? "Subscription payment method")}</h4><p>${data?.has_customer?(data.payment_details?.has_payment_method?'Saved securely with Stripe.':'Manage your saved card with Stripe.'):'Saved during your first checkout.'}</p>${data?.has_customer&&data.can_manage?`<button data-card>${(globalThis.PlatformLanguage?.htmlText("settings","m_7c85b87c3cfdeb","Manage payment details") ?? "Manage payment details")}</button>`:''}${['past_due','unpaid','incomplete'].includes(data?.payment_details?.status)?`<p class="bw-error">${(globalThis.PlatformLanguage?.htmlText("settings","m_03b91c30daa799","Your automatic payment needs attention. Update your payment method to restore renewal.") ?? "Your automatic payment needs attention. Update your payment method to restore renewal.")}</p>`:''}</div><p style="margin-top:20px"><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_f31c24abb6169b","Subscriptions charge automatically each month. Add-ons show the updated total and the amount due before you pay.") ?? "Subscriptions charge automatically each month. Add-ons show the updated total and the amount due before you pay.")}</small></p></aside></div>
      <section class="bw-statement"><div class="bw-statement-head"><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_b5ba8c26cd2859","Monthly statement") ?? "Monthly statement")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_bd534a634c4fae","One history for credits, subscriptions and usage.") ?? "One history for credits, subscriptions and usage.")}</p></div><div class="bw-actions"><button data-prev aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_3da61e8eebb4e1","Previous billing month") ?? "Previous billing month")}">‹</button><input type="month" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_21e7c406c579d8","Statement month") ?? "Statement month")}" data-month value="${period}" max="${currentMonth}"><button data-next aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_d97b422b4a7a9e","Next billing month") ?? "Next billing month")}" ${period>=currentMonth?'disabled':''}>›</button><button data-export ${errors.length?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_9415daf0f35a23","Export CSV") ?? "Export CSV")}</button></div></div><div data-statement></div></section></div>`;
      renderStatement();options.credits?.refreshBalance();
      const changeMonth=value=>{if(!/^\d{4}-\d{2}$/.test(value)||value>currentMonth)return;period=value;void load();};
      host.querySelector('[data-month]').onchange=e=>changeMonth(e.target.value);
      for(const [key,delta] of [['prev',-1],['next',1]])host.querySelector('[data-'+key+']').onclick=()=>{const d=new Date(period+'-01T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+delta);changeMonth(d.toISOString().slice(0,7));};
      host.querySelector('[data-export]').onclick=()=>{const url=URL.createObjectURL(new Blob(['\uFEFF'+statementCsv(rows)],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='billing-statement-'+period+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
      host.querySelector('[data-topup]')?.addEventListener('click',()=>options.credits.open());
      function choosePlan(product){
        const latest=new Map();for(const p of data.prices)if(p.published&&(!latest.has(planKey(p))||latest.get(planKey(p)).version<p.version))latest.set(planKey(p),p);
        const available=[...latest.values()].filter(p=>product?p.product_id===product:!subs.some(s=>s.product_id===p.product_id));
        const dialog=modal(product?'Change plan':'Add subscription',available.map(p=>`<div class="bw-subscription"><div class="bw-row"><div><h4>${esc(p.name)}</h4><p>${esc(p.description)}</p>${highlights(p)}<strong>${((v3,v4) => globalThis.PlatformLanguage?.htmlText("settings","m_8203087457f206",`${v3} / month${v4}`,{v3,v4}) ?? `${v3} / month${v4}`)(currencyMoney(p.monthly_cents,p.currency,p.minor_digits),p.rates.length?' + usage':'')}</strong><p><small>${esc(fxText(p.monthly_cents,{...p,exchange:data.exchange}))}</small></p></div><button data-subscribe="${esc(p.id)}" ${subs.some(s=>s.price.id===p.id)?'disabled':''}>${subs.some(s=>s.price.id===p.id)?'Current plan':'Review '+(product?'change':'& add')}</button></div></div>`).join('')+(available.some(p=>p.product_id==='sms')?`<div class="bw-subscription"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_10836fee7d848c","SMS Enterprise") ?? "SMS Enterprise")}</h4><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_fdb931154a90d3","Need a larger allowance? Contact your account team for a custom monthly plan.") ?? "Need a larger allowance? Contact your account team for a custom monthly plan.")}</p></div>`:'')||`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_3be71fb0bc5d46","No additional subscriptions are available.") ?? "No additional subscriptions are available.")}</p>`);
        dialog.querySelectorAll('[data-subscribe]').forEach(b=>b.onclick=()=>{dialog.close();void act(()=>review({orgId:options.orgId,priceId:b.dataset.subscribe}));});
      }
      host.querySelector('[data-add]')?.addEventListener('click',()=>choosePlan());
      host.querySelectorAll('[data-change]').forEach(b=>b.onclick=()=>choosePlan(b.dataset.change));
      host.querySelectorAll('[data-renew]').forEach(b=>b.onclick=()=>act(()=>api('/subscriptions/'+encodeURIComponent(b.dataset.renew)+'/resume','POST')));
      host.querySelector('[data-card]')?.addEventListener('click',()=>act(async()=>{const result=await api('/customer-portal','POST');root.location.assign(stripeUrl(result.url));}));
      host.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>{if(root.confirm((globalThis.PlatformLanguage?.text("settings","m_57775577ead172","Stop renewing this subscription? Access continues through the paid period.") ?? "Stop renewing this subscription? Access continues through the paid period.")))void act(()=>api('/subscriptions/'+encodeURIComponent(b.dataset.cancel)+'/cancel','POST'));});
      host.querySelectorAll('[data-resume]').forEach(b=>b.onclick=()=>act(async()=>{const result=await api('/subscription-checkouts','POST',{quote_id:b.dataset.resume,accept_terms:true});if(result.url)await leaveForStripe(result.url);}));
      host.querySelectorAll('[data-abandon]').forEach(b=>b.onclick=()=>act(()=>api('/subscription-checkouts/'+encodeURIComponent(b.dataset.abandon)+'/cancel','POST')));
      host.querySelector('[data-admin]')?.addEventListener('click',()=>{const dialog=modal('Billing administration','<div data-admin-host></div>');void mount(dialog.querySelector('[data-admin-host]'),{orgId:options.orgId,adminOnly:true});dialog.addEventListener('close',()=>void load(),{once:true});});
    }
    host._billingRefresh=load;host.innerHTML=`<p role="status">${(globalThis.PlatformLanguage?.htmlText("settings","m_db8eb97cb6c0a3","Loading billing…") ?? "Loading billing…")}</p>`;await load();
    const returningId=new URLSearchParams(root.location.search).get('billing_checkout')||new URLSearchParams(root.location.search).get('billing_portal');
    if(active()&&data?.can_manage&&returningId)await act(async()=>{await cancelReturned(api,returningId);await api('/subscription-checkouts/refresh','POST');await root.PlatformAPI.appFlags?.load?.(options.orgId,{refresh:true});notice='Checkout status refreshed. Your current subscriptions and any pending payments are shown below.';const url=new URL(root.location.href);url.searchParams.delete('billing_checkout');url.searchParams.delete('billing_checkout_cancelled');url.searchParams.delete('billing_portal');root.history.replaceState(root.history.state,'',url.href);});
  }

  root.FirstMatePlatformBilling={mount,mountWorkspace,statementRows,statementCsv,isEnabled,configured,review,returned,setup,choose};
})(window);
