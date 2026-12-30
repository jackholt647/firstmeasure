(function(root){
  'use strict';
  const text=(key,fallback)=>root.PlatformLanguage?.text('mobile',key,fallback)||fallback;
  async function mount(host,{orgId}={}){
    if(!host)return;
    const marker={};host.__mobileMount=marker;
    host.replaceChildren();const status=document.createElement('p');status.setAttribute('role','status');status.textContent=text('loading','Loading app downloads…');host.appendChild(status);
    try{
      const response=await fetch('/v1/mobile/organizations/'+encodeURIComponent(orgId)+'/config',{credentials:'same-origin',cache:'no-store'});
      const data=await response.json();if(!response.ok)throw new Error(data.message||'Unable to load app downloads.');
      if(host.__mobileMount!==marker)return;
      const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
      const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
      const android=/Android/.test(navigator.userAgent);
      // One row per store or build: it opens the download, or says it is not there yet (docs/architecture/settings.md).
      const row=(icon,label,note,url)=>`<${url?`a href="${esc(url)}" rel="noopener"`:'div'} class="fmst-row"><span class="fmst-row-icon"><i class="${icon}" aria-hidden="true"></i></span><span class="fmst-row-text"><b>${esc(label)}</b></span>${note?`<span class="fmst-chip">${esc(note)}</span>`:''}${url?'<span class="fmst-go"><i class="fa-solid fa-arrow-down-to-bracket fa-download" aria-hidden="true"></i></span>':''}</${url?'a':'div'}>`;
      const group=(title,inner,tip='')=>`<section class="fmst-group">${title?`<header><h3${tip?` data-fm-tooltip="${esc(tip)}"`:''}>${esc(title)}</h3></header>`:''}<div class="fmst-card">${inner}</div></section>`;
      const later=text('not_yet','Not published yet'),yours=text('your_device','Your device');
      const stores=[['android','Google Play','fa-brands fa-google-play',android],['ios','App Store','fa-brands fa-app-store-ios',ios]];if(ios)stores.reverse();
      const dev=data.developer,native=root.PhoneFeatures?.isNative()?await root.PhoneFeatures.ready:null;
      if(host.__mobileMount!==marker)return;
      host.innerHTML=`<div class="fmst is-pane" data-size="${esc(host.closest('.cs-wrap')?.dataset.size||'large')}">${group('',stores.map(([platform,label,icon,here])=>row(icon,label,data.stores[platform]?(here?yours:''):later,data.stores[platform])).join(''))}${dev?group(text('testing','Developer testing'),row('fa-brands fa-android',text('android_test','Download Android test build'),dev.android?dev.version||'':later,dev.android)+row('fa-brands fa-apple',text('ios_test','Install iPhone test build with TestFlight'),dev.ios?'':later,dev.ios),text('testing_note','Test builds use the development environment. iPhone installation requires TestFlight or an Apple-signed build for your registered device.')):''}${native?`<p class="fmst-note">${esc(`${native.platform} · ${native.version} · ${native.environment}`)}</p>`:''}</div>`;
    }catch(error){if(host.__mobileMount!==marker)return;status.textContent=error.message;const retry=document.createElement('button');retry.type='button';retry.textContent=text('retry','Try again');retry.onclick=()=>mount(host,{orgId});host.appendChild(retry);}
  }
  root.FirstMeasureAppDownload={mount};
})(window);
