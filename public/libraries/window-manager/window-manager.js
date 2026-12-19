/* Shared portal windows. Apps own content, routing and the meaning of Close. */
(function(root){
  'use strict';
  if (root.FirstMateWindows) return;
  // One backdrop policy for windows, managed modals and native dialogs. Each
  // document draws only its foremost backdrop; iframe owners keep the page's
  // backdrop while the child document blurs its own workspace.
  function createBackdrops(){
    const candidates = new Set();
    const selector = '[data-fm-window-backdrop],[data-fm-modal-id],dialog,[class*="overlay"],[class*="backdrop"],[class*="modal"]';
    const preference = root.matchMedia('(prefers-reduced-transparency: reduce)');
    let phone = root.matchMedia('(max-width: 760px)');
    try { phone = root.top.matchMedia('(max-width: 760px)'); } catch (_) {}
    let scheduled = false, graphics = null, override = 'auto', serial = 0;
    const nativeOrder = new WeakMap();
    // What an overlay paints before our styling hides it, read while it carried none and kept while its class and
    // inline paint stay the same: measuring never has to strip and restyle a marked overlay first (GP-438).
    const paints = new WeakMap();
    // What a change can matter to. `marks`: the candidates. `edge` (a child document): what is under its left edge.
    // `holders`: elements a candidate sits in (a class change there can make it an overlay); `shows`: elements an
    // overlay sits in (a style or hidden change there can show, hide or resize it); `edgeChain`: the edge's elements.
    let marks = true, edge = true, holders = new Set(), shows = new Set(), edgeChain = new Set(), foremost = null, topDialog = null;
    let sleeping = null;
    const inFrame = (() => { try { return !!root.frameElement; } catch (_) { return false; } })();
    try { override = root.localStorage.getItem('fm-backdrop-effect') || 'auto'; } catch (_) {}
    const style = document.createElement('style'); style.id = 'fm-backdrop-styles';
    style.textContent = `
[data-fm-backdrop]{background:transparent!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
[data-fm-backdrop="active"],dialog[data-fm-native-backdrop="active"]::backdrop{background:rgba(11,16,24,.58)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
html[data-fm-backdrop-effect="blur"] [data-fm-backdrop="active"]:not([data-fm-window-cover]),html[data-fm-backdrop-effect="blur"] dialog[data-fm-native-backdrop="active"]::backdrop{background:rgba(11,16,24,.58)!important;backdrop-filter:blur(8px)!important;-webkit-backdrop-filter:blur(8px)!important}
[data-fm-child-backdrop="on"],[data-fm-child-backdrop="fading"]{transition:border-color .3s,background-color .3s}
[data-fm-child-backdrop="on"]{border-color:var(--fm-child-backdrop)!important;background-color:var(--fm-child-backdrop)!important}
[data-fm-child-backdrop="on"]>iframe{opacity:.999}
dialog[data-fm-native-backdrop="inactive"]::backdrop{background:transparent!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
@media(prefers-reduced-transparency:reduce){html[data-fm-backdrop-effect] [data-fm-backdrop="active"],html[data-fm-backdrop-effect] dialog[data-fm-native-backdrop="active"]::backdrop{background:rgba(11,16,24,.58)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}}
`;
    document.head.append(style);
    function effect(){
      if (preference.matches || override === 'dim') return 'dim';
      if (!root.CSS?.supports?.('backdrop-filter','blur(8px)') && !root.CSS?.supports?.('-webkit-backdrop-filter','blur(8px)')) return 'dim';
      if (override === 'blur') return 'blur';
      // A phone dims: a blurred layer the size of the screen costs its GPU on every frame (GP-438).
      if (phone.matches) return 'dim';
      // CSS support alone says nothing about graphics performance. Refuse
      // known software renderers and major caveats, and immediately free the
      // probe. This is a conservative hint, not a CSS GPU capability API.
      if (graphics === null) {
        graphics = false;
        try {
          const canvas = document.createElement('canvas');
          const gl = canvas.getContext('webgl', {failIfMajorPerformanceCaveat:true});
          if (gl) {
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
            graphics = !/swiftshader|llvmpipe|software|softpipe/i.test(renderer);
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        } catch (_) {}
      }
      return graphics ? 'blur' : 'dim';
    }
    // Whether `node` (or anything in it) is a candidate; new ones are kept.
    function collect(node){
      if (!(node instanceof root.Element)) return false;
      let found = false;
      if (node.matches(selector)) { candidates.add(node); found = true; }
      if (node.firstElementChild) node.querySelectorAll(selector).forEach(el => { candidates.add(el); found = true; });
      return found;
    }
    // An attribute names only its own element: whether it became a candidate.
    function adopt(el){ if (!el.matches(selector)) return false; candidates.add(el); return true; }
    // What can change an overlay's own paint. Anything else in its inline style (a drag's transform) does not.
    function paintKey(el){
      const inline = el.style;
      return `${el.getAttribute('class') || ''}\n${inline.backgroundColor}\n${inline.backdropFilter}\n${inline.background}\n${/--|var\(/.test(inline.cssText) ? inline.cssText : ''}`;
    }
    function translucentOf(color){
      const alpha = String(color).match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/);
      return !!alpha && Number(alpha[1]) > 0 && Number(alpha[1]) < 1;
    }
    function climb(el, into){ for (let node = el.parentElement; node && !into.has(node); node = node.parentElement) into.add(node); }
    // Reads first, then writes: one style and layout pass for the whole document, never one per overlay.
    function mark(){
      const overlays = [], dialogs = [], wanted = new Map(), nextHolders = new Set(), nextShows = new Set();
      // A marked overlay whose own class or paint changed is measured bare again; all of them are stripped together.
      const stale = [];
      for (const el of candidates) {
        if (!el.isConnected) { candidates.delete(el); continue; }
        if (el.localName !== 'dialog' && el.hasAttribute('data-fm-backdrop') && (el.dataset.fmWindowBackdrop === 'off' || paints.get(el)?.key !== paintKey(el))) stale.push(el);
      }
      stale.forEach(el => el.removeAttribute('data-fm-backdrop'));
      for (const el of candidates) {
        climb(el, nextHolders);
        if (el.localName === 'dialog') {
          if (el.matches(':modal')) {
            if (!nativeOrder.has(el)) nativeOrder.set(el, ++serial);
            dialogs.push(el);
          } else { nativeOrder.delete(el); wanted.set(el, null); }
          continue;
        }
        // Only translucent viewport overlays qualify; menus, cards and sheets
        // that do not cover the document retain their own visual treatment.
        if (el.dataset.fmWindowBackdrop === 'off') { wanted.set(el, null); continue; }
        const css = root.getComputedStyle(el), box = el.getBoundingClientRect();
        let paint = el.hasAttribute('data-fm-backdrop') ? paints.get(el) : null;
        if (!paint) { paint = {key:paintKey(el), translucent:translucentOf(css.backgroundColor), filtered:!!css.backdropFilter && css.backdropFilter !== 'none'}; paints.set(el, paint); }
        const managed = el.hasAttribute('data-fm-modal-id') || el.dataset.fmWindowBackdrop === 'modal';
        const overlay = ['fixed','absolute'].includes(css.position) && (managed || paint.translucent || paint.filtered);
        wanted.set(el, null);
        if (!overlay) continue;
        nextShows.add(el); climb(el, nextShows);
        const visible = css.display !== 'none' && css.visibility !== 'hidden' && !el.hidden && box.width > 0 && box.height > 0;
        const covers = box.width >= root.innerWidth * .85 && box.height >= root.innerHeight * .85;
        if (visible && covers && (managed || css.pointerEvents !== 'none')) overlays.push({el,z:Number(css.zIndex) || 0});
      }
      holders = nextHolders; shows = nextShows;
      overlays.sort((a,b) => a.z-b.z || (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      foremost = dialogs.length ? null : overlays.at(-1)?.el || null;
      overlays.forEach(({el}) => wanted.set(el, el === foremost ? 'active' : 'inactive'));
      dialogs.sort((a,b) => nativeOrder.get(a)-nativeOrder.get(b));
      topDialog = dialogs.at(-1) || null;
      const fx = overlays.length || dialogs.length ? effect() : null;
      for (const [el, value] of wanted) {
        const name = el.localName === 'dialog' ? 'data-fm-native-backdrop' : 'data-fm-backdrop';
        if (el.getAttribute(name) !== value) { if (value === null) el.removeAttribute(name); else el.setAttribute(name, value); }
      }
      dialogs.forEach(el => { const value = el === topDialog ? 'active' : 'inactive'; if (el.dataset.fmNativeBackdrop !== value) el.dataset.fmNativeBackdrop = value; });
      if (fx && document.documentElement.dataset.fmBackdropEffect !== fx) document.documentElement.dataset.fmBackdropEffect = fx;
    }
    // A hidden frame (the spare, a minimized project window) draws nothing: it waits until it is shown (GP-438).
    function frameHidden(){
      let frame = null;
      try { frame = root.frameElement; } catch (_) {}
      return !!frame && (frame.style.visibility === 'hidden' || !!frame.closest('[hidden],.fm-project-spare'));
    }
    function sleep(){
      if (sleeping) return;
      // Asleep it takes no records at all (a spare boots its whole portal meanwhile); awake, it looks again.
      observer.disconnect();
      sleeping = new MutationObserver(() => { if (frameHidden()) return; sleeping.disconnect(); sleeping = null; watch(); });
      try { for (let node = root.frameElement; node && node.localName !== 'html'; node = node.parentElement) sleeping.observe(node, {attributes:true, attributeFilter:['style','class','hidden']}); } catch (_) {}
    }
    function refresh(){
      scheduled = false;
      if (sleeping) return;
      if (inFrame && frameHidden()) { sleep(); return; }
      const changed = marks;
      if (marks) { marks = false; mark(); }
      if (!inFrame || !(changed || edge)) { edge = false; return; }
      edge = false;
      const host = ownerHost();
      if (host) { const next = edgeTint(topDialog, foremost); tellOwner(host, next.tint, next.fading); }
    }
    // A child document's backdrop stops at its own viewport, so the owner's frame around the iframe (a project
    // window's border and background) would stay bright around a dimmed workspace (FM-609). Tell the owner the
    // tint on this document's edge; it paints the frame in it. Apps' own scrims (a guided setup's) count as well
    // as managed ones. The tint goes as one opaque colour, over the frame's white, and the iframe is drawn as one
    // surface (opacity): otherwise the rounded clip anti-aliases each of its layers and the corners keep a light seam.
    function onWhite(color, opacity = 1){
      const rgba = String(color).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
      const alpha = rgba ? (rgba[4] === undefined ? 1 : Number(rgba[4])) * opacity : 0;
      if (!(alpha > 0)) return '';
      return `rgb(${[1,2,3].map(i => Math.round(Number(rgba[i]) * alpha + 255 * (1 - alpha))).join(',')})`;
    }
    // The opacity an element is heading to: a scrim that starts fading out says so at once, and the frame fades with it.
    function opacityOf(el){
      let value = 1;
      for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
        let own = Number(root.getComputedStyle(node).opacity);
        for (const animation of node.getAnimations?.() || []) {
          if (animation.playState !== 'running' || !animation.effect?.getKeyframes) continue;
          const frames = animation.effect.getKeyframes(), reverse = /reverse/.test(animation.effect.getTiming().direction || '');
          const end = (reverse ? frames[0] : frames.at(-1))?.opacity;
          if (end !== undefined && end !== null && end !== '') own = Number(end);
        }
        value *= own;
      }
      return value;
    }
    // {tint, fading}: fading when the layer on the edge is fading out, so the frame fades back with it rather than
    // after it.
    function edgeTint(dialog, foremost){
      edgeChain = new Set();
      if (dialog) return {tint:onWhite(root.getComputedStyle(dialog,'::backdrop').backgroundColor), fading:false};
      let fading = false;
      for (let el = document.elementFromPoint(0, root.innerHeight / 2); el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
        const css = root.getComputedStyle(el), box = el.getBoundingClientRect();
        if (!['fixed','absolute'].includes(css.position) || box.width < root.innerWidth * .85 || box.height < root.innerHeight * .85) continue;
        // A change to this layer or what holds it (its opacity) changes the edge; one to what lies in it does not.
        if (!edgeChain.has(el)) { edgeChain.add(el); climb(el, edgeChain); }
        const alpha = css.backgroundColor.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/);
        if (!alpha || !(Number(alpha[1]) > 0 && Number(alpha[1]) < 1)) continue;
        const tint = onWhite(css.backgroundColor, opacityOf(el));
        if (tint) return {tint, fading:false};
        fading = true;
      }
      return {tint:foremost ? onWhite(root.getComputedStyle(foremost).backgroundColor, opacityOf(foremost)) : '', fading};
    }
    function ownerHost(){ try { return root.frameElement?.parentElement || null; } catch (_) { return null; } }
    function tellOwner(host, tint, fading = false){
      const shown = host.getAttribute('data-fm-child-backdrop') === 'on' ? host.style.getPropertyValue('--fm-child-backdrop') : '';
      if (tint === shown) return;
      // The frame fades in with a backdrop and out with one that fades; one that is simply removed takes it at once.
      host.setAttribute('data-fm-child-backdrop', tint ? 'on' : fading ? 'fading' : 'off');
      if (tint) host.style.setProperty('--fm-child-backdrop', tint); else host.style.removeProperty('--fm-child-backdrop');
    }
    function schedule(){ if (!scheduled && !sleeping) { scheduled = true; root.requestAnimationFrame(refresh); } }
    function all(){ marks = edge = true; schedule(); }
    // A change that might put a new layer on a child document's edge (an app's own scrim, shown by a class or
    // inserted) is checked when the page is idle, not on every frame of a gesture.
    let idle = 0;
    function soon(){
      if (idle) return;
      const run = () => { idle = 0; edge = true; schedule(); };
      idle = root.requestIdleCallback ? root.requestIdleCallback(run, {timeout:250}) : root.setTimeout(run, 120);
    }
    // Only changes that can make, remove, show or hide an overlay (or change what a child document's edge shows)
    // refresh. A drag's inline style or a spinner's class anywhere else costs nothing (GP-438).
    const observer = new MutationObserver(records => {
      for (const record of records) {
        const target = record.target, name = record.attributeName;
        if (record.type === 'childList') {
          for (const node of record.addedNodes) if (collect(node)) marks = true; else if (inFrame && node.nodeType === 1) soon();
          for (const node of record.removedNodes) if (node.nodeType === 1) { if (candidates.has(node) || holders.has(node)) marks = true; else if (edgeChain.has(node)) edge = true; else if (inFrame) soon(); }
          continue;
        }
        if (name === 'open' && target.localName === 'dialog') {
          if (target.matches(':modal')) nativeOrder.set(target, ++serial); else nativeOrder.delete(target);
          marks = true; continue;
        }
        if (candidates.has(target) || (name === 'class' ? holders.has(target) : shows.has(target)) || (name !== 'style' && name !== 'hidden' && adopt(target))) { marks = true; continue; }
        if (edgeChain.has(target)) edge = true; else if (inFrame && name !== 'style') soon();
      }
      if (marks || edge) schedule();
    });
    function watch(){
      if (sleeping) return;
      if (!document.body) { document.addEventListener('DOMContentLoaded',watch,{once:true}); return; }
      collect(document.body); observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','open','data-fm-modal-id','data-fm-window-backdrop']}); all();
    }
    watch();
    root.addEventListener('fm:modal-stack:changed',all);
    root.addEventListener('resize',all);
    root.addEventListener('pagehide',() => { const host = ownerHost(); if (host) tellOwner(host, ''); });
    preference.addEventListener('change',all);
    phone.addEventListener?.('change',all);
    root.addEventListener('storage',event => { if (event.key === 'fm-backdrop-effect') { override = event.newValue || 'auto'; all(); } });
    return {refresh:all, setEffect(value){
      if (!['auto','blur','dim'].includes(value)) throw new Error('Unknown backdrop effect');
      override = value;
      try { root.localStorage.setItem('fm-backdrop-effect',value); } catch (_) {}
      // Same-origin embedded workspaces use the same preference immediately.
      document.querySelectorAll('iframe').forEach(frame => { try { frame.contentWindow.FirstMateWindows?.backdrops?.setEffect(value); } catch (_) {} });
      all();
    }};
  }
  // A minimized bar's tooltip (GP-153): its name, and under a divider what else identifies it (a project's
  // address; `detail` may be a list), so the bar itself shows only the name. Without a name it clears only what it set.
  function minimizedTooltip(node, tip){
    if (!node) return;
    const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const name = String(tip?.name || '').trim(), detail = [tip?.detail].flat().map(value => String(value || '').trim()).filter(value => value && value !== name);
    if (!name) { if (node.dataset.fmMinimizedTip) { delete node.dataset.fmMinimizedTip; node.removeAttribute('data-fm-tooltip-html'); } return; }
    node.dataset.fmMinimizedTip = '1';
    node.setAttribute('data-fm-tooltip-html', `<div class="fm-window-tip-name">${esc(name)}</div>` + (detail.length ? `<div class="fm-window-tip-detail">${detail.map(esc).join('<br>')}</div>` : ''));
  }
  const backdrops = createBackdrops();
  function createOpeningLifecycle(){
    const owners = new WeakMap(), pending = new Set();
    let serial = 0;
    const observer = new MutationObserver(() => {
      for(const entry of pending)if(!entry.target.isConnected || entry.target.closest('dialog')?.open===false)entry.cancel();
    });
    function ensureStyles(){
      if(document.getElementById('fm-opening-styles'))return;
      const style=document.createElement('style');style.id='fm-opening-styles';
      style.textContent=`
.fm-opening-status{min-height:160px;display:flex;align-items:center;justify-content:center;gap:12px;padding:24px;box-sizing:border-box;color:#475467;font:inherit;font-size:14px;font-weight:500;line-height:1.5}
.fm-opening-spinner{width:20px;height:20px;flex:none;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);border-radius:50%;animation:fm-opening-spin .8s linear infinite}
.fm-opening-status button{border:1px solid #d0d5dd;border-radius:8px;padding:8px 12px;background:#fff;color:#344054;cursor:pointer}
.fm-opening-dialog{padding:0;border:0;border-radius:14px;width:min(680px,calc(100vw - 32px));max-height:calc(100dvh - 32px);background:#fff;color:#101828;box-shadow:0 24px 80px #10182850}
.fm-opening-dialog[open]{animation:fm-opening-enter .18s ease-out}
.fm-opening-dialog>header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 20px;border-bottom:1px solid #e4e7ec}
.fm-opening-dialog>header h2{margin:0;font:inherit;font-size:18px;font-weight:600;line-height:1.4}.fm-opening-dialog>header button{border:0;border-radius:8px;padding:8px 12px;background:#f2f4f7;color:inherit;cursor:pointer}
.fm-opening-dialog-body{min-height:180px;padding:20px}
@keyframes fm-opening-spin{to{transform:rotate(360deg)}}@keyframes fm-opening-enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){.fm-opening-dialog[open],.fm-opening-spinner{animation:none}}
`;
      document.head.append(style);
    }
    function afterPaint(){return new Promise(resolve=>{
      let fallback,frame;
      const finish=()=>{root.clearTimeout(fallback);root.cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',visibility);resolve();};
      const visibility=()=>{if(document.hidden && !fallback)fallback=root.setTimeout(finish,100);else if(!document.hidden){root.clearTimeout(fallback);fallback=null;}};
      document.addEventListener('visibilitychange',visibility);visibility();
      frame=root.requestAnimationFrame(()=>root.setTimeout(finish,0));
    });}
    function wait(work,signal){
      if(signal.aborted){Promise.resolve(work).catch(()=>{});return Promise.reject(new DOMException('Cancelled','AbortError'));}
      return new Promise((resolve,reject)=>{
        const abort=()=>reject(new DOMException('Cancelled','AbortError'));
        signal.addEventListener('abort',abort,{once:true});
        Promise.resolve(work).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
      });
    }
    function begin(target,{label='Loading…'}={}){
      if(!target?.isConnected)throw new Error('Opening requires a connected target');
      ensureStyles();owners.get(target)?.cancel();
      const abort=new AbortController(), previousBusy=target.getAttribute('aria-busy');
      const status=document.createElement('div');status.className='fm-opening-status';status.setAttribute('role','status');
      const spinner=document.createElement('span');spinner.className='fm-opening-spinner';spinner.setAttribute('aria-hidden','true');
      const text=document.createElement('span');text.textContent=label;status.append(spinner,text);target.append(status);target.setAttribute('aria-busy','true');
      let settled=false;
      const handle={target,signal:abort.signal,painted:afterPaint(),
        isCurrent:()=>!settled && !abort.signal.aborted && target.isConnected && target.closest('dialog')?.open!==false && owners.get(target)===handle,
        complete(){finish(true);},
        cancel(){abort.abort();finish(true);},
        fail({label='Could not load. Please try again.',retry}={}){
          if(!handle.isCurrent())return;
          finish(false);status.replaceChildren();status.setAttribute('role','alert');
          if(!status.isConnected)target.append(status);
          const message=document.createElement('span');message.textContent=label;status.append(message);
          if(retry){const button=document.createElement('button');button.type='button';button.textContent='Retry';button.onclick=retry;status.append(button);}
        }
      };
      function finish(remove){
        if(settled)return;settled=true;pending.delete(handle);
        if(owners.get(target)===handle){owners.delete(target);if(previousBusy===null)target.removeAttribute('aria-busy');else target.setAttribute('aria-busy',previousBusy);}
        if(remove)status.remove();
        if(!pending.size)observer.disconnect();
      }
      // A new request replaces only the library's old status, never app content.
      target.querySelectorAll(':scope > .fm-opening-status').forEach(node=>{if(node!==status)node.remove();});
      owners.set(target,handle);pending.add(handle);observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open']});
      return handle;
    }
    function run(target,options={}){
      const handle=begin(target,options);
      handle.ready=(async()=>{
        try{
          await wait(handle.painted,handle.signal);
          if(!handle.isCurrent())return {status:'cancelled'};
          const value=await wait(options.load?.({signal:handle.signal,isCurrent:handle.isCurrent}),handle.signal);
          if(!handle.isCurrent())return {status:'cancelled'};
          await wait(options.render?.(value,{target,signal:handle.signal,isCurrent:handle.isCurrent}),handle.signal);
          if(!handle.isCurrent())return {status:'cancelled'};
          handle.complete();return {status:'ready',value};
        }catch(error){
          if(!handle.isCurrent())return {status:'cancelled'};
          handle.fail({label:options.errorLabel,retry:()=>run(target,options)});
          return {status:'error',error};
        }
      })();
      return handle;
    }
    function openModal(options={}){
      ensureStyles();
      const dialog=document.createElement('dialog');dialog.className='fm-opening-dialog';
      const header=document.createElement('header'),title=document.createElement('h2'),close=document.createElement('button');
      title.id=`fm-opening-title-${++serial}`;title.textContent=options.title || 'Loading…';dialog.setAttribute('aria-labelledby',title.id);
      close.type='button';close.textContent='Close';header.append(title,close);
      const body=document.createElement('div');body.className='fm-opening-dialog-body';dialog.append(header,body);document.body.append(dialog);
      let operation,modalHandle,closed=false;
      const cleanup=()=>{if(closed)return;closed=true;operation?.cancel();modalHandle?.unregister();dialog.remove();options.onClose?.();};
      close.onclick=()=>{dialog.close();cleanup();};dialog.addEventListener('close',cleanup,{once:true});
      dialog.addEventListener('cancel',event=>{if(options.closeOnEscape===false)event.preventDefault();});
      dialog.showModal();operation=run(body,options);
      modalHandle=root.Portal?.modals?.register?.(dialog,{id:`opening-modal-${serial}`,closeOnEscape:options.closeOnEscape!==false,closeOnBackdrop:false,onClose:()=>{dialog.close();cleanup();}});
      // Render/animation happen now; load starts only after a paint opportunity.
      return {...operation,dialog,body,close(){dialog.close();cleanup();}};
    }
    return {begin,run,openModal,afterPaint,wait};
  }
  const opening = createOpeningLifecycle();
  const windows = new Set();
  const hosts = new Map();
  const modes = ['full', 'floating', 'docked', 'minimized', 'modal', 'fullscreen'];
  const placements = ['left','right','top-left','top-right','bottom-left','bottom-right','top','bottom'];
  let order = 0;
  let menu = null, menuTitle = null;
  // Reload continuity (GP-148): a refresh keeps where each open window was (mode, dock, size, position). It belongs to
  // this browser tab and only to a reload. A window takes part by naming itself with `restoreKey`; when the app
  // reopens it after the reload, attach() puts it back. Only the top page saves: frames share its sessionStorage.
  const placementsKey = 'fm-window-placements-reload-v1';
  let ownsPlacements = false, reloadPlacementsSaved = [];
  try { ownsPlacements = root === root.top; } catch (_) {}
  function placementOrgId(){ return String(root.Portal?.cfg?.userOrgId || root.Portal?.cfg?.orgId || root.__APP?.userOrgId || ''); }
  function restoreKeyOf(win){ try { return String(win.restoreKey?.() || ''); } catch (_) { return ''; } }
  try {
    if (ownsPlacements && root.performance?.getEntriesByType('navigation')[0]?.type === 'reload') {
      const saved = JSON.parse(root.sessionStorage.getItem(placementsKey) || 'null');
      if (Array.isArray(saved?.windows)) reloadPlacementsSaved = saved.windows.filter(item => item && typeof item.key === 'string' && item.key).map(item => ({...item, orgId:String(saved.orgId || '')}));
    }
    if (ownsPlacements) root.sessionStorage.removeItem(placementsKey);
  } catch (_) {}
  function savePlacementsForReload(){
    try {
      const saved = [...windows].filter(win => win.visible && restoreKeyOf(win)).sort((a,b)=>(a.stackOrder||0)-(b.stackOrder||0)).map(win => ({key:restoreKeyOf(win), ...win.placement()}));
      if (saved.length) root.sessionStorage.setItem(placementsKey, JSON.stringify({orgId:placementOrgId(), windows:saved}));
      else root.sessionStorage.removeItem(placementsKey);
    } catch (_) {}
  }
  if (ownsPlacements) { root.addEventListener('pagehide', savePlacementsForReload); root.addEventListener('beforeunload', savePlacementsForReload); }
  // Placements saved before the reload that no window has taken yet, bottom of the stack first. take() removes it.
  function reloadPlacements(prefix = ''){
    const org = placementOrgId();
    return reloadPlacementsSaved.filter(item => item.key.startsWith(prefix) && (!item.orgId || !org || item.orgId === org)).map(item => ({...item}));
  }
  function takeReloadPlacement(key){
    const index = key ? reloadPlacementsSaved.findIndex(item => item.key === key) : -1;
    if (index < 0) return null;
    const [item] = reloadPlacementsSaved.splice(index, 1), org = placementOrgId();
    return !item.orgId || !org || item.orgId === org ? item : null;
  }
  function styles(){
    if (document.getElementById('fm-window-styles')) return;
    const style = document.createElement('style'); style.id = 'fm-window-styles';
    style.textContent = `
.fm-window,.fm-window *{box-sizing:border-box}.fm-window{position:absolute;display:flex;flex-direction:column;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;resize:none!important;overflow:hidden;background:#fff;color:#101828;border:1px solid #d0d5dd;border-radius:12px;box-shadow:0 14px 42px #10182826}
.fm-window{transition:left .32s cubic-bezier(.22,1,.36,1),top .32s cubic-bezier(.22,1,.36,1),width .32s cubic-bezier(.22,1,.36,1),height .32s cubic-bezier(.22,1,.36,1),border-radius .32s,box-shadow .32s}
.fm-window.is-gesturing{transition:none!important}
.fm-window[data-window=docked] .fm-window-resize:not(.is-dock-divider){display:none!important}
.fm-window-resize.is-dock-divider{display:block!important}
.fm-window-menu hr{border:0;border-top:1px solid #e4e7ec;margin:5px 4px}
.fm-window-preview{box-sizing:border-box;position:fixed;pointer-events:none;z-index:2147483200;border:2px solid #528bff;border-radius:12px;background:#528bff30;box-shadow:0 0 0 1px #fff5 inset;transition:left .2s,top .2s,width .2s,height .2s,opacity .15s;animation:fm-preview-in .15s ease-out}
@keyframes fm-preview-in{from{opacity:0}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.fm-window,.fm-window-preview{transition:none!important;animation:none!important}}
.fm-window[hidden]{display:none!important}.fm-window[data-window=full],.fm-window[data-window=fullscreen],.fm-window[data-window=docked]{border-radius:0;box-shadow:none}.fm-window[data-window=docked]{overflow:visible}
.fm-window-backdrop{position:fixed;inset:0;background:rgba(11,16,24,.58)}.fm-window-backdrop[hidden]{display:none!important}
.fm-window-backdrop.is-sheet{background:rgba(11,16,24,.34)}
.fm-window[data-window-sheet=true]{box-sizing:border-box}.fm-window[data-window-sheet=true]>.fm-window-header{position:relative}
.fm-window[data-window-sheet=true][data-window=fullscreen]{border-radius:18px 18px 0 0!important;box-shadow:0 -9px 28px rgba(15,23,42,.3)!important;padding-bottom:var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px))}
.fm-window[data-window-sheet=true][data-window=fullscreen]>.fm-window-header::before{content:'';position:absolute;top:6px;left:50%;width:38px;height:4px;margin-left:-19px;border-radius:2px;background:#d0d5dd;pointer-events:none}
.fm-window[data-window-sheet=true][data-window=minimized]{border-radius:12px!important;box-shadow:0 6px 22px rgba(15,23,42,.24)!important}
.fm-window-header{display:flex;flex:none;align-items:center;gap:8px;min-height:44px;padding:6px 10px;border-bottom:1px solid #e4e7ec;white-space:nowrap;touch-action:none;user-select:none;cursor:default}
.fm-window-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:13px;font-weight:700;white-space:nowrap}
.fm-window-title:after{content:'';display:inline-block;width:5px;height:5px;border-right:1px solid currentColor;border-bottom:1px solid currentColor;transform:rotate(45deg);margin-left:6px;vertical-align:3px;opacity:.55;flex:0 0 auto}
.fm-window[data-window=minimized] .fm-window-title:after,.fm-window-title-plain:after{display:none}
/* A title that opens the window menu looks pressable (GP-90). */
.fm-window-title[role=button]:not(.fm-window-title-plain){cursor:pointer}.fm-window-title[role=button]:not(.fm-window-title-plain):is(:hover,[aria-expanded=true]):after{opacity:1}.fm-window-title[role=button]:not(.fm-window-title-plain):active{opacity:.7}
.fm-window-controls{display:flex;flex:0 0 auto;gap:2px;margin-left:auto}.fm-window-controls button{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;background:none;border:0;border-radius:6px;color:inherit;cursor:pointer;font-size:12px}
.fm-window-controls button:hover{background:#66708520}.fm-window-controls button[data-window-action=close]:hover{background:#d92d20;color:#fff}
/* One look for every minimized bar (GP-153): its icon and name, then restore and close. Windows whose own header rules
   would win (window-shell.js, the project bar in project-windows.js) read these variables rather than sizes of their own. */
.fm-window[data-window=minimized]{--fm-min-font-size:13px;--fm-min-font-weight:400;--fm-min-color:#344054;--fm-min-icon-size:14px;--fm-min-gap:7px;--fm-min-button-width:26px;border:1px solid #d0d5dd;border-radius:7px;box-shadow:0 14px 42px #10182826}.fm-window[data-window=minimized] .fm-window-header{height:30px;min-height:30px;padding:0 2px 0 8px;border-bottom:0}.fm-window[data-window=minimized] .fm-window-controls button{height:28px!important;min-height:28px!important;width:var(--fm-min-button-width)!important;color:var(--fm-min-color)}.fm-window[data-window=minimized] .fm-window-controls button:not([data-window-action=minimize]):not([data-window-action=close]):not([data-minimized-visible]){display:none!important}
.fm-window[data-window=minimized] .fm-window-title{cursor:pointer}.fm-window[data-window=minimized] .fm-window-minimized-identity{display:flex;align-items:center;gap:var(--fm-min-gap);min-width:0;font-size:var(--fm-min-font-size);font-weight:var(--fm-min-font-weight);color:var(--fm-min-color);line-height:normal}.fm-window[data-window=minimized] .fm-window-minimized-identity>i{display:grid;place-items:center;flex:none;width:18px;height:18px;padding:0;border-radius:0;background:none;color:var(--primary,#d93025);font-size:var(--fm-min-icon-size)}
/* A minimized bar's tooltip: the name, then what else identifies it (a project's address) under a divider. */
.fm-tooltip .fm-window-tip-detail{margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.16);font-weight:500;color:rgba(255,255,255,.86)}.fm-window[data-window=minimized] .fm-window-minimized-identity strong{font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-window[data-window-mobile=true]{border:0!important;border-radius:0!important;transition:none!important}
.fm-window[data-window-mobile=true] .fm-window-resize{display:none!important}
.fm-window-controls[data-window-mobile=true]{align-items:center;padding:8px;gap:0!important;height:60px!important}
.fm-window-controls[data-window-mobile=true] button[data-window-action=close]{width:44px!important;height:44px!important;min-height:44px!important;margin:0;border:1px solid #e4e7ec!important;border-radius:14px!important;background:#fff;font-size:18px}
.fm-window-header[data-window-mobile=true]{min-height:60px;padding:0 0 0 16px}
.fm-window-content{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.fm-window[data-window=minimized] .fm-window-content,.fm-window[data-window=minimized] [data-window-secondary]{display:none!important}
.fm-window-resize{display:none;position:absolute;z-index:10;touch-action:none}.fm-window[data-window=floating] .fm-window-resize{display:block}
.fm-window-resize[data-resize=n]{top:0;left:16px;right:16px;height:6px;cursor:ns-resize}.fm-window-resize[data-resize=s]{bottom:0;left:16px;right:16px;height:6px;cursor:ns-resize}
.fm-window-resize[data-resize=w]{left:0;top:16px;bottom:16px;width:6px;cursor:ew-resize}.fm-window-resize[data-resize=e]{right:0;top:16px;bottom:16px;width:6px;cursor:ew-resize}
.fm-window-resize[data-resize=nw]{top:0;left:0;cursor:nwse-resize}.fm-window-resize[data-resize=ne]{top:0;right:0;cursor:nesw-resize}.fm-window-resize[data-resize=sw]{bottom:0;left:0;cursor:nesw-resize}.fm-window-resize[data-resize=se]{bottom:0;right:0;cursor:nwse-resize}
.fm-window-resize[data-resize=nw],.fm-window-resize[data-resize=ne],.fm-window-resize[data-resize=sw],.fm-window-resize[data-resize=se]{width:14px;height:14px}
.fm-window[data-window=docked] .fm-window-resize[data-resize=w]{display:block;top:0;bottom:0}
.fm-window[data-window=docked] .fm-window-resize[data-resize=w]::before{content:'';position:absolute;top:0;bottom:0;left:0;width:1px;background:#d0d5dd;pointer-events:none;transition:left .16s ease,width .16s ease,background-color .16s ease}
.fm-window[data-window=docked] .fm-window-resize[data-resize=w]:hover::before,.fm-window[data-window=docked] .fm-window-resize[data-resize=w]:focus-visible::before,.fm-window[data-window=docked] .fm-window-resize[data-resize=w].is-resizing::before{left:-3px;width:4px;background:#667085}
@media (prefers-reduced-motion:reduce){.fm-window[data-window=docked] .fm-window-resize[data-resize=w]::before{transition:none}}
.fm-window-resize:focus-visible{background:#66708555;outline:2px solid #175cd3;outline-offset:-2px}
.fm-window-menu{position:fixed;z-index:2147483647;background:#fff;color:#101828;border:1px solid #d0d5dd;border-radius:10px;box-shadow:0 12px 36px #10182830;padding:6px;width:230px;font:13px Arial,sans-serif}
.fm-window-dock-options{display:flex;gap:4px;align-items:center}.fm-window-dock-options button{display:grid!important;place-items:center;width:34px!important;height:32px;padding:5px!important}.fm-window-dock-options svg{width:22px;height:18px}.fm-window-dock-options hr{align-self:stretch;border:0!important;border-left:1px solid #e4e7ec!important;margin:3px 2px!important}.fm-window-menu button{display:block;width:100%;padding:9px 10px;text-align:left;border:0;border-radius:6px;background:none;color:inherit;cursor:pointer}.fm-window-menu button:hover,.fm-window-menu button:focus{background:#f2f4f7}
/* An agent at work in a minimized window (GP-382): the assistant's typing dots beside the name, and once a reply came
   while it was minimized, the same bubble with one dot until it is restored. Only a minimized bar shows it. */
.fm-window-activity{display:none}.fm-window[data-window=minimized] .fm-window-activity{display:inline-flex;align-items:center;justify-content:center;gap:2px;flex:none;height:14px;min-width:22px;padding:0 5px;border-radius:7px;background:#eaecf0;vertical-align:middle}
.fm-window-activity>span{width:4px;height:4px;border-radius:50%;background:#667085;animation:fm-window-activity-dot 1.1s ease-in-out infinite}.fm-window-activity>span:nth-child(2){animation-delay:.15s}.fm-window-activity>span:nth-child(3){animation-delay:.3s}
.fm-window[data-window=minimized] .fm-window-activity[data-activity=new]{background:var(--primary,#d93025)}.fm-window-activity[data-activity=new]>span{width:5px;height:5px;background:#fff;animation:none}
@keyframes fm-window-activity-dot{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-2px);opacity:1}}
@media(prefers-reduced-motion:reduce){.fm-window-activity>span{animation:none;opacity:.8}}
.fm-window[data-theme=dark]{background:#111827;color:#fff;border-color:#344054}.fm-window[data-theme=dark] .fm-window-header{border-color:#344054}
`;
    document.head.append(style);
  }
  // Whether a window covers the page it was opened over (GP-255): one showing over all of it (modal, fullscreen, or
  // filling its host). Docked, floating and minimized windows leave the page in view. The page's own tab tours wait
  // while one does; `fm:windows:covering` { covering } says when that changes.
  const coveringModes = ['full', 'modal', 'fullscreen'];
  let lastCovering = false;
  function covering(){ return [...windows].some(win => win.visible && coveringModes.includes(win.mode) && win.element.isConnected); }
  function announceCovering(){
    const now = covering();
    if (now === lastCovering) return;
    lastCovering = now;
    try { root.dispatchEvent(new CustomEvent('fm:windows:covering', {detail:{covering:now}})); } catch (_) {}
  }
  function closeMenu(){ menu?.remove(); menu = null; menuTitle?.removeAttribute('aria-expanded'); menuTitle = null; }
  const dismissMenuOnPointer = event => { if (menu && !menu.contains(event.target)) closeMenu(); };
  document.addEventListener('pointerdown', dismissMenuOnPointer);
  // Dismiss placement menus before a containing modal's document Escape handler.
  const dismissMenuOnKey = event => { if (event.key === 'Escape' && menu) { closeMenu(); event.preventDefault(); event.stopPropagation(); } };
  window.addEventListener('keydown', dismissMenuOnKey, true);
  function registerHost(host){
    if (hosts.has(host)) return;
    const previousPosition = host.style.position;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const observer = new ResizeObserver(() => layout(host)); observer.observe(host);
    hosts.set(host, {observer, previousPosition, targets:new Map()});
  }
  function releaseHost(host){
    if ([...windows].some(win => win.host === host)) return;
    const record = hosts.get(host); if (!record) return;
    record.observer.disconnect(); host.style.position = record.previousPosition;
    for (const [target, saved] of record.targets) { target.style.width = saved.width; target.style.marginRight = saved.marginRight; target.style.marginLeft=saved.marginLeft; target.style.height=saved.height; target.style.marginTop=saved.marginTop; target.style.transition=saved.transition; }
    hosts.delete(host);
  }
  // A phone sheet leaves the top of the page in view above it; its minimized bar clears the home indicator.
  function sheetHeight(){ return Math.max(0, innerHeight - Math.max(56, Math.round(innerHeight * .12))); }
  let safeProbe=null;
  function sheetSafeBottom(){
    if(!safeProbe){safeProbe=document.createElement('div');safeProbe.setAttribute('aria-hidden','true');safeProbe.style.cssText='position:fixed;left:0;bottom:0;width:0;visibility:hidden;pointer-events:none;padding-bottom:var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px))';document.documentElement.append(safeProbe);}
    return parseFloat(getComputedStyle(safeProbe).paddingBottom) || 0;
  }
  function box(win, left, top, width, height){
    if (win.viewportCoordinates && !['modal','fullscreen'].includes(win.mode)) { const bounds=win.host.getBoundingClientRect(); left+=bounds.left; top+=bounds.top; }
    for (const [key, value] of Object.entries({left:`${left}px`,top:`${top}px`,right:'auto',bottom:'auto',width:`${width}px`,height:`${height}px`})) win.element.style.setProperty(key,value,'important');
  }
  function layout(host,previewOnly=null){
    const geometry=new Map();
    const place=(win,left,top,width,height)=>{geometry.set(win,{left,top,width,height});if(!previewOnly)box(win,left,top,width,height);};
    const active = [...windows].filter(win => win.host === host && win.visible);
    const width = host.clientWidth, height = host.clientHeight;
    const docks = active.filter(win => win.mode === 'docked');
    const mobileOverlayDock = width <= 640 && docks.some(win => win.mobileFullDock);
    const leftDocks=docks.filter(w=>w.dockSide.endsWith('left'));
    const rightDocks=docks.filter(w=>w.dockSide.endsWith('right'));
    const dockWidth=win=>mobileOverlayDock && win.mobileFullDock ? width : win.dockWidth;
    function laneSize(list){return list.reduce((sum,w)=>sum+(w.dockSide.includes('-') ? 0 : dockWidth(w)),0)+Math.max(0,...list.filter(w=>w.dockSide.includes('-')).map(w=>dockWidth(w)));}
    const desired=laneSize(leftDocks)+laneSize(rightDocks);
    const budget=mobileOverlayDock ? width : Math.max(0,width-Math.min(320,width*.35));
    const scale=desired>budget ? budget/desired : 1;
    let leftReserved=laneSize(leftDocks)*scale,rightReserved=laneSize(rightDocks)*scale;
    let reserved=leftReserved+rightReserved,minimized=0;
    function placeLane(list,right){
      let offset=0;
      const cornerWidth=Math.max(0,...list.filter(w=>w.dockSide.includes('-')).map(w=>dockWidth(w)))*scale;
      const corners=list.filter(w=>w.dockSide.includes('-'));
      for(const win of [...list.filter(w=>!w.dockSide.includes('-')),...corners]){
        const corner=win.dockSide.includes('-'),size=corner ? cornerWidth : dockWidth(win)*scale,inset=win.topInset();
        const group=corner ? corners.filter(w=>w.dockSide===win.dockSide) : [win];
        const half=(height-inset)/2,h=corner ? half/group.length : height-inset,x=right ? width-offset-size : offset;
        const y=inset+(win.dockSide.startsWith('bottom-') ? half : 0)+(corner ? group.indexOf(win)*h : 0);
        place(win,x,y,size,Math.max(0,h));
        if(!previewOnly)win.dockBox={left:x,top:y,width:size,height:h};
        if(!previewOnly)win.divider=right ? 'w' : 'e';
        if(!corner)offset+=size;
      }
    }
    placeLane(leftDocks,false);placeLane(rightDocks,true);
    const topDocks=docks.filter(w=>w.dockSide==='top'),bottomDocks=docks.filter(w=>w.dockSide==='bottom');
    const inset=Math.max(0,...active.map(w=>w.topInset()));
    const verticalDesired=[...topDocks,...bottomDocks].reduce((sum,w)=>sum+w.dockHeight,0);
    const verticalScale=Math.min(1,Math.max(0,height-inset-200)/Math.max(1,verticalDesired));
    let topReserved=0,bottomReserved=0;
    for(const win of [...topDocks,...bottomDocks]){
      const h=win.dockHeight*verticalScale,top=win.dockSide==='top';
      const y=top ? inset+topReserved : height-bottomReserved-h;
      place(win,leftReserved,y,width-reserved,h);if(!previewOnly)win.dockBox={left:leftReserved,top:y,width:width-reserved,height:h};if(!previewOnly)win.divider=top ? 's' : 'n';
      if(top)topReserved+=h;else bottomReserved+=h;
    }
    // Minimized windows stay between the open side docks (a docked tray's composer stays usable), except over a phone's full-width dock.
    const shelfLeft=mobileOverlayDock ? 0 : leftReserved,shelfRight=mobileOverlayDock ? width : width-rightReserved,shelfWidth=Math.max(0,shelfRight-shelfLeft),shelfBottom=height-(mobileOverlayDock ? 0 : bottomReserved);
    const minimizedWidth = Math.min(224, Math.max(0, shelfWidth - 16));
    const minimizedColumns = Math.max(1, Math.floor((shelfWidth - 8) / (minimizedWidth + 6)));
    if(previewOnly)return geometry.get(previewOnly);
    for(const win of docks)for(const grip of win.element.querySelectorAll('.fm-window-resize'))grip.classList.toggle('is-dock-divider',grip.dataset.resize===win.divider);
    const record = hosts.get(host);
    for (const win of active) {
      if (win.contentTarget && !record.targets.has(win.contentTarget)) record.targets.set(win.contentTarget,{width:win.contentTarget.style.width,marginRight:win.contentTarget.style.marginRight,marginLeft:win.contentTarget.style.marginLeft,height:win.contentTarget.style.height,marginTop:win.contentTarget.style.marginTop,transition:win.contentTarget.style.transition});
    }
    for (const [target, saved] of record.targets) {
      target.style.transition='width .32s cubic-bezier(.22,1,.36,1),height .32s cubic-bezier(.22,1,.36,1),margin .32s cubic-bezier(.22,1,.36,1)';
      if(root.matchMedia('(prefers-reduced-motion: reduce)').matches || active.some(w=>w.element.classList.contains('is-gesturing')))target.style.transition='none';
      target.style.marginLeft=leftReserved ? `${leftReserved}px` : saved.marginLeft;
      target.style.height=topReserved+bottomReserved ? `calc(100% - ${topReserved+bottomReserved}px)` : saved.height;
      target.style.marginTop=topReserved ? `${topReserved}px` : saved.marginTop;
      target.style.width = reserved ? `calc(100% - ${reserved}px)` : saved.width;
      target.style.marginRight = rightReserved ? `${rightReserved}px` : saved.marginRight;
    }
    for (const win of active) {
      const inset = win.topInset();
      if (win.mode === 'fullscreen') { if (win.sheet()) { const h=sheetHeight(); place(win,0,innerHeight-h,innerWidth,h); } else place(win,0,0,innerWidth,innerHeight); }
      // options.modalInset: a modal that fills the screen but for this margin (the assistant's Full Screen view, GP-678).
      if (win.mode === 'modal' && win.modalInset !== null) { const m=win.modalInset; place(win,m,m,Math.max(0,innerWidth-m*2),Math.max(0,innerHeight-m*2)); }
      else if (win.mode === 'modal') { const w=Math.min(1720,innerWidth*.96),h=Math.min(1180,innerHeight*.92); place(win,(innerWidth-w)/2,(innerHeight-h)/2,w,h); }
      if (win.mode === 'full') place(win,leftReserved,inset+topReserved,Math.max(0,width-reserved),Math.max(0,height-inset-topReserved-bottomReserved));
      if (win.mode === 'minimized') {
        if(win.compactCall && win.sheet()){const h=Math.max(52,win.minimizedHeight);place(win,8,Math.max(0,innerHeight-8-h-sheetSafeBottom()),Math.max(0,innerWidth-16),h);continue;}
        if(win.compactCall){const others=active.filter(w=>w!==win&&w.mode==='minimized');const rows=Math.ceil(others.length/minimizedColumns);const w=Math.max(0,Math.min(win.minimizedWidth||360,shelfWidth-16));place(win,Math.max(shelfLeft,shelfRight-8-w),Math.max(inset,shelfBottom-8-win.minimizedHeight-rows*38),w,win.minimizedHeight);continue;}
        const column = minimized % minimizedColumns, row = Math.floor(minimized++ / minimizedColumns);
        place(win,Math.max(shelfLeft,shelfRight-8-minimizedWidth-column*(minimizedWidth+6)),Math.max(inset,shelfBottom-8-32-row*38),minimizedWidth,32);
      }
      if (win.mode === 'floating') {
        const r = win.rect;
        const phoneRows=win.compactCall?Math.ceil(active.filter(w=>w!==win&&w.mode==='minimized').length/minimizedColumns):0;
        const bottom=height-(win.compactCall?8+phoneRows*38:0);
        r.width = Math.min(Math.max(win.minWidth,r.width),width);
        r.height = Math.min(Math.max(win.minHeight,r.height),Math.max(0,bottom-inset));
        r.left = Math.max(0,Math.min(r.left,width-r.width)); r.top = Math.max(inset,Math.min(r.top,bottom-r.height));
        place(win,r.left,r.top,r.width,r.height);
      }
    }
  }
  function restack(){
    [...windows].sort((a,b)=>(a.stackOrder||0)-(b.stackOrder||0)).forEach((win,index)=>{
      const z=(['modal','fullscreen'].includes(win.mode) || (win.mode === 'minimized' && win.sheet()) ? 2147483100 : win.mode === 'docked' ? 80 : win.mode === 'minimized' ? 1200 : 500)+index*2;
      (win.stackElement || win.element).style.zIndex=String(z);
      if(win.ownedBackdrop)win.ownedBackdrop.style.zIndex=String(z-1);
    });
  }
  function attach(options){
    styles();
    const element = options.element;
    let header = options.header, title = options.title;
    if (!element || !header || !options.host) throw new Error('Window requires an element, header and host');
    const host = options.host;
    const mobileFullscreen = () => {
      if (options.mobileFullscreen === false) return false;
      try { return root.top.matchMedia('(max-width: 760px)').matches; } catch { return root.matchMedia('(max-width: 760px)').matches; }
    };
    let headerDocument = header.ownerDocument;
    function outerPoint(event){const frame=headerDocument!==document ? headerDocument.defaultView.frameElement?.getBoundingClientRect() : null;return {x:event.clientX+(frame?.left||0),y:event.clientY+(frame?.top||0)};}
    if (headerDocument !== document) {
      headerDocument.addEventListener('pointerdown', dismissMenuOnPointer);
      headerDocument.defaultView.addEventListener('keydown', dismissMenuOnKey, true);
    }
    registerHost(host);
    const win = {
      element, header, host, stackElement:options.stackElement, contentTarget:options.contentTarget,
      viewportCoordinates:options.viewportCoordinates === true, nativeModalLayout:options.nativeModalLayout === true, minimizedHeight:options.minimizedHeight || 32, compactCall:options.compactCall===true,
      modalInset:Number.isFinite(options.modalInset) ? options.modalInset : null,
      minWidth:options.minWidth || 320, minHeight:options.minHeight || 280,
      mobileFullDock:options.mobileFullDock === true, sheet:() => options.mobileSheet === true && mobileFullscreen(),
      mode:modes.includes(options.mode) ? options.mode : 'floating', previous:'floating',
      pinned:false, visible:!element.hidden, dockWidth:options.dockWidth || 440, dockHeight:options.dockHeight || 360, dockSide:'right',
      topInset:() => Math.max(0,Number(options.topInset?.(win.host) || 0)), restoreKey:() => typeof options.restoreKey === 'function' ? options.restoreKey() : options.restoreKey,
      rect:{left:Math.max(0,host.clientWidth-(options.width || 640)-24),top:72,width:options.width || 640,height:options.height || 520}
    };
    if (!win.stackElement) {
      win.ownedBackdrop=document.createElement('div');win.ownedBackdrop.className='fm-window-backdrop';
      win.ownedBackdrop.setAttribute('aria-hidden','true');host.append(win.ownedBackdrop);
    }
    function syncBackdrop(){
      const modal=win.visible && ['modal','fullscreen'].includes(win.mode);
      const target=win.ownedBackdrop || win.stackElement;
      if(target && target.dataset.fmWindowBackdrop !== (modal?'modal':'off'))target.dataset.fmWindowBackdrop=modal?'modal':'off';
      // A window that fills the screen hides its backdrop: it dims (for the moment it slides in) but is never blurred (GP-438).
      const cover=modal && ((win.mode==='fullscreen' && !win.sheet()) || (win.mode==='modal' && win.modalInset !== null));
      if(target && target.hasAttribute('data-fm-window-cover')!==cover)target.toggleAttribute('data-fm-window-cover',cover);
      if(win.ownedBackdrop)win.ownedBackdrop.hidden=!modal;
      announceCovering();
    }
    function fitFloatingSize(){
      const width=win.host.clientWidth,height=Math.max(0,win.host.clientHeight-win.topInset());
      win.rect.width=Math.min(width,Math.max(Math.min(win.minWidth,width),Math.min(win.rect.width,width*.72)));
      win.rect.height=Math.min(height,Math.max(Math.min(win.minHeight,height),Math.min(win.rect.height,height*.60)));
    }
    if (mobileFullscreen()) win.mode = 'fullscreen';
    fitFloatingSize();
    win.rect.left=Math.max(0,host.clientWidth-win.rect.width-24);
    const initialPlacement = {mode:options.mode || 'floating', rect:{...win.rect}, dockWidth:win.dockWidth, dockHeight:win.dockHeight};
    windows.add(win); element.classList.add('fm-window'); if (!options.customChrome) header.classList.add('fm-window-header'); title?.classList.add('fm-window-title'); if (options.titleMenu === false) title?.classList.add('fm-window-title-plain'); options.body?.classList.add('fm-window-content');
    element.setAttribute('role','region'); element.setAttribute('aria-label',options.label || 'Window');
    const controls = document.createElement('div'); controls.className = 'fm-window-controls'; (options.controlsHost || header).append(controls);
    const buttons = {};
    for (const [action, icon] of [['place','table-columns'],['minimize','minus'],['maximize','expand'],['close','xmark']]) {
      const button = document.createElement('button'); button.type='button'; button.dataset.windowAction=action; button.innerHTML=`<i class="fas fa-${icon}" aria-hidden="true"></i>`; controls.append(button); buttons[action]=button;
    }
    if (options.presentationModes) {
      for (const [action,icon] of [['modal','window-maximize'],['floating','up-down-left-right'],['fullscreen','up-right-and-down-left-from-center']]) {
        if(action==='fullscreen' && options.allowFullscreen===false)continue;
        const button=document.createElement('button');button.type='button';button.dataset.windowAction=action;button.innerHTML=`<i class="fas fa-${icon}" aria-hidden="true"></i>`;controls.append(button);buttons[action]=button;
        button.onclick=()=>action === 'pin' ? setPinned(!win.pinned) : setMode(action);
      }
    }
    const name = options.label || (options.name === 'project' ? (globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project") : options.name) || (globalThis.PlatformLanguage?.text("window-manager","window","window") ?? "window");
    // A window narrower than options.narrowWidth (GP-525) is marked data-window-narrow: a desktop window that lays itself out
    // like the phone (its trays a footer bar, tabs that name themselves) but keeps its window controls and everything else of a
    // desktop. A phone is never narrow, and a minimized window keeps what it was, so its hidden content does not flip twice.
    let narrow = false;
    function syncNarrow(){
      if (!options.narrowWidth) return;
      const width = element.offsetWidth;
      if (mobileFullscreen()) narrow = false;
      else if (win.mode !== 'minimized' && width) narrow = width <= options.narrowWidth;
      const value = String(narrow);
      for (const node of [element, header]) if (node.dataset.windowNarrow !== value) node.dataset.windowNarrow = value;
    }
    const narrowObserver = root.ResizeObserver ? new root.ResizeObserver(() => syncNarrow()) : null;
    narrowObserver?.observe(element);
    function chrome(){
      syncBackdrop();
      element.style.position = win.viewportCoordinates || ['modal','fullscreen'].includes(win.mode) || (win.mode === 'minimized' && win.sheet()) ? 'fixed' : 'absolute';
      element.dataset.window = win.mode; element.dataset.pinned=String(win.pinned);
      if (win.mode !== 'docked') element.querySelectorAll('.is-dock-divider').forEach(grip=>grip.classList.remove('is-dock-divider'));
      const mobile = mobileFullscreen();
      element.dataset.windowMobile = header.dataset.windowMobile = controls.dataset.windowMobile = String(mobile);
      syncNarrow();
      element.dataset.windowSheet = String(win.sheet()); win.ownedBackdrop?.classList.toggle('is-sheet', win.sheet());
      const dock = true;
      title?.classList.toggle('fm-window-title-plain', mobile || options.titleMenu === false);
      controls.style.setProperty('display', mobile ? 'flex' : '', mobile ? 'important' : '');
      for (const [action, button] of Object.entries(buttons)) {
        button.style.setProperty('display', mobile && action !== 'close' ? 'none' : '', mobile ? 'important' : '');
      }
      const labels = {
        place: (globalThis.PlatformLanguage?.text("window-manager","dock_window","Dock {window}",{window:name}) ?? `Dock ${name}`),
        minimize: win.mode === 'minimized' ? (globalThis.PlatformLanguage?.text("window-manager","restore_window","Restore {window}",{window:name}) ?? `Restore ${name}`) : (globalThis.PlatformLanguage?.text("window-manager","minimize_window","Minimize {window}",{window:name}) ?? `Minimize ${name}`),
        maximize: win.mode === 'full' ? (globalThis.PlatformLanguage?.text("window-manager","float_window","Float {window}",{window:name}) ?? `Float ${name}`) : (globalThis.PlatformLanguage?.text("window-manager","maximize_window","Maximize {window}",{window:name}) ?? `Maximize ${name}`),
        close: (globalThis.PlatformLanguage?.text("window-manager","close_window","Close {window}",{window:name}) ?? `Close ${name}`),
        modal: (globalThis.PlatformLanguage?.text("window-manager","modal_window","Show {window} as a modal",{window:name}) ?? `Show ${name} as a modal`),
        floating: (globalThis.PlatformLanguage?.text("window-manager","float_window","Float {window}",{window:name}) ?? `Float ${name}`),
        fullscreen: (globalThis.PlatformLanguage?.text("window-manager","fullscreen_window","Fill entire screen with {window}",{window:name}) ?? `Fill entire screen with ${name}`),
        pin: win.pinned ? (globalThis.PlatformLanguage?.text("window-manager","unpin_window","Unpin {window}",{window:name}) ?? `Unpin ${name}`) : (globalThis.PlatformLanguage?.text("window-manager","pin_window","Pin {window}",{window:name}) ?? `Pin ${name}`)
      };
      labels.place = win.mode === 'docked' && win.dockSide === 'right'
        ? (globalThis.PlatformLanguage?.text("window-manager","dock_window_left","Dock {window} to the left (right-click for placement)",{window:name}) ?? `Dock ${name} to the left (right-click for placement)`)
        : (globalThis.PlatformLanguage?.text("window-manager","dock_window_right","Dock {window} to the right (right-click for placement)",{window:name}) ?? `Dock ${name} to the right (right-click for placement)`);
      if(options.onDock) labels.place = (globalThis.PlatformLanguage?.text("window-manager","dock_window","Dock {window}",{window:name}) ?? `Dock ${name}`);
      if(options.presentationModes) labels.maximize = (globalThis.PlatformLanguage?.text("window-manager","fill_workspace_window","Fill workspace with {window}",{window:name}) ?? `Fill workspace with ${name}`);
      if(mobile) labels.maximize = (globalThis.PlatformLanguage?.text("window-manager","fullscreen_window","Fill entire screen with {window}",{window:name}) ?? `Fill entire screen with ${name}`);
      if (title && options.titleMenu !== false) {
        title.setAttribute('aria-label',win.mode === 'minimized' ? labels.minimize : ((v0) => globalThis.PlatformLanguage?.text("window-manager","m_d2465937dae930",`${v0} window menu`,{v0}) ?? `${v0} window menu`)(name));
        title.title=win.mode === 'minimized' ? labels.minimize : (globalThis.PlatformLanguage?.text("window-manager","m_e271e8dbdf1d3d","Window menu (right-click or Alt+Space)") ?? "Window menu (right-click or Alt+Space)");
      }
      if (title && mobile && options.titleMenu !== false) {
        const minimized = win.mode === 'minimized';
        title.tabIndex = minimized ? 0 : -1;
        if (minimized) title.setAttribute('role','button'); else title.removeAttribute('role');
        title.setAttribute('aria-label', minimized ? labels.minimize : name);
        title.title = minimized ? labels.minimize : '';
      } else if (title && options.titleMenu !== false) { title.tabIndex=0; title.setAttribute('role','button'); }
      // A title that opens the window menu says Restore when minimized; a plain one names the window (GP-153).
      if (title && options.titleMenu === false) minimizedTooltip(title, win.mode === 'minimized' && !mobile ? (options.minimizedTooltip?.() || {name:title.textContent}) : null);
      for (const [key,button] of Object.entries(buttons)) { button.title=labels[key]; button.setAttribute('aria-label',labels[key]); }
      buttons.place.innerHTML=`<i class="fas fa-${dock ? 'table-columns' : 'window-restore'}" aria-hidden="true"></i>`;
      buttons.maximize.hidden=options.compactCall===true;
      buttons.maximize.innerHTML=`<i class="fas fa-${!options.presentationModes && win.mode === 'full' ? 'window-restore' : 'expand'}" aria-hidden="true"></i>`;
      buttons.maximize.style.order=win.mode === 'full' ? '1' : '2'; buttons.minimize.style.order=win.mode === 'full' ? '2' : '1'; buttons.close.style.order='7';
      if(options.presentationModes) { for(const [action,mode] of Object.entries({modal:'modal',floating:'floating',place:'docked',maximize:'full',fullscreen:'fullscreen'})) buttons[action]?.setAttribute('aria-pressed',String(win.mode===mode)); buttons.modal.style.order='0';buttons.floating.style.order='1';buttons.place.style.order='2';buttons.maximize.style.order='3';if(buttons.fullscreen)buttons.fullscreen.style.order='4';buttons.minimize.style.order='5'; }
      if (mobile) buttons.maximize.setAttribute('aria-pressed', String(win.mode === 'fullscreen'));
      buttons.minimize.innerHTML=`<i class="fas fa-${win.mode === 'minimized' ? 'window-restore' : 'minus'}" aria-hidden="true"></i>`;
      paintActivity();
    }
    // An agent working in the window (GP-382): typing dots beside the minimized name; a reply that came while it was
    // minimized leaves a new-message dot until the window is restored. `key` is the agent (its element), one entry each.
    win.activity=new Map();win.unread=false;
    function paintActivity(){
      const value=win.activity.size ? 'working' : win.unread ? 'new' : '';
      const anchor=options.activityAnchor?.() || title;
      let marker=win.activityMarker;
      if(!value || !anchor){marker?.remove();return;}
      if(!marker || marker.ownerDocument!==anchor.ownerDocument){marker?.remove();marker=win.activityMarker=anchor.ownerDocument.createElement('span');marker.className='fm-window-activity';marker.setAttribute('role','img');}
      if(marker.parentNode!==anchor)anchor.append(marker);
      if(marker.dataset.activity===value)return;
      marker.dataset.activity=value;marker.innerHTML=value==='working' ? '<span></span><span></span><span></span>' : '<span></span>';
      marker.setAttribute('aria-label',value==='working' ? (globalThis.PlatformLanguage?.text("window-manager","agent_working","Agent working") ?? "Agent working") : (globalThis.PlatformLanguage?.text("window-manager","agent_new_message","New message") ?? "New message"));
    }
    win.setActivity=(key,value)=>{
      const was=win.activity.delete(key);
      if(value==='working')win.activity.set(key,true);
      else if(value==='done' && was && win.mode==='minimized')win.unread=true;
      paintActivity();
    };
    function notify(reason){ options.onChange?.({mode:win.mode,dockSide:win.dockSide,pinned:win.pinned,reason}); }
    // allowFullscreen lets the app fill the screen with a window that offers no Fullscreen control (a phone held sideways, FM-621).
    function setMode(mode,{silent=false,allowFullscreen=false,animate=true}={}){
      if (mobileFullscreen() && modes.includes(mode) && !(mode === 'minimized' && win.sheet())) mode = 'fullscreen';
      if (!modes.includes(mode) || (options.compactCall && !mobileFullscreen() && !['floating','docked','minimized'].includes(mode)) || (mode==='fullscreen' && options.allowFullscreen===false && !allowFullscreen && !mobileFullscreen())) return;
      if (mode !== win.mode) {
        options.onBeforeModeChange?.({mode,previous:win.mode});
        if (mode === 'minimized') win.previous = win.mode;
        if (win.mode === 'minimized') win.unread = false;
        if(mode==='floating' && (win.rect.width>=win.host.clientWidth*.9 || win.rect.height>=Math.max(0,win.host.clientHeight-win.topInset())*.9))fitFloatingSize();
        if(mode==='floating' && options.compactCall && !win.floated){win.floated=true;const bars=[...windows].filter(w=>w!==win&&w.visible&&w.mode==='minimized'&&w.host===win.host);win.rect.top=Math.max(win.topInset(),win.host.clientHeight-win.rect.height-8-(bars.length?44:0));win.rect.left=Math.max(0,win.host.clientWidth-win.rect.width-8);}
        win.mode=mode;
      }
      const motion = animate && options.animateGeometry && !root.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const before = motion ? element.getBoundingClientRect() : null;
      if (motion) { win.animation?.cancel(); element.style.transition='none'; }
      chrome(); layout(win.host); restack(); if (!silent) notify('mode');
      if (motion) {
        const after=element.getBoundingClientRect();
        if(before.width && before.height && after.width && after.height){
          win.animation=element.animate([
            {transformOrigin:'top left',transform:`translate(${before.left-after.left}px,${before.top-after.top}px) scale(${before.width/after.width},${before.height/after.height})`},
            {transformOrigin:'top left',transform:'none'}
          ],{duration:320,easing:'cubic-bezier(.22,1,.36,1)'});
          const animation=win.animation;
          animation.finished.catch(()=>{}).finally(()=>{if(win.animation===animation){element.style.removeProperty('transition');win.animation=null;}});
        } else element.style.removeProperty('transition');
      }
    }
    function setPinned(value,{silent=false}={}){ win.pinned=!!value; chrome(); if (!silent) notify('pin'); }
    function focus(){ win.stackOrder=++order; restack(); }
    function setVisible(value){
      const wasVisible=win.visible;
      win.visible=!!value;element.hidden=!win.visible;
      if(options.resetOnHide && wasVisible && !win.visible){
        endGesture?.();closeMenu();
        win.rect={...initialPlacement.rect};win.dockWidth=initialPlacement.dockWidth;win.dockHeight=initialPlacement.dockHeight;
        win.dockSide='right';win.previous=initialPlacement.mode;win.floated=false;win.pinned=false;
        setMode(initialPlacement.mode);
      } else if(options.resetOnHide && !wasVisible && win.visible){
        // Re-evaluate the viewport when a closed mobile tray reopens on desktop.
        setMode(initialPlacement.mode);
      }
      syncBackdrop();layout(win.host);if(value)focus();
      if(value && !wasVisible)slideIn();
    }
    async function requestClose(){ if (buttons.close.disabled) return; buttons.close.disabled=true; try { if (options.onClose) await options.onClose(); else setVisible(false); } finally { buttons.close.disabled=false; } }
    // options.onDock: the window's dock is a place of its own (the assistant's column in the app, GP-678), never an edge.
    function dock(side='right'){if(options.onDock){options.onDock();return;}if(!placements.includes(side))return;win.dockSide=side;element.dataset.dock=side;setMode('docked');}
    win.dock=dock;
    buttons.place.onclick=()=>dock(win.mode==='docked' && win.dockSide==='right' ? 'left' : 'right');
    buttons.place.oncontextmenu=event=>{event.stopPropagation();if(options.onDock)event.preventDefault();else showMenu(event,true);};
    function restore(){if(win.mode === 'minimized'){closeMenu();setMode(win.previous);focus();slideIn();}}
    // Everything a reload needs to put the window back where it was (GP-148).
    win.placement=()=>({mode:win.mode,previous:win.previous,dockSide:win.dockSide,pinned:win.pinned,rect:{...win.rect},dockWidth:win.dockWidth,dockHeight:win.dockHeight});
    function applyPlacement(saved,{silent=false}={}){
      if(!saved || typeof saved!=='object')return false;
      const rect=saved.rect,finite=value=>Number.isFinite(value) && value>=0;
      if(rect && ['left','top','width','height'].every(key=>finite(rect[key])))win.rect={left:rect.left,top:rect.top,width:rect.width,height:rect.height};
      if(finite(saved.dockWidth))win.dockWidth=saved.dockWidth;
      if(finite(saved.dockHeight))win.dockHeight=saved.dockHeight;
      if(placements.includes(saved.dockSide)){win.dockSide=saved.dockSide;element.dataset.dock=saved.dockSide;}
      win.pinned=saved.pinned===true;
      setMode(modes.includes(saved.mode) ? saved.mode : win.mode,{silent,animate:false});
      if(win.mode==='minimized' && modes.includes(saved.previous) && saved.previous!=='minimized')win.previous=saved.previous;
      chrome();layout(win.host);
      return true;
    }
    buttons.minimize.onclick=() => win.mode === 'minimized' ? restore() : setMode('minimized');
    buttons.maximize.onclick=() => setMode(options.presentationModes ? 'full' : win.mode === 'full' ? 'floating' : 'full');
    buttons.close.onclick=requestClose;
    function showMenu(event,dockOnly=false){
      if(options.titleMenu===false && !dockOnly)return;
      event.preventDefault(); closeMenu(); if (mobileFullscreen()) return; menu=document.createElement('div'); menu.className='fm-window-menu'; menu.setAttribute('role','menu');
      const dockOptions=document.createElement('div');dockOptions.className='fm-window-dock-options';dockOptions.setAttribute('role','group');dockOptions.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","dock_placement","Dock placement") ?? "Dock placement"));
      for(const [index,side] of placements.slice(0,6).entries()) {
        if(index===2)dockOptions.append(document.createElement('hr'));
        const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.setAttribute('aria-label',({"left":(globalThis.PlatformLanguage?.text("window-manager","dock_left","Dock left") ?? "Dock left"),"right":(globalThis.PlatformLanguage?.text("window-manager","dock_right","Dock right") ?? "Dock right"),"top-left":(globalThis.PlatformLanguage?.text("window-manager","dock_top_left","Dock top left") ?? "Dock top left"),"top-right":(globalThis.PlatformLanguage?.text("window-manager","dock_top_right","Dock top right") ?? "Dock top right"),"bottom-left":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom_left","Dock bottom left") ?? "Dock bottom left"),"bottom-right":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom_right","Dock bottom right") ?? "Dock bottom right"),"top":(globalThis.PlatformLanguage?.text("window-manager","dock_top","Dock top") ?? "Dock top"),"bottom":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom","Dock bottom") ?? "Dock bottom")})[side]);button.title=({"left":(globalThis.PlatformLanguage?.text("window-manager","dock_left","Dock left") ?? "Dock left"),"right":(globalThis.PlatformLanguage?.text("window-manager","dock_right","Dock right") ?? "Dock right"),"top-left":(globalThis.PlatformLanguage?.text("window-manager","dock_top_left","Dock top left") ?? "Dock top left"),"top-right":(globalThis.PlatformLanguage?.text("window-manager","dock_top_right","Dock top right") ?? "Dock top right"),"bottom-left":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom_left","Dock bottom left") ?? "Dock bottom left"),"bottom-right":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom_right","Dock bottom right") ?? "Dock bottom right"),"top":(globalThis.PlatformLanguage?.text("window-manager","dock_top","Dock top") ?? "Dock top"),"bottom":(globalThis.PlatformLanguage?.text("window-manager","dock_bottom","Dock bottom") ?? "Dock bottom")})[side];button.dataset.dockPlacement=side;
        const corner=side.includes('-'),left=side.includes('left'),top=side.startsWith('top');
        button.innerHTML=`<svg viewBox="0 0 24 20" aria-hidden="true"><rect x="2" y="2" width="20" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M12 2v16${corner?'M2 10h20':''}" fill="none" stroke="currentColor" stroke-width="1"/><rect x="${left?4:14}" y="${corner&&!top?12:4}" width="6" height="${corner?4:12}" rx="1" fill="currentColor"/></svg>`;
        button.onclick=()=>{closeMenu();dock(side);};dockOptions.append(button);
      }
      const items=dockOnly ? [] : [[(globalThis.PlatformLanguage?.text("window-manager","float","Float") ?? "Float"),()=>setMode('floating')],[(globalThis.PlatformLanguage?.text("window-manager","close","Close") ?? "Close"),requestClose]];
      if(options.presentationModes && !options.compactCall && !dockOnly){items.unshift([(globalThis.PlatformLanguage?.text("window-manager","modal","Modal") ?? "Modal"),()=>setMode('modal')],[(globalThis.PlatformLanguage?.text("window-manager","fill_workspace","Fill workspace") ?? "Fill workspace"),()=>setMode('full')]);if(options.allowFullscreen!==false)items.unshift([(globalThis.PlatformLanguage?.text("window-manager","fill_entire_screen","Fill entire screen") ?? "Fill entire screen"),()=>setMode('fullscreen')]);}
      for(const [label,action] of items) {const button=document.createElement('button');button.type='button';button.textContent=label;button.setAttribute('role','menuitem');button.onclick=()=>{closeMenu();action();};if(action===requestClose)menu.append(dockOptions);menu.append(button);}
      if(dockOnly)menu.append(dockOptions);
      menu.style.width='max-content';menu.style.pointerEvents='auto';(options.menuHost || document.body).append(menu);
      if(!dockOnly && title){menuTitle=title;title.setAttribute('aria-expanded','true');}
      const anchor=dockOnly?buttons.place:header,r=anchor.getBoundingClientRect(),view=menu.ownerDocument.defaultView;
      const frameOffset=menu.ownerDocument!==headerDocument?headerDocument.defaultView.frameElement?.getBoundingClientRect():null;
      const pointer=event.type==='contextmenu'&&!dockOnly&&Number.isFinite(event.clientX);
      const point=menu.ownerDocument===headerDocument?{x:event.clientX,y:event.clientY}:outerPoint(event);
      const x=pointer?point.x:r.left+(frameOffset?.left||0),y=pointer?point.y+6:r.bottom+(frameOffset?.top||0)+4;
      menu.style.left=`${Math.max(8,Math.min(x,view.innerWidth-menu.offsetWidth-8))}px`;menu.style.top=`${Math.max(8,Math.min(y,view.innerHeight-menu.offsetHeight-8))}px`;menu.querySelector('button')?.focus();
    }
    header.addEventListener('contextmenu',showMenu);
    if (title && options.titleMenu !== false) { title.tabIndex=0; title.setAttribute('role','button'); title.setAttribute('aria-label',((v0) => globalThis.PlatformLanguage?.text("window-manager","m_d2465937dae930",`${v0} window menu`,{v0}) ?? `${v0} window menu`)(name)); title.title=(globalThis.PlatformLanguage?.text("window-manager","m_e271e8dbdf1d3d","Window menu (right-click or Alt+Space)") ?? "Window menu (right-click or Alt+Space)"); }
    let dragged=false,titlePress=false,titleMenuWasOpen=false;
    // The header's drag gesture captures the pointer, so the click lands on the header, not the title (GP-90):
    // whether the title was pressed is read at pointerdown. A second press on the title closes its open menu.
    const titleClick=event=>{
      if(dragged || event.composedPath().includes(controls) || event.target.closest('button,input,a,select'))return;
      const onTitle=!!title?.contains(event.target) || (event.target===header && titlePress);
      if(win.mode === 'minimized')restore();
      else if(options.titleMenu !== false && onTitle && !titleMenuWasOpen)showMenu(event);
    }; header.addEventListener('click',titleClick);
    function keydown(event){ if (event.altKey && event.code === 'Space') showMenu(event); else if (event.target === title && ['Enter',' '].includes(event.key)) { if(win.mode === 'minimized'){event.preventDefault();restore();}else showMenu(event); } }
    if(headerDocument!==document)headerDocument.addEventListener('keydown',keydown);
    element.addEventListener('keydown',keydown);element.addEventListener('pointerdown',focus);
    let endGesture=null;
    function gesture(event,edge){
      dragged=false;
      if(mobileFullscreen() || event.button!==0 || (!edge && (!['floating','docked'].includes(win.mode) || event.target.closest('button,input,a,select'))))return;
      endGesture?.();event.preventDefault(); dragged=false; focus();element.classList.add('is-gesturing');
      let candidate=null,preview=null;
      function clearPreview(){preview?.remove();preview=null;candidate=null;}
      function updatePreview(next){
        if(options.onDock)return;
        const p=outerPoint(next),b=win.host.getBoundingClientRect(),x=p.x-b.left,y=p.y-b.top,top=win.topInset(),threshold=28,corner=85;
        let side=null;
        if(x<=threshold || x>=b.width-threshold){const horizontal=x<b.width/2 ? 'left':'right';side=y<=top+corner ? 'top-'+horizontal : y>=b.height-corner ? 'bottom-'+horizontal : horizontal;}
        else if(y<=top+threshold || y>=b.height-threshold){const vertical=y<b.height/2 ? 'top':'bottom';side=x<=corner ? vertical+'-left' : x>=b.width-corner ? vertical+'-right' : vertical;}
        if(!side){clearPreview();return;}candidate=side;
        if(!preview){preview=document.createElement('div');preview.className='fm-window-preview';document.body.append(preview);}
        const oldMode=win.mode,oldSide=win.dockSide;
        let geometry;
        try{win.mode='docked';win.dockSide=side;geometry=layout(win.host,win);}finally{win.mode=oldMode;win.dockSide=oldSide;}
        Object.assign(preview.style,{left:(b.left+geometry.left)+'px',top:(b.top+geometry.top)+'px',width:geometry.width+'px',height:geometry.height+'px'});
      }
      const handle=event.currentTarget; handle.setPointerCapture(event.pointerId);
      if(edge) handle.classList.add('is-resizing');
      let start={...win.rect};const bounds=element.getBoundingClientRect(),grab=outerPoint(event),grabRatio=Math.max(0,Math.min(1,(grab.x-bounds.left)/Math.max(1,bounds.width))),grabY=Math.max(0,Math.min(header.getBoundingClientRect().height,grab.y-bounds.top));const x=event.screenX,y=event.screenY;
      const move=next=>{
        const dx=next.screenX-x,dy=next.screenY-y;if(Math.abs(dx)+Math.abs(dy)>3)dragged=true;
        if(!edge && win.mode==='docked'){
          if(!dragged)return;
          const point=outerPoint(next),hostBounds=win.host.getBoundingClientRect();
          setMode('floating');
          start={...win.rect,left:point.x-hostBounds.left-grabRatio*win.rect.width-dx,top:point.y-hostBounds.top-grabY-dy};
        }
        if(win.mode==='docked'){if(['top','bottom'].includes(win.dockSide))win.dockHeight=Math.max(120,bounds.height+(win.dockSide==='top' ? dy : -dy));else win.dockWidth=Math.max(win.minWidth,Math.min(win.host.clientWidth,bounds.width+(win.dockSide.endsWith('left') ? dx : -dx)));layout(win.host);return;}
        if(!edge){win.rect={...start,left:start.left+dx,top:start.top+dy};layout(win.host);if(dragged)updatePreview(next);return;}
        let l=start.left,t=start.top,r=l+start.width,b=t+start.height;
        if(edge.includes('w'))l=Math.max(0,Math.min(r-Math.min(win.minWidth,win.host.clientWidth),l+dx));
        if(edge.includes('e'))r=Math.min(win.host.clientWidth,Math.max(l+win.minWidth,r+dx));
        if(edge.includes('n'))t=Math.max(win.topInset(),Math.min(b-win.minHeight,t+dy));
        if(edge.includes('s'))b=Math.min(win.host.clientHeight,Math.max(t+win.minHeight,b+dy));
        win.rect={left:l,top:t,width:r-l,height:b-t};layout(win.host);
      };
      const end=next=>{const side=candidate;clearPreview();element.classList.remove('is-gesturing');handle.classList.remove('is-resizing');handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',end);handle.removeEventListener('pointercancel',end);endGesture=null;if(next?.type==='pointerup' && side)dock(side);else layout(win.host);};
      endGesture=end;handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
    }
    const drag=event=>{titlePress=!!title?.contains(event.target);titleMenuWasOpen=titlePress && !!menu && menuTitle===title;gesture(event,'');};header.addEventListener('pointerdown',drag);
    // A phone sheet (mobileSheet) slides up from the bottom over the page. Dragging its header down or tapping the
    // dimmed page above it puts it away: minimized when options.sheetMinimize() says so (a call in progress),
    // otherwise closed as Close would.
    const reduceMotion=()=>root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function slideIn(){
      if(!win.sheet() || win.mode!=='fullscreen' || !win.visible || reduceMotion())return;
      element.animate([{transform:'translateY(100%)'},{transform:'none'}],{duration:340,easing:'cubic-bezier(.22,1,.36,1)'});
      win.ownedBackdrop?.animate([{opacity:0},{opacity:1}],{duration:280,easing:'ease-out'});
    }
    function settleSheet(from){
      const done=()=>{element.style.removeProperty('transform');if(win.ownedBackdrop)win.ownedBackdrop.style.removeProperty('opacity');};
      if(!from || reduceMotion()){done();return;}
      element.style.removeProperty('transform');
      element.animate([{transform:`translateY(${from}px)`},{transform:'none'}],{duration:240,easing:'cubic-bezier(.22,1,.36,1)'});
      if(win.ownedBackdrop){win.ownedBackdrop.style.removeProperty('opacity');}
    }
    let sheetBusy=false;
    async function dismissSheet(from=0){
      if(sheetBusy || !win.sheet() || win.mode!=='fullscreen')return;sheetBusy=true;
      try{
        const height=element.getBoundingClientRect().height||innerHeight;
        if(!reduceMotion()){
          const out=element.animate([{transform:`translateY(${from}px)`},{transform:`translateY(${height}px)`}],{duration:200,easing:'cubic-bezier(.4,0,1,1)',fill:'forwards'});
          win.ownedBackdrop?.animate([{opacity:win.ownedBackdrop.style.opacity||1},{opacity:0}],{duration:200,fill:'forwards'});
          await out.finished.catch(()=>{});
        }
        if(options.sheetMinimize?.())setMode('minimized');else await requestClose();
        const stayed=win.visible && win.mode==='fullscreen';
        element.getAnimations().forEach(a=>a.cancel());win.ownedBackdrop?.getAnimations().forEach(a=>a.cancel());
        settleSheet(stayed ? height : 0);
      } finally { sheetBusy=false; }
    }
    function sheetDrag(event){
      if(!win.sheet() || win.mode!=='fullscreen' || sheetBusy || (event.button||0)!==0 || event.target.closest('button,input,a,select,textarea,[role=tab]'))return;
      const handle=event.currentTarget,startY=event.clientY;let dy=0,lastY=startY,lastT=performance.now(),speed=0;
      try{handle.setPointerCapture(event.pointerId);}catch{}
      element.classList.add('is-gesturing');
      const move=next=>{
        const now=performance.now();dy=Math.max(0,next.clientY-startY);speed=(next.clientY-lastY)/Math.max(1,now-lastT);lastY=next.clientY;lastT=now;
        if(dy>3)dragged=true;
        element.style.setProperty('transform',dy ? `translateY(${dy}px)` : 'none');
        if(win.ownedBackdrop)win.ownedBackdrop.style.opacity=String(Math.max(0,1-dy/Math.max(1,element.offsetHeight)));
      };
      const end=next=>{
        handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',end);handle.removeEventListener('pointercancel',end);
        element.classList.remove('is-gesturing');
        const far=dy>Math.min(140,element.offsetHeight*.25),flick=speed>.5&&dy>24;
        if(next.type==='pointerup' && (far || flick))void dismissSheet(dy);else settleSheet(dy);
      };
      handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
    }
    header.addEventListener('pointerdown',sheetDrag);
    win.ownedBackdrop?.addEventListener('click',()=>{if(win.sheet())void dismissSheet();});
    const grips=[];
    for(const edge of ['n','e','s','w','nw','ne','sw','se']){
      const grip=document.createElement('div');grip.className='fm-window-resize';grip.dataset.resize=edge;grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-label',((v0,v1) => globalThis.PlatformLanguage?.text("window-manager","m_0d80b4a3bd88a0",`Resize ${v0} ${v1}`,{v0,v1}) ?? `Resize ${v0} ${v1}`)(name,edge));
      grip.addEventListener('pointerdown',event=>gesture(event,edge));
      grip.addEventListener('dblclick',event=>{
        if(win.mode!=='docked' || edge!==win.divider)return;event.preventDefault();
        const a=win.dockBox;
        const other=[...windows].find(w=>w!==win && w.host===win.host && w.visible && w.mode==='docked' && w.dockBox && (edge==='w' ? Math.abs(w.dockBox.left+w.dockBox.width-a.left)<2 : edge==='e' ? Math.abs(a.left+a.width-w.dockBox.left)<2 : edge==='n' ? Math.abs(w.dockBox.top+w.dockBox.height-a.top)<2 : Math.abs(a.top+a.height-w.dockBox.top)<2) && (['w','e'].includes(edge) ? Math.min(a.top+a.height,w.dockBox.top+w.dockBox.height)>Math.max(a.top,w.dockBox.top) : Math.min(a.left+a.width,w.dockBox.left+w.dockBox.width)>Math.max(a.left,w.dockBox.left)));
        if(other){const side=win.dockSide,otherSide=other.dockSide,width=win.dockWidth,height=win.dockHeight;win.dockWidth=other.dockWidth;win.dockHeight=other.dockHeight;other.dockWidth=width;other.dockHeight=height;if(side===other.dockSide){const all=[...windows],i=all.indexOf(win),j=all.indexOf(other);[all[i],all[j]]=[all[j],all[i]];windows.clear();all.forEach(w=>windows.add(w));}else{win.dockSide=otherSide;other.dock(side);}dock(win.dockSide);}
        else{if(['top','bottom'].includes(win.dockSide))win.dockHeight=win.host.clientHeight-win.topInset()-a.height;else win.dockWidth=win.contentTarget?.clientWidth || win.host.clientWidth-a.width;dock(['top','bottom'].includes(win.dockSide) ? (win.dockSide==='top' ? 'bottom':'top') : win.dockSide.replace(/left|right/g,part=>part==='left' ? 'right':'left'));}
      });
      grip.addEventListener('keydown',event=>{
        if(mobileFullscreen() || !event.key.startsWith('Arrow'))return;event.preventDefault();const dx=event.key==='ArrowLeft'?-16:event.key==='ArrowRight'?16:0,dy=event.key==='ArrowUp'?-16:event.key==='ArrowDown'?16:0;
        if(win.mode==='docked'){if(['top','bottom'].includes(win.dockSide))win.dockHeight=Math.max(120,win.dockHeight+(win.dockSide==='top' ? dy : -dy));else win.dockWidth=Math.max(win.minWidth,win.dockWidth+(win.dockSide.endsWith('left') ? dx : -dx));}
        else {if(edge.includes('w')){const w=Math.max(win.minWidth,win.rect.width-dx);win.rect.left+=win.rect.width-w;win.rect.width=w;}if(edge.includes('e'))win.rect.width+=dx;if(edge.includes('n')){const h=Math.max(win.minHeight,win.rect.height-dy);win.rect.top+=win.rect.height-h;win.rect.height=h;}if(edge.includes('s'))win.rect.height+=dy;}
        layout(win.host);
      });element.append(grip);grips.push(grip);
    }
    const refreshViewport=()=>{
      if (mobileFullscreen()) {
        endGesture?.(); closeMenu();
        if (win.mode !== 'fullscreen' && !(win.mode === 'minimized' && win.sheet())) { setMode('fullscreen'); return; }
      }
      chrome(); layout(win.host);
    }; window.addEventListener('resize',refreshViewport);
    chrome();layout(host);focus();
    // A window the app reopened after a reload comes back as it was.
    const reloadPlacement=takeReloadPlacement(restoreKeyOf(win));
    if(reloadPlacement)applyPlacement(reloadPlacement);
    return {
      element, setMode, setPinned, focus, dock, applyPlacement,
      // Keep placement, gestures and minimized restore state when a loading
      // shell hands its chrome to the ready, isolated document.
      rebindChrome(next){
        endGesture?.();closeMenu();
        header.removeEventListener('pointerdown',drag);header.removeEventListener('pointerdown',sheetDrag);header.removeEventListener('contextmenu',showMenu);header.removeEventListener('click',titleClick);
        if(headerDocument!==document){headerDocument.removeEventListener('keydown',keydown);headerDocument.removeEventListener('pointerdown',dismissMenuOnPointer);headerDocument.defaultView?.removeEventListener('keydown',dismissMenuOnKey,true);}
        options={...options,...next};header=next.header;title=next.title;headerDocument=header.ownerDocument;win.header=header;
        (next.controlsHost || header).append(controls);
        title?.classList.add('fm-window-title');
        if(title && options.titleMenu!==false){title.tabIndex=0;title.setAttribute('role','button');}
        header.addEventListener('pointerdown',drag);header.addEventListener('pointerdown',sheetDrag);header.addEventListener('contextmenu',showMenu);header.addEventListener('click',titleClick);
        if(headerDocument!==document){headerDocument.addEventListener('keydown',keydown);headerDocument.addEventListener('pointerdown',dismissMenuOnPointer);headerDocument.defaultView?.addEventListener('keydown',dismissMenuOnKey,true);}
        chrome();layout(win.host);
      },
      setMinimizedWidth(width){if(win.minimizedWidth!==width){win.minimizedWidth=width;layout(win.host);}},
      restore,
      get state(){return {mode:win.mode,dockSide:win.dockSide,pinned:win.pinned,visible:win.visible,restored:!!reloadPlacement};},
      get placement(){return win.placement();},
      setVisible,
      rehost(nextHost,contentTarget){if(nextHost===win.host)return;const old=win.host;registerHost(nextHost);win.host=nextHost;win.contentTarget=contentTarget;nextHost.append(element);if(win.ownedBackdrop)nextHost.append(win.ownedBackdrop);layout(old);releaseHost(old);layout(nextHost);},
      refresh(){layout(win.host);},
      destroy(){narrowObserver?.disconnect();win.animation?.cancel();win.activityMarker?.remove();if(headerDocument!==document){headerDocument.removeEventListener('keydown',keydown);headerDocument.removeEventListener('pointerdown',dismissMenuOnPointer);headerDocument.defaultView?.removeEventListener('keydown',dismissMenuOnKey,true);}window.removeEventListener('resize',refreshViewport);endGesture?.();closeMenu();windows.delete(win);controls.remove();grips.forEach(grip=>grip.remove());header.removeEventListener('pointerdown',drag);header.removeEventListener('pointerdown',sheetDrag);header.removeEventListener('contextmenu',showMenu);header.removeEventListener('click',titleClick);element.removeEventListener('keydown',keydown);element.removeEventListener('pointerdown',focus);win.ownedBackdrop?.remove();win.stackElement?.removeAttribute('data-fm-window-backdrop');element.remove();layout(win.host);releaseHost(win.host);announceCovering();}
    };
  }
  // An agent reports what it is doing (GP-382): 'working', 'done' (its reply is in) or null (gone). Every window that holds
  // it hears, in this document and, through the frames it sits in, every window around those (a project window).
  function markWindows(node,key,value){for(const win of windows)if(win.element.contains(node))win.setActivity(key,value);}
  function activity(node,value){
    if(!node)return;
    for(let el=node,depth=0;el && depth<8;depth++){
      const view=el.ownerDocument?.defaultView;
      try{(view?.FirstMateWindows?.markWindows ? view.FirstMateWindows : view===root ? {markWindows} : null)?.markWindows(el,node,value);}catch(_){}
      try{el=view && view.parent!==view ? view.frameElement : null;}catch(_){el=null;}
    }
  }
  root.FirstMateWindows={attach, covering, ensureStyles:styles, minimizedTooltip, backdrops, opening, reloadPlacements, takeReloadPlacement, savePlacementsForReload, activity, markWindows};
})(window);
