/* public/libraries/apps/documents/project.js
 * Project "Documents" tab — the document engine's instance surface.
 *
 * Composes DocumentsAPI + FMDocEditor (profile "document", unlockable to
 * "designer" when the documents.designer_profile capability is on) +
 * FMDocRenderer previews + a params/data side panel with a scope line-items
 * loader (project scope / pricebook / manual).
 *
 * Registered as runtime app id "project.documents" (manifest-declared).
 * See docs/document-engine-contracts.md and docs/document-engine-spec.md.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';

  // ------------------------------------------------------------- utilities
  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }
  const esc = (value) => runtime.escapeHtml
    ? runtime.escapeHtml(value)
    : String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  function clone(value){
    try { return structuredClone(value); } catch (e) { return JSON.parse(JSON.stringify(value ?? null)); }
  }
  function objectValue(value){ return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function arrayValue(value){ return Array.isArray(value) ? value : []; }
  function showToast(title, message, ok = true){
    (window.Portal?.ui?.showToast || (() => {}))(title, message, ok);
  }
  function errorMessage(error, fallback){
    return firstText(error?.data?.message, error?.data?.error, error?.message, fallback, 'Something went wrong.');
  }
  async function transcribeDocumentDictation(organizationId, documentName){
    const audio = window.FirstMateAudioNotes;
    if (!audio?.record || !audio?.transcribe) throw new Error('Document dictation is unavailable.');
    const recording = await audio.record({ title:(globalThis.PlatformLanguage?.text("documents","m_939ec72e8123ba","Dictate into document") ?? "Dictate into document"), maxSeconds:600 });
    const transcription = await audio.transcribe(organizationId, recording.file, {
      prompt:`Construction business document dictation${cleanText(documentName) ? ` for ${cleanText(documentName)}` : ''}. Preserve names, measurements, product terms, and punctuation.`
    });
    return cleanText(transcription?.text);
  }
  function moneyFromCents(cents){
    const n = Number(cents || 0) / 100;
    return n.toLocaleString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { style: 'currency', currency: 'USD' });
  }
  function moneyFromDollars(dollars){
    return (Number(dollars || 0)).toLocaleString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { style: 'currency', currency: 'USD' });
  }
  function timeAgo(value){
    const time = new Date(value || 0).getTime();
    if (!time) return '';
    const diff = Date.now() - time;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
    if (diff < 7 * 86400000) return `${Math.round(diff / 86400000)}d ago`;
    return new Date(time).toLocaleDateString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { month: 'short', day: 'numeric', year: 'numeric' });
  }
  // Phone: the platform's window breakpoint (window-manager mobileFullscreen,
  // 760px on the top window; isPhone is with the modal kit). documents.css
  // keys every phone rule off html[data-fm-doc-phone], so a desktop never
  // takes a phone layout.
  function syncPhoneFlag(){ document.documentElement.toggleAttribute('data-fm-doc-phone', isPhone()); }
  syncPhoneFlag();
  window.addEventListener('resize', syncPhoneFlag);
  try { if (window.top !== window) window.top.addEventListener('resize', syncPhoneFlag); } catch (error) { /* another origin */ }
  /* On a phone the steps' selects (payment terms, choices) and History's compare open the
   * platform's dropdown (a listbox beside the field, as in Settings › Reports defaults) instead
   * of the browser's picker. The select stays the source of truth: picking sets its value and
   * fires input and change. The same copy is in the contacts app; whichever loads first defines it. */
  const SelectMenu=window.FirstMateSelectMenu||(window.FirstMateSelectMenu=(()=>{
    let current=null;
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    function styles(doc,rule){
      let style=doc.getElementById('fm-selmenu-css');
      if(!style){style=doc.createElement('style');style.id='fm-selmenu-css';style.textContent=`.fm-selmenu{position:fixed;z-index:2147483646;display:flex;flex-direction:column;box-sizing:border-box;min-width:200px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 16px 40px rgba(16,24,40,.18),0 2px 6px rgba(16,24,40,.06);overflow:hidden;color:#101828;font-family:inherit;font-size:15px;animation:fm-selmenu-in .14s ease-out}@keyframes fm-selmenu-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}.fm-selmenu-title{padding:10px 14px 2px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#667085}.fm-selmenu input{flex:none;margin:8px 8px 4px;height:40px;padding:0 12px;border:1px solid #d0d5dd;border-radius:9px;font:inherit;font-size:16px;outline:none}.fm-selmenu input:focus{border-color:var(--primary,#d93025)}.fm-selmenu-list{overflow:auto;overscroll-behavior:contain;padding:4px}.fm-selmenu-opt{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;box-sizing:border-box;padding:8px 12px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:15px;text-align:left;cursor:pointer}.fm-selmenu-opt:hover,.fm-selmenu-opt:focus-visible{background:#f2f4f7;outline:none}.fm-selmenu-opt[aria-selected=true]{font-weight:700;color:var(--primary-readable,var(--primary,#d93025))}.fm-selmenu-opt:disabled{opacity:.45;cursor:default}.fm-selmenu-opt i{margin-left:auto;font-size:12px}.fm-selmenu-empty{padding:12px;color:#98a2b3;font-size:14px}@media(prefers-reduced-motion:reduce){.fm-selmenu{animation:none}}`;doc.head.append(style);}
      if(rule&&!style.textContent.includes(rule))style.textContent+=rule;
    }
    function close(refocus){
      if(!current)return;const {menu,select,cleanup}=current;current=null;cleanup();menu.remove();
      if(refocus)select.focus({preventScroll:true});
    }
    function title(select){
      return (select.labels?.[0]?.childNodes?.[0]?.textContent?.trim()||select.getAttribute('aria-label')||select.title||'').trim();
    }
    function show(select){
      close();
      const doc=select.ownerDocument,win=doc.defaultView||window;
      // The empty choice ("Label…", "Add tag…") is only offered to clear a value.
      const options=[...select.options].filter(option=>!option.hidden&&(option.value!==''||select.value!==''));
      const search=options.length>12,name=title(select);
      const menu=doc.createElement('div');
      menu.className='fm-selmenu';menu.setAttribute('data-fm-select-menu','');menu.setAttribute('data-fmr-ignore','');
      menu.innerHTML=`${name?`<div class="fm-selmenu-title">${esc(name)}</div>`:''}${search?`<input type="search" autocomplete="off" aria-label="${esc(name||'Search')}" placeholder="${esc(globalThis.PlatformLanguage?.text?.('documents','select_menu_find','Find')??'Find')}">`:''}<div class="fm-selmenu-list" role="listbox" aria-label="${esc(name)}"></div>`;
      const list=menu.querySelector('.fm-selmenu-list'),input=menu.querySelector('input');
      const draw=()=>{
        const query=(input?.value||'').trim().toLowerCase();
        const shown=options.filter(option=>!query||option.textContent.toLowerCase().includes(query));
        list.innerHTML=shown.map(option=>`<button type="button" class="fm-selmenu-opt" role="option" data-value="${esc(option.value)}" aria-selected="${option.value===select.value}" ${option.disabled?'disabled':''}><span>${esc(option.textContent.trim())}</span>${option.value===select.value?'<i class="fas fa-check" aria-hidden="true"></i>':''}</button>`).join('')||`<div class="fm-selmenu-empty">${esc(globalThis.PlatformLanguage?.text?.('documents','select_menu_none','Nothing matches.')??'Nothing matches.')}</div>`;
      };
      draw();
      doc.body.append(menu);
      const place=()=>{
        const box=select.getBoundingClientRect(),width=Math.min(Math.max(box.width,220),win.innerWidth-16);
        const below=win.innerHeight-box.bottom-12,above=box.top-12,up=menu.scrollHeight>below&&above>below,room=Math.max(140,up?above:below);
        menu.style.width=width+'px';menu.style.maxHeight=Math.min(room,420)+'px';
        menu.style.left=Math.max(8,Math.min(box.left,win.innerWidth-width-8))+'px';
        menu.style.top=(up?Math.max(8,box.top-6-Math.min(menu.offsetHeight,room,420)):box.bottom+6)+'px';
      };
      place();
      menu.addEventListener('click',event=>{
        const option=event.target.closest('.fm-selmenu-opt');if(!option)return;
        close(true);
        if(select.value===option.dataset.value)return;
        select.value=option.dataset.value;
        select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));
      });
      input?.addEventListener('input',draw);
      const onKey=event=>{
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return;}
        if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
        const items=[...list.querySelectorAll('.fm-selmenu-opt:not(:disabled)')];if(!items.length)return;
        event.preventDefault();const at=items.indexOf(doc.activeElement);
        items[(at+(event.key==='ArrowDown'?1:items.length-1)+items.length)%items.length].focus();
      };
      const onDown=event=>{if(!menu.contains(event.target))close();};
      const onScroll=event=>{if(!menu.contains(event.target))close();};
      win.addEventListener('keydown',onKey,true);doc.addEventListener('pointerdown',onDown,true);doc.addEventListener('scroll',onScroll,true);win.addEventListener('resize',close);
      current={menu,select,cleanup(){win.removeEventListener('keydown',onKey,true);doc.removeEventListener('pointerdown',onDown,true);doc.removeEventListener('scroll',onScroll,true);win.removeEventListener('resize',close);}};
      // No keyboard: the chosen option takes focus, not the search field.
      (list.querySelector('[aria-selected="true"]')||list.querySelector('.fm-selmenu-opt:not(:disabled)'))?.focus({preventScroll:true});
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});
    }
    /** Selects inside `scope` use the dropdown while `media` matches. */
    function install(scope,media,doc=document){
      const win=doc.defaultView||window,key=scope+'|'+media;
      doc.__fmSelectMenus=doc.__fmSelectMenus||new Set();
      if(doc.__fmSelectMenus.has(key))return;doc.__fmSelectMenus.add(key);
      // The browser's picker never opens from a tap: the tap reaches the field's parent and opens the dropdown.
      styles(doc,`@media ${media}{${scope} select:not([multiple]):not([size]){pointer-events:none}}`);
      doc.addEventListener('click',event=>{
        if(!win.matchMedia(media).matches)return;
        // Only taps inside the scope are looked at (the select under a tap is its parent's child).
        if(!event.target?.closest?.(scope))return;
        let select=event.target?.tagName==='SELECT'?event.target:null;
        if(!select&&event.target?.querySelectorAll)for(const candidate of event.target.querySelectorAll('select')){const box=candidate.getBoundingClientRect();if(event.clientX>=box.left&&event.clientX<=box.right&&event.clientY>=box.top&&event.clientY<=box.bottom&&box.width){select=candidate;break;}}
        if(!select||select.disabled||select.multiple||!select.matches(scope+' select'))return;
        event.preventDefault();event.stopPropagation();
        if(current?.select===select)close(true);else show(select);
      },true);
    }
    return {install,open:show,close};
  })());
  SelectMenu.install('html[data-fm-doc-phone] :is(.fmdx-workflow-host,.fmdx-history-modal)', 'all');
  let uidCounter = 0;
  function uid(prefix){ return `${prefix}_${Date.now().toString(36)}${(++uidCounter).toString(36)}${Math.random().toString(36).slice(2, 6)}`; }

  // Shared stylesheet (documents.css alongside this bundle).
  function ensureStyles(){
    if (document.getElementById('fmdx-documents-css')) return;
    const link = document.createElement('link');
    link.id = 'fmdx-documents-css';
    link.rel = 'stylesheet';
    try {
      const href = new URL('documents.css', SCRIPT_URL || window.location.href);
      if (SCRIPT_URL.includes('?')) href.search = SCRIPT_URL.slice(SCRIPT_URL.indexOf('?'));
      link.href = href.toString();
    } catch (e) {
      link.href = '/libraries/apps/documents/documents.css';
    }
    document.head.appendChild(link);
  }

  // Inline create surface (doc-first flows): the create wizard rendered into a
  // host panel instead of a floating modal. Reuses every .fmdx-modal inner
  // style; this block only neutralizes the dialog chrome.
  function ensureInlineStyles(){
    if (document.getElementById('fmdx-inline-css')) return;
    const style = document.createElement('style');
    style.id = 'fmdx-inline-css';
    style.textContent = `
      .fmdx-inline-wrap{position:relative;height:100%;min-height:0;overflow:auto;background:#fff;box-sizing:border-box}
      .fmdx-inline-wrap .fmdx-modal{position:relative;inset:auto;transform:none;width:auto;max-width:860px;max-height:none;margin:0 auto;box-shadow:none;border:0;border-radius:0;padding:26px 30px 40px}
      .fmdx-inline-wrap .fmdx-modal-close{display:none}
    `;
    document.head.appendChild(style);
  }

  // ------------------------------------------- workflow runtime lazy loader
  // The doc-workflow runtime (contracts §8) is not in the app manifest — this
  // app loads it on demand next to its own bundle. Failure → null (hosts fall
  // back to the params-form flow).
  let workflowRuntimePromise = null;
  function ensureWorkflowRuntime(){
    if (window.FMDocWorkflow?.mount) return Promise.resolve(window.FMDocWorkflow);
    if (workflowRuntimePromise) return workflowRuntimePromise;
    workflowRuntimePromise = new Promise((resolve) => {
      let src = '/libraries/doc-workflow/firstmate-doc-workflow.js';
      try {
        const href = new URL('../../doc-workflow/firstmate-doc-workflow.js', SCRIPT_URL || window.location.href);
        if (SCRIPT_URL.includes('?')) href.search = SCRIPT_URL.slice(SCRIPT_URL.indexOf('?'));
        src = href.toString();
      } catch (e) { /* keep the absolute fallback */ }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve(window.FMDocWorkflow?.mount ? window.FMDocWorkflow : null);
      script.onerror = () => { workflowRuntimePromise = null; resolve(null); };
      document.head.appendChild(script);
    });
    return workflowRuntimePromise;
  }

  // The document scanner (FM-432, flag documents.scanner) and the camera it drives, loaded on first use.
  const SCANNER_VERSION = '20261125-gp273-review';
  // The agentic flow player and the flow launch selector (GP-317).
  const FLOWS_VERSION = '20261207-gp577';
  // Click to edit in the proposal preview (GP-330).
  const INLINE_EDIT_VERSION = '20261129-gp330';
  // The assistant's changes drawn live in the proposal preview (GP-373).
  const AGENT_LIVE_VERSION = '20261130-gp373';
  const loadedScripts = new Map();
  function loadLibraryScript(path, ready, version = SCANNER_VERSION){
    if (ready()) return Promise.resolve(true);
    if (loadedScripts.has(path)) return loadedScripts.get(path);
    const loading = new Promise((resolve) => {
      let src = `/libraries/${path}?v=${version}`;
      try { src = new URL(`../../${path}?v=${version}`, SCRIPT_URL || window.location.href).toString(); } catch (e) { /* keep the absolute fallback */ }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve(!!ready());
      script.onerror = () => { loadedScripts.delete(path); resolve(false); };
      document.head.appendChild(script);
    });
    loadedScripts.set(path, loading);
    return loading;
  }
  async function ensureDocumentScanner(){
    const camera = await loadLibraryScript('camera-capture/camera-capture.js', () => !!window.FirstMateCamera?.open);
    const scanner = camera && await loadLibraryScript('document-scanner/document-scanner.js', () => !!window.FirstMateDocumentScanner?.open);
    return scanner ? window.FirstMateDocumentScanner : null;
  }

  // ------------------------------------------------ readable on-primary text
  // Ported from public/customer_portal/customer_portal.js: when the org's
  // primary brand color is light, white button text disappears. Compute the
  // relative luminance of the resolved primary and publish --fmdx-on-primary
  // (white or near-black) on <html> so every fmdx surface — including body-
  // mounted modals/menus — renders readable text on primary buttons.
  function parseCssColor(value){
    const text = cleanText(value);
    if (!text) return null;
    let m = text.match(/^#([0-9a-f]{3})$/i);
    if (m) return { r: parseInt(m[1][0] + m[1][0], 16), g: parseInt(m[1][1] + m[1][1], 16), b: parseInt(m[1][2] + m[1][2], 16) };
    m = text.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16) };
    m = text.match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)/i);
    if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    return null;
  }
  function relativeLuminance(r, g, b){
    const channels = [r / 255, g / 255, b / 255].map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  function readableOnColor(color){
    const rgb = parseCssColor(color);
    if (!rgb) return '#fff';
    return relativeLuminance(rgb.r, rgb.g, rgb.b) > 0.40 ? '#111827' : '#fff';
  }
  function syncOnPrimaryVar(el){
    try {
      const styles = getComputedStyle(el || document.documentElement);
      const branding = (window.__APP?.orgBranding || window.Portal?.cfg?.branding || {});
      const primary = firstText(
        styles.getPropertyValue('--fm-primary'),
        styles.getPropertyValue('--primary'),
        branding?.colors?.primary,
        branding?.primary,
        '#2563EB'
      );
      document.documentElement.style.setProperty('--fmdx-on-primary', readableOnColor(primary));
    } catch (e) { /* keep the CSS #fff fallback */ }
  }

  // ------------------------------------------------ theme preview cards (§5)
  // CSS-drawn page mockups: the theme's page-master chrome (rects/polygons in
  // 612×792pt space) redrawn proportionally with its own resolved token
  // colors, plus name, fonts, and color dots. Shared visual language with
  // studio.js (styles live in documents.css).
  function themeVarsInline(definition, branding){
    let vars = {};
    try {
      if (window.FMDocModel?.resolveThemeTokens) vars = window.FMDocModel.resolveThemeTokens(objectValue(definition), { branding: objectValue(branding) });
    } catch (e) { vars = {}; }
    return vars;
  }
  function themeFontLabel(vars){
    const first = (value) => cleanText(String(value || '').split(',')[0]).replace(/["']/g, '');
    const display = first(vars['--fm-font-display']);
    const body = first(vars['--fm-font-body']);
    if (display && body && display !== body) return `${display} · ${body}`;
    return display || body || '';
  }
  function themeThumbHtml(definition){
    const def = objectValue(definition);
    const masters = arrayValue(def.page_masters);
    const master = masters.find((m) => cleanText(objectValue(m.match).role) === 'cover')
      || masters.find((m) => ['*', ''].includes(cleanText(objectValue(m.match).role)))
      || masters[0] || null;
    const chrome = arrayValue(master?.chrome).slice(0, 6).map((raw) => {
      const node = objectValue(raw);
      const frame = objectValue(node.frame);
      const left = ((Number(frame.x) || 0) / 612) * 100;
      const top = ((Number(frame.y) || 0) / 792) * 100;
      const w = ((Number(frame.w) || 0) / 612) * 100;
      const h = ((Number(frame.h) || 0) / 792) * 100;
      const fill = firstText(objectValue(objectValue(node.style).fill).color, 'var(--fm-primary,#2563EB)');
      let clip = '';
      if (cleanText(objectValue(node.props).shape) === 'polygon') {
        const pts = arrayValue(objectValue(node.props).points)
          .map((p) => `${((Number(objectValue(p).x) || 0) * 100).toFixed(1)}% ${((Number(objectValue(p).y) || 0) * 100).toFixed(1)}%`)
          .join(',');
        if (pts) clip = `clip-path:polygon(${pts});`;
      }
      return `<i style="left:${left.toFixed(1)}%;top:${top.toFixed(1)}%;width:${w.toFixed(1)}%;height:${h.toFixed(1)}%;background:${esc(fill)};${clip}"></i>`;
    }).join('');
    const inset = objectValue(master?.content_inset);
    const textLeft = Math.min(58, ((Number(inset.left) || 44) / 612) * 100);
    const textTop = Math.max(16, ((Number(inset.top) || 64) / 792) * 100);
    const lines = [62, 88, 80, 52].map((w, i) => `<b style="left:${textLeft.toFixed(1)}%;top:${(textTop + i * 9).toFixed(1)}%;width:${Math.max(12, Math.min(w, 90 - textLeft)).toFixed(1)}%"></b>`).join('');
    return `<span class="fmdx-theme-thumb">${chrome}${lines}</span>`;
  }
  /** options: { definition, branding, attr, value, name, sub, current } */
  function themeCardHtml(options = {}){
    const vars = themeVarsInline(options.definition, options.branding);
    const varStyle = Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
    const fonts = firstText(options.sub, themeFontLabel(vars));
    return `
      <button type="button" class="fmdx-theme-card ${String(options.current ? 'current' : '')}" ${String(esc(options.attr || 'data-menu-theme'))}="${String(esc(options.value ?? ''))}" style="${String(esc(varStyle))}">
        ${String(themeThumbHtml(options.definition))}
        <span class="fmdx-theme-card-info">
          <strong>${String(esc(firstText(options.name, 'Theme')))}${String(options.current ? ' <i class="fas fa-circle-check"></i>' : '')}</strong>
          ${String(fonts ? `<small>${esc(fonts)}</small>` : '')}
          <span class="fmdx-theme-dots">
            <i style="background:var(--fm-primary,#2563EB)" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_2436076ece8629","Primary") ?? "Primary")}"></i>
            <i style="background:var(--fm-accent,#0EA5E9)" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_12ab6737efe605","Accent") ?? "Accent")}"></i>
            <i style="background:var(--fm-text,#111827)" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_124287f184b88b","Text") ?? "Text")}"></i>
          </span>
        </span>
      </button>`;
  }

  const STATUS_LABELS = {
    draft: 'Draft', issued: 'Issued', sent: 'Sent', viewed: 'Viewed', in_progress: 'In progress',
    signed: 'Signed', paid: 'Paid', completed: 'Completed', declined: 'Declined', expired: 'Expired', void: 'Void',
    needs_review: 'Needs review', archived: 'Archived'
  };
  const TYPE_META = {
    proposal: { icon: 'fa-file-signature', color: '#2563eb' },
    invoice: { icon: 'fa-file-invoice-dollar', color: '#175cd3' },
    change_order: { icon: 'fa-file-contract', color: '#7c3aed' },
    contract: { icon: 'fa-file-contract', color: '#0f766e' },
    work_order: { icon: 'fa-clipboard-list', color: '#b45309' },
    receipt: { icon: 'fa-receipt', color: '#b54708' },
    generic: { icon: 'fa-file-lines', color: '#64748b' }
  };
  function typeMeta(type, catalogTypes){
    const key = cleanText(type).toLowerCase();
    const catalogType = arrayValue(catalogTypes).find((t) => cleanText(t.id || t.type) === key);
    const base = TYPE_META[key] || TYPE_META.generic;
    return {
      icon: firstText(catalogType?.icon, base.icon),
      color: base.color,
      label: firstText(catalogType?.label, key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), 'Document')
    };
  }
  function statusChip(status){
    const key = cleanText(status).toLowerCase() || 'draft';
    return `<span class="fmdx-chip ${esc(key)}">${esc(STATUS_LABELS[key] || key)}</span>`;
  }
  /** What a document shows as its status: Completed, Signed, Paid, else its
   *  delivery status. One rule, shared with the Docs tab (FMDocModel). */
  function progressChip(doc){
    const record = objectValue(doc);
    return statusChip(window.FMDocModel?.documentProgress?.(record) || record.status);
  }

  // ------------------------------------------------- scope item shape (v1)
  // EXACTLY the old proposal builder's editable.scope.root_items item shape so
  // the server-side doc.line_items resolver understands params.scope_items.
  function makeScopeItem(overrides = {}){
    return {
      id: uid('scope'),
      type: 'scope_item',
      pricebook_ref: {},
      name: '',
      display_name: '',
      description: '',
      unit: 'ea',
      quantity: '1',
      unit_price: 0,
      base_price: 0,
      included: false,
      price_driving: true,
      selection: { mode: 'always', selected: true },
      variations: [],
      children: [],
      ...overrides
    };
  }
  function normalizeScopeItem(item = {}){
    const normalized = {
      ...makeScopeItem(),
      ...objectValue(item),
      id: firstText(item.id, uid('scope')),
      type: firstText(item.type, 'scope_item'),
      name: firstText(item.name, item.display_name, 'Line item'),
      quantity: String(item.quantity ?? '1'),
      unit_price: Number(item.unit_price ?? item.unitPrice ?? item.base_price ?? item.basePrice ?? item.amount ?? 0) || 0,
      base_price: Number(item.base_price ?? item.basePrice ?? item.unit_price ?? 0) || 0,
      children: arrayValue(item.children).map(normalizeScopeItem)
    };
    return normalized;
  }
  function scopeItemsTotal(items){
    let total = 0;
    const walk = (list) => arrayValue(list).forEach((item) => {
      if (item.included !== true && item.price_driving !== false && item.selection?.selected !== false) {
        total += (Number(item.quantity || 0) || 0) * (Number(item.unit_price || 0) || 0);
      }
      walk(item.children);
    });
    walk(items);
    return total;
  }
  function isScopeItemsParam(key, def = {}){
    if (cleanText(key) === 'scope_items') return true;
    const type = cleanText(def.type).toLowerCase();
    if (type === 'pricebook_line') return true;
    if (type === 'list') {
      const items = objectValue(def.items);
      return cleanText(items.type).toLowerCase() === 'pricebook_line';
    }
    return false;
  }

  // ------------------------------------------------------------ modal kit
  function isPhone(){
    try { return window.top.matchMedia('(max-width: 760px)').matches; }
    catch (error) { return window.matchMedia('(max-width: 760px)').matches; }
  }
  function openModal(contentHtml, options = {}){
    // Drawn in a host's element instead (the proposal builder's widgets, GP-317): the same dialog without its scrim.
    if (options.host) {
      ensureInlineStyles();
      options.host.innerHTML = `<div class="fmdx-inline-wrap"><div class="fmdx-modal ${String(esc(options.className || ''))}">${String(contentHtml)}</div></div>`;
      const wrap = options.host.querySelector('.fmdx-inline-wrap');
      return { el: wrap, body: wrap.querySelector('.fmdx-modal'), close(){ if (!wrap.isConnected) return; wrap.remove(); options.onClose?.(); }, shape: (_on, change) => change?.() };
    }
    const back = document.createElement('div');
    back.className = 'fmdx-modal-back';
    back.innerHTML = `<div class="fmdx-modal ${String(esc(options.className || ''))}" role="dialog" aria-modal="true">${String(contentHtml)}<button type="button" class="fmdx-modal-close" aria-label="${(globalThis.PlatformLanguage?.htmlText("documents","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>`;
    const entry = { back, dismiss: null };
    const forget = () => { const at = openModals.indexOf(entry); if (at >= 0) openModals.splice(at, 1); };
    const close = () => { forget(); back.remove(); options.onClose?.(); modalsChanged(); };
    const sheet = back.querySelector('.fmdx-modal');
    const tray = options.tray && isPhone() ? phoneTray(back, sheet, close) : null;
    const dismiss = tray ? tray.dismiss : close;
    // Back: a wizard's own Back while it shows one, otherwise the dialog closes (and leaves the list at once).
    entry.dismiss = () => {
      const inner = [...back.querySelectorAll('[data-create-back],[data-types-back]')].find((button) => !button.disabled && button.offsetParent);
      if (inner) { inner.click(); return; }
      forget(); dismiss(); modalsChanged();
    };
    back.querySelector('.fmdx-modal-close').addEventListener('click', dismiss);
    back.addEventListener('mousedown', (event) => { if (event.target === back && options.dismissable !== false) dismiss(); });
    document.body.appendChild(back);
    openModals.push(entry);
    modalsChanged();
    // shape(tray, change): a tray dialog runs change() as a tray (true) or full screen (false); elsewhere it just runs
    // it. Either way the dialog's height moves from where it was to where change() leaves it (GP-124).
    // away(): a tray steps out of the way of what opens behind it; it returns a call that brings it back.
    let resizing = null;
    const shape = tray ? tray.shape : (on, change) => { resizing = morphHeight(sheet, change, resizing); };
    return { el: back, body: sheet, close, shape, away: tray?.away };
  }
  const stillMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /** Runs change() and animates the dialog's height from what it was to what change() makes it; returns the animation. */
  function morphHeight(sheet, change, running){
    const from = sheet.getBoundingClientRect().height;
    running?.cancel();
    change?.();
    if (!sheet.isConnected || stillMotion() || typeof sheet.animate !== 'function') return null;
    const to = sheet.getBoundingClientRect().height;
    if (!from || Math.abs(from - to) < 2) return null;
    return sheet.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  // The dialogs open on this page, newest last, so the phone's back control closes the one on top (FM-579). Each
  // Documents tab watches them to keep its back history (backHistory) one entry per dialog.
  const openModals = [];
  const modalWatchers = new Set();
  const modalsChanged = () => modalWatchers.forEach((watch) => { try { watch(); } catch (e) {} });
  /**
   * A phone tray (openModal's options.tray, FM-570): the dialog rises from the
   * bottom, as tall as what it shows, up to the platform's phone sheet (the
   * window manager's mobileSheet leaves the top max(56px, 12%) of the page in
   * view). shape(false) grows it to fill the screen and shape(true) brings it
   * back to a tray; the height change is animated from where it was. Dragging
   * its top down or tapping the page above it puts it away.
   */
  function phoneTray(back, sheet, close){
    const still = stillMotion;
    back.classList.add('fmdx-tray-back');
    // A tray dims the page like the bottom bar's sheets, never blurs it: the window manager's backdrop pass leaves it be (FM-572).
    back.dataset.fmWindowBackdrop = 'off';
    sheet.classList.add('fmdx-tray');
    let resizing = null;
    function shape(tray, change){
      resizing = morphHeight(sheet, () => { sheet.classList.toggle('fmdx-tray-full', !tray); change?.(); }, resizing);
    }
    let leaving = false;
    function dismiss(){
      if (leaving) return;
      leaving = true;
      if (still() || typeof sheet.animate !== 'function') { close(); return; }
      const now = getComputedStyle(sheet).transform;
      sheet.animate([{ transform: now === 'none' ? 'translateY(0)' : now }, { transform: 'translateY(100%)' }], { duration: 220, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
      back.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' }).onfinish = close;
    }
    // What the person picked opens behind the tray (the document's opening screen): it grows into it as it fades.
    function away(){
      shape(false);
      const hide = () => { back.style.display = 'none'; };
      if (still() || typeof back.animate !== 'function') { hide(); return () => {}; }
      const fade = back.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: 'ease-in' });
      fade.onfinish = hide;
      return () => { fade.onfinish = null; fade.cancel(); };
    }
    // Only a tray drags: full screen, its steps have their own Back.
    sheet.addEventListener('pointerdown', (event) => {
      if (leaving || sheet.classList.contains('fmdx-tray-full') || (event.button || 0) !== 0) return;
      if (event.target.closest('button,input,a,select,textarea,label')) return;
      if (event.clientY - sheet.getBoundingClientRect().top > 64) return;
      const startY = event.clientY;
      let lastY = startY;
      let lastAt = event.timeStamp;
      let speed = 0;
      const move = (next) => {
        const dy = Math.max(0, next.clientY - startY);
        speed = (next.clientY - lastY) / Math.max(1, next.timeStamp - lastAt);
        lastY = next.clientY;
        lastAt = next.timeStamp;
        sheet.style.transition = 'none';
        sheet.style.transform = dy ? `translateY(${dy}px)` : '';
      };
      const end = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        const dy = Math.max(0, lastY - startY);
        if (dy > Math.min(120, sheet.offsetHeight / 3) || (dy > 24 && speed > 0.5)) { dismiss(); return; }
        sheet.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
        sheet.style.transform = '';
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });
    return { shape, dismiss, away };
  }

  // Anchored dropdown menu (theme picker, snapshot history).
  function openMenu(anchor, contentHtml){
    document.querySelector('.fmdx-menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'fmdx-menu';
    menu.innerHTML = contentHtml;
    // On a phone a menu is a sheet from the bottom over a scrim; a tap on the
    // scrim only closes it. The scrim leaves with the menu however it goes.
    if (isPhone()) {
      const scrim = document.createElement('div');
      scrim.className = 'fmdx-menu-scrim';
      document.body.appendChild(scrim);
      scrim.addEventListener('mousedown', (event) => { event.preventDefault(); menu.remove(); });
      // It fades out rather than vanishing, so the rest of the tap that closed
      // the menu lands on the scrim, not on whatever is under it.
      const watch = new MutationObserver(() => {
        if (menu.isConnected) return;
        watch.disconnect();
        scrim.classList.add('leaving');
        setTimeout(() => scrim.remove(), 260);
      });
      watch.observe(document.body, { childList: true });
    }
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const menuWidth = Math.max(menu.offsetWidth, 240);
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)))}px`;
    const close = () => {
      document.removeEventListener('mousedown', onDown, true);
      menu.remove();
    };
    const onDown = (event) => { if (!menu.contains(event.target) && event.target !== anchor) close(); };
    setTimeout(() => document.addEventListener('mousedown', onDown, true), 0);
    return { el: menu, close };
  }

  // ------------------------------------- proposal scope-workflow bridge (§7)
  // The old proposals app exports its scope-configuration workflow for
  // external hosts: startProjectScopeWorkflow({ render, onComplete, onCancel })
  // routes every builder re-render through our callback, and completion hands
  // back a project scope whose root_items are EXACTLY the shape
  // params.scope_items expects (editable.scope.root_items). We render the
  // builder into a modal via renderProjectScopeBuilder({ left, main }).
  function scopeWorkflowModule(){
    const tab = window.Portal?.modules?.proposalsTab || window.Portal?.ProposalsTab || null;
    if (!tab || typeof tab.invoke !== 'function') return null;
    try {
      const names = arrayValue(tab.functionNames?.());
      if (!names.includes('startProjectScopeWorkflow') || !names.includes('renderProjectScopeBuilder')) return null;
    } catch (e) { return null; }
    return tab;
  }
  // Prefer the host-installed window shims (project-request/app.js) — they
  // route through proposalInvoke, which installs the shared project context
  // accessors (activeBaseProject, measurements) before the call.
  function scopeWorkflowInvoke(tab, name, args = []){
    try {
      if (typeof window[name] === 'function') return window[name](...args);
    } catch (e) { /* fall through to the module API */ }
    return tab.invoke(name, args);
  }


  // ------------------------------------- proposal piece vocabulary + generation
  /** The proposals module when it exposes ALL of the given functions. */
  function proposalEngineModule(requiredNames){
    const tab = window.Portal?.modules?.proposalsTab || window.Portal?.ProposalsTab || null;
    if (!tab || typeof tab.invoke !== 'function') return null;
    try {
      const names = arrayValue(tab.functionNames?.());
      if (!arrayValue(requiredNames).every((name) => names.includes(name))) return null;
    } catch (e) { return null; }
    return tab;
  }

  // Mirrors the legacy PROPOSAL_BUILDER_TEMPLATES defaults (apps/proposals) —
  // used only when PlatformAPI.scopes templates can't be loaded. The REAL
  // vocabulary is the org's scope templates (same records the legacy builder
  // loads through PlatformAPI.scopes.list).
  const FALLBACK_PIECE_CATALOG = [
    { id: 'roof_replacement', name: 'Roof Replacement', description: (globalThis.PlatformLanguage?.text("documents","m_374a375092faec","Replacement scope with per-structure measurements, roofing materials, deliveries, and production scheduling.") ?? "Replacement scope with per-structure measurements, roofing materials, deliveries, and production scheduling."), icon: 'fa-house-chimney', color: '#dc2626', measurement_schema_ids: ['roofing'] },
    { id: 'repairs', name: 'Repairs', description: (globalThis.PlatformLanguage?.text("documents","m_2a5b6132b2a466","Repair-first scope with a lighter workflow and closeout path.") ?? "Repair-first scope with a lighter workflow and closeout path."), icon: 'fa-screwdriver-wrench', color: '#eab308', measurement_schema_ids: ['roofing'] },
    { id: 'gutters', name: 'Gutters', description: (globalThis.PlatformLanguage?.text("documents","m_008fd0b95a704b","Gutter scope with material, run length, and installation scheduling details.") ?? "Gutter scope with material, run length, and installation scheduling details."), icon: 'fa-water', color: '#2563eb', measurement_schema_ids: ['gutters'] },
    { id: 'maintenance', name: 'Maintenance', description: (globalThis.PlatformLanguage?.text("documents","m_613cd5fd842991","Recurring or one-time maintenance work for upkeep, inspection, and minor service tasks.") ?? "Recurring or one-time maintenance work for upkeep, inspection, and minor service tasks."), icon: 'fa-clipboard-check', color: '#0d9488', measurement_schema_ids: ['roofing'] },
    { id: 'siding_replacement', name: 'Siding Replacement', description: (globalThis.PlatformLanguage?.text("documents","m_993980429157e6","Siding replacement scope for exterior wall areas, materials, color, and crew scheduling.") ?? "Siding replacement scope for exterior wall areas, materials, color, and crew scheduling."), icon: 'fa-layer-group', color: '#16a34a', measurement_schema_ids: ['siding'] },
    { id: 'manual', name: 'Manual', description: (globalThis.PlatformLanguage?.text("documents","m_f63722d5bd52fb","Start with a blank scope and build it by hand.") ?? "Start with a blank scope and build it by hand."), icon: 'fa-pen-to-square', color: '' }
  ];

  /** The pieces offered for the kinds of work the company does (GP-245; company-profile/profile.ts offeredForWorkKinds):
   *  a piece measured as kinds of work is kept when the company does one of them, one measured as none always is, and
   *  with no kind answered or no measured piece matching, every piece is. */
  function offeredForWorkKinds(pieces, workKinds){
    const does = new Set(workKinds);
    const kinds = (piece) => Array.isArray(piece?.measurement_schema_ids) ? piece.measurement_schema_ids : [];
    const matches = (piece) => kinds(piece).some((kind) => does.has(kind));
    if (!does.size || !pieces.some((piece) => kinds(piece).length && matches(piece))) return pieces;
    return pieces.filter((piece) => !kinds(piece).length || matches(piece));
  }

  /** SAME generation the legacy proposal flow performs: for each selected
   *  piece, the proposals module's exported proposalBuilderScopeForTemplate
   *  (scope template + FirstMatePricebook.scopeItemFromPricebook + choice
   *  group shaping) builds one root scope item — NO pricing math lives here.
   *  Fallbacks (module absent): the pricebook's scopeItemFromPricebook for a
   *  same-id catalog item, else a blank editable scope row. The light piece
   *  metadata applied afterwards mirrors proposalBuilderApplyPieceMetadata
   *  (display name, template refs, per-piece choice-group namespacing). */
  function generateScopeItemsForSelection(selection, measurements){
    const pieces = arrayValue(selection).map(objectValue).filter((piece) => firstText(piece.template_id, piece.id));
    if (!pieces.length) return [];
    const tab = proposalEngineModule(['proposalBuilderScopeForTemplate']);
    const pricebook = window.FirstMatePricebook || window.Portal?.modules?.pricebook || null;
    let normalized = objectValue(measurements);
    if (tab) {
      try { normalized = objectValue(scopeWorkflowInvoke(tab, 'normalizeProposalMeasurements', [objectValue(measurements)])); }
      catch (e) { normalized = objectValue(measurements); }
    }
    return pieces.map((piece, index) => {
      const templateId = firstText(piece.template_id, piece.id);
      let root = null;
      if (tab) {
        try {
          const generated = scopeWorkflowInvoke(tab, 'proposalBuilderScopeForTemplate', [templateId, clone(normalized)]);
          if (generated && typeof generated === 'object' && firstText(generated.id)) root = generated;
        } catch (e) { root = null; }
      }
      if (!root && pricebook?.scopeItemFromPricebook) {
        try { root = pricebook.scopeItemFromPricebook(templateId, clone(normalized)) || null; }
        catch (e) { root = null; }
      }
      if (!root) {
        root = makeScopeItem({
          name: firstText(piece.name, templateId, 'Project piece'),
          display_name: firstText(piece.name, templateId, 'Project piece'),
          unit: 'scope'
        });
      }
      return applyScopePieceMetadata(root, piece, index);
    }).filter(Boolean);
  }

  /** Stamp a generated root with the piece it came from (display name,
   *  template refs) and namespace its choice groups per piece so two pieces
   *  never share a group — the rule proposalBuilderApplyPieceMetadata applies. */
  /** The structures the selected measurement dataset measured separately (see FMDocWorkflow.structures.fromDataset). */
  function datasetStructureFields(dataset){
    try { return objectValue(window.FMDocWorkflow?.structures?.fromDataset?.(dataset)); } catch (error) { return {}; }
  }

  function applyScopePieceMetadata(root, piece, index){
    if (!root || typeof root !== 'object' || !firstText(root.id)) return null;
    const templateId = firstText(piece.template_id, piece.id);
    const pieceId = firstText(piece.id, `piece_${templateId}_${index}`);
    root.scope_piece_id = pieceId;
    root.scope_template_id = templateId;
    root.display_name = firstText(piece.name, root.display_name, root.name, 'Project piece');
    root.name = root.display_name;
    if (firstText(piece.color)) root.scope_color = cleanText(piece.color);
    const prefixGroups = (item) => {
      const sel = objectValue(item.selection);
      if (firstText(sel.group_id) && !String(sel.group_id).includes(':')) {
        item.selection = { ...sel, group_id: `${pieceId}:${sel.group_id}` };
      }
      arrayValue(item.children).forEach((child) => prefixGroups(objectValue(child)));
    };
    prefixGroups(objectValue(root));
    return root;
  }

  // ----------------------------------------------------- lifecycle helpers
  const READ_ONLY_STATUSES = ['signed', 'completed', 'declined', 'expired', 'void'];
  const AMENDABLE_STATUSES = ['signed', 'completed'];
  // Played the first time the editor opens on a phone (playPhoneEditorTour).
  const PHONE_EDITOR_TOUR = 'documents.editor_gestures';
  function isReadOnlyStatus(status){ return READ_ONLY_STATUSES.includes(cleanText(status).toLowerCase()); }
  function isAmendableStatus(status){ return AMENDABLE_STATUSES.includes(cleanText(status).toLowerCase()); }

  // Best-effort total for the list cards, read straight off the instance
  // params (line-item math mirrors public/v1/proposals/scope.ts).
  function docTotalCents(doc){
    // The server's summary is the priced total of what was sent (or the draft).
    const summaryTotal = Number(objectValue(objectValue(doc).summary).total_cents);
    if (Number.isFinite(summaryTotal) && summaryTotal > 0) return Math.round(summaryTotal);
    const params = objectValue(objectValue(doc).params);
    for (const key of ['amount_due_cents', 'total_cents', 'amount_cents']) {
      const value = Number(params[key]);
      if (Number.isFinite(value) && value > 0) return Math.round(value);
    }
    for (const key of ['scope_items', 'line_items']) {
      const items = arrayValue(params[key]);
      if (!items.length) continue;
      let total = 0;
      const walk = (list) => arrayValue(list).forEach((raw) => {
        const item = objectValue(raw);
        const selected = item.selected !== false && objectValue(item.selection).selected !== false;
        if (selected && item.included !== true && item.price_driving !== false) {
          if (Number.isFinite(Number(item.amount_cents))) total += Math.round(Number(item.amount_cents));
          else if (Number.isFinite(Number(item.unit_price_cents))) total += Math.round((Number(item.quantity || 1) || 0) * Number(item.unit_price_cents));
          else total += Math.round((Number(item.quantity || 1) || 0) * (Number(item.unit_price ?? item.base_price ?? 0) || 0) * 100);
        }
        walk(item.children);
      });
      walk(items);
      if (total > 0) return total;
    }
    return 0;
  }

  // ------------------------------------------ commands → override ops (§4)
  const OVERRIDE_OPS = ['doc.set', 'node.set', 'node.insert', 'node.remove', 'node.move', 'page.insert', 'page.remove', 'page.move', 'page.set'];

  /**
   * Map one editor command (contracts §4 command bus) onto override ops
   * (contracts §3 / FMDocModel.OVERRIDE_OPS). Commands map ~1:1; anything the
   * op vocabulary can't express (group/ungroup/unknown) falls back to a
   * whole-pages doc.set snapshot of the editor's working document — heavy but
   * always correct, and consecutive fallbacks collapse to a single op.
   */
  function commandToOps(cmd, editorHandle, workingDoc){
    const command = objectValue(cmd);
    const type = cleanText(command.type);
    const nodeId = firstText(command.node_id, command.nodeId, command.id);
    const prop = firstText(command.prop, command.path);
    const pageId = firstText(command.page_id, command.pageId);
    switch (type) {
      case 'doc.set':
        if (prop) return [{ op: 'doc.set', prop, value: clone(command.value) }];
        break;
      case 'node.set':
        if (nodeId && prop) return [{ op: 'node.set', node_id: nodeId, prop, value: clone(command.value) }];
        break;
      case 'node.insert':
        if (command.node) {
          return [{
            op: 'node.insert',
            node: clone(command.node),
            ...(firstText(command.parent_id, command.parentId) ? { parent_id: firstText(command.parent_id, command.parentId) } : {}),
            ...(pageId ? { page_id: pageId } : {}),
            ...(Number.isFinite(Number(command.index)) ? { index: Number(command.index) } : {})
          }];
        }
        break;
      case 'node.remove': {
        const ids = arrayValue(command.node_ids || command.nodeIds || (nodeId ? [nodeId] : [])).map(cleanText).filter(Boolean);
        if (ids.length) return ids.map((id) => ({ op: 'node.remove', node_id: id }));
        break;
      }
      case 'node.move':
        if (nodeId) {
          return [{
            op: 'node.move',
            node_id: nodeId,
            ...(firstText(command.parent_id, command.parentId) ? { parent_id: firstText(command.parent_id, command.parentId) } : {}),
            ...(pageId ? { page_id: pageId } : {}),
            ...(Number.isFinite(Number(command.index)) ? { index: Number(command.index) } : {}),
            ...(command.frame ? { frame: clone(command.frame) } : {})
          }];
        }
        break;
      case 'node.reorder':
        if (nodeId && command.z !== undefined) return [{ op: 'node.set', node_id: nodeId, prop: 'frame.z', value: Number(command.z) || 0 }];
        break;
      case 'text.edit': {
        if (!nodeId) break;
        let blocks = command.blocks;
        if (blocks === undefined) {
          const source = editorHandle?.getDocument?.() || workingDoc;
          const found = source && window.FMDocModel?.findNode ? window.FMDocModel.findNode(source, nodeId) : null;
          blocks = found ? objectValue(found.node.props).blocks : undefined;
        }
        if (blocks !== undefined) return [{ op: 'node.set', node_id: nodeId, prop: 'props.blocks', value: clone(blocks) }];
        break;
      }
      case 'page.insert':
        if (command.page) return [{ op: 'page.insert', page: clone(command.page), ...(Number.isFinite(Number(command.index)) ? { index: Number(command.index) } : {}) }];
        break;
      case 'page.remove':
        if (pageId) return [{ op: 'page.remove', page_id: pageId }];
        break;
      case 'page.move':
        if (pageId) return [{ op: 'page.move', page_id: pageId, index: Number(command.index) || 0 }];
        break;
      case 'page.set':
        if (pageId && prop) return [{ op: 'page.set', page_id: pageId, prop, value: clone(command.value) }];
        break;
      default:
        // The command may already be a raw override op.
        if (OVERRIDE_OPS.includes(cleanText(command.op))) return [clone(command)];
        break;
    }
    // Fallback: whole-tree snapshot from the editor's working document.
    const doc = objectValue(editorHandle?.getDocument?.() || workingDoc);
    if (Array.isArray(doc.pages)) return [{ op: 'doc.set', prop: 'pages', value: clone(doc.pages) }];
    if (doc.root) return [{ op: 'doc.set', prop: 'root', value: clone(doc.root) }];
    return [];
  }

  function sameSetTarget(a, b){
    if (!a || !b || a.op !== b.op) return false;
    if (a.op === 'node.set') return a.node_id === b.node_id && a.prop === b.prop;
    if (a.op === 'page.set') return a.page_id === b.page_id && a.prop === b.prop;
    if (a.op === 'doc.set') return a.prop === b.prop;
    return false;
  }

  /** Collapse consecutive same-target set ops so the override log stays lean. */
  /**
   * A view made without a connection (docs/architecture/offline.md, "Documents"): the last resolved document
   * with the person's changes, where what the server computes is marked. Says so above the page.
   */
  function offlineViewNote(resolved){
    const offline = objectValue(objectValue(resolved).offline);
    if (offline.pending !== true) return null;
    const english = offline.made === true
      ? 'This document was made without a connection. Lines, totals and account figures appear when you reconnect.'
      : 'You are seeing this document as it was last calculated, with your changes. Figures with a dotted underline update when you reconnect.';
    const note = document.createElement('div');
    note.setAttribute('data-fmdx-offline-note', '');
    note.setAttribute('role', 'status');
    note.style.cssText = 'box-sizing:border-box;margin:8px auto;max-width:min(760px,calc(100% - 16px));padding:8px 12px;border-radius:8px;background:#fffbeb;color:#92400e;border:1px solid #fcd34d;font:500 13px/1.4 system-ui,sans-serif;display:flex;gap:8px;align-items:flex-start;position:relative;z-index:2';
    const icon = document.createElement('i');
    icon.className = 'fas fa-cloud-arrow-up';
    icon.style.marginTop = '2px';
    const text = document.createElement('span');
    text.textContent = globalThis.PlatformLanguage?.text?.('shared', offline.made === true ? 'offline_document_made_note' : 'offline_document_view_note', english) ?? english;
    note.append(icon, text);
    return note;
  }

  function collapseOps(ops){
    const out = [];
    for (const op of arrayValue(ops)) {
      if (!op) continue;
      if (out.length && sameSetTarget(out[out.length - 1], op)) out[out.length - 1] = op;
      else out.push(op);
    }
    return out;
  }

  // ---------------------------------------------------------- param fields
  function paramFieldHtml(key, def = {}, value, context = {}){
    const type = cleanText(def.type).toLowerCase() || 'string';
    const label = firstText(def.label, key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
    const req = def.required ? '<i class="req">*</i>' : '';
    const attrs = `data-param-key="${esc(key)}" data-param-type="${esc(type)}"`;
    const head = `<span>${esc(label)}${req}</span>`;
    if (type === 'entity') {
      const entity = cleanText(def.entity).toLowerCase();
      let display = 'Auto-filled';
      let icon = 'fa-link';
      if (entity === 'project') { display = firstText(context.project?.name, context.project?.title, context.project?.customer_name, 'This project'); icon = 'fa-diagram-project'; }
      else if (entity === 'contact' || entity === 'customer') { display = firstText(context.project?.customer_name, context.project?.customer?.name, 'Project customer'); icon = 'fa-user'; }
      return `<label class="fmdx-field">${head}<span class="fmdx-entity-chip" ${attrs} data-param-locked="1"><i class="fas ${esc(icon)}"></i>${esc(display)}</span></label>`;
    }
    if (isScopeItemsParam(key, def)) {
      // Rendered by the caller through mountScopeEditor into this container.
      return `<div class="fmdx-field wide">${head}<div data-scope-editor-for="${esc(key)}" ${attrs}></div></div>`;
    }
    if (type === 'boolean') {
      return `<label class="fmdx-check"><input type="checkbox" ${attrs} ${value === true ? 'checked' : ''}> ${esc(label)}${req}</label>`;
    }
    if (type === 'text' || type === 'address') {
      const text = type === 'address' && value && typeof value === 'object'
        ? firstText(value.formatted, [value.line1, value.line2, value.city, value.state, value.postal_code].filter(Boolean).join(', '))
        : cleanText(value);
      return `<label class="fmdx-field wide">${head}<textarea ${attrs} placeholder="${esc(def.placeholder || '')}">${esc(text)}</textarea></label>`;
    }
    if (type === 'select' || type === 'multi_select') {
      const options = arrayValue(def.options).map((opt) => {
        const v = typeof opt === 'object' ? firstText(opt.value, opt.id) : cleanText(opt);
        const l = typeof opt === 'object' ? firstText(opt.label, opt.value, opt.id) : cleanText(opt);
        const selected = type === 'multi_select' ? arrayValue(value).map(cleanText).includes(v) : cleanText(value) === v;
        return `<option value="${esc(v)}" ${selected ? 'selected' : ''}>${esc(l)}</option>`;
      }).join('');
      return `<label class="fmdx-field">${head}<select ${attrs} ${type === 'multi_select' ? 'multiple' : ''}><option value="">—</option>${options}</select></label>`;
    }
    if (type === 'currency') {
      const dollars = value === null || value === undefined || value === '' ? '' : (Number(value || 0) / 100).toFixed(2);
      return `<label class="fmdx-field">${head}<span class="fmdx-money"><input type="number" step="0.01" min="0" ${attrs} value="${esc(dollars)}" placeholder="0.00"></span></label>`;
    }
    if (type === 'number' || type === 'percent') {
      return `<label class="fmdx-field">${head}<input type="number" step="any" ${attrs} value="${value === null || value === undefined ? '' : esc(value)}"></label>`;
    }
    if (type === 'date') {
      return `<label class="fmdx-field">${head}<input type="date" ${attrs} value="${esc(cleanText(value).slice(0, 10))}"></label>`;
    }
    if (type === 'datetime') {
      return `<label class="fmdx-field">${head}<input type="datetime-local" ${attrs} value="${esc(cleanText(value).slice(0, 16))}"></label>`;
    }
    if (type === 'email' || type === 'phone') {
      return `<label class="fmdx-field">${head}<input type="${type === 'email' ? 'email' : 'tel'}" ${attrs} value="${esc(value)}"></label>`;
    }
    if (type === 'measurements' || type === 'payment_schedule' || type === 'media') {
      // Rich editors mounted by mountRichParamEditors(); the hidden textarea
      // keeps the JSON payload so collectParamValues() works unchanged. The
      // raw JSON stays reachable behind an "advanced" toggle.
      const json = value === null || value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      return `<div class="fmdx-field wide">${head}<div data-rich-param-for="${esc(key)}" data-rich-kind="${esc(type)}"></div><textarea ${attrs} data-param-json="1" class="fmdx-json-fallback" hidden spellcheck="false">${esc(json)}</textarea></div>`;
    }
    if (type === 'list' || type === 'object' || type === 'signature_request') {
      const json = value === null || value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      return `<label class="fmdx-field wide">${String(head)}<textarea ${String(attrs)} data-param-json="1" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_be0c75317a1197","JSON value") ?? "JSON value")}" spellcheck="false">${String(esc(json))}</textarea></label>`;
    }
    return `<label class="fmdx-field">${head}<input type="text" ${attrs} value="${esc(value)}" placeholder="${esc(def.placeholder || '')}"></label>`;
  }

  function collectParamValues(container, defs = {}, scopeEditors = new Map()){
    const values = {};
    container.querySelectorAll('[data-param-key]').forEach((el) => {
      const key = el.dataset.paramKey;
      if (!key || el.dataset.paramLocked === '1') return;
      if (scopeEditors.has(key)) { values[key] = scopeEditors.get(key).getItems(); return; }
      const type = cleanText(el.dataset.paramType).toLowerCase();
      if (el.type === 'checkbox') { values[key] = el.checked; return; }
      const raw = el.value;
      if (el.dataset.paramJson === '1') {
        const text = cleanText(raw);
        if (!text) { values[key] = null; return; }
        try { values[key] = JSON.parse(text); } catch (e) { values[key] = text; }
        return;
      }
      if (type === 'currency') { values[key] = cleanText(raw) === '' ? null : Math.round(Number(raw || 0) * 100); return; }
      if (type === 'number' || type === 'percent') { values[key] = cleanText(raw) === '' ? null : Number(raw); return; }
      if (type === 'multi_select' && el.tagName === 'SELECT') {
        values[key] = [...el.selectedOptions].map((opt) => opt.value).filter(Boolean);
        return;
      }
      values[key] = raw;
    });
    return values;
  }

  // ------------------------------------------------------ rich param editors
  // Structured UIs for measurements / payment_schedule / media params. Each
  // editor writes JSON into its hidden sibling textarea so collectParamValues
  // stays the single collection path; "Edit JSON" reveals the raw payload.

  function richParamState(holder){
    const field = holder.closest('.fmdx-field');
    const hidden = field?.querySelector('textarea[data-param-json]');
    const read = () => {
      const text = cleanText(hidden?.value);
      if (!text) return null;
      try { return JSON.parse(text); } catch (e) { return null; }
    };
    const write = (value) => {
      if (!hidden) return;
      hidden.value = value === null || value === undefined ? '' : JSON.stringify(value, null, 2);
    };
    return { field, hidden, read, write };
  }

  function richJsonToggleHtml(){
    return `<button type="button" class="fmdx-btn ghost tiny" data-rich-json-toggle><i class="fas fa-code"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_7a25664f092e7e"," Edit JSON") ?? " Edit JSON")}</button>`;
  }

  function bindRichJsonToggle(holder, state, rerender){
    holder.querySelector('[data-rich-json-toggle]')?.addEventListener('click', () => {
      const hidden = state.hidden;
      if (!hidden) return;
      const showing = !hidden.hidden;
      hidden.hidden = showing;
      if (showing) rerender();
    });
    state.hidden?.addEventListener('change', () => rerender());
  }

  function prettyKeyLabel(key){
    return cleanText(key).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function measurementSummaryChips(value){
    const chips = [];
    const source = objectValue(value);
    for (const [key, entry] of Object.entries(source)) {
      if (chips.length >= 14) { chips.push({ label: ((v0) => globalThis.PlatformLanguage?.text("documents","m_1d44c767357f4a",`+${v0} more`,{v0}) ?? `+${v0} more`)(Object.keys(source).length - 14), value: '' }); break; }
      if (entry === null || entry === undefined || entry === '') continue;
      if (typeof entry === 'number' || typeof entry === 'string' || typeof entry === 'boolean') {
        chips.push({ label: prettyKeyLabel(key), value: String(entry) });
      } else if (Array.isArray(entry)) {
        chips.push({ label: prettyKeyLabel(key), value: `${entry.length} ${entry.length === 1 ? 'entry' : 'entries'}` });
      } else if (typeof entry === 'object') {
        const numeric = Object.entries(entry).filter(([, v]) => typeof v === 'number').slice(0, 2);
        chips.push({ label: prettyKeyLabel(key), value: numeric.length ? numeric.map(([k, v]) => `${prettyKeyLabel(k)} ${v}`).join(' · ') : `${Object.keys(entry).length} fields` });
      }
    }
    return chips;
  }

  function projectMeasurements(projectObj){
    const p = objectValue(projectObj);
    return objectValue(p.measurements || p.data?.measurements || p.measurement_summary);
  }

  // Measurement keys the scope ACTUALLY needs: every formula_config token of
  // type "measurement" across the scope items (their children/variations),
  // plus — when the pricebook is loaded — the catalog item each row points at.
  function scopeMeasurementKeys(items){
    const keys = new Set();
    const pricebook = window.FirstMatePricebook;
    const addFromConfig = (config) => {
      arrayValue(objectValue(config).tokens).forEach((raw) => {
        const token = objectValue(raw);
        if (cleanText(token.type) === 'measurement' && cleanText(token.value)) keys.add(cleanText(token.value));
      });
    };
    const walk = (list) => arrayValue(list).forEach((raw) => {
      const item = objectValue(raw);
      addFromConfig(item.formula_config || item.formulaConfig);
      arrayValue(item.variations).forEach((variation) => addFromConfig(objectValue(variation).formula_config || objectValue(variation).formulaConfig));
      const ref = objectValue(item.pricebook_ref);
      const refId = firstText(ref.item_id, ref.catalog_item_id, ref.id);
      if (refId && pricebook?.getItem) {
        try {
          const pbItem = objectValue(pricebook.getItem(refId));
          addFromConfig(pbItem.formula_config || pbItem.formulaConfig);
        } catch (e) { /* pricebook not hydrated — formula keys from the item itself still count */ }
      }
      walk(item.children);
    });
    walk(items);
    return [...keys];
  }

  function measurementLabelFor(key){
    const pricebook = window.FirstMatePricebook;
    let fields = [];
    try { fields = arrayValue(pricebook?.formulaFields?.() || pricebook?.measurementFields); } catch (e) { fields = arrayValue(pricebook?.measurementFields); }
    return firstText(fields.find((field) => objectValue(field).key === key)?.label, prettyKeyLabel(key));
  }

  function mountMeasurementsParam(holder, context){
    const state = richParamState(holder);
    const render = () => {
      const value = state.read();
      const fromProject = projectMeasurements(context.project);
      const hasProject = Object.keys(fromProject).length > 0;
      // First open: the scope/project already defines the measurements — load
      // them automatically instead of asking for JSON.
      if ((value === null || (typeof value === 'object' && !Object.keys(objectValue(value)).length)) && hasProject) {
        state.write(fromProject);
        return render();
      }
      const current = objectValue(value);
      // Keys the scope's pricing formulas reference get first-class numeric
      // inputs; everything else keeps the summary chips + JSON fallback.
      const scopeItems = typeof context.getScopeItems === 'function' ? arrayValue(context.getScopeItems()) : [];
      const neededKeys = scopeMeasurementKeys(scopeItems);
      const missing = neededKeys.filter((key) => current[key] === undefined || current[key] === null || current[key] === '');
      const chips = measurementSummaryChips(
        Object.fromEntries(Object.entries(current).filter(([key]) => !neededKeys.includes(key)))
      );
      holder.innerHTML = `
        <div class="fmdx-rich-card">
          ${String(neededKeys.length ? `
            <p class="fmdx-data-hint" style="margin:0"><i class="fas fa-ruler-combined"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_77f0e7c9e9d01d"," These measurements drive this document’s line-item pricing:") ?? " These measurements drive this document’s line-item pricing:")}</p>
            <div class="fmdx-meas-grid">
              ${neededKeys.map((key) => {
                const filled = !(current[key] === undefined || current[key] === null || current[key] === '');
                return `
                  <label class="fmdx-meas-field ${filled ? '' : 'needed'}">
                    <span>${esc(measurementLabelFor(key))}</span>
                    <input type="number" step="any" min="0" data-measure-key="${esc(key)}" value="${filled ? esc(Number(current[key])) : ''}" placeholder="—">
                  </label>`;
              }).join('')}
            </div>
            ${missing.length ? `<p class="fmdx-meas-note"><i class="fas fa-triangle-exclamation"></i>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("documents","m_5d86a0fb6c1652",` ${v0} measurement${v1} still needed`,{v0,v1}) ?? ` ${v0} measurement${v1} still needed`)(missing.length,missing.length === 1 ? '' : 's')}</p>` : ''}` : '')}
          ${String(chips.length
            ? `<div class="fmdx-stat-grid">${chips.map((chip) => `<span class="fmdx-stat"><i>${esc(chip.label)}</i><b>${esc(chip.value)}</b></span>`).join('')}</div>`
            : (neededKeys.length ? '' : `<p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_ebfc9ac0d87754","No measurements yet. Load them from the project, or paste JSON.") ?? "No measurements yet. Load them from the project, or paste JSON.")}</p>`))}
          <div class="fmdx-rich-actions">
            <button type="button" class="fmdx-btn ghost tiny" data-measure-reload ${String(hasProject ? '' : 'disabled title="This project has no stored measurements yet"')}><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_641beeb7a2ff91"," Load from project") ?? " Load from project")}</button>
            ${String(chips.length || neededKeys.length ? `<button type="button" class="fmdx-btn ghost tiny" data-measure-clear><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_687e1653230514"," Clear") ?? " Clear")}</button>` : '')}
            ${String(richJsonToggleHtml())}
          </div>
        </div>`;
      holder.querySelectorAll('[data-measure-key]').forEach((input) => {
        input.addEventListener('change', () => {
          const next = objectValue(state.read());
          const key = input.dataset.measureKey;
          if (cleanText(input.value) === '') delete next[key];
          else next[key] = Number(input.value) || 0;
          state.write(Object.keys(next).length ? next : null);
          render();
        });
      });
      holder.querySelector('[data-measure-reload]')?.addEventListener('click', () => { state.write(projectMeasurements(context.project)); render(); });
      holder.querySelector('[data-measure-clear]')?.addEventListener('click', () => { state.write(null); render(); });
      bindRichJsonToggle(holder, state, render);
    };
    render();
    return { rerender: render };
  }

  const SCHEDULE_DUE_OPTIONS = [
    { value: 'on_signature', label: (globalThis.PlatformLanguage?.text("documents","m_59188fee8a4092","On signature") ?? "On signature") },
    { value: 'project_completion', label: (globalThis.PlatformLanguage?.text("documents","m_840d3d973229d1","On completion") ?? "On completion") },
    { value: 'on_invoice', label: (globalThis.PlatformLanguage?.text("documents","m_7e182460eb9a7a","When invoiced") ?? "When invoiced") },
    { value: 'on_date', label: (globalThis.PlatformLanguage?.text("documents","m_b05e5c3ce8a9f2","Specific date") ?? "Specific date") }
  ];

  function normalizeScheduleRow(row, index){
    const source = objectValue(row);
    const kind = cleanText(source.kind) === 'fixed' || Number(source.amount_cents) > 0 ? 'fixed' : 'percent';
    return {
      id: firstText(source.id, `sched_${index}_${Math.random().toString(36).slice(2, 7)}`),
      label: firstText(source.label, source.title, index === 0 ? 'Deposit' : 'Payment'),
      kind,
      percent: Number(source.percent ?? (Number(source.percent_bps) ? Number(source.percent_bps) / 100 : 0)) || 0,
      amount_cents: Math.round(Number(source.amount_cents) || 0),
      due_rule: firstText(source.due_rule, source.due, 'on_signature'),
      due_date: cleanText(source.due_date).slice(0, 10)
    };
  }

  function mountPaymentScheduleParam(holder, context){
    const state = richParamState(holder);
    const rows = arrayValue(state.read()).map(normalizeScheduleRow);
    const sync = () => state.write(rows.length ? rows : null);
    const render = () => {
      sync();
      const percentTotal = rows.filter((r) => r.kind === 'percent').reduce((acc, r) => acc + r.percent, 0);
      const fixedTotal = rows.filter((r) => r.kind === 'fixed').reduce((acc, r) => acc + r.amount_cents, 0);
      holder.innerHTML = `
        <div class="fmdx-rich-card">
          ${String(rows.length ? `
            <div class="fmdx-sched-rows">
              ${rows.map((row, index) => `
                <div class="fmdx-sched-row" data-sched-index="${index}">
                  <input type="text" data-sched-label placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_9fd79f4276d659","Label") ?? "Label")}" value="${esc(row.label)}">
                  <select data-sched-kind>
                    <option value="percent" ${row.kind === 'percent' ? 'selected' : ''}>%</option>
                    <option value="fixed" ${row.kind === 'fixed' ? 'selected' : ''}>$</option>
                  </select>
                  ${row.kind === 'percent'
                    ? `<input type="number" data-sched-amount min="0" max="100" step="0.5" value="${esc(row.percent)}">`
                    : `<input type="number" data-sched-amount min="0" step="0.01" value="${esc((row.amount_cents / 100).toFixed(2))}">`}
                  <select data-sched-due>
                    ${SCHEDULE_DUE_OPTIONS.map((opt) => `<option value="${esc(opt.value)}" ${row.due_rule === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`).join('')}
                  </select>
                  ${row.due_rule === 'on_date' ? `<input type="date" data-sched-date value="${esc(row.due_date)}">` : ''}
                  <button type="button" class="fmdx-icon-btn" data-sched-remove title="${(globalThis.PlatformLanguage?.htmlText("documents","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-trash"></i></button>
                </div>`).join('')}
            </div>
            <p class="fmdx-data-hint">${percentTotal ? `${percentTotal}% scheduled` : ''}${percentTotal && fixedTotal ? ' · ' : ''}${fixedTotal ? `$${(fixedTotal / 100).toFixed(2)} fixed` : ''}${percentTotal > 100 ? ' — over 100%' : ''}</p>`
            : `<p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_13991f0e0abcf7","No payment schedule. Add milestones, or use the quick preset.") ?? "No payment schedule. Add milestones, or use the quick preset.")}</p>`)}
          <div class="fmdx-rich-actions">
            <button type="button" class="fmdx-btn ghost tiny" data-sched-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_00a6dac3bb30c9"," Add milestone") ?? " Add milestone")}</button>
            ${String(rows.length ? '' : `<button type="button" class="fmdx-btn ghost tiny" data-sched-preset><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_e718d425696681"," 30% deposit / 70% completion") ?? " 30% deposit / 70% completion")}</button>`)}
            ${String(richJsonToggleHtml())}
          </div>
        </div>`;
      holder.querySelectorAll('.fmdx-sched-row').forEach((rowEl) => {
        const index = Number(rowEl.dataset.schedIndex);
        const row = rows[index];
        if (!row) return;
        rowEl.querySelector('[data-sched-label]')?.addEventListener('change', (e) => { row.label = cleanText(e.target.value) || row.label; sync(); });
        rowEl.querySelector('[data-sched-kind]')?.addEventListener('change', (e) => { row.kind = e.target.value === 'fixed' ? 'fixed' : 'percent'; render(); });
        rowEl.querySelector('[data-sched-amount]')?.addEventListener('change', (e) => {
          if (row.kind === 'percent') row.percent = Math.max(0, Number(e.target.value) || 0);
          else row.amount_cents = Math.max(0, Math.round(Number(e.target.value || 0) * 100));
          render();
        });
        rowEl.querySelector('[data-sched-due]')?.addEventListener('change', (e) => { row.due_rule = e.target.value; render(); });
        rowEl.querySelector('[data-sched-date]')?.addEventListener('change', (e) => { row.due_date = cleanText(e.target.value); sync(); });
        rowEl.querySelector('[data-sched-remove]')?.addEventListener('click', () => { rows.splice(index, 1); render(); });
      });
      holder.querySelector('[data-sched-add]')?.addEventListener('click', () => {
        rows.push(normalizeScheduleRow({ label: rows.length ? 'Payment' : 'Deposit', kind: 'percent', percent: rows.length ? 0 : 30 }, rows.length));
        render();
      });
      holder.querySelector('[data-sched-preset]')?.addEventListener('click', () => {
        rows.splice(0, rows.length,
          normalizeScheduleRow({ label: (globalThis.PlatformLanguage?.text("documents","m_894309a0cbf8a4","Deposit") ?? "Deposit"), kind: 'percent', percent: 30, due_rule: 'on_signature' }, 0),
          normalizeScheduleRow({ label: (globalThis.PlatformLanguage?.text("documents","m_eb3b751277fbeb","Final payment") ?? "Final payment"), kind: 'percent', percent: 70, due_rule: 'project_completion' }, 1));
        render();
      });
      bindRichJsonToggle(holder, state, render);
    };
    render();
  }

  function projectPhotoRefs(projectObj){
    const p = objectValue(projectObj);
    const photos = arrayValue(p.photos || p.data?.photos || p.media);
    return photos
      .map((photo) => objectValue(photo))
      .map((photo) => ({ media_id: firstText(photo.media_id, photo.id), label: firstText(photo.label, photo.file_name, '') }))
      .filter((photo) => photo.media_id);
  }

  function mountMediaParam(holder, context){
    const state = richParamState(holder);
    const render = () => {
      const value = objectValue(state.read());
      const selectedId = firstText(value.media_id, value.id);
      const photos = projectPhotoRefs(context.project).slice(0, 24);
      const thumbUrl = (mediaId) => window.PlatformAPI?.media?.thumbnailUrl?.(context.orgId, mediaId, 320) || '';
      holder.innerHTML = `
        <div class="fmdx-rich-card">
          ${photos.length ? `
            <div class="fmdx-photo-pick-grid">
              ${photos.map((photo) => `
                <button type="button" class="fmdx-photo-pick ${photo.media_id === selectedId ? 'active' : ''}" data-pick-media="${esc(photo.media_id)}" title="${esc(photo.label)}">
                  <img src="${esc(thumbUrl(photo.media_id))}" alt="${esc(photo.label || 'Project photo')}" loading="lazy">
                  ${photo.media_id === selectedId ? '<i class="fas fa-circle-check"></i>' : ''}
                </button>`).join('')}
            </div>`
            : `<p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_5a86caef245f9c","No project photos yet — upload photos to the project to pick one here.") ?? "No project photos yet — upload photos to the project to pick one here.")}</p>`}
          <div class="fmdx-rich-actions">
            ${selectedId ? `<button type="button" class="fmdx-btn ghost tiny" data-pick-clear><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f4875af91310b6"," Remove selection") ?? " Remove selection")}</button>` : ''}
            ${richJsonToggleHtml()}
          </div>
        </div>`;
      holder.querySelectorAll('[data-pick-media]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.write({ media_id: btn.dataset.pickMedia, variant: 'display' });
          render();
        });
      });
      holder.querySelector('[data-pick-clear]')?.addEventListener('click', () => { state.write(null); render(); });
      bindRichJsonToggle(holder, state, render);
    };
    render();
  }

  /** Mount structured editors for every rich param container in the form.
   *  Returns a Map of param key → handle ({ rerender }) where available. */
  function mountRichParamEditors(container, context = {}){
    const handles = new Map();
    container.querySelectorAll('[data-rich-param-for]').forEach((holder) => {
      const kind = cleanText(holder.dataset.richKind);
      const key = cleanText(holder.dataset.richParamFor);
      if (kind === 'measurements') handles.set(key, mountMeasurementsParam(holder, context));
      else if (kind === 'payment_schedule') mountPaymentScheduleParam(holder, context);
      else if (kind === 'media') mountMediaParam(holder, context);
    });
    return handles;
  }

  // =========================================================================
  // App mount
  // =========================================================================
  function mountDocumentsTab(context = {}){
    ensureStyles();

    const root = context.roots?.main || context.panelRoot || context.root;
    if (!root) return { destroy(){} };

    // Embedded service mode (Docs-tab consolidation): when the host mounts us
    // with params.embed = { enabled:true, ... }, this module renders NO list of
    // its own — the unified Docs tab (apps/docs/project.js) owns the browsing
    // surface and drives the create wizard / editor through the embed API
    // handed to embed.onReady. The doc screen (editor/workflow) still renders
    // into our root; the host shows/hides that root via onDocScreen/onListView.
    const embed = objectValue(objectValue(context.params).embed);
    const embedded = embed.enabled === true;

    // Readable text on primary buttons: resolve the org primary from the
    // mounted context (portal/theme variables) and publish --fmdx-on-primary.
    syncOnPrimaryVar(root);

    const state = {
      destroyed: false,
      active: context.active !== false,
      view: 'list',                    // 'list' | 'editor'
      returnTo: null,                  // { onFinish, docId, armed }: the host that started a document takes the person back (finishDocumentReturn)
      flowDocIds: new Set(),           // documents being built here and not yet left: made here, or opened on their steps (syncDetailsTrayHold, GP-100, GP-358)
      trayRelease: null,               // the project window's release while that flow holds its details tray
      docs: [],
      loading: false,
      loadError: null,
      loaded: false,
      catalog: null,                  // { widgets, types, themes, fonts }
      departmentContext: {},
      departmentId: "",
      templates: null,                // cached templates list
      pickerData: null,               // { catalog, templates, pinSettings, typeSettings }: New document's first step, kept so it paints at once (FM-572)
      pickerLoading: null,            // the load of pickerData in flight
      pickerWrites: 0,                // pins and types saved since: a load started before one does not replace what was saved
      // editor state
      doc: null,                      // current instance record
      resolved: null,                 // latest /resolve payload
      working: null,                  // { definition, fromTemplate } — overrides applied to the template
      editorHandle: null,
      workingDoc: null,               // latest editor document (dirty copy)
      baseOverrides: [],              // overrides already persisted on the instance
      pendingOps: [],                 // accumulated command→override ops not yet PATCHed
      dirty: false,
      saving: false,
      saveTimer: 0,
      saveFailures: 0,
      saveState: 'idle',              // idle|dirty|saving|saved|error|conflict
      // A phone opens documents on the page; the Data tray covers it, so it starts closed there.
      dataPanelOpen: !isPhone(),
      previewCleanup: null,
      // workflow view (contracts §8)
      docWorkflow: null,              // { definition, state } for the open doc (null = none)
      workflowHandle: null,           // FMDocWorkflow mount handle
      workflowWrites: { params: {}, outputs: {} },
      previewTyped: new Map(),         // params answered since the preview's last server resolve (localWorkflowPreview, GP-168)
      previewLast: null,               // that resolve: the definition, scope and widget data the local preview starts from
      workflowFlushTimer: 0,
      workflowFlushing: null,
      // unified document screen (one top bar for BOTH views)
      docView: 'editor',              // 'editor' | 'workflow' — sub-mode of view 'editor'
      editorLoaded: false,            // editor canvas resolved + mounted at least once
      editorLoading: false,
      workflowTouched: false,         // workflow wrote data since the editor last resolved
      pieceCatalog: null,             // cached scope-template piece vocabulary
      pieceCatalogAll: null,          // every scope template, before the company's kinds of work filter it (GP-245)
      cardTotalCents: null            // live total from the last resolve (rail doc card)
    };

    // ====================================================== back control
    // The phone's back control walks what is on screen, newest first (FM-579): a dialog closes, Preview closes,
    // "Edit manually" closes, the layout editor goes back to the steps, a step goes to the one before it, and the
    // first step leaves the document for the list. One history entry each (Portal.navigation.steps, FM-554), so
    // Android's back and iOS's swipe never leave for another project tab while a document is open.
    // A host that keeps its own back history (the document setup's first proposal, FM-614: embed.history false) walks
    // this screen's steps itself (workflowPosition / workflowBack).
    const backHistory = embedded && embed.history === false ? null : window.Portal?.navigation?.steps?.({ onBack: (count) => {
      for (let n = 0; n < count && !state.destroyed; n += 1) if (!pressBack()) break;
      syncBack();
    } }) || null;
    // The layout editor goes back to the steps when "Back to steps" would (updateModeToggle).
    const stepsBehindEditor = () => !!state.docWorkflow && !isReadOnlyStatus(state.doc?.status);
    function docBackDepth(){
      if (state.view === 'proposal_builder') return 1;
      if (state.view !== 'editor') return 0;
      const steps = state.workflowHandle?.position?.();
      const onSteps = steps ? steps.index + 1 : 1;
      if (state.docView === 'workflow') return onSteps;
      return stepsBehindEditor() ? onSteps + 1 : 1;
    }
    function syncBack(){
      if (!backHistory || state.destroyed) return;
      backHistory.depth(openModals.length + (state.previewCleanup ? 1 : 0) + docBackDepth());
    }
    /** One back press: true when something went back. */
    function pressBack(){
      const modal = openModals[openModals.length - 1];
      if (modal) { modal.dismiss(); return true; }
      if (state.previewCleanup) { state.previewCleanup(); return true; }
      // The agentic workspace steps back through its own conversation first on a phone (GP-366); from its top it closes.
      if (state.view === 'proposal_builder') { if (state.proposalBuilder?.back?.()) return true; closeProposalBuilder(); return true; }
      if (state.view !== 'editor') return false;
      if (state.docView === 'editor' && stepsBehindEditor()) { setDocView('workflow'); return true; }
      if (state.docView === 'workflow' && state.workflowHandle?.position?.().index > 0) { state.workflowHandle.back(); return true; }
      closeDocScreen();
      return true;
    }
    modalWatchers.add(syncBack);

    const orgId = () => firstText(context.orgId, window.Portal?.cfg?.userOrgId, window.__APP?.userOrgId, window.__APP?.orgId);
    const project = () => context.project || context.activeProject || context.host?.getProject?.() || {};
    const projectId = () => firstText(project()?.id, project()?.platform_project_id, context.projectId, context.entityId);
    const api = () => window.DocumentsAPI;

    function capabilityEnabled(key){
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null;
      if (caps?.effective_by_key && Object.prototype.hasOwnProperty.call(caps.effective_by_key, key)) return caps.effective_by_key[key] === true;
      return objectValue(state.catalog?.capabilities)[key] === true;
    }

    // Create under the project when we have one, standalone otherwise
    // (doc-first flows attach the document to a project later via PATCH).
    function createDocumentRecord(body = {}){
      const pid = projectId();
      return (pid
        ? api().documents.createForProject(orgId(), pid, body)
        : api().documents.createStandalone(orgId(), body)
      ).then((res) => {
        const created = objectValue(objectValue(res).document || objectValue(res).doc || res);
        const id = cleanText(created.id);
        if (id) state.flowDocIds.add(id);
        // The host hears of every document made here (the Docs tab files it in the open folder, GP-272).
        if (id && embedded) { try { embed.onDocumentCreated?.(created); } catch (error) { console.warn('Host could not take the new document', error); } }
        return res;
      });
    }
    function rememberStandaloneDoc(doc){
      if (projectId() || !doc?.id) return;
      const index = state.docs.findIndex((entry) => cleanText(entry.id) === cleanText(doc.id));
      if (index >= 0) state.docs[index] = doc;
      else state.docs.push(doc);
      if (embedded) embed.onDocsChanged?.(state.docs);
    }

    // Unlock-to-designer gate: honor the capability registry when it exposes a
    // matching node; when the capability can't be read at all, allow (contract
    // §5: gate on capability if you can read it, else allow).
    function designerAllowed(){
      return capabilityEnabled('documents.designer_profile');
    }

    function hasPermission(key){
      const permissions = objectValue(context.permissions);
      return permissions[key] === true || (permissions[key] !== false && permissions['*'] === true);
    }

    // Effective edit policy: the template's edit_policy rails, with the unlock
    // escalation additionally gated on this user's capability/permission.
    function editPolicyFor(definition){
      const policy = objectValue(objectValue(definition).edit_policy);
      const unlock = objectValue(policy.unlock);
      let allowed = unlock.allowed !== false && designerAllowed();
      const permission = firstText(unlock.permission);
      if (allowed && permission && !hasPermission(permission)) allowed = false;
      const base = firstText(policy.base_profile, 'document');
      return {
        ...policy,
        features: {
          ...objectValue(policy.features),
          widget_insert: arrayValue(state.catalog?.widgets).map((widget) => firstText(widget.id, widget.widget_id)).filter(Boolean),
          ...(capabilityEnabled('documents.advanced_definition_editing') ? {} : { bind_edit: false })
        },
        base_profile: base,
        max_profile: allowed ? firstText(policy.max_profile, 'designer') : base,
        unlock: { ...unlock, allowed }
      };
    }

    function projectContacts(){
      const p = project();
      const contacts = arrayValue(p.contacts)
        .filter((c) => c && (c.email || c.name || c.phone))
        .map((c, index) => ({
          name: firstText(c.name, `Contact ${index + 1}`),
          email: cleanText(c.email),
          phone: cleanText(c.phone),
          role: firstText(c.role, 'customer'),
          primary: c.primary === true || (index === 0 && !arrayValue(p.contacts).some((x) => x?.primary === true))
        }));
      if (contacts.length) return contacts;
      const name = firstText(p.customer_name, p.customer?.name);
      const email = firstText(p.customer_email, p.primary_contact_email, p.customer?.email);
      if (name || email) return [{ name: name || 'Customer', email, phone: cleanText(p.customer_phone), role: 'customer', primary: true }];
      return [];
    }

    function primaryContact(){
      const contacts = projectContacts();
      const primary = contacts.find((c) => c.primary) || contacts[0] || {};
      return { name: firstText(primary.name), email: firstText(primary.email) };
    }

    // ------------------------------------------------------------- loading
    async function loadCatalog(force = false){
      if (state.catalog && !force) return state.catalog;
      try {
        const res = await api().catalog.get(orgId());
        const data = objectValue(res.catalog) && Object.keys(objectValue(res.catalog)).length ? res.catalog : res;
        state.catalog = {
          widgets: arrayValue(data.widgets),
          types: arrayValue(data.types),
          themes: arrayValue(data.themes),
          fonts: arrayValue(data.fonts),
          params: objectValue(data.params),
          capabilities: objectValue(data.capabilities)
        };
      } catch (error) {
        state.catalog = state.catalog || { widgets: [], types: [], themes: [], fonts: [], params: {}, capabilities: {} };
        console.warn('Documents catalog unavailable', error);
      }
      return state.catalog;
    }

    async function loadDocs(options = {}){
      if (!api()) { state.loadError = { missing: true }; render(); return; }
      // Standalone mode (doc-first flows, no project yet): there is no server
      // list to fetch — the instance only knows the documents it created this
      // session (rememberStandaloneDoc).
      if (!projectId()) {
        state.loading = false;
        state.loaded = true;
        state.loadError = null;
        if (!state.destroyed) render();
        if (!state.destroyed && embedded) embed.onDocsChanged?.(state.docs);
        return;
      }
      state.loading = true;
      if (options.silent !== true) render();
      try {
        const res = await api().documents.listForProject(orgId(), projectId(), { department_id: state.departmentId });
        state.departmentContext = objectValue(res.department_context);
        state.docs = arrayValue(res.documents || res.items).map((doc) => objectValue(doc));
        state.loadError = null;
        state.loaded = true;
      } catch (error) {
        state.loadError = error;
        state.docs = [];
      } finally {
        state.loading = false;
        if (!state.destroyed) render();
        if (!state.destroyed && embedded) embed.onDocsChanged?.(state.docs);
      }
    }

    async function loadTemplates(force = false){
      if (state.templates && !force) return state.templates;
      try {
        const res = await api().templates.list(orgId());
        state.departmentContext = objectValue(res.department_context);
        state.templates = arrayValue(res.templates || res.items).map(objectValue);
      } catch (error) {
        state.templates = [];
        console.warn('Document templates unavailable', error);
      }
      return state.templates;
    }

    /**
     * What New document's first step shows: the catalog, the templates, the
     * organization's pins and its document types. It is warmed when the tab
     * boots and kept, so the picker paints at once; every open refreshes it
     * behind the picker (FM-572). One load at a time.
     */
    function loadPickerData(){
      if (state.pickerLoading) return state.pickerLoading;
      const writes = state.pickerWrites;
      const run = Promise.all([loadCatalog(), loadTemplates(true), api().documents.settings(orgId(), 'default').catch(() => ({})), api().documents.types(orgId()).catch(() => ({}))])
        .then(([catalog, templates, pinSettings, typeSettings]) => {
          const value = { catalog, templates, pinSettings, typeSettings };
          if (writes === state.pickerWrites || !state.pickerData) state.pickerData = value;
          return value;
        })
        .finally(() => { if (state.pickerLoading === run) state.pickerLoading = null; });
      state.pickerLoading = run;
      return run;
    }

    async function templateDefinition(template){
      if (!template) return null;
      if (objectValue(template.definition).pages || objectValue(template.definition).root) return template.definition;
      try {
        const version = Number(template.current_version || 0);
        if (version > 0) {
          const res = await api().templates.version(orgId(), template.id, version);
          const record = objectValue(res.version || res.template_version || res);
          if (objectValue(record.definition).pages || objectValue(record.definition).root) return record.definition;
        }
      } catch (error) { console.warn('Template version unavailable', error); }
      return null;
    }

    // -------------------------------------------------------------- render
    function render(){
      if (state.destroyed) return;
      // A background refresh must not take the opening screen away.
      if (state.openingDoc && state.view !== 'editor' && root.querySelector('[data-fmdx-opening]')) return;
      // The proposal builder draws itself (GP-317).
      if (state.view === 'proposal_builder') return;
      if (state.view === 'editor') {
        renderDocScreen();
        return;
      }
      if (embedded) {
        // The Docs tab renders the list — clear our surface and let the host
        // bring its gallery back.
        root.innerHTML = '';
        embed.onListView?.();
        return;
      }
      renderList();
    }

    function renderList(){
      const docs = state.docs.filter((doc) => cleanText(doc.status).toLowerCase() !== 'void');
      root.innerHTML = `
        <div class="fmdx-shell">
          <header class="fmdx-top">
            <div class="fmdx-top-title">
              <strong><i class="fas fa-file-signature" style="color:var(--fmdx-primary)"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fab6ec5986f912"," Documents") ?? " Documents")}</strong>
              <span>${String(docs.length ? `${docs.length} document${docs.length === 1 ? '' : 's'} on this project` : 'Proposals, contracts, invoices & more')}</span>
            </div>
            <div class="fmdx-top-actions">
              ${state.departmentContext.show_selector ? `<select class="fmdx-input" style="width:auto;max-width:180px" aria-label="${esc(state.departmentContext.department_label || 'Department')}" data-fmdx-department><option value="">${esc('All available ' + (state.departmentContext.departments_label || 'departments'))}</option>${arrayValue(state.departmentContext.departments).map(d => `<option value="${esc(d.id)}" ${state.departmentId === d.id ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select>` : ''}
              ${String(capabilityEnabled('documents.ingestion') ? `<label class="fmdx-btn fmdx-upload-btn"><i class="fas fa-arrow-up-from-bracket"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_9ca9dace4f122f"," Upload") ?? " Upload")}<input type="file" data-fmdx-upload accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,application/pdf,image/*" multiple></label>` : '')}
              <button type="button" class="fmdx-btn primary" data-fmdx-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_7754e23bbfc088"," New document") ?? " New document")}</button>
            </div>
          </header>
          <div class="fmdx-body" data-fmdx-list></div>
        </div>`;
      root.querySelector('[data-fmdx-department]')?.addEventListener('change', event => { state.departmentId = event.target.value; loadDocs({ silent:true }); });
      const listEl = root.querySelector('[data-fmdx-list]');
      if (state.loading && !state.loaded) {
        listEl.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_34768a8382fa48","Loading documents") ?? "Loading documents")}</strong></div>`;
      } else if (state.loadError?.missing || !api()) {
        listEl.innerHTML = `<div class="fmdx-state"><i class="fas fa-plug-circle-xmark"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ba70ff7085cae0","Documents service unavailable") ?? "Documents service unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_4643897f23dcba","The documents API client is not loaded for this session.") ?? "The documents API client is not loaded for this session.")}</span></div>`;
      } else if (state.loadError) {
        listEl.innerHTML = `<div class="fmdx-state"><i class="fas fa-cloud-bolt"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_3c874fe4c55ac0","Couldn’t load documents") ?? "Couldn’t load documents")}</strong><span>${String(esc(errorMessage(state.loadError, '')))}</span><button type="button" class="fmdx-btn" data-fmdx-retry><i class="fas fa-rotate-right"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button></div>`;
        listEl.querySelector('[data-fmdx-retry]')?.addEventListener('click', () => loadDocs());
      } else if (!docs.length) {
        listEl.innerHTML = `<div class="fmdx-state"><i class="fas fa-file-medical"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_23a05531a1d864","No documents yet") ?? "No documents yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_85443b85cda373","Create a document from an approved template.") ?? "Create a document from an approved template.")}</span><button type="button" class="fmdx-btn primary" data-fmdx-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_7754e23bbfc088"," New document") ?? " New document")}</button></div>`;
        listEl.querySelector('[data-fmdx-empty-new]')?.addEventListener('click', () => openCreateModal());
      } else {
        listEl.innerHTML = `<div class="fmdx-doc-list">${docs.map(docRowHtml).join('')}</div>`;
        bindListRows(listEl);
      }
      root.querySelector('[data-fmdx-new]')?.addEventListener('click', () => openCreateModal());
      if (projectId()) {
        const launch = document.createElement('button'); launch.type = 'button'; launch.className = 'fmdx-btn'; launch.textContent = (globalThis.PlatformLanguage?.text("documents","m_abe699167c0dad","Documents & workflows") ?? "Documents & workflows");
        launch.onclick = async () => { try { const { openModuleInstances } = await import('/libraries/apps/documents/program-panel.js'); await openModuleInstances(orgId(), projectId()); } catch(error) { showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"),errorMessage(error),false); } };
        root.querySelector('[data-fmdx-new]')?.before(launch);
      }
      root.querySelector('[data-fmdx-upload]')?.addEventListener('change', (event) => {
        uploadFiles(event.target.files);
        event.target.value = '';
      });
    }

    function docRowHtml(doc){
      const meta = typeMeta(doc.document_type, state.catalog?.types);
      const pdf = objectValue(doc.pdf);
      const pageCount = Number(pdf.page_count || doc.page_count || 0);
      const needsReview = cleanText(doc.status).toLowerCase() === 'needs_review' || objectValue(doc.ingestion).needs_review === true;
      const uploaded = cleanText(doc.source).toLowerCase() === 'uploaded';
      const updated = firstText(doc.updated_at, doc.created_at);
      const totalCents = docTotalCents(doc);
      const readOnly = isReadOnlyStatus(doc.status);
      const metaBits = [
        `<span class="fmdx-badge" style="--fmdx-doc-color:${esc(meta.color)}">${esc(meta.label)}</span>`,
        uploaded ? `<span class="fmdx-badge" style="--fmdx-doc-color:#b54708"><i class="fas fa-arrow-up-from-bracket"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_303e8fa1e345f5"," Uploaded") ?? " Uploaded")}</span>` : '',
        needsReview && cleanText(doc.status).toLowerCase() !== 'needs_review' ? `<span class="fmdx-chip needs_review">${(globalThis.PlatformLanguage?.htmlText("documents","m_00c9ae159a1656","Needs review") ?? "Needs review")}</span>` : '',
        updated ? `<span><i class="far fa-clock"></i> ${esc(timeAgo(updated))}</span>` : '',
        pageCount ? `<span><i class="far fa-file"></i>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("documents","m_01f08ac1f4370c",` ${v0} page${v1}`,{v0,v1}) ?? ` ${v0} page${v1}`)(pageCount,pageCount === 1 ? '' : 's')}</span>` : '',
        pdf.latest_media_id ? `<span><i class="far fa-file-pdf"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fffdbbba28616b"," PDF ready") ?? " PDF ready")}</span>` : ''
      ].filter(Boolean).join('');
      return `
        <div class="fmdx-doc-row" data-doc-id="${String(esc(doc.id))}" style="--fmdx-doc-color:${String(esc(meta.color))}">
          <span class="fmdx-doc-icon"><i class="fas ${String(esc(meta.icon))}"></i></span>
          <div class="fmdx-doc-main" data-doc-open title="${(globalThis.PlatformLanguage?.htmlText("documents","m_c25cc66b28cc9d","Open") ?? "Open")}">
            <strong>${String(esc(firstText(doc.title, meta.label)))}</strong>
            <div class="fmdx-doc-meta">${String(metaBits)}</div>
          </div>
          ${String(totalCents ? `<span class="fmdx-doc-total">${esc(moneyFromCents(totalCents))}</span>` : '')}
          ${String(progressChip(doc))}
          <div class="fmdx-doc-actions">
            <button type="button" class="fmdx-btn" data-doc-open-btn><i class="fas ${String(readOnly ? 'fa-eye' : 'fa-pen')}"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c47557fbf9d3f5"," Open") ?? " Open")}</button>
            <button type="button" class="fmdx-icon-btn" data-doc-preview title="${(globalThis.PlatformLanguage?.htmlText("documents","m_afff48796c3165","Preview") ?? "Preview")}"><i class="fas fa-eye"></i></button>
            <button type="button" class="fmdx-icon-btn" data-doc-send title="${(globalThis.PlatformLanguage?.htmlText("documents","m_c23a056552a09f","Send") ?? "Send")}"><i class="fas fa-paper-plane"></i></button>
            <button type="button" class="fmdx-icon-btn" data-doc-pdf title="${(globalThis.PlatformLanguage?.htmlText("documents","m_4944e59816b60a","Download PDF") ?? "Download PDF")}"><i class="fas fa-file-pdf"></i></button>
            ${!readOnly && cleanText(doc.status) === 'draft' ? '<button type="button" class="fmdx-icon-btn" data-doc-tags title="Document tags"><i class="fas fa-tags"></i></button>' : ''}<button type="button" class="fmdx-icon-btn" data-doc-duplicate title="${(globalThis.PlatformLanguage?.htmlText("documents","m_24fc1d3519ef6a","Duplicate") ?? "Duplicate")}"><i class="fas fa-copy"></i></button>
            ${String(readOnly ? '' : `<button type="button" class="fmdx-icon-btn danger" data-doc-archive title="${(globalThis.PlatformLanguage?.htmlText("documents","m_ce16922c5208b8","Void") ?? "Void")}"><i class="fas fa-ban"></i></button>`)}
          </div>
        </div>`;
    }

    function bindListRows(listEl){
      listEl.querySelectorAll('[data-doc-id]').forEach((row) => {
        const doc = state.docs.find((d) => cleanText(d.id) === row.dataset.docId);
        if (!doc) return;
        const openDoc = cleanText(doc.source).toLowerCase() === 'uploaded' ? () => openUploadReview(doc) : () => openEditor(doc);
        row.querySelector('[data-doc-open]')?.addEventListener('click', openDoc);
        row.querySelector('[data-doc-open-btn]')?.addEventListener('click', openDoc);
        row.querySelector('[data-doc-preview]')?.addEventListener('click', () => openPreview(doc));
        row.querySelector('[data-doc-send]')?.addEventListener('click', () => openSendModal(doc));
        row.querySelector('[data-doc-pdf]')?.addEventListener('click', (event) => downloadPdf(doc, event.currentTarget));
        row.querySelector('[data-doc-tags]')?.addEventListener('click', async () => { try { const { openTagManager } = await import(new URL('./tag-manager.js', SCRIPT_URL).href); await openTagManager(orgId(), { tags:arrayValue(doc.tags), save:async tags => { await api().documents.patch(orgId(),doc.id,{tags,expected_revision:doc.revision}); await loadDocs({silent:true}); } }); } catch(error) { showToast('Document tags',errorMessage(error),false); } });
        row.querySelector('[data-doc-duplicate]')?.addEventListener('click', (event) => duplicateDoc(doc, event.currentTarget));
        row.querySelector('[data-doc-archive]')?.addEventListener('click', () => archiveDoc(doc));
      });
    }

    // Duplicate = a fresh draft with the same type/template/params/theme.
    async function duplicateDoc(doc, button){
      if (button) button.disabled = true;
      try {
        const res = await createDocumentRecord({
          document_type: cleanText(doc.document_type) || 'generic',
          template_id: firstText(objectValue(doc.template_ref).template_id) || undefined,
          workflow_id: firstText(objectValue(doc.workflow_ref).workflow_id) || undefined,
          title: ((v0) => globalThis.PlatformLanguage?.text("documents","m_69a8e411deda5e",`${v0} (copy)`,{v0}) ?? `${v0} (copy)`)(firstText(doc.title, 'Document')),
          tags: arrayValue(doc.tags),
          params: clone(objectValue(doc.params)),
          // A copy in the same organization keeps what the original pins: its template version, theme version and
          // branding version (v1/documents/style-pins.ts).
          ...(Number(objectValue(doc.template_ref).version) > 0 ? { template_version: Number(objectValue(doc.template_ref).version) } : {}),
          ...(doc.theme_ref ? { theme_ref: clone(doc.theme_ref) } : {}),
          ...(objectValue(doc.branding_ref).branding_id ? { branding_ref: clone(doc.branding_ref) } : {})
        });
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_2e37959a7fa632","Draft copy created.") ?? "Draft copy created."), true);
        rememberStandaloneDoc(objectValue(res.document || res.doc || res));
        await loadDocs({ silent: true });
        openEditor(objectValue(res.document || res.doc || res));
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not duplicate the document.'), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    // -------------------------------------------------------------- upload
    // The ingest endpoint takes JSON { file_name, content_type, data_base64 }
    // (ingestDocumentSchema) — NOT multipart.
    function fileToBase64(file){
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '');
        reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
        reader.readAsDataURL(file);
      });
    }

    async function uploadFiles(files){
      const list = [...(files || [])].filter(Boolean);
      if (!list.length || !api()?.ingestion?.upload) return;
      for (const file of list) {
        try {
          showToast((globalThis.PlatformLanguage?.text("documents","m_7bad5a46bb7de0","Uploading") ?? "Uploading"), ((v0) => globalThis.PlatformLanguage?.text("documents","m_f80ba48928c5d6",`Uploading ${v0}…`,{v0}) ?? `Uploading ${v0}…`)(file.name), true);
          await api().ingestion.upload(orgId(), {
            file_name: file.name,
            content_type: cleanText(file.type) || undefined,
            data_base64: await fileToBase64(file),
            project_id: projectId(),
            title: file.name
          });
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_eba695c553b0b3","Upload failed") ?? "Upload failed"), errorMessage(error, `Could not upload ${file.name}.`), false);
        }
      }
      await loadDocs({ silent: true });
    }

    // ------------------------------------------- paper upload review screen
    const UPLOAD_FIELD_TYPES = [
      ['string', 'Short text'], ['text', 'Long text'], ['number', 'Number'],
      ['currency', 'Money'], ['date', 'Date'], ['boolean', 'Yes / no'],
      ['email', 'Email'], ['phone', 'Phone']
    ];

    function uploadFieldInputHtml(key, def, value){
      const type = cleanText(def.type) || 'string';
      const id = `upf_${key}`;
      if (type === 'boolean') {
        return `<select class="fmdx-input" id="${String(esc(id))}" data-upload-field="${String(esc(key))}"><option value=""></option><option value="true" ${String(value === true ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_549ccd0e27a3d4","Yes") ?? "Yes")}</option><option value="false" ${String(value === false ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_2f0222913078f4","No") ?? "No")}</option></select>`;
      }
      if (type === 'text') {
        return `<textarea class="fmdx-input" id="${esc(id)}" data-upload-field="${esc(key)}" rows="3">${esc(cleanText(value))}</textarea>`;
      }
      const inputType = type === 'currency' || type === 'number' || type === 'percent' ? 'number'
        : type === 'date' ? 'date' : type === 'email' ? 'email' : type === 'phone' ? 'tel' : 'text';
      const display = type === 'currency'
        ? (Number(value) > 0 ? (Number(value) / 100).toFixed(2) : '')
        : (value === undefined || value === null ? '' : String(value));
      return `<input class="fmdx-input" id="${esc(id)}" type="${inputType}" ${type === 'currency' ? 'step="0.01" placeholder="0.00"' : ''} data-upload-field="${esc(key)}" value="${esc(display)}">`;
    }

    function uploadFieldValue(el, def){
      const type = cleanText(def.type) || 'string';
      const raw = cleanText(el.value);
      if (raw === '') return undefined;
      if (type === 'boolean') return raw === 'true';
      if (type === 'currency') return Math.round(Number(raw) * 100) || 0;
      if (type === 'number' || type === 'percent') return Number(raw);
      return raw;
    }

    /** Review + confirm screen for paper uploads: original file beside the
     *  agent-extracted fields, signature verdicts, and manual field editing. */
    async function openUploadReview(docRecord){
      let doc = objectValue(docRecord);
      try {
        const detail = await api().documents.get(orgId(), doc.id);
        doc = objectValue(detail.document || detail);
      } catch (error) { /* render with what we have */ }
      const modal = openModal(`<h2><i class="fas fa-file-import"></i> <span data-upload-title-label>${(globalThis.PlatformLanguage?.htmlText("documents","m_3baf296daabc9e","Review paper upload") ?? "Review paper upload")}</span></h2><div data-upload-body></div>`, { className: 'wide' });
      const body = modal.el.querySelector('[data-upload-body]');
      const ingestion = objectValue(doc.ingestion);
      const extraction = objectValue(ingestion.extraction);
      const local = {
        paramDefs: clone(objectValue(doc.param_defs)),
        outputDefs: clone(objectValue(doc.output_defs)),
        params: clone(objectValue(doc.params)),
        outputs: clone(objectValue(doc.outputs)),
        verdicts: {} // output key -> true (signed) / false (not signed)
      };
      Object.entries(local.outputDefs).forEach(([key, def]) => {
        if (cleanText(objectValue(def).type) !== 'signature') return;
        local.verdicts[key] = !!objectValue(local.outputs[key]).signer_name || !!objectValue(local.outputs[key]).text;
      });
      const mediaUrl = ingestion.media_id && window.PlatformAPI?.media?.fileUrl
        ? window.PlatformAPI.media.fileUrl(orgId(), ingestion.media_id)
        : '';
      const isImage = cleanText(ingestion.content_type).startsWith('image/');
      const reviewed = cleanText(doc.status) !== 'needs_review';

      function collectFields(){
        const params = {};
        body.querySelectorAll('[data-upload-field]').forEach((el) => {
          const key = el.dataset.uploadField;
          const def = objectValue(local.paramDefs[key]);
          const value = uploadFieldValue(el, def);
          if (value !== undefined) params[key] = value;
        });
        return params;
      }

      function outputsPayload(){
        const outputs = {};
        Object.entries(local.verdicts).forEach(([key, signed]) => {
          if (!signed) { outputs[key] = null; return; }
          const stored = objectValue(local.outputs[key]);
          const name = cleanText(body.querySelector(`[data-upload-signer="${key}"]`)?.value) || cleanText(stored.signer_name || stored.text);
          const date = cleanText(body.querySelector(`[data-upload-signdate="${key}"]`)?.value) || cleanText(stored.signed_at);
          outputs[key] = { type: 'wet_ink', signer_name: name, text: name, ...(date ? { signed_at: date } : {}) };
        });
        return outputs;
      }

      function renderReview(){
        const warnings = arrayValue(extraction.warnings).map(cleanText).filter(Boolean);
        const confidence = Number(ingestion.confidence || 0);
        const simpleDefs = Object.entries(local.paramDefs).filter(([, def]) => !['entity', 'list', 'object', 'media', 'measurements', 'payment_schedule', 'signature_request'].includes(cleanText(objectValue(def).type)));
        const signatureDefs = Object.entries(local.outputDefs).filter(([, def]) => cleanText(objectValue(def).type) === 'signature');
        body.innerHTML = `
          <div style="display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap">
            <div style="flex:1 1 320px;min-width:280px">
              <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_80c06f8c43b553","Original file") ?? "Original file")}</p>
              ${String(mediaUrl
                ? (isImage
                  ? `<a href="${esc(mediaUrl)}" target="_blank" rel="noopener"><img src="${esc(mediaUrl)}" alt="${(globalThis.PlatformLanguage?.htmlText("documents","m_813b8ed311685d","Uploaded document") ?? "Uploaded document")}" style="max-width:100%;border:1px solid var(--fmdx-border,#d0d5dd);border-radius:10px"></a>`
                  : `<iframe src="${esc(mediaUrl)}" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_813b8ed311685d","Uploaded document") ?? "Uploaded document")}" style="width:100%;height:420px;border:1px solid var(--fmdx-border,#d0d5dd);border-radius:10px;background:#fff"></iframe>`)
                : `<div class="fmdx-state" style="min-height:120px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_a455a7684d29a0","The original file preview is unavailable.") ?? "The original file preview is unavailable.")}</span></div>`)}
              ${String(mediaUrl ? `<a class="fmdx-btn" style="margin-top:8px" href="${esc(mediaUrl)}" target="_blank" rel="noopener"><i class="fas fa-arrow-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fec4097d4bf7d9"," Open original") ?? " Open original")}</a>` : '')}
              <p class="fmdx-section-label" style="margin-top:14px">${(globalThis.PlatformLanguage?.htmlText("documents","m_5e3ecdbdf50134","Extraction") ?? "Extraction")}</p>
              <small style="color:#667085;display:block;line-height:1.5">
                ${String(cleanText(extraction.method) === 'heuristic_filename' ? 'Automatic extraction was unavailable — fill the fields manually.' : `The agent read this document${confidence ? ` (confidence ${(confidence * 100).toFixed(0)}%)` : ''}. Review every field before confirming.`)}
                ${String(cleanText(extraction.notes) ? `<br>${esc(cleanText(extraction.notes))}` : '')}
              </small>
              ${String(warnings.length ? `<div class="fmdx-state" style="min-height:0;padding:10px 12px;margin-top:8px;text-align:left"><small style="color:#b54708">${warnings.map((w) => `<i class="fas fa-triangle-exclamation"></i> ${esc(w)}`).join('<br>')}</small></div>` : '')}
            </div>
            <div style="flex:1 1 360px;min-width:300px">
              <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_29dbd3d8b69f55","Title") ?? "Title")}</span><input class="fmdx-input" data-upload-title value="${String(esc(firstText(doc.title, 'Uploaded document')))}"></label>
              <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_3fb0ccaf330e5c","Fields") ?? "Fields")}</p>
              ${String(simpleDefs.length ? simpleDefs.map(([key, def]) => `
                <label class="fmdx-field"><span>${esc(firstText(objectValue(def).label, key))}${objectValue(def).required === true ? ' *' : ''}</span>${uploadFieldInputHtml(key, objectValue(def), local.params[key])}</label>`).join('')
                : `<small style="color:#667085">${(globalThis.PlatformLanguage?.htmlText("documents","m_bca8cdb5e1c6ee","No fields yet — add the ones this contract should capture.") ?? "No fields yet — add the ones this contract should capture.")}</small>`)}
              <button type="button" class="fmdx-btn" data-upload-add-field style="margin-top:6px"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_d20af8e8ec43c2"," Add field") ?? " Add field")}</button>
              <p class="fmdx-section-label" style="margin-top:14px">${(globalThis.PlatformLanguage?.htmlText("documents","m_3f44e36c22a79e","Signatures") ?? "Signatures")}</p>
              ${String(signatureDefs.length ? signatureDefs.map(([key, defValue]) => {
                const def = objectValue(defValue);
                const stored = objectValue(local.outputs[key]);
                const signed = local.verdicts[key] === true;
                return `
                <div class="fmdx-state" style="min-height:0;padding:10px 12px;margin-bottom:8px;text-align:left" data-upload-signature="${esc(key)}">
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                    <strong style="flex:1">${esc(firstText(def.label, key))}${def.required === true ? ' *' : ''}</strong>
                    <label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="upsig_${esc(key)}" value="signed" ${signed ? 'checked' : ''} data-upload-verdict="${esc(key)}">${(globalThis.PlatformLanguage?.htmlText("documents","m_190d905262b4b5"," Signed on paper") ?? " Signed on paper")}</label>
                    <label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="upsig_${esc(key)}" value="unsigned" ${signed ? '' : 'checked'} data-upload-verdict="${esc(key)}">${(globalThis.PlatformLanguage?.htmlText("documents","m_538911e46eb471"," Not signed") ?? " Not signed")}</label>
                  </div>
                  <div style="display:${signed ? 'flex' : 'none'};gap:8px;margin-top:8px;flex-wrap:wrap" data-upload-signature-detail="${esc(key)}">
                    <input class="fmdx-input" style="flex:2;min-width:160px" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_460ba393b619a1","Signer name") ?? "Signer name")}" data-upload-signer="${esc(key)}" value="${esc(cleanText(stored.signer_name || stored.text))}">
                    <input class="fmdx-input" style="flex:1;min-width:130px" type="date" data-upload-signdate="${esc(key)}" value="${esc(cleanText(stored.signed_at).slice(0, 10))}">
                  </div>
                </div>`;
              }).join('') : `<small style="color:#667085">${(globalThis.PlatformLanguage?.htmlText("documents","m_76cc5b3407a65a","This document has no signature fields.") ?? "This document has no signature fields.")}</small>`)}
            </div>
          </div>
          <div class="fmdx-modal-foot" style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="fmdx-btn" data-upload-save><i class="fas fa-floppy-disk"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f1adbc86bd9029"," Save fields") ?? " Save fields")}</button>
            <button type="button" class="fmdx-btn" data-upload-save-template><i class="fas fa-clone"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c43329c1c5cfe4"," Save as upload template") ?? " Save as upload template")}</button>
            <span style="flex:1"></span>
            ${String(reviewed ? '' : `<p>${(globalThis.PlatformLanguage?.htmlText("documents","m_289c753b1afcdf","By confirming, you attest that you inspected the original upload and every signature you mark as present appears on that original. Imported signatures are recorded as your review, not as signatures collected online.") ?? "By confirming, you attest that you inspected the original upload and every signature you mark as present appears on that original. Imported signatures are recorded as your review, not as signatures collected online.")}</p><button type="button" class="fmdx-btn primary" data-upload-confirm><i class="fas fa-circle-check"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_a213af3a6be2cc"," Confirm &amp; apply") ?? " Confirm &amp; apply")}</button>`)}
          </div>`;

        body.querySelectorAll('[data-upload-verdict]').forEach((input) => input.addEventListener('change', () => {
          const key = input.dataset.uploadVerdict;
          local.verdicts[key] = input.value === 'signed' && input.checked ? true : (input.value === 'unsigned' && input.checked ? false : local.verdicts[key]);
          const detail = body.querySelector(`[data-upload-signature-detail="${key}"]`);
          if (detail) detail.style.display = local.verdicts[key] ? 'flex' : 'none';
        }));

        body.querySelector('[data-upload-add-field]')?.addEventListener('click', () => {
          const label = window.prompt((globalThis.PlatformLanguage?.text("documents","m_f586d38bd38fdc","Field label (e.g. \"Shingle color\")") ?? "Field label (e.g. \"Shingle color\")"));
          if (!cleanText(label)) return;
          const typeChoice = window.prompt(`Field type — one of: ${UPLOAD_FIELD_TYPES.map(([id]) => id).join(', ')}`, 'string');
          const type = UPLOAD_FIELD_TYPES.some(([id]) => id === cleanText(typeChoice)) ? cleanText(typeChoice) : 'string';
          const key = cleanText(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || `field_${Object.keys(local.paramDefs).length + 1}`;
          local.params = { ...local.params, ...collectFields() };
          local.paramDefs[key] = { type, label: cleanText(label) };
          renderReview();
        });

        body.querySelector('[data-upload-save]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const res = await api().ingestion.updateFields(orgId(), doc.id, {
              title: cleanText(body.querySelector('[data-upload-title]')?.value),
              param_defs: local.paramDefs,
              output_defs: local.outputDefs,
              params: collectFields()
            });
            doc = objectValue(res.document || doc);
            local.params = clone(objectValue(doc.params));
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_942fb578458377","Fields saved.") ?? "Fields saved."), true);
            await loadDocs({ silent: true });
          } catch (error) {
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not save the fields.'), false);
          } finally {
            button.disabled = false;
          }
        });

        body.querySelector('[data-upload-save-template]')?.addEventListener('click', async (event) => {
          const name = window.prompt((globalThis.PlatformLanguage?.text("documents","m_c4b7cbfdc9b700","Template name") ?? "Template name"), `${firstText(doc.title, 'Contract')} — Paper Upload`);
          if (!cleanText(name)) return;
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await api().ingestion.updateFields(orgId(), doc.id, { param_defs: local.paramDefs, output_defs: local.outputDefs, params: collectFields() });
            await api().ingestion.saveTemplateFromDocument(orgId(), doc.id, { name: cleanText(name) });
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), ((v0) => globalThis.PlatformLanguage?.text("documents","m_a8bc20de6951b7",`"${v0}" saved — future paper uploads can start from it.`,{v0}) ?? `"${v0}" saved — future paper uploads can start from it.`)(cleanText(name)), true);
          } catch (error) {
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not save the template.'), false);
          } finally {
            button.disabled = false;
          }
        });

        body.querySelector('[data-upload-confirm]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Confirming…';
          try {
            const res = await api().ingestion.confirm(orgId(), doc.id, {
              title: cleanText(body.querySelector('[data-upload-title]')?.value),
              param_defs: local.paramDefs,
              output_defs: local.outputDefs,
              params: collectFields(),
              outputs: outputsPayload(),
              attest_original_signatures: true
            });
            const updated = objectValue(res.document);
            const status = cleanText(updated.status);
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), ['signed', 'completed'].includes(status) ? 'Confirmed — the signed contract is now on record.' : 'Confirmed — the upload is now a live document.', true);
            modal.close();
            await loadDocs({ silent: true });
          } catch (error) {
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not confirm this upload.'), false);
            button.disabled = false;
            button.innerHTML = '<i class="fas fa-circle-check"></i> Confirm &amp; apply';
          }
        });
      }
      renderReview();
    }

    /** Paper-upload create path: pick a file, ingest (optionally against an
     *  upload template), then open the review screen. */
    function startPaperUpload(templateId, documentTypeHint, onDone){
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*';
      picker.addEventListener('change', async () => {
        const file = picker.files && picker.files[0];
        if (!file) return;
        try {
          showToast((globalThis.PlatformLanguage?.text("documents","m_7bad5a46bb7de0","Uploading") ?? "Uploading"), ((v0) => globalThis.PlatformLanguage?.text("documents","m_2449cfb5bcb8a3",`Reading ${v0}…`,{v0}) ?? `Reading ${v0}…`)(file.name), true);
          const res = await api().ingestion.upload(orgId(), {
            file_name: file.name,
            content_type: cleanText(file.type) || undefined,
            data_base64: await fileToBase64(file),
            project_id: projectId(),
            ...(templateId ? { template_id: templateId } : {}),
            ...(documentTypeHint ? { document_type: documentTypeHint } : {})
          });
          await loadDocs({ silent: true });
          onDone?.();
          openUploadReview(objectValue(res.document));
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_eba695c553b0b3","Upload failed") ?? "Upload failed"), errorMessage(error, `Could not upload ${file.name}.`), false);
        }
      });
      picker.click();
    }

    /** Scan paper with the camera (documents.scanner). The PDF goes through the same paper intake as an upload
     *  when the organization has document ingestion, otherwise into the project's files (the Docs tab's own upload
     *  when it opened us). Without the scanner library, the file picker as before. New document offers it on a
     *  phone as Scan (GP-273; FM-562 had taken it out). */
    async function startDocumentScan(templateId, documentTypeHint, { onAddFiles = null, onDone = null } = {}){
      const scanner = await ensureDocumentScanner();
      if (!scanner) { startPaperUpload(templateId, documentTypeHint, onDone); return; }
      onDone?.();
      let review = null;
      await scanner.open({
        subtitle: firstText(project().name, project().customer_name),
        save: async (file) => {
          if (capabilityEnabled('documents.ingestion')) {
            const res = await api().ingestion.upload(orgId(), {
              file_name: file.name,
              content_type: 'application/pdf',
              data_base64: await fileToBase64(file),
              project_id: projectId(),
              ...(templateId ? { template_id: templateId } : {}),
              ...(documentTypeHint ? { document_type: documentTypeHint } : {})
            });
            review = objectValue(res.document);
            await loadDocs({ silent: true });
            return review;
          }
          // The host has already said what went wrong; throwing keeps the pages so Save can be tried again.
          if (typeof onAddFiles === 'function') {
            if ((await onAddFiles([file]))?.saved !== true) throw new Error('The scan could not be saved. Try again.');
            return file;
          }
          if (projectId() && window.PlatformAPI?.projectDocuments?.upload) {
            await window.PlatformAPI.projectDocuments.upload(orgId(), projectId(), file, { title: file.name, document_type: 'document' });
            await loadDocs({ silent: true });
            return file;
          }
          throw new Error('Save the project before scanning documents into it.');
        }
      }).catch((error) => {
        console.warn('Document scanner failed', error);
        showToast('Scan paper', errorMessage(error, 'The camera could not be opened.'), false);
      });
      if (review?.id) openUploadReview(review);
    }

    // DELETE on an instance voids it server-side (lifecycle §10.3) — the
    // record survives, customers just can't open it any more.
    async function archiveDoc(doc){
      const prompt = `Void "${firstText(doc.title, 'this document')}"? Customers will no longer be able to open it.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().documents.archive(orgId(), doc.id);
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_6c96383ec2b19d","Document voided.") ?? "Document voided."), true);
        await loadDocs({ silent: true });
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not void the document.'), false);
      }
    }

    // ==================================================== workflow view (§8)
    // The stepper runtime (doc-workflow) renders the document's attached
    // workflow full-screen with a live preview. Persistence stays exactly the
    // Data-panel contract: params PATCH the instance, outputs go through
    // recordOutput, step state POSTs to /workflow/state — every call
    // defensive because the backend routes are being built in parallel.

    function setDeepValue(target, path, value){
      const parts = cleanText(path).split('.').filter(Boolean);
      if (!parts.length) return;
      let cursor = target;
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (cursor[parts[i]] === null || typeof cursor[parts[i]] !== 'object') cursor[parts[i]] = {};
        cursor = cursor[parts[i]];
      }
      cursor[parts[parts.length - 1]] = value;
    }

    /** Accepts every plausible response shape and returns { definition, state }
     *  when a definition with steps is present — otherwise null. */
    function normalizeWorkflowRecord(res){
      const source = objectValue(res);
      let definition = null;
      for (const candidate of [source.workflow, source.definition, source]) {
        const value = objectValue(candidate);
        if (arrayValue(value.steps).length) { definition = value; break; }
        if (arrayValue(objectValue(value.definition).steps).length) { definition = objectValue(value.definition); break; }
      }
      if (!definition) return null;
      const stepState = objectValue(source.state || source.workflow_state || objectValue(source.workflow).state);
      return { definition, state: stepState };
    }

    /** The workflow attached to the open instance — clean null when the route
     *  is missing (backend built in parallel) or nothing is attached. */
    async function loadDocWorkflow(){
      state.docWorkflow = null;
      updateModeToggle();
      if (!state.doc?.id || typeof api()?.documents?.workflow !== 'function') return null;
      try {
        state.docWorkflow = normalizeWorkflowRecord(await api().documents.workflow(orgId(), state.doc.id));
      } catch (error) {
        state.docWorkflow = null; // 404/501 → no workflow, keep the old flow
      }
      if (!state.destroyed) updateModeToggle();
      return state.docWorkflow;
    }

    /** [Workflow | Editor] segmented control in the unified top bar. The
     *  workflow segment (and therefore the whole toggle) is hidden when the
     *  instance has no attached workflow or is locked read-only. */
    function updateModeToggle(){
      syncBack();
      const toggle = root.querySelector('[data-fmdx-mode-toggle]');
      if (!toggle) return;
      // A document with steps opens on them; this is the way back after "Edit manually".
      toggle.hidden = !state.docWorkflow || isReadOnlyStatus(state.doc?.status) || state.docView !== 'editor';
    }

    // Debounced write-through: params.* accumulate into one PATCH, outputs.*
    // go through recordOutput (falling back to a PATCH on older backends).
    function setWorkflowSaveState(mode){
      // The unified top bar has ONE save-state element shared by both views.
      const el = root.querySelector('[data-fmdx-save-state]');
      if (!el) return;
      const map = {
        idle: ['', ''],
        dirty: ['dirty', 'Unsaved changes'],
        saving: ['saving', 'Saving…'],
        saved: ['saved', 'Saved'],
        error: ['error', 'Save failed — retrying']
      };
      const [cls, text] = map[mode] || map.idle;
      el.className = `fmdx-save-state ${cls}`;
      el.innerHTML = text ? `<i class="fas ${mode === 'saving' ? 'fa-circle-notch fa-spin' : (mode === 'saved' ? 'fa-check' : 'fa-circle')}"></i> ${esc(text)}` : '';
    }

    function queueWorkflowWrite(path, value){
      const target = cleanText(path);
      if (!target) return;
      if (target.startsWith('outputs.') && value?.__signing) return flushWorkflowWrites().then(async () => {
        const res = await api().documents.recordOutput(orgId(), state.doc.id, target.slice(8), { value });
        if (res.document) state.doc = res.document;
        return true;
      });
      state.workflowTouched = true; // editor view must re-resolve on switch
      if (target.startsWith('outputs.')) state.workflowWrites.outputs[target.slice('outputs.'.length)] = clone(value);
      else {
        state.workflowWrites.params[target.replace(/^params\./, '')] = clone(value);
        state.previewTyped.set(target.replace(/^params\./, ''), clone(value));
      }
      clearTimeout(state.workflowFlushTimer);
      state.workflowFlushTimer = setTimeout(() => { flushWorkflowWrites(); }, 900);
      setWorkflowSaveState('dirty');
    }

    async function flushWorkflowWrites(){
      clearTimeout(state.workflowFlushTimer);
      state.workflowFlushTimer = 0;
      if (state.workflowFlushing) { try { await state.workflowFlushing; } catch (e) {} }
      const paramEntries = Object.entries(state.workflowWrites.params);
      const outputEntries = Object.entries(state.workflowWrites.outputs);
      if ((!paramEntries.length && !outputEntries.length) || !state.doc?.id) return;
      state.workflowWrites = { params: {}, outputs: {} };
      const run = (async () => {
        setWorkflowSaveState('saving');
        let failed = false;
        if (paramEntries.length) {
          try {
            const merged = clone(objectValue(state.doc.params));
            paramEntries.forEach(([key, value]) => setDeepValue(merged, key, value));
            const res = await api().documents.patch(orgId(), state.doc.id, { params: merged });
            const updated = objectValue(res.document || res.doc);
            state.doc = updated.id ? { ...state.doc, ...updated } : { ...state.doc, params: merged };
          } catch (error) {
            failed = true;
            paramEntries.forEach(([key, value]) => {
              if (!(key in state.workflowWrites.params)) state.workflowWrites.params[key] = value;
            });
          }
        }
        for (const [key, value] of outputEntries) {
          try {
            await api().documents.recordOutput(orgId(), state.doc.id, key, { value, source: 'workflow' });
            state.doc = { ...state.doc, outputs: { ...objectValue(state.doc.outputs), [key]: value } };
          } catch (error) {
            try {
              const res = await api().documents.patch(orgId(), state.doc.id, { outputs: { ...objectValue(state.doc.outputs), [key]: value } });
              const updated = objectValue(res.document || res.doc);
              state.doc = updated.id ? { ...state.doc, ...updated } : { ...state.doc, outputs: { ...objectValue(state.doc.outputs), [key]: value } };
            } catch (patchError) {
              failed = true;
              if (!(key in state.workflowWrites.outputs)) state.workflowWrites.outputs[key] = value;
            }
          }
        }
        if (failed) {
          setWorkflowSaveState('error');
          clearTimeout(state.workflowFlushTimer);
          state.workflowFlushTimer = setTimeout(() => { flushWorkflowWrites(); }, 4000);
        } else {
          setWorkflowSaveState('saved');
          renderDocCard(); // variant labels/slots may have changed
        }
      })();
      state.workflowFlushing = run;
      try { await run; } finally { state.workflowFlushing = null; }
    }

    function persistWorkflowStepState(stepState){
      if (state.docWorkflow) state.docWorkflow.state = { ...objectValue(state.docWorkflow.state), ...objectValue(stepState) };
      if (!state.doc?.id || typeof api()?.documents?.workflowState !== 'function') return;
      api().documents.workflowState(orgId(), state.doc.id, objectValue(stepState))
        .then((res) => {
          // Completing a step may generate documents server-side
          // (generate_document items) — pull the fresh outputs back into the
          // stepper so their cards flip from "will generate" to a live link.
          const updated = objectValue(res?.document);
          if (!updated.id) return;
          const before = JSON.stringify(objectValue(state.doc?.outputs));
          state.doc = { ...state.doc, ...updated };
          const after = JSON.stringify(objectValue(updated.outputs));
          if (before !== after) {
            try { state.workflowHandle?.refresh?.({ outputs: clone(objectValue(updated.outputs)) }); } catch (e) {}
            loadDocs({ silent: true });
          }
        })
        .catch(() => { /* route may not exist yet — local state still advances */ });
    }

    // Piece vocabulary: the org's scope templates via PlatformAPI.scopes.list
    // — the SAME source the legacy proposal builder maps into its
    // "What are we doing?" cards (loadProposalScopeTemplates). Fallback: the
    // legacy module's built-in defaults.
    /** The kinds of work the company said it does (the company.services answer, GP-245). */
    function loadWorkKinds(){
      if (!state.workKinds) state.workKinds = Promise.resolve(window.PlatformAPI?.publication?.read?.(orgId(), { provider: 'company-profile', export: 'profile', target: { scope: 'organization', organizationId: orgId() } }))
        .then((result) => { const read = result?.result ?? result; return arrayValue((read?.value ?? read)?.work_kinds).map(cleanText).filter(Boolean); })
        .catch(() => { state.workKinds = null; return []; });
      return state.workKinds;
    }

    async function loadPieceCatalog(){
      if (Array.isArray(state.pieceCatalog) && state.pieceCatalog.length) return state.pieceCatalog;
      const branchId = firstText(
        window.Portal?.branchModules?.currentBranchId?.(),
        window.__APP?.userBranchId,
        project()?.branch_id,
        'default'
      );
      // Only the work the company said it does (the company.services answer, GP-245): company-profile/profile.ts
      // offeredForWorkKinds does the same for the Operations setups.
      const offered = (pieces) => offeredForWorkKinds(pieces, workKinds);
      const workKinds = await loadWorkKinds();
      try {
        if (window.PlatformAPI?.scopes?.list) {
          const res = await window.PlatformAPI.scopes.list(orgId(), branchId, {});
          const templates = arrayValue(res?.templates).map((record) => {
            const rec = objectValue(record);
            const definition = objectValue(rec.definition && typeof rec.definition === 'object' ? rec.definition : rec);
            return {
              id: firstText(rec.id, definition.id),
              name: firstText(rec.name, definition.name, 'Project Piece'),
              description: firstText(rec.description, definition.description),
              icon: firstText(rec.icon, definition.icon, 'fa-diagram-project'),
              color: firstText(rec.color, definition.color),
              // The kinds of work it is measured as (a structure added by hand asks for these).
              measurement_schema_ids: arrayValue(definition.measurement_schema_ids || rec.measurement_schema_ids).map(cleanText).filter(Boolean),
              enabled: rec.enabled !== false
            };
          }).filter((template) => template.id && template.enabled);
          if (templates.length) {
            state.pieceCatalogAll = templates;
            state.pieceCatalog = offered(templates);
            return state.pieceCatalog;
          }
        }
      } catch (error) {
        console.warn('Scope templates unavailable — using the built-in piece list', error);
      }
      state.pieceCatalogAll = FALLBACK_PIECE_CATALOG.map((piece) => ({ ...piece }));
      state.pieceCatalog = offered(state.pieceCatalogAll);
      return state.pieceCatalog;
    }

    // ---- ordering measurements from a proposal (GP-19)
    // A measurements step that asks for what a FirstMeasure roof report measures (its loader's keys) offers the
    // project's own order workflow while the project has none: the same order form and map, in another document of
    // this project (FirstMateProjectLayout.frame) inside a dialog. Once the order is placed the project window that
    // holds this document takes the ordered record (host.adoptProject), so it never saves over the order.
    function firstMeasureMeasures(keys){
      let known = [];
      try { known = Object.keys(objectValue(window.FirstMeasureAPI?.roofMeasurements?.normalize?.({}))); } catch (e) { known = []; }
      return arrayValue(keys).map(cleanText).some((key) => key && key !== 'wastePercent' && (known.length ? known.includes(key) : /(Squares|Lf|Ea)$/.test(key)));
    }
    function hostProject(){
      const current = objectValue(context.host?.getProject?.());
      return firstText(current.id) && firstText(current.id) === projectId() ? current : objectValue(project());
    }
    function canOrderProjectMeasurements(keys){
      const host = context.host;
      if (!host || typeof host.canOrderMeasurements !== 'function' || typeof host.adoptProject !== 'function') return false;
      if (typeof window.FirstMateProjectLayout?.frame !== 'function' || !firstText(objectValue(host.getProject?.()).id)) return false;
      try { return host.canOrderMeasurements() === true && firstMeasureMeasures(keys); } catch (e) { return false; }
    }
    function projectMeasurementsOrdered(){
      const order = objectValue(context.host?.getReportOrderState?.());
      return order.ordered === true && !['cancelled', 'rejected_no_coverage'].includes(cleanText(order.status));
    }
    /** Resolves true once an order was placed (the dialog has closed by then), false when it closed without one. */
    function orderProjectMeasurements(){
      const host = context.host;
      const current = objectValue(host?.getProject?.());
      const id = firstText(current.id);
      if (!id || typeof window.FirstMateProjectLayout?.frame !== 'function') return Promise.resolve(false);
      return new Promise((resolve) => {
        let placed = null;
        let pane = null;
        let closing = false;
        const title = globalThis.PlatformLanguage?.text('documents', 'order_measurements_title', 'Order measurements') ?? 'Order measurements';
        const onKey = (event) => {
          // Escape here closes this dialog, not the project window behind it.
          if (event.key !== 'Escape' || closing) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          modal.close();
        };
        const modal = openModal(`
          <h2>${esc(title)}</h2>
          <div class="fmdx-order-pane" data-order-pane></div>`, {
          className: 'fmdx-order-modal',
          dismissable: false,
          onClose: () => {
            if (closing) return;
            closing = true;
            window.removeEventListener('keydown', onKey, true);
            pane?.remove();
            // The step reads the project again once this window holds the ordered record.
            Promise.resolve().then(() => (placed ? host.adoptProject(placed) : null))
              .catch((error) => console.warn('The ordered project could not be taken into this window', error))
              .then(() => resolve(!!placed));
          }
        });
        window.addEventListener('keydown', onKey, true);
        const sameProject = (record) => [record.id, record.platform_project_id, record.base_project_id].some((value) => cleanText(value) === id);
        // The order form saves the ordered project as it finishes: close once that save has gone, never mid-request.
        const closeAfterSave = (child) => {
          const started = Date.now();
          const wait = () => {
            let saving = false;
            try { saving = child.Portal?.ProjectStore?.hasPendingSave?.(id) === true; } catch (e) { saving = false; }
            if (saving && Date.now() - started < 10000) { setTimeout(wait, 150); return; }
            modal.close();
          };
          setTimeout(wait, 150);
        };
        try {
          pane = window.FirstMateProjectLayout.frame(modal.body.querySelector('[data-order-pane]'), {
            project: current,
            tab: 'map',
            options: { workflow: 'report' },
            label: title,
            loading: globalThis.PlatformLanguage?.text('documents', 'order_measurements_opening', 'Opening the order form…') ?? 'Opening the order form…',
            onReady: (child) => child.addEventListener('fm:projects:optimistic-update', (event) => {
              const record = objectValue(event.detail?.project);
              if (placed || cleanText(record.workflow_state) !== 'measurement_ordered' || !sameProject(record)) return;
              placed = JSON.parse(JSON.stringify(record));
              closeAfterSave(child);
            }),
            // The order form closed itself (its own close or Escape).
            onClosed: () => modal.close()
          });
        } catch (error) {
          console.warn('The measurement order could not be opened', error);
          modal.close();
        }
      });
    }

    // ------------------------------------------------ payments (GP-26)
    // Whether this organization can take a proposal's payments online: the
    // server's readiness answer (payments/readiness.ts), which the customer
    // portal's Pay follows too. Payment terms and Review & send say where the
    // deposit is paid and lead to setup, as Money's Take a payment does.
    // Unknown (the read failed) is null: nothing is shown for it.
    function paymentsHostWindow(){
      let target = window;
      try { while (target.parent !== target && target.parent.Portal?.appSetup) target = target.parent; } catch (_) { /* foreign parent */ }
      return target;
    }
    async function paymentsStatus({ fresh = false } = {}){
      const id = orgId();
      if (!fresh && state.paymentsStatus?.orgId === id) return state.paymentsStatus.value;
      const api = window.PaymentsAPI || paymentsHostWindow().PaymentsAPI;
      if (!id || typeof api?.intake?.readiness !== 'function') return null;
      try {
        const readiness = objectValue(objectValue(await api.intake.readiness(id)).readiness);
        if (typeof readiness.ready !== 'boolean') return null;
        const host = paymentsHostWindow();
        const reason = firstText(readiness.reason);
        const value = {
          ready: readiness.ready,
          reason,
          // Not started: setup is the next step. Applied: it is waiting on review (or paused).
          can_set_up: !readiness.ready && ['online_processing_off', 'no_merchant_account'].includes(reason)
            && ((host.Portal?.util?.hasPerm || window.Portal?.util?.hasPerm)?.('manage_company_settings') === true || hasPermission('manage_company_settings'))
            && !!(host.Portal?.appSetup?.has?.('platform.money') || host.FirstMatePaymentsSetup?.open)
        };
        state.paymentsStatus = { orgId: id, value };
        return value;
      } catch (_) {
        return null;
      }
    }
    /** Opens payment setup in the portal around the project window; resolves once it closes (or could not open). */
    function setUpPayments(){
      const host = paymentsHostWindow();
      return new Promise((resolve) => {
        let done = false;
        const finish = () => { if (done) return; done = true; host.removeEventListener('fm:payments-setup-updated', finish); state.paymentsStatus = null; resolve(true); };
        host.addEventListener('fm:payments-setup-updated', finish);
        const setup = host.Portal?.appSetup?.has?.('platform.money') ? host.Portal.appSetup.run('platform.money') : host.FirstMatePaymentsSetup?.open?.();
        Promise.resolve(setup).then((opened) => { if (opened === false) finish(); }, finish);
      });
    }

    function workflowServices(){
      const pricebook = pricebookModule();
      return {
        api: { signing: { organizationId: orgId(), documentId: state.doc?.id } },
        // Native step-1 vocabulary (piece_select cards).
        pieceCatalog: () => loadPieceCatalog(),
        // A workflow's own pieces (one proposal for every trade): the ones for work the company does.
        offeredPieces: async (pieces) => offeredForWorkKinds(arrayValue(pieces), await loadWorkKinds()),
        // Ordering them when the project has none (GP-19, above).
        canOrderMeasurements: ({ keys } = {}) => canOrderProjectMeasurements(keys),
        orderMeasurements: () => orderProjectMeasurements(),
        // Payment terms and Review & send: can the customer pay online, and the way to set it up (GP-26, above).
        paymentsStatus: (options) => paymentsStatus(options),
        setUpPayments: () => setUpPayments(),
        measurementsOrdered: () => projectMeasurementsOrdered(),
        // The project's selected measurement dataset (FirstMeasure report or
        // an import), flattened to { key: number } for the measurements item.
        projectMeasurements: async () => {
          const projectId = firstText(state.doc?.project_id, project()?.id);
          if (!projectId) return { values: {}, source: '' };
          const numbers = (source) => {
            const values = {};
            Object.entries(objectValue(source)).forEach(([key, value]) => { if (typeof value === 'number' && Number.isFinite(value)) values[key] = value; });
            return values;
          };
          const loader = window.FirstMeasureAPI?.roofMeasurements;
          if (!loader?.load) {
            const result = objectValue(await window.PlatformAPI.publication.measurements(orgId(), projectId));
            const values = {};
            Object.entries(objectValue(objectValue(result.value).measurements)).forEach(([key, entry]) => {
              const value = Number(objectValue(entry).value);
              if (Number.isFinite(value)) values[key] = value;
            });
            return { values, source: 'the measurements on this project', ...datasetStructureFields(result) };
          }
          // The shared loader reads the project's measurement dataset and, for
          // a report that was never published as one, the report itself.
          const subject = { ...hostProject(), id: projectId, organization_id: orgId() };
          // The host knows which report the project is linked to even when
          // the project record itself does not carry the link yet.
          const options = { force: true, reportOrderState: objectValue(context.host?.getReportOrderState?.()) };
          let loaded = objectValue(await loader.load(subject, options));
          const measured = (result) => Object.values(numbers(result.measurements)).some((value) => value > 0);
          if (loaded.legacyFallback && measured(loaded) && typeof loader.import === 'function') {
            // Publish the completed report as the project's dataset, which is
            // what materials generation reads after signing. Someone without
            // permission to do that still gets the report's values below.
            try {
              await loader.import(subject);
              loaded = objectValue(await loader.load(subject, options));
            } catch (error) {
              console.warn('Could not publish the report as the project measurement dataset', error);
            }
          }
          if (!measured(loaded)) return { values: {}, source: '' };
          const values = numbers(loaded.measurements);
          // A report read directly has no waste figure; leave the field to its default.
          if (!(values.wastePercent > 0)) delete values.wastePercent;
          return { values, source: 'the measurement report on this project', ...(loaded.origin === 'project_measurement_dataset' ? datasetStructureFields(loaded.source) : {}) };
        },
        // What a structure entered by hand asks for: the measurement schemas
        // the selected scope templates name, read from the shared dictionary.
        // None named: the runtime falls back to the step's own fields.
        structureMeasurementFields: async ({ selection, keys, measurements } = {}) => {
          const helpers = window.FMDocWorkflow?.structures;
          if (!helpers?.fieldsFromSchemas || !window.PlatformAPI?.publication?.read) return [];
          const templateIds = arrayValue(selection).map(objectValue).map((piece) => firstText(piece.template_id, piece.id)).filter(Boolean);
          await loadPieceCatalog();
          // Every template, not only those offered: a draft may hold one chosen before the company's answer changed.
          const catalog = arrayValue(state.pieceCatalogAll || state.pieceCatalog);
          const schemaIds = [...new Set(catalog.filter((template) => templateIds.includes(template.id)).flatMap((template) => arrayValue(template.measurement_schema_ids)))];
          if (!schemaIds.length) return [];
          if (!state.measurementVocabulary) {
            const target = { scope: 'organization', organizationId: orgId() };
            const read = async (name) => {
              const result = await window.PlatformAPI.publication.read(orgId(), { provider: 'measurement-schemas', export: name, target });
              return arrayValue(objectValue(objectValue(result).result || result).value);
            };
            const [dictionary, catalogValue, partitions] = await Promise.all([read('dictionary'), read('catalog'), read('partitions')]);
            state.measurementVocabulary = { dictionary, catalog: catalogValue, partitions };
          }
          return helpers.fieldsFromSchemas(state.measurementVocabulary, schemaIds, keys, measurements);
        },
        // Native line-items generation (line_items_review + measurement-key
        // derivation): the legacy module's exported generation, pricebook
        // hydrated first so formulas resolve (see generateScopeItemsForSelection).
        // Price book items that fit one choice group (line_items_review's
        // "Add option" search), priced from the same measurements.
        openFullPreview: async () => { await flushAllWrites(); openPreview(state.doc); },
        // What the Review & send step offers: only what this workflow declares.
        deliverables: async () => {
          const options = state.presentOptions || await presentationOptions(state.doc?.id);
          // Sending is the step's own Send button; these sit to its left. The
          // presentation's own editor and its emailed link are under More.
          return [
            { id: 'edit_manually', label: 'Edit manually', icon: 'fa-pen-ruler', quiet: true, title: 'Open this document in the document editor to change it by hand', run: () => openFullEditor() },
            canPresent(options) ? { id: 'present', label: 'Present', icon: 'fa-chalkboard-user', title: 'Present this estimate to the customer', run: () => openPresentation() } : null
          ].filter(Boolean);
        },
        scopeCandidates: async (templateId, group, measurements) => arrayValue((await window.PlatformAPI.publication.invoke(orgId(), 'pricebook.scope.candidates', { scope: 'organization', organizationId: orgId() }, { templateId, group, measurements: objectValue(measurements) })).value),
        // Pieces the server can price (pricebook.scope.generate) are built
        // there from the organization price book; the rest still use the
        // legacy module's exported generation, pricebook hydrated first.
        generateScopeItems: async (selection, measurements) => {
          const pieces = arrayValue(selection).map(objectValue).filter((piece) => firstText(piece.template_id, piece.id));
          let legacyReady = false;
          const roots = [];
          for (const [index, piece] of pieces.entries()) {
            const templateId = firstText(piece.template_id, piece.id);
            let generated = null;
            try {
              const result = await window.PlatformAPI.publication.invoke(orgId(), 'pricebook.scope.generate', { scope: 'organization', organizationId: orgId() }, { templateId, measurements: objectValue(measurements), ...(firstText(piece.variant) ? { variant: firstText(piece.variant) } : {}) });
              generated = applyScopePieceMetadata(objectValue(result.value), piece, index);
            } catch (error) {
              if (cleanText(error?.code || error?.data?.error) !== 'scope_generation_unsupported') console.warn('Server scope generation failed — using the legacy generator', error);
            }
            if (!generated) {
              if (!legacyReady) { try { await Promise.resolve(pricebookModule()?.loadState?.()); } catch (e) { /* formulas fall back */ } legacyReady = true; }
              generated = generateScopeItemsForSelection([piece], measurements)[0] || null;
            }
            if (generated) roots.push(generated);
          }
          return roots;
        },
        pricebook: {
          pick: () => new Promise((resolve) => openPricebookPicker({ onDone: (items) => resolve(items) })),
          getState: () => { try { return pricebook?.getState?.(); } catch (e) { return null; } },
          category: (name) => {
            try {
              return arrayValue(objectValue(pricebook?.getState?.()).items)
                .filter((item) => cleanText(objectValue(item).category) === cleanText(name));
            } catch (e) { return []; }
          }
        },
        media: {
          photos: () => projectPhotoRefs(project()).map((photo) => ({
            ...photo,
            url: window.PlatformAPI?.media?.thumbnailUrl?.(orgId(), photo.media_id, 320) || ''
          })),
          url: (mediaId) => window.PlatformAPI?.media?.thumbnailUrl?.(orgId(), mediaId, 320) || '',
          // The picture itself, for the live preview of the document.
          fileUrl: (mediaId, variant) => window.PlatformAPI?.media?.fileUrl?.(orgId(), mediaId, variant || 'original') || '',
          // The shared media library (Portal.PhotoFeed picker), the same one
          // the document editor opens.
          pick: () => mediaBridge().pick(),
          ...(window.FirstMateWidgets?.mount && window.Portal?.PhotoFeed?.mountProjectMediaPicker ? { mount: (host, options) => mediaBridge().mount(host, options) } : {})
        },
        // generate_document cards: open the minted document in this screen.
        openDocument: async (documentId) => {
          try {
            const res = await api().documents.get(orgId(), documentId);
            const record = objectValue(res.document || res.doc || res);
            if (record.id) openDocScreen(record);
          } catch (error) {
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not open the generated document.'), false);
          }
        }
      };
    }

    function destroyWorkflowView(){
      clearTimeout(state.workflowFlushTimer);
      state.workflowFlushTimer = 0;
      try { state.workflowHandle?.destroy?.(); } catch (e) {}
      state.workflowHandle = null;
      destroyWfRunAgent();
    }

    // ── Copilot beside the running workflow (internal audience only) ──
    function destroyWfRunAgent(){
      try { state.wfRunAgent?.destroy?.(); } catch (e) {}
      state.wfRunAgent = null;
    }

    function setWfRunAgentOpen(open){
      state.wfAgentOpen = !!open;
      const aside = root.querySelector('[data-fmdx-wfrun-agent]');
      root.querySelector('[data-fmdx-agent-btn]')?.classList.toggle('active', state.wfAgentOpen && state.docView === 'workflow');
      if (!aside) return;
      aside.classList.toggle('collapsed', !state.wfAgentOpen);
      if (state.wfAgentOpen && !state.wfRunAgent) mountWfRunAgent(aside);
    }

    /** The copilot needs the working DocModel; workflow-first entry never
     *  loads it, so warm the same resolve + template path lazily. */
    async function ensureAgentWorkingDefinition(){
      if (state.workingDoc || objectValue(state.working).definition) return;
      try {
        if (!Object.keys(objectValue(state.resolved)).length) {
          const resolvedRes = await api().documents.resolve(orgId(), state.doc.id);
          state.resolved = objectValue(resolvedRes);
        }
        state.working = await instanceWorkingDefinition();
      } catch (error) {
        console.warn('Could not load the working definition for the copilot', error);
      }
    }

    async function mountWfRunAgent(host){
      destroyWfRunAgent();
      if (!window.FMDocAgentPanel?.create) {
        host.innerHTML = `<div class="fmdx-state" style="margin:14px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_b81cd219469c9b","The document copilot library is not loaded.") ?? "The document copilot library is not loaded.")}</span></div>`;
        return;
      }
      await ensureAgentWorkingDefinition();
      if (state.destroyed || !host.isConnected) return;
      state.wfRunAgent = window.FMDocAgentPanel.create(host, {
        orgId: orgId(),
        subjectId: firstText(state.doc?.id),
        title: (globalThis.PlatformLanguage?.text("documents","m_ec99d1d510fb3c","Document copilot") ?? "Document copilot"),
        placeholder: (globalThis.PlatformLanguage?.text("documents","m_a6794f2378bc40","Describe the change…") ?? "Describe the change…"),
        welcome: 'I can edit this document while you walk through the workflow — wording, layout, sections — and the live preview updates as I go.',
        suggestions: [
          'Rewrite the intro paragraph to be warmer',
          'Add a page with our workmanship warranty',
          'Make the totals section more prominent'
        ],
        getInput: () => ({
          mode: 'document',
          subject: {
            id: firstText(state.doc?.id),
            name: firstText(state.doc?.title),
            status: cleanText(state.doc?.status) || 'draft',
            document_type: cleanText(state.doc?.document_type) || 'generic'
          },
          definition: objectValue(state.workingDoc || state.editorHandle?.getDocument?.() || objectValue(state.working).definition)
        }),
        onAction: (action) => {
          if (cleanText(objectValue(action).type) !== 'document.set_definition') return;
          if (isReadOnlyStatus(state.doc?.status)) return;
          const docModel = clone(objectValue(objectValue(action).document));
          if (!arrayValue(docModel.pages).length && !docModel.root) return;
          applyAgentDocument(docModel);
          // The stepper's live preview resolves server-side — wait for the
          // override autosave so the agent's edit is actually in the resolve.
          flushAutosave().then(() => {
            try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
          }).catch(() => {});
        }
      });
    }

    /**
     * The preview as it is typed (GP-168): the answers typed since the last server resolve, resolved in the browser
     * into the template with that resolve's scope, so the words show at once; the server's resolve follows as before.
     * Only plain answers (text, content blocks) are drawn this way, and only when every calculated value comes out as
     * the server had it: a figure the browser computed is never shown (AGENTS.md, "Editing documents as sent"). Null
     * when it cannot be drawn here; the preview then waits for the server.
     */
    function localWorkflowPreview(){
      const FM = window.FMDocModel;
      const last = objectValue(state.previewLast), scope = objectValue(last.scope), working = objectValue(state.working);
      if (!state.previewTyped.size || typeof FM?.resolveBindings !== 'function' || !objectValue(scope.params) || working.fromTemplate !== true || !working.definition) return null;
      const plain = (value) => typeof value === 'string' || (Array.isArray(value) && value.every((row) => row && typeof row === 'object' && 'body' in row));
      if (![...state.previewTyped.values()].every(plain)) return null;
      try {
        const next = clone(scope);
        next.params = clone(objectValue(scope.params));
        state.previewTyped.forEach((value, key) => setDeepValue(next.params, key, clone(value)));
        const resolved = FM.resolveBindings(clone(working.definition), next);
        const computed = (definition) => JSON.stringify(objectValue(objectValue(definition).computed_values));
        if (computed(resolved) !== computed(last.resolved_definition)) return null;
        // Pictures load from the same addresses the server gives them, so the preview keeps the ones it has.
        const attach = (media) => { if (media && typeof media === 'object' && !cleanText(media.url) && firstText(media.media_id, media.mediaId)) media.url = `/v1/platform/organizations/${encodeURIComponent(orgId())}/media/${encodeURIComponent(firstText(media.media_id, media.mediaId))}/file?variant=${encodeURIComponent(firstText(media.variant, 'original'))}`; };
        const visit = (node) => {
          if (!node || typeof node !== 'object') return;
          if (cleanText(node.type) === 'image') attach(objectValue(node.props).media);
          if (cleanText(objectValue(objectValue(node.style).fill).type) === 'image') attach(objectValue(objectValue(node.style).fill).media);
          arrayValue(node.children).forEach(visit);
        };
        arrayValue(resolved.pages).forEach(visit);
        return { ...last, resolved_definition: resolved };
      } catch (error) {
        return null;
      }
    }

    /** Mounts the stepper runtime into the unified screen's workflow host.
     *  Anything missing (runtime, record, host) falls back to editor view. */
    async function mountWorkflowHost(){
      const doc = objectValue(state.doc);
      const record = state.docWorkflow;
      const runtime = await ensureWorkflowRuntime();
      if (state.destroyed || state.view !== 'editor') return;
      const host = root.querySelector('[data-fmdx-wfrun-main]') || root.querySelector('[data-fmdx-workflow-host]');
      if (!runtime || !record || !host || !doc.id) {
        state.docView = 'editor';
        updateModeToggle();
        syncDocViewVisibility();
        if (!state.editorLoaded) loadEditorView();
        return;
      }
      destroyWorkflowView();
      state.workflowWrites = { params: {}, outputs: {} };
      state.previewTyped = new Map();
      state.previewLast = null;
      // The template the local preview resolves typed answers into (localWorkflowPreview), read once in the background.
      if (!objectValue(state.working).definition && !isReadOnlyStatus(doc.status)) {
        instanceWorkingDefinition().then((working) => { if (cleanText(state.doc?.id) === cleanText(doc.id) && !objectValue(state.working).definition) state.working = working; }).catch(() => {});
      }
      try {
        state.workflowHandle = runtime.mount(host, {
          workflow: record.definition,
          audience: 'internal',
          contract: objectValue(record.definition.contract),
          state: {
            params: clone(objectValue(state.doc.params)),
            outputs: clone(objectValue(state.doc.outputs)),
            current_step: firstText(objectValue(record.state).current_step),
            completed_steps: arrayValue(objectValue(record.state).completed_steps)
          },
          scope: { project: project() },
          // Announced with the opened workflow, so a guide can play the first time a kind of document is built.
          document: { id: doc.id, type: cleanText(doc.document_type) },
          onWrite: (path, value) => queueWorkflowWrite(path, value),
          onStepState: (stepState) => { persistWorkflowStepState(stepState); syncDeliverableButtons(objectValue(stepState).ready); syncBack(); if (embedded) embed.onWorkflowStep?.(stepState); },
          labels: { finish: 'Send' },
          // Finishing the workflow means the document is ready to go out —
          // open the Send flow directly (the editor stays one toggle away).
          onComplete: async () => {
            try { await flushAllWrites(); } catch (e) {}
            openSendModal(state.doc);
          },
          preview: {
            resolve: async () => {
              const typed = new Map(state.previewTyped);
              await flushWorkflowWrites();
              const payload = await api().documents.resolve(orgId(), state.doc.id);
              // Rail doc card rides the same resolve: live total for free.
              if (captureResolvedTotal(payload)) updateDocCardTotal();
              // Answers this resolve saw are the server's now; one typed since stays for the local preview.
              typed.forEach((value, key) => { if (state.previewTyped.get(key) === value) state.previewTyped.delete(key); });
              state.previewLast = objectValue(payload);
              return payload;
            },
            local: () => localWorkflowPreview()
          },
          services: workflowServices(),
          // What the host adds to the runtime (the document setup: phone steps at the bottom, the step's title in its
          // top bar, Previous on the first step back to the setup; FM-614).
          ...(embedded ? objectValue(embed.workflowOptions) : {})
        });
        if (state.wfAgentOpen) setWfRunAgentOpen(true);
        syncBack();
      } catch (error) {
        console.warn('Workflow runtime mount failed — falling back to the editor', error);
        destroyWorkflowView();
        state.docView = 'editor';
        updateModeToggle();
        syncDocViewVisibility();
        if (!state.editorLoaded) loadEditorView();
      }
    }

    /** Switch the unified screen between the Workflow stepper and the Editor
     *  canvas WITHOUT recreating the inactive surface: both hosts stay in the
     *  DOM; pending writes flush on every switch; the editor re-resolves only
     *  when the workflow actually wrote data since it last resolved. */
    async function setDocView(view){
      const next = view === 'workflow' ? 'workflow' : 'editor';
      if (state.view !== 'editor' || state.docView === next) return;
      if (next === 'workflow' && !state.docWorkflow) return;
      state.docView = next;
      updateModeToggle();
      syncDocViewVisibility();
      if (next === 'editor') {
        await flushWorkflowWrites();
        if (!state.editorLoaded) {
          await loadEditorView();
        } else if (state.workflowTouched) {
          state.workflowTouched = false;
          await refreshResolvedEditor();
          renderDataPanel();
        } else {
          setTimeout(() => { try { state.editorHandle?.zoom?.('fit-width'); } catch (e) {} }, 60);
        }
      } else {
        await flushAutosave();
        destroyEditor();
        state.editorLoaded = false;
        state.editorLoading = false;
        if (!state.workflowHandle) {
          await mountWorkflowHost();
        } else {
          // Editor-side data saves live on state.doc — hand the stepper the
          // fresh values without restarting it (step position preserved).
          try {
            state.workflowHandle.refresh({
              params: clone(objectValue(state.doc?.params)),
              outputs: clone(objectValue(state.doc?.outputs))
            });
          } catch (e) { /* the stepper keeps its local copy */ }
        }
      }
    }

    /** Flush BOTH write paths (editor override autosave + workflow param/
     *  output queue) — used before Preview/PDF/Send/Theme so those actions
     *  always operate on the latest data regardless of the active view. */
    async function flushAllWrites(){
      try { await flushAutosave(); } catch (e) { /* retried by autosave */ }
      try { await flushWorkflowWrites(); } catch (e) { /* retried by queue */ }
    }

    /**
     * The document screen before there is a document: its top bar and an
     * opening state, shown the instant a template is picked. openDocScreen
     * replaces it; cancel() goes back to the list.
     */
    function showOpeningScreen(title){
      closeAgenticViewer();
      state.openingDoc = true;
      setEditorFocus(true);
      syncDetailsTrayHold();
      root.innerHTML = `
        <div class="fmdx-shell">
          <div class="fmdx-editor-screen workflow-view" data-fmdx-opening>
            <header class="fmdx-editor-top">
              <button type="button" class="fmdx-icon-btn" disabled><i class="fas fa-arrow-left"></i></button>
              <strong class="fmdx-doc-title-input" style="border-color:transparent">${esc(firstText(title, 'New document'))}</strong>
              ${statusChip('draft')}
            </header>
            <div class="fmdx-state" style="margin:64px auto"><div class="fmdx-spinner"></div><strong>Opening\u2026</strong></div>
          </div>
        </div>`;
      if (embedded) embed.onDocScreen?.();
      return { cancel(){ const shown = state.openingDoc && !!root.querySelector('[data-fmdx-opening]'); state.openingDoc = false; syncDetailsTrayHold(); if (!shown) return; setEditorFocus(false); render(); } };
    }

    /** Entry: open the unified document screen (one top bar for both views). */
    function openWorkflowView(docRecord, workflowRecord){
      return openDocScreen(docRecord, { view: 'workflow', workflow: workflowRecord || state.docWorkflow });
    }

    // ================================================== the proposal builder
    /**
     * Generate Proposal (GP-317): the agentic flow `proposal_generate` (docs/architecture/flows.md, "Agentic flows")
     * full screen in this tab, played by FirstMateAgenticFlow (libraries/flows/agentic.js): the assistant on the left,
     * one widget at a time on the right. The widgets are this app's own: the draft's measurements (pulled in from the
     * project's report as the stepped workflow's Roof step does), the document in the real viewer, the Send dialog drawn
     * in place and the presentation's launch. The agent writes the draft with its proposal_builder_* tools
     * (documents/proposal-assistant.ts); every widget reads the draft again when it is shown or refreshed.
     */
    const PROPOSAL_FLOW_ID = 'proposal_generate';
    const PROPOSAL_FIELDS = [
      ['roof', 'Roof', [['roofSquares', 'Roof area', 'sq'], ['wastePercent', 'Waste', '%', 10]]],
      ['edges', 'Edges', [['eavesLf', 'Eaves', 'ft'], ['rakesLf', 'Rakes', 'ft'], ['ridgesLf', 'Ridges', 'ft'], ['hipsLf', 'Hips', 'ft'], ['valleyLf', 'Valleys', 'ft']]],
      ['walls', 'Walls', [['sideWallLf', 'Sidewalls', 'ft'], ['headWallLf', 'Headwalls', 'ft']]],
      ['penetrations', 'Penetrations', [['pipeBootsEa', 'Pipe boots', 'ea', 0], ['skylightsEa', 'Skylights', 'ea', 0], ['chimneysEa', 'Chimneys', 'ea', 0]]],
      ['gutters', 'Gutters', [['gutterLf', 'Gutters', 'ft', 0], ['downspoutLf', 'Downspouts', 'ft', 0]]]
    ];
    const pbText = (key, fallback, values) => { const value = String(fallback).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match)); return globalThis.PlatformLanguage?.text?.('documents', key, value, values) ?? value; };

    /** Which flow a new proposal starts in: the launch point's pick (its selector on development, GP-320), else its steps. */
    async function chooseProposalFlow(){
      const candidates = [
        { id: 'agentic', kind: 'agentic', flow_id: PROPOSAL_FLOW_ID, label: pbText('pb_candidate_agentic', 'Generate Proposal'), description: pbText('pb_candidate_agentic_note', 'The agent builds it with you from the measurements and your default configuration, then sends or presents it.'), attributes: { agentic: true, style: 'agentic_workspace' } },
        { id: 'stepped', kind: 'document_workflow', label: pbText('pb_candidate_stepped', 'Step by step'), description: pbText('pb_candidate_stepped_note', "The template's own steps: roof, photos, line items, payment terms, review and send."), attributes: { agentic: false, style: 'document_stepper' } }
      ];
      const agentic = await loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION);
      const launch = await loadLibraryScript('flows/launch.js', () => !!window.FirstMateFlowLaunch?.choose, FLOWS_VERSION);
      const offered = agentic ? candidates : candidates.filter((entry) => entry.id !== 'agentic');
      // Without the launch library the long-standing steps play: its default (agentic) is data it reads.
      if (!launch) return 'stepped';
      try {
        const where = firstText(project().address, project().title, project().name);
        const picked = objectValue(await window.FirstMateFlowLaunch.choose('documents.new_proposal', { orgId: orgId(), candidates: offered, context: { title: pbText('pb_choose_title', 'New proposal'), ...(where ? { subtitle: where } : {}) } }));
        if (!picked.id) return null;
        // Any agentic flow offered for proposals (ours, or an organization's own candidate) opens in the builder.
        return agentic && cleanText(picked.kind) === 'agentic' && cleanText(picked.flow_id) ? `agentic:${cleanText(picked.flow_id)}` : 'stepped';
      } catch (error) {
        console.warn('The proposal flow could not be chosen; using the default', error);
        return 'stepped';
      }
    }

    function ensureProposalBuilderStyles(){
      if (document.getElementById('fmdx-pb-css')) return;
      const style = document.createElement('style');
      style.id = 'fmdx-pb-css';
      style.textContent = `
        .fmdx-pb-host{position:relative;height:100%;min-height:0;display:flex;flex-direction:column;background:#fff}
        .fmdx-pb-host>*{flex:1;min-height:0}
        .fmdx-pb-pane{height:100%;box-sizing:border-box;overflow:auto;padding:20px 40px 48px 12px}
        .fmdx-pb-pane.flush{padding:0;overflow:hidden}
        /* The document is an expanded widget (GP-383): its zoom tools sit level with the flow's header buttons over it. */
        .fmdx-pb-docpane .fmdx-viewer-tools{top:20px}
        .fmdx-pb-note{margin:0 6px 16px;color:#667085;font-size:12.5px;line-height:1.45}
        /* The line items widget (GP-388): the stepped workflow's line item editor, its variables without its layout. */
        .fmdx-pb-lines.fmdw{display:block;height:auto;overflow:visible;background:transparent}
        .fmdx-pb-lines .fmdw-li-name input{max-width:none}
        .fmdx-pb-cats{columns:300px 2;column-gap:24px}
        .fmdx-pb-cat{break-inside:avoid;margin:0 0 20px;padding:14px 14px 10px;background:#f9fafb;border-radius:14px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.05)}
        .fmdx-pb-cat h3{margin:2px 6px 10px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#667085}
        .fmdx-pb-row{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:9px}
        .fmdx-pb-row:hover{background:#fff}
        .fmdx-pb-row span{flex:1;font-weight:600;color:#101828;font-size:13px}
        .fmdx-pb-row input{width:96px;height:30px;box-sizing:border-box;padding:0 9px;border:0;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.12);font:inherit;font-size:13px;text-align:right;color:#101828}
        .fmdx-pb-row input:focus{outline:none;box-shadow:inset 0 0 0 2px var(--primary,#d93025)}
        .fmdx-pb-row small{width:22px;color:#98a2b3;font-size:11.5px}
        .fmdx-pb-pane:not(.flush){position:relative}
        .fmdx-pb-saved{position:absolute;top:2px;right:8px;z-index:1;padding:2px 8px;border-radius:999px;background:#ecfdf3;color:#12b76a;font-size:12px;opacity:0;pointer-events:none;transition:opacity .3s ease}
        /* The measurements read-only (GP-391): a tap expands them into the form. */
        .fmdx-pb-summary{display:grid;gap:10px;width:100%;margin:0;padding:12px 14px;border:0;border-radius:14px;background:#f9fafb;box-shadow:inset 0 0 0 1px rgba(16,24,40,.05);font:inherit;text-align:left;color:inherit;cursor:pointer}
        .fmdx-pb-summary:hover{box-shadow:inset 0 0 0 1px rgba(16,24,40,.14)}
        .fmdx-pb-sgroup{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 16px}
        .fmdx-pb-shead{grid-column:1/-1;font-size:11.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#667085}
        .fmdx-pb-srow{display:flex;justify-content:space-between;gap:8px;min-width:0;font-size:13px;color:#475467}
        .fmdx-pb-srow strong{color:#101828;font-weight:650;white-space:nowrap}
        .fmdx-pb-sedit{display:inline-flex;align-items:center;gap:7px;justify-self:start;color:var(--primary,#d93025);font-size:12.5px;font-weight:650}
        .fmdx-pb-saved.on{opacity:1}
        .fmdx-pb-present{max-width:560px;margin:0 auto;display:grid;gap:12px}
        .fmdx-pb-way{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:4px 12px;padding:14px 16px;border-radius:14px;box-shadow:inset 0 0 0 1px #e4e7ec}
        .fmdx-pb-way-icon{grid-row:span 2;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--primary,#d93025) 10%,#fff);color:var(--primary-readable,var(--primary,#d93025));font-size:14px}
        .fmdx-pb-way-text{display:grid;gap:3px;min-width:0}
        .fmdx-pb-way-text strong{font-size:14px;color:#101828}
        .fmdx-pb-way-text small{font-size:12.5px;line-height:1.45;color:#667085}
        .fmdx-pb-way .fmdx-pb-launch{grid-column:2;margin-top:8px}
        .fmdx-pb-present h3{margin:0;font-size:17px;color:#101828}
        .fmdx-pb-facts{display:grid;gap:4px;padding:14px 16px;background:#f9fafb;border-radius:14px}
        .fmdx-pb-facts div{display:flex;justify-content:space-between;gap:12px;font-size:13px;color:#344054}
        .fmdx-pb-facts strong{color:#101828}
        .fmdx-pb-launch{justify-self:start;height:40px;padding:0 18px;font-size:14px}
        .fmdx-pb-card{display:grid;gap:3px;min-width:220px}
        .fmdx-pb-card div{display:flex;justify-content:space-between;gap:16px;font-size:12.5px;color:#475467}
        .fmdx-pb-card strong{color:#101828;font-weight:650}
        @media(max-width:900px){.fmdx-pb-pane{padding:12px 16px 32px}}
        /* In the conversation on a phone (GP-366, agentic.js .fmaf-live): the card's own room, no pane padding or scroll. */
        .fmaf-live .fmdx-pb-pane{height:auto;padding:0;overflow:visible}
        .fmaf-live .fmdx-pb-pane.flush{overflow:visible}
        .fmaf-live .fmdx-pb-note{margin:0 2px 10px}
        .fmaf-live .fmdx-pb-cats{columns:auto}
        /* No room above the first group or under the last (Jack, GP-391): the card's own padding is the frame. */
        .fmaf-live .fmdx-pb-cat:last-child{margin-bottom:0}
        .fmaf-live .fmdx-pb-summary{padding:2px 2px 0;background:transparent;box-shadow:none}
        /* Two measurements a row: the name over its box, the unit beside it (Jack: one per line was hard to read). */
        .fmaf-live .fmdx-pb-cat{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 10px;margin:0 0 10px;padding:10px 10px 8px}
        .fmaf-live .fmdx-pb-cat h3{grid-column:1/-1;margin:0 2px 4px}
        .fmaf-live .fmdx-pb-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"name name" "box unit";align-items:center;gap:3px 6px;padding:4px 2px}
        .fmaf-live .fmdx-pb-row span{grid-area:name;font-size:12px;font-weight:600;color:#475467}
        .fmaf-live .fmdx-pb-row input{grid-area:box;width:100%;min-width:0;height:36px;font-size:16px}
        .fmaf-live .fmdx-pb-row small{grid-area:unit;width:auto}
        .fmaf-live .fmdx-pb-present{margin:0}
      `;
      document.head.appendChild(style);
    }

    /** The draft as it is on the server now (the agent's tools write it). */
    async function freshDoc(id){
      const res = await api().documents.get(orgId(), id);
      const doc = objectValue(res.document || res.doc || res);
      if (doc.id && cleanText(state.doc?.id) === cleanText(doc.id)) state.doc = { ...state.doc, ...doc };
      return doc.id ? doc : objectValue(state.doc);
    }
    const proposalMeasurements = (doc) => objectValue(objectValue(objectValue(doc).params).measurements);
    /** The proposal's total as the document prints it (proposals/scope.ts): an included line still counts toward its package. */
    function proposalTotalCents(doc){
      const amount = (raw) => {
        const item = objectValue(raw), selection = objectValue(item.selection), mode = cleanText(selection.mode) || 'fixed';
        if ((mode !== 'fixed' && selection.selected !== true) || item.price_driving === false) return 0;
        const own = Number.isFinite(Number(item.amount)) && Number(item.amount) > 0 ? Math.round(Number(item.amount) * 100) : Math.round(Math.max(0, Number(item.quantity ?? 1) || 0) * (Number(item.unit_price ?? item.base_price ?? 0) || 0) * 100);
        return own + arrayValue(item.children).reduce((sum, child) => sum + amount(child), 0);
      };
      return arrayValue(objectValue(objectValue(doc).params).scope_items).reduce((sum, item) => sum + amount(item), 0);
    }
    const measuredNumber = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) / 100 : 0);

    /** The project's measurements into the draft when it has none yet, as the Roof step's prefill does. */
    async function pullProposalMeasurements(doc){
      const have = proposalMeasurements(doc);
      if (Number(have.roofSquares) > 0) return doc;
      let pulled = {};
      try { pulled = objectValue(objectValue(await workflowServices().projectMeasurements()).values); } catch (error) { console.warn('The project measurements could not be read', error); }
      const next = { ...have };
      PROPOSAL_FIELDS.forEach(([, , fields]) => fields.forEach(([key, , , fallback]) => {
        if (Number.isFinite(Number(pulled[key]))) next[key] = Number(pulled[key]);
        else if (next[key] === undefined && fallback !== undefined) next[key] = fallback;
      }));
      Object.entries(pulled).forEach(([key, value]) => { if (next[key] === undefined && Number.isFinite(Number(value))) next[key] = Number(value); });
      if (JSON.stringify(next) === JSON.stringify(have)) return doc;
      try {
        const res = await api().documents.patch(orgId(), doc.id, { params: { measurements: next } });
        return objectValue(res.document || res.doc || res).id ? objectValue(res.document || res.doc || res) : { ...doc, params: { ...objectValue(doc.params), measurements: next } };
      } catch (error) {
        console.warn('The measurements could not be saved on the proposal', error);
        return doc;
      }
    }

    function proposalWidgets(docId){
      const measurementsWidget = {
        card(){
          const values = proposalMeasurements(state.doc);
          const rows = PROPOSAL_FIELDS.flatMap(([, , fields]) => fields).filter(([key]) => Number(values[key]) > 0).slice(0, 6);
          // No roof report yet: the card says so instead of the defaults (waste, zero counts).
          if (!(Number(values.roofSquares) > 0)) return `<div class="fmdx-pb-card"><div><span>${esc(pbText('pb_card_unmeasured_v2', 'No roof measurements yet: enter them here, or tell me the roof size.'))}</span></div></div>`;
          if (!rows.length) return '';
          return `<div class="fmdx-pb-card">${rows.map(([key, label, unit]) => `<div><span>${esc(pbText(`pb_field_${key}`, label))}</span><strong>${esc(measuredNumber(values[key]))} ${esc(unit)}</strong></div>`).join('')}</div>`;
        },
        mount(el){
          ensureProposalBuilderStyles();
          let doc = objectValue(state.doc), timer = 0, gone = false;
          // Measurements the project already has are shown read-only, a tap expands them into the form (Jack, GP-391); the
          // form is what shows only when there are none (they chose to enter them by hand).
          let editing = !(Number(proposalMeasurements(doc).roofSquares) > 0);
          const draw = () => {
            const values = proposalMeasurements(doc);
            const measured = Number(values.roofSquares) > 0;
            if (!editing && measured) {
              const groups = PROPOSAL_FIELDS.map(([id, title, fields]) => [id, title, fields.filter(([key]) => Number(values[key]) > 0)]).filter(([, , fields]) => fields.length);
              el.innerHTML = `<div class="fmdx-pb-pane"><button type="button" class="fmdx-pb-summary" data-pb-expand aria-expanded="false">
                ${groups.map(([id, title, fields]) => `<span class="fmdx-pb-sgroup" data-pb-cat="${esc(id)}"><span class="fmdx-pb-shead">${esc(pbText(`pb_group_${id}`, title))}</span>${fields.map(([key, label, unit]) => `<span class="fmdx-pb-srow"><span>${esc(pbText(`pb_field_${key}`, label))}</span><strong>${esc(measuredNumber(values[key]))} ${esc(unit)}</strong></span>`).join('')}</span>`).join('')}
                <span class="fmdx-pb-sedit"><i class="fas fa-pen" aria-hidden="true"></i>${esc(pbText('pb_measure_edit', 'Edit the measurements'))}</span>
              </button></div>`;
              return;
            }
            el.innerHTML = `<div class="fmdx-pb-pane">
              ${measured ? '' : `<p class="fmdx-pb-note">${esc(pbText('pb_measure_none', 'This project has no measurement report yet. Enter the measurements here, or tell the agent.'))}</p>`}<span class="fmdx-pb-saved" data-pb-saved>${esc(pbText('pb_saved', 'Saved'))}</span>
              <div class="fmdx-pb-cats">${PROPOSAL_FIELDS.map(([id, title, fields]) => `<section class="fmdx-pb-cat" data-pb-cat="${esc(id)}"><h3>${esc(pbText(`pb_group_${id}`, title))}</h3>${fields.map(([key, label, unit]) => `<label class="fmdx-pb-row"><span>${esc(pbText(`pb_field_${key}`, label))}</span><input type="number" inputmode="decimal" min="0" step="any" data-pb-measure="${esc(key)}" value="${values[key] === undefined || values[key] === null ? '' : esc(measuredNumber(values[key]))}"><small>${esc(unit)}</small></label>`).join('')}</section>`).join('')}</div>
            </div>`;
          };
          const save = async () => {
            const next = { ...proposalMeasurements(doc) };
            el.querySelectorAll('[data-pb-measure]').forEach((input) => { if (cleanText(input.value) !== '' && Number.isFinite(Number(input.value))) next[input.dataset.pbMeasure] = Number(input.value); });
            try {
              const res = await api().documents.patch(orgId(), docId, { params: { measurements: next } });
              doc = objectValue(res.document || res.doc || res).id ? objectValue(res.document || res.doc || res) : { ...doc, params: { ...objectValue(doc.params), measurements: next } };
              if (cleanText(state.doc?.id) === docId) state.doc = { ...state.doc, ...doc };
              const mark = el.querySelector('[data-pb-saved]');
              if (mark && !gone) { mark.classList.add('on'); setTimeout(() => mark.classList.remove('on'), 1400); }
            } catch (error) { showToast(pbText('pb_title', 'Generate Proposal'), errorMessage(error, 'The measurements could not be saved.'), false); }
          };
          el.addEventListener('input', (event) => { if (!event.target.closest('[data-pb-measure]')) return; clearTimeout(timer); timer = setTimeout(save, 600); });
          el.addEventListener('click', (event) => {
            if (!event.target.closest('[data-pb-expand]')) return;
            editing = true; draw();
            el.querySelector('[data-pb-measure]')?.focus({ preventScroll: true });
          });
          draw();
          return {
            async refresh(){ doc = await freshDoc(docId).catch(() => doc); if (!gone && !el.contains(document.activeElement)) draw(); },
            destroy(){ gone = true; clearTimeout(timer); if (timer) void save(); }
          };
        }
      };
      // A large widget (GP-394, `size`): on a phone the document is the one full-screen pane over the conversation
      // (GP-366), the rest is drawn in it; a desktop runs it to the workspace's edges, the header's buttons over it (GP-383).
      const previewWidget = {
        size: 'large',
        mount(el, ctx){
          ensureProposalBuilderStyles();
          let viewer = null, gone = false;
          // The document editor takes the whole space, the agent set aside; leaving it comes back to this conversation.
          const editManually = () => {
            const record = state.docWorkflow, flowId = state.builderFlowId || PROPOSAL_FLOW_ID;
            state.backToBuilder = { docId, workflow: record, flowId };
            const current = state.doc;
            leaveProposalBuilder();
            openDocScreen(current, { view: 'editor', manual: true });
          };
          // Edit manually is the widget's own button (ctx.paneAction), floating over the document with the flow's others
          // (GP-383): on a desktop in the header, beside the widget tabs; on a phone the icon alone, top right of the pane,
          // asking first so a stray tap does not leave the conversation (GP-366). The document has the whole pane.
          const phonePane = !!ctx?.phone && !ctx?.inline;
          el.classList.add('fmdx-pb-docpane');
          if (typeof ctx?.paneAction === 'function' && !ctx?.inline) ctx.paneAction({ icon: 'fa-pen-ruler', label: pbText('pb_edit_manually', 'Edit manually'), ...(phonePane ? { confirm: pbText('pb_edit_manually_confirm', 'Open this proposal in the manual editor? You can come back to this conversation after.'), go: pbText('pb_edit_manually_go', 'Open editor') } : {}), run: editManually });
          const show = async () => {
            const doc = await freshDoc(docId).catch(() => objectValue(state.doc));
            if (gone) return;
            try { viewer?.destroy?.(); } catch (e) {}
            el.innerHTML = '<div class="fmdx-pb-pane flush" data-pb-viewer></div>';
            // Text, values and photos on the page are click to edit (GP-330); the draft follows each save.
            viewer = mountEmbeddedViewer(el.querySelector('[data-pb-viewer]'), doc, { edit: true, onSaved: (saved) => { if (cleanText(state.doc?.id) === docId && objectValue(saved).id) state.doc = { ...state.doc, ...objectValue(saved) }; } });
          };
          void show();
          // The assistant's changes land in the open document as it makes them, pointed out as they appear (GP-373,
          // libraries/doc-agent-live); a reply that changed it draws it in place, not from scratch.
          let live = null;
          loadLibraryScript('doc-agent-live/doc-agent-live.js', () => !!window.FMDocAgentLive?.attach, AGENT_LIVE_VERSION).then((ready) => {
            if (ready && !gone) live = window.FMDocAgentLive.attach(el, { orgId: orgId(), documentId: docId, reload: () => viewer?.reload?.() ?? false });
          });
          const refresh = async () => { if (live && viewer?.reload && await live.refresh()) return; return show(); };
          return { refresh, destroy(){ gone = true; try { live?.destroy?.(); } catch (e) {} try { viewer?.destroy?.(); } catch (e) {} } };
        }
      };
      const sendWidget = {
        mount(el, ctx){
          ensureProposalBuilderStyles();
          let gone = false;
          const show = async () => {
            const doc = await freshDoc(docId).catch(() => objectValue(state.doc));
            if (gone) return;
            el.innerHTML = '<div class="fmdx-pb-pane flush" data-pb-send></div>';
            // The same Send dialog, drawn here; Cancel goes back to the preview.
            await openSendModal(doc, { host: el.querySelector('[data-pb-send]'), onClose: () => { if (!gone) ctx?.open?.('preview'); } });
          };
          void show();
          return { refresh: show, destroy(){ gone = true; } };
        }
      };
      // Presenting (GP-613): the two ways a customer goes through the presentation, each its own card in one column from
      // the top of the pane: here, full screen, or on their own from an emailed link (sendPresentation, asked here).
      const presentWidget = {
        mount(el){
          ensureProposalBuilderStyles();
          let gone = false;
          const show = async () => {
            el.innerHTML = `<div class="fmdx-pb-pane"><div class="fmdx-state" style="margin:48px auto"><div class="fmdx-spinner"></div></div></div>`;
            const [doc, options] = await Promise.all([freshDoc(docId).catch(() => objectValue(state.doc)), presentationOptions(docId)]);
            if (gone) return;
            state.presentOptions = options;
            const can = canPresent(options);
            const total = proposalTotalCents(doc);
            const contact = objectValue(projectContacts().find((entry) => entry.primary && entry.email) || projectContacts().find((entry) => entry.email));
            const customer = firstText(contact.name, project().customer_name, project().name, project().title, pbText('pb_present_customer_none', 'This project\'s customer'));
            const choice = (attr, icon, title, note, button, enabled) => `<div class="fmdx-pb-way">
                <span class="fmdx-pb-way-icon"><i class="fas ${icon}" aria-hidden="true"></i></span>
                <div class="fmdx-pb-way-text"><strong>${esc(title)}</strong><small>${esc(note)}</small></div>
                <button type="button" class="fmdx-btn ${attr === 'data-pb-launch' ? 'primary ' : ''}fmdx-pb-launch" ${attr} ${enabled ? '' : 'disabled'}>${esc(button)}</button>
              </div>`;
            el.innerHTML = `<div class="fmdx-pb-pane"><div class="fmdx-pb-present">
              <h3>${esc(firstText(doc.title, pbText('pb_proposal', 'Proposal')))}</h3>
              <div class="fmdx-pb-facts">
                <div><span>${esc(pbText('pb_present_customer', 'For'))}</span><strong>${esc(customer)}</strong></div>
                ${total ? `<div><span>${esc(pbText('pb_present_total', 'Total'))}</span><strong>${esc(moneyFromCents(total))}</strong></div>` : ''}
                <div><span>${esc(pbText('pb_present_choices', 'Customer choices'))}</span><strong>${esc(String(Number(objectValue(doc.params).customer_choice_count) || 0))}</strong></div>
              </div>
              ${can ? `${choice('data-pb-launch', 'fa-chalkboard-user', pbText('pb_present_here', 'Present it now'), pbText('pb_present_note', 'The presentation opens full screen on the live prices of this draft. The customer can pick their options, sign and pay at the end.'), pbText('pb_present_launch', 'Launch presentation'), true)}
              ${choice('data-pb-share', 'fa-envelope', pbText('pb_present_share', 'Email them a link'), cleanText(contact.email)
                ? pbText('pb_present_share_note', '{name} goes through it on their own at {email}. You review their choices before a contract goes out.', { name: firstText(contact.name, contact.email), email: cleanText(contact.email) })
                : pbText('pb_present_share_none', 'Add the customer\u2019s email to the project first.'), pbText('pb_present_share_go', 'Email link'), !!cleanText(contact.email))}`
              : `<p class="fmdx-pb-note" style="margin:0">${esc(pbText('pb_present_unavailable', "This proposal's template has no presentation. Send it instead, or ask the agent."))}</p>`}
            </div></div>`;
            el.querySelector('[data-pb-launch]')?.addEventListener('click', () => { void openPresentation(); });
            el.querySelector('[data-pb-share]')?.addEventListener('click', async (event) => {
              const button = event.currentTarget;
              button.disabled = true;
              const sent = await sendPresentation({ confirmed: true });
              if (gone || !button.isConnected) return;
              button.disabled = sent;
              if (sent) button.innerHTML = `<i class="fas fa-check" aria-hidden="true"></i> ${esc(pbText('pb_present_share_done', 'Sent'))}`;
            });
          };
          void show();
          return { refresh: show, destroy(){ gone = true; } };
        }
      };
      // A proposal by line items, without measurements (GP-388): the stepped workflow's own line item editor (its
      // `line_item_editor` kind, firstmate-doc-workflow.js) on the draft's lines, each change saved as the lines. The agent
      // writes lines with its tools too; a refresh draws them unless the person is typing in it.
      const lineItemsWidget = {
        card(){
          const items = arrayValue(objectValue(objectValue(state.doc).params).scope_items);
          if (!items.length) return `<div class="fmdx-pb-card"><div><span>${esc(pbText('pb_lines_none', 'No lines yet: add them here, or tell me what goes on the proposal.'))}</span></div></div>`;
          return `<div class="fmdx-pb-card"><div><span>${esc(pbText('pb_lines_count', 'Lines'))}</span><strong>${esc(String(items.length))}</strong></div><div><span>${esc(pbText('pb_present_total', 'Total'))}</span><strong>${esc(moneyFromCents(proposalTotalCents(state.doc)))}</strong></div></div>`;
        },
        mount(el){
          ensureProposalBuilderStyles();
          let doc = objectValue(state.doc), lines = null, timer = 0, gone = false, handle = null;
          el.innerHTML = `<div class="fmdx-pb-pane">
            <p class="fmdx-pb-note">${esc(pbText('pb_lines_note', 'Add the lines from your price book or by hand, with their quantities and prices. Each change is saved on the proposal.'))}<span class="fmdx-pb-saved" data-pb-saved>${esc(pbText('pb_saved', 'Saved'))}</span></p>
            <div class="fmdw fmdx-pb-lines" data-pb-lines><div class="fmdx-state" style="margin:48px auto"><div class="fmdx-spinner"></div></div></div>
          </div>`;
          const holder = el.querySelector('[data-pb-lines]');
          const save = async () => {
            timer = 0;
            const next = lines;
            try {
              const res = await api().documents.patch(orgId(), docId, { params: { scope_items: next } });
              doc = objectValue(res.document || res.doc || res).id ? objectValue(res.document || res.doc || res) : { ...doc, params: { ...objectValue(doc.params), scope_items: next } };
              if (cleanText(state.doc?.id) === docId) state.doc = { ...state.doc, ...doc };
              const mark = el.querySelector('[data-pb-saved]');
              if (mark && !gone) { mark.classList.add('on'); setTimeout(() => mark.classList.remove('on'), 1400); }
            } catch (error) { showToast(pbText('pb_title', 'Generate Proposal'), errorMessage(error, 'The lines could not be saved.'), false); }
          };
          const draw = (stepper) => {
            const render = stepper?.renderer?.('line_item_editor');
            if (!render) { holder.innerHTML = `<p class="fmdx-pb-note">${esc(pbText('pb_lines_unavailable', 'Tell me the lines, their quantities and prices, and I\'ll put them on the proposal.'))}</p>`; return; }
            stepper.ensureStyles?.();
            try { handle?.destroy?.(); } catch (e) {}
            lines = arrayValue(objectValue(doc.params).scope_items);
            const readonly = READ_ONLY_STATUSES.includes(cleanText(doc.status));
            const scope = () => ({ params: { ...objectValue(doc.params), scope_items: lines } });
            handle = objectValue(render(holder, {
              item: { kind: 'line_item_editor', writes: 'scope_items', label: pbText('pb_lines_label', 'Line items') }, step: {}, audience: 'internal', readonly, disabled: readonly,
              workflow: {}, services: workflowServices(), hasPreview: false, stepActions: null, scope,
              value: () => lines, write: (value) => { lines = arrayValue(value); clearTimeout(timer); timer = setTimeout(save, 600); },
              writePath: (path, value) => { if (cleanText(path) === 'scope_items') { lines = arrayValue(value); clearTimeout(timer); timer = setTimeout(save, 600); } },
              options: () => [], requestPreview: () => {}, next: () => {}, helpers: objectValue(stepper.helpers)
            }));
          };
          let runtime = null;
          ensureWorkflowRuntime().then((stepper) => { runtime = stepper; if (!gone) draw(stepper); });
          return {
            async refresh(){
              if (timer) return;
              doc = await freshDoc(docId).catch(() => doc);
              if (!gone && runtime && !holder.contains(document.activeElement)) draw(runtime);
            },
            destroy(){ gone = true; try { handle?.destroy?.(); } catch (e) {} if (timer) { clearTimeout(timer); void save(); } }
          };
        }
      };
      // Where each widget's code is, for the dev console's Code tab (flows.md "Dev mode").
      const files = [{ label: 'Proposal builder widgets (documents app)', path: 'public/libraries/apps/documents/project.js' }];
      [measurementsWidget, lineItemsWidget, previewWidget, sendWidget, presentWidget].forEach((widget) => { widget.files = files; });
      // The proposal in each style side by side (GP-335's picker); the one picked is told to the agent with the context.
      const stylesWidget = {
        phone: 'pane',
        mount(el){
          ensureProposalBuilderStyles();
          let handle = null, gone = false;
          el.innerHTML = '<div class="fmdx-pb-pane" data-pb-styles></div>';
          const pane = el.querySelector('[data-pb-styles]');
          loadLibraryScript('apps/documents/style-picker.js', () => !!window.FirstMateDocStylePicker?.mount, FLOWS_VERSION).then((ready) => {
            if (gone) return;
            if (!ready) { pane.innerHTML = `<p class="fmdx-pb-note">${esc(pbText('pb_styles_soon', 'Ask me to change the style: Triangles, Left, Clean or Blank.'))}</p>`; return; }
            handle = window.FirstMateDocStylePicker.mount(pane, { orgId: orgId(), documentId: docId, onPicked: (themeId, label) => { state.pickedStyle = { id: cleanText(themeId), label: cleanText(label) }; } });
          });
          return { refresh: () => handle?.refresh?.(), destroy(){ gone = true; try { handle?.destroy?.(); } catch (e) {} } };
        }
      };
      return { measurements: measurementsWidget, line_items: lineItemsWidget, preview: previewWidget, send: sendWidget, present: presentWidget, styles: stylesWidget };
    }

    /**
     * Opens the proposal builder on a draft; without the agentic flow library it opens the draft's steps. options.thread:
     * the conversation it goes on (GP-512: the one in which Documents' New picked the project).
     */
    async function openProposalBuilder(docRecord, workflowRecord, flowId = PROPOSAL_FLOW_ID, options = {}){
      state.builderFlowId = cleanText(flowId) || PROPOSAL_FLOW_ID;
      closeAgenticViewer();
      destroyWorkflowView();
      destroyEditor();
      setEditorFocus(true);
      state.openingDoc = false;
      state.view = 'proposal_builder';
      state.doc = objectValue(docRecord);
      state.docWorkflow = arrayValue(objectValue(objectValue(workflowRecord).definition).steps).length ? workflowRecord : null;
      syncDetailsTrayHold();
      if (state.returnTo?.armed && !state.returnTo.docId) state.returnTo.docId = cleanText(state.doc.id);
      ensureProposalBuilderStyles();
      // A change order or completion certificate (GP-395) plays its own flow over this draft: its form in the
      // conversation, the document and Send from here; it has no measurements to pull in.
      const docFlow = DOCUMENT_FLOWS[state.builderFlowId] || null;
      root.innerHTML = `<div class="fmdx-pb-host" data-fmdx-proposal-builder><div class="fmdx-state" style="margin:64px auto"><div class="fmdx-spinner"></div><strong>${esc(docFlow ? pbText('pb_opening_document', 'Opening the document…') : pbText('pb_opening', 'Pulling in your measurements…'))}</strong></div></div>`;
      if (embedded) embed.onDocScreen?.();
      syncBack();
      const docId = cleanText(state.doc.id);
      const ready = await loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION);
      if (state.destroyed || state.view !== 'proposal_builder' || cleanText(state.doc?.id) !== docId) return;
      if (!ready) { state.view = 'editor'; openWorkflowView(state.doc, workflowRecord); return; }
      if (!docFlow) state.doc = await pullProposalMeasurements(state.doc);
      if (state.destroyed || state.view !== 'proposal_builder' || cleanText(state.doc?.id) !== docId) return;
      const host = root.querySelector('[data-fmdx-proposal-builder]');
      // A host that shows documents in a frame of its own (embed.focus false: the documents setup's first proposal) is too
      // small for the workspace: it opens in a window over the page, and closing it ends the document as leaving it does.
      // A phone (GP-366, Jack): the workflow is full screen over the project (no project header or tabs), for the room.
      const windowed = (embedded && embed.focus === false) || phoneWorkflow();
      host.innerHTML = windowed ? `<div class="fmdx-state" style="margin:64px auto"><i class="fas ${docFlow ? docFlow.icon : 'fa-wand-magic-sparkles'}"></i><strong>${esc(docFlow ? docFlow.open() : pbText('pb_open_elsewhere', 'Generate Proposal is open.'))}</strong></div>` : '';
      try {
        state.proposalBuilder = window.FirstMateAgenticFlow.open(windowed ? null : host, {
          orgId: orgId(),
          flowId: cleanText(flowId) || PROPOSAL_FLOW_ID,
          // The proposal's own title, whatever its conversation went on into (Jack, GP-366: never "Order a measurement
          // report" when it ordered one, opened again or not).
          ...((cleanText(flowId) || PROPOSAL_FLOW_ID) === PROPOSAL_FLOW_ID ? { title: pbText('pb_title', 'Generate Proposal') } : {}),
          subject: { document_id: docId },
          ...(cleanText(options.thread) ? { thread: cleanText(options.thread) } : {}),
          widgets: docFlow ? documentFlowWidgets(docId) : proposalWidgets(docId),
          // A proposal with no measurements orders its report in the same workspace (GP-342, the agentic report order about
          // this project), and comes back to this proposal after.
          onNext: async ({ flow, render }) => {
            // Another kind of document (GP-390, agentic_flow_switch): the same conversation goes on in that flow.
            if (render?.switch === true) return switchDocumentFlow(flow);
            if (flow === 'measurement_order') return projectId() ? { subject: { project_id: projectId() } } : null;
            if (flow === PROPOSAL_FLOW_ID) { state.doc = await pullProposalMeasurements(state.doc).catch(() => state.doc); return { subject: { document_id: docId }, widgets: proposalWidgets(docId) }; }
            return null;
          },
          // A reply that changed something (its "What changed") draws the open document again (GP-366: the preview kept
          // the old document after the agent changed its text and layout).
          onReply: (message) => { if (arrayValue(objectValue(message?.data).changes).length && state.proposalBuilder?.opened?.includes?.('preview')) void state.proposalBuilder.refresh?.('preview'); },
          // No header buttons (Jack): editing the document by hand is the Document tab's own Edit manually.
          getContext: () => ({ ...(projectId() ? { projectId: projectId() } : {}), ...(state.pickedStyle?.label ? { style: state.pickedStyle.label } : {}), switch_to: DOCUMENT_FLOW_SWITCHES }),
          files: [docFlow ? { label: 'Document flows (server)', path: 'public/v1/documents/document-flows.ts' } : { label: 'Proposal tools (server)', path: 'public/v1/documents/proposal-assistant.ts' }, { label: 'Agentic flows (server)', path: 'public/v1/flows/agentic.ts' }],
          onClose: () => closeProposalBuilder()
        });
      } catch (error) {
        console.warn('The proposal builder could not open; opening the steps', error);
        state.view = 'editor';
        openWorkflowView(state.doc, workflowRecord);
      }
    }
    /** A phone (GP-366): agentic document workflows open full screen over the project window. */
    const phoneWorkflow = () => { try { return !!window.matchMedia?.('(max-width: 900px)').matches; } catch (e) { return false; } };
    /** Ends the builder without leaving the document (to its steps or the editor). */
    function leaveProposalBuilder(){
      const handle = state.proposalBuilder;
      state.proposalBuilder = null;
      try { handle?.close?.({ quiet: true }); } catch (e) {}
      state.view = 'editor';
    }
    /**
     * The agentic documents setup (GP-317, `documents_setup`, launch point `documents.setup`): full screen here like the
     * builder, chained (agent.next) into Generate Proposal on a new draft of the proposal template it set up.
     */
    async function openAgenticSetup(flowId = 'documents_setup'){
      closeAgenticViewer();
      destroyWorkflowView();
      destroyEditor();
      setEditorFocus(true);
      state.openingDoc = false;
      state.view = 'proposal_builder';
      state.doc = null;
      state.docWorkflow = null;
      // The workflow takes the window: the project details tray slides away until it ends.
      syncDetailsTrayHold();
      ensureProposalBuilderStyles();
      root.innerHTML = `<div class="fmdx-pb-host" data-fmdx-proposal-builder></div>`;
      if (embedded) embed.onDocScreen?.();
      syncBack();
      if (!await loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION)) { closeProposalBuilder(); return false; }
      if (state.destroyed || state.view !== 'proposal_builder') return false;
      const host = root.querySelector('[data-fmdx-proposal-builder]');
      // Full screen on a phone (GP-366), as the builder.
      const windowed = phoneWorkflow();
      if (windowed) host.innerHTML = `<div class="fmdx-state" style="margin:64px auto"><i class="fas fa-wand-magic-sparkles"></i><strong>${esc(pbText('pb_open_elsewhere', 'Generate Proposal is open.'))}</strong></div>`;
      state.proposalBuilder = window.FirstMateAgenticFlow.open(windowed ? null : host, {
        orgId: orgId(),
        flowId: cleanText(flowId) || 'documents_setup',
        subject: {},
        widgets: {},
        // The first proposal: a draft of the template the setup made (the library proposal when it made none), with the
        // project's measurements, opened in Generate Proposal in the same workspace.
        onNext: async () => {
          let made = null;
          for (const templateId of ['tpl_setup_proposal', firstText(objectValue(libraryProposalTemplate()).id)].filter(Boolean)) {
            try { await startFromTemplate(templateId, { open: false, onCreated: (created) => { made = created; } }); break; } catch (error) { console.warn('The first proposal could not be made from', templateId, error); }
          }
          if (!made?.doc?.id) return null;
          state.flowDocIds.add(cleanText(made.doc.id));
          state.doc = await pullProposalMeasurements(made.doc);
          state.docWorkflow = made.workflow || null;
          syncDetailsTrayHold();
          return { subject: { document_id: cleanText(made.doc.id) }, widgets: proposalWidgets(cleanText(made.doc.id)) };
        },
        getContext: () => ({ ...(projectId() ? { projectId: projectId() } : {}) }),
        files: [{ label: 'Documents setup tool (server)', path: 'public/v1/documents/setup-assistant.ts' }],
        onClose: () => closeProposalBuilder()
      });
      return true;
    }
    /**
     * New document's Other (GP-616): the project window's agent (else the assistant) with the request started in its
     * message box, for the person to finish and send. The agent looks for a template first and builds one when none fits.
     */
    function askAssistantForDocument(text){
      const fill = (input) => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus({ preventScroll: true });
        try { input.setSelectionRange(text.length, text.length); } catch (error) { /* not a text field */ }
      };
      const assistant = () => {
        let global = null;
        try { global = window.top?.PlatformAssistant || null; } catch (error) { /* another origin */ }
        global = global || window.PlatformAssistant;
        if (!global?.open) return;
        Promise.resolve(global.open()).then(() => global.setDraft?.(text)).catch(() => null);
      };
      const agentInput = () => [...document.querySelectorAll('.fm-project-tray-panel [data-fma="input"], .fm-project-content [data-fma="input"]')].find((input) => input.offsetParent !== null) || null;
      if (!document.querySelector('[data-tray="agent"]')) { assistant(); return; }
      window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail: { key: 'agent' } }));
      const now = agentInput();
      if (now) { fill(now); return; }
      let done = false;
      const finish = (input) => { if (done) return; done = true; observer.disconnect(); clearTimeout(timer); if (input) fill(input); else assistant(); };
      const observer = new MutationObserver(() => { const input = agentInput(); if (input) finish(input); });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'style', 'aria-selected'] });
      const timer = setTimeout(() => finish(agentInput()), 6000);
    }
    /**
     * A first proposal straight into Generate Proposal: a draft of the company's proposal (else the library's), then the
     * builder. options.onFinish: a host's return (New document's, GP-389), run when the person leaves that proposal.
     */
    async function openFirstProposal(flowId = PROPOSAL_FLOW_ID, options = {}){
      let made = null;
      const onFinish = typeof options.onFinish === 'function' ? options.onFinish : undefined;
      for (const templateId of ['tpl_setup_proposal', firstText(objectValue(libraryProposalTemplate()).id, 'tpl_instant_roofing_detailed')]) {
        try { await startFromTemplate(templateId, { open: false, onFinish, onCreated: (created) => { made = created; } }); if (made?.doc?.id) break; } catch (error) { /* the next one */ }
      }
      if (!made?.doc?.id || state.destroyed) return false;
      state.flowDocIds.add(cleanText(made.doc.id));
      openProposalBuilder(made.doc, made.workflow, flowId);
      return true;
    }
    /**
     * A document flow started before it had a project (GP-512, the company Documents app's New): its draft on this
     * project, from the template its switch would use (the proposal's own, else the company's default for the kind), opened
     * in that flow carrying the conversation the project was picked in (options.thread). False when it could not be made.
     */
    async function startDocumentFlow(flowId, options = {}){
      if (flowId !== PROPOSAL_FLOW_ID && !DOCUMENT_FLOWS[flowId]) return false;
      await loadPickerData().catch(() => {});
      const kind = DOCUMENT_FLOWS[flowId];
      const templates = kind ? [defaultTemplateFor(kind.type, kind.template)] : ['tpl_setup_proposal', firstText(objectValue(libraryProposalTemplate()).id, 'tpl_instant_roofing_detailed')];
      let made = null;
      for (const templateId of templates.filter(Boolean)) {
        try { await startFromTemplate(templateId, { open: false, onCreated: (created) => { made = created; } }); if (made?.doc?.id) break; } catch (error) { /* the next one */ }
      }
      if (!made?.doc?.id || state.destroyed) return false;
      state.flowDocIds.add(cleanText(made.doc.id));
      await openProposalBuilder(made.doc, made.workflow, flowId, { thread: cleanText(options.thread) });
      return true;
    }
    /** The library's default proposal template, from the picker's data (the setup's fallback). */
    function libraryProposalTemplate(){
      const templates = arrayValue(objectValue(state.pickerData).templates);
      const proposals = templates.filter((tpl) => cleanText(tpl.document_type) === 'proposal');
      return proposals.find((tpl) => objectValue(tpl.metadata).default === true) || proposals.find((tpl) => cleanText(tpl.id) === 'tpl_instant_roofing_detailed') || proposals[0] || null;
    }
    /*
     * One conversation for every document (GP-390, flows.md "Switching between document flows"): a proposal that turns
     * out to be an invoice (or back) switches in this same workspace, the chat going on. Generate Invoice
     * (`invoice_generate`) is about the project, its widgets its own source (flows/agentic-invoice-widgets.js); a
     * proposal gets a new draft here, with the builder's widgets. A draft left empty by the switch is archived.
     */
    const INVOICE_FLOW_ID = 'invoice_generate';
    /*
     * Generate Change Order and Generate Completion Certificate (GP-395, documents/document-flows.ts): each on a draft of
     * its type made here from the company's default template; its questions are the draft's own workflow steps in the
     * conversation (the widget source `document`, flows/agentic-document-widgets.js), the document and Send are the
     * builder's (proposalWidgets: preview, send). New › Change order / Completion certificate opens it.
     */
    const DOCUMENT_FLOWS = {
      change_order_generate: { type: 'change_order', template: 'tpl_change_order_default', icon: 'fa-pen-to-square', open: () => pbText('pb_change_order_open_elsewhere', 'Generate Change Order is open.') },
      completion_certificate_generate: { type: 'completion_certificate', template: 'tpl_roofing_completion_certificate', icon: 'fa-flag-checkered', open: () => pbText('pb_completion_open_elsewhere', 'Generate Completion Certificate is open.') }
    };
    const documentFlowFor = (type) => Object.keys(DOCUMENT_FLOWS).find((flow) => DOCUMENT_FLOWS[flow].type === cleanText(type)) || '';
    const DOCUMENT_FLOW_SWITCHES = [PROPOSAL_FLOW_ID, INVOICE_FLOW_ID, ...Object.keys(DOCUMENT_FLOWS)].join(',');
    /** A document flow's widgets: the builder's document and Send; the form lends the draft's workflow this host's services. */
    function documentFlowWidgets(docId){
      (window.__fmAgenticDocumentHosts ||= new Map()).set(docId, () => ({ services: workflowServices(), scope: { project: project() } }));
      if (!state.documentFlowSaves) {
        // The form saved the draft: the open document is drawn again.
        state.documentFlowSaves = (event) => {
          if (state.destroyed || state.view !== 'proposal_builder' || cleanText(event?.detail?.documentId) !== cleanText(state.doc?.id)) return;
          if (state.proposalBuilder?.opened?.includes?.('preview')) void state.proposalBuilder.refresh?.('preview');
        };
        window.addEventListener('fm:agentic-document:saved', state.documentFlowSaves);
      }
      const { preview, send } = proposalWidgets(docId);
      return { preview, send };
    }
    /** The company's default template for a kind of document (the picker's), else the library's. */
    function defaultTemplateFor(type, fallback){
      const templates = arrayValue(objectValue(state.pickerData).templates).filter((tpl) => cleanText(tpl.document_type) === type);
      return firstText(objectValue(templates.find((tpl) => objectValue(tpl.metadata).default === true)).id, fallback, objectValue(templates[0]).id);
    }
    async function switchDocumentFlow(flow){
      const leaving = objectValue(state.doc);
      const leave = async () => {
        const id = cleanText(leaving.id);
        if (!id || !state.flowDocIds.has(id) || cleanText(leaving.status || 'draft') !== 'draft') return;
        const doc = await freshDoc(id).catch(() => leaving);
        // Only one nothing was put on: no lines, no change described, no items still to finish (GP-395).
        const params = objectValue(doc.params);
        if (arrayValue(params.scope_items).length || cleanText(params.reason) || cleanText(params.punch_list)) return;
        state.flowDocIds.delete(id);
        await api().documents.archive(orgId(), id).catch((error) => console.warn('The empty draft could not be archived', error));
        loadDocs({ silent: true });
      };
      if (flow === INVOICE_FLOW_ID) {
        if (!projectId()) return null;
        await leave();
        state.doc = null;
        state.docWorkflow = null;
        state.builderFlowId = INVOICE_FLOW_ID;
        syncDetailsTrayHold();
        return { subject: { project_id: projectId() } };
      }
      if (DOCUMENT_FLOWS[flow]) {
        const kind = DOCUMENT_FLOWS[flow];
        let made = null;
        try { await startFromTemplate(defaultTemplateFor(kind.type, kind.template), { open: false, onCreated: (created) => { made = created; } }); } catch (error) { console.warn('The draft could not be made for', flow, error); }
        if (!made?.doc?.id) return null;
        await leave();
        state.flowDocIds.add(cleanText(made.doc.id));
        state.doc = made.doc;
        state.docWorkflow = made.workflow || null;
        state.builderFlowId = flow;
        syncDetailsTrayHold();
        return { subject: { document_id: cleanText(made.doc.id) }, widgets: documentFlowWidgets(cleanText(made.doc.id)) };
      }
      if (flow !== PROPOSAL_FLOW_ID) return null;
      let made = null;
      for (const templateId of ['tpl_setup_proposal', firstText(objectValue(libraryProposalTemplate()).id, 'tpl_instant_roofing_detailed')]) {
        try { await startFromTemplate(templateId, { open: false, onCreated: (created) => { made = created; } }); if (made?.doc?.id) break; } catch (error) { /* the next one */ }
      }
      if (!made?.doc?.id) return null;
      await leave();
      state.flowDocIds.add(cleanText(made.doc.id));
      state.doc = await pullProposalMeasurements(made.doc).catch(() => made.doc);
      state.docWorkflow = made.workflow || null;
      state.builderFlowId = PROPOSAL_FLOW_ID;
      syncDetailsTrayHold();
      return { subject: { document_id: cleanText(made.doc.id) }, widgets: proposalWidgets(cleanText(made.doc.id)) };
    }
    /** The assistant's switch as the agentic player reads it (flags not read yet count as on). */
    function assistantOnForFlows(){
      try {
        const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
        return !flags?.current?.() || flags.has?.('apps', 'assistant') === true || flags.value?.('apps', 'assistant', false) === true;
      } catch (error) { return true; }
    }
    /** Generate Invoice (GP-390) full screen in this tab, as the builder; false when the player is not there. */
    async function openInvoiceFlow(){
      if (!projectId()) return false;
      closeAgenticViewer();
      destroyWorkflowView();
      destroyEditor();
      setEditorFocus(true);
      state.openingDoc = false;
      state.view = 'proposal_builder';
      state.doc = null;
      state.docWorkflow = null;
      state.builderFlowId = INVOICE_FLOW_ID;
      syncDetailsTrayHold();
      ensureProposalBuilderStyles();
      root.innerHTML = `<div class="fmdx-pb-host" data-fmdx-proposal-builder></div>`;
      if (embedded) embed.onDocScreen?.();
      syncBack();
      if (!await loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION)) { closeProposalBuilder(); return false; }
      if (state.destroyed || state.view !== 'proposal_builder') return false;
      const host = root.querySelector('[data-fmdx-proposal-builder]');
      const windowed = (embedded && embed.focus === false) || phoneWorkflow();
      if (windowed) host.innerHTML = `<div class="fmdx-state" style="margin:64px auto"><i class="fas fa-file-invoice-dollar"></i><strong>${esc(pbText('pb_invoice_open_elsewhere', 'Generate Invoice is open.'))}</strong></div>`;
      state.proposalBuilder = window.FirstMateAgenticFlow.open(windowed ? null : host, {
        orgId: orgId(),
        flowId: INVOICE_FLOW_ID,
        subject: { project_id: projectId() },
        widgets: {},
        onNext: async ({ flow, render }) => (render?.switch === true ? switchDocumentFlow(flow) : null),
        getContext: () => ({ projectId: projectId(), switch_to: DOCUMENT_FLOW_SWITCHES }),
        files: [{ label: 'Invoice flow (server)', path: 'public/v1/documents/invoice-assistant.ts' }, { label: 'Agentic flows (server)', path: 'public/v1/flows/agentic.ts' }],
        onClose: () => closeProposalBuilder()
      });
      return true;
    }
    function closeProposalBuilder(){
      if (state.view !== 'proposal_builder') return;
      const closing = state.doc, handle = state.proposalBuilder;
      state.proposalBuilder = null;
      try { handle?.close?.({ quiet: true }); } catch (e) {}
      setEditorFocus(false);
      state.view = 'list';
      state.doc = null;
      if (closing?.id) { state.flowDocIds.delete(cleanText(closing.id)); window.__fmAgenticDocumentHosts?.delete?.(cleanText(closing.id)); }
      syncDetailsTrayHold();
      state.docWorkflow = null;
      render();
      syncBack();
      loadDocs({ silent: true });
      if (closing?.id && cleanText(state.returnTo?.docId) === cleanText(closing.id)) finishDocumentReturn(closing);
    }

    /**
     * A new draft from one template, opened on its workflow, as New document starts one (its parameters' defaults, its
     * workflow, the kind's name as its title, GP-106): for a host that has already chosen the template (the document setup's
     * first proposal, FM-614). options.onFinish: the person goes back to the host when done with it. Returns the draft.
     */
    async function startFromTemplate(templateId, options = {}){
      const detail = await api().templates.get(orgId(), templateId);
      const template = objectValue(detail.template || detail);
      if (!template.id) throw new Error('That template is not available.');
      const meta = objectValue(template.metadata);
      const workflowId = meta.disable_default_workflow === true ? '' : firstText(meta.default_workflow_id, template.workflow_id, template.default_workflow_id);
      const [record, definition] = await Promise.all([
        workflowId && api().workflows?.get ? api().workflows.get(orgId(), workflowId).then(normalizeWorkflowRecord).catch(() => null) : null,
        templateDefinition(template).catch(() => null),
        loadCatalog()
      ]);
      const type = cleanText(template.document_type) || 'generic';
      // A proposal opens in the flow its launch point picks (GP-317), as New › Proposal does: the documents setup's
      // first proposal included. The selector closed here keeps the steps.
      // options.open false: only made (a chained agentic flow opens it, GP-317), handed back through options.onCreated.
      const chosen = type === 'proposal' && record && options.open !== false ? await chooseProposalFlow() : '';
      const agenticFlow = cleanText(chosen).startsWith('agentic:') ? cleanText(chosen).slice('agentic:'.length) : '';
      const catalogType = arrayValue(state.catalog?.types).find((t) => firstText(t.id, t.type) === type) || {};
      const defs = { ...objectValue(catalogType.param_schema), ...objectValue(definition?.params) };
      const params = {};
      Object.entries(defs).forEach(([key, def]) => { params[key] = window.FMDocModel?.paramDefaultValue ? window.FMDocModel.paramDefaultValue(def) : (objectValue(def).default ?? null); });
      const res = await createDocumentRecord({
        document_type: type,
        template_id: template.id,
        workflow_id: record ? workflowId : null,
        title: firstText(options.title, typeMeta(type, state.catalog?.types).label),
        params
      });
      const doc = objectValue(res.document || res.doc || res);
      if (!doc.id) throw new Error('The document could not be created.');
      if (typeof options.onFinish === 'function') state.returnTo = { onFinish: options.onFinish, docId: cleanText(doc.id), armed: true };
      rememberStandaloneDoc(doc);
      loadDocs({ silent: true });
      try { options.onCreated?.({ doc, workflow: record }); } catch (error) { console.warn('onCreated failed', error); }
      if (options.open === false) return doc;
      if (record && agenticFlow) openProposalBuilder(doc, record, agenticFlow);
      else if (record) openWorkflowView(doc, record); else openEditor(doc);
      return doc;
    }

    // ========================================================== create flow
    // `prefill` supports the amend flow: { document_type, title, params }.
    // options.inlineHost renders the wizard INTO that element (doc-first
    // flows fill the modal's right panel) instead of a floating modal.
    async function openCreateModal(prefill = {}, options = {}){
      if (!api()) { showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_85a81051cef7b8","The documents service is not available.") ?? "The documents service is not available."), false); return; }
      // A host whose New makes more than documents (the Docs tab: files, scans, folders) calls it New (GP-277).
      const hostNew = typeof options.onUploadFiles === 'function' || typeof options.onCreateFolder === 'function';
      const contentHtml = `<h2><i class="fas fa-file-medical"></i>${hostNew ? (globalThis.PlatformLanguage?.htmlText("documents","m_5fe01108f83039"," New") ?? " New") : (globalThis.PlatformLanguage?.htmlText("documents","m_7754e23bbfc088"," New document") ?? " New document")}</h2><div data-create-body><div class="fmdx-state" style="min-height:140px"><div class="fmdx-spinner"></div></div></div>`;
      // A host's return (options.onFinish, finishDocumentReturn): it belongs to the document this wizard starts. Closing
      // the wizard without starting anything returns at once; a scan or an upload hands the person on without it.
      const ret = typeof options.onFinish === 'function' ? { onFinish: options.onFinish, docId: '', armed: false } : null;
      if (ret) state.returnTo = ret;
      let handedOff = false;
      // Pictures drawn while the picker is open go into its tiles.
      const offThumbnails = api()?.thumbnails?.follow(orgId(), (drawn) => {
        const row = drawn?.kind === 'template' && !drawn.draft && arrayValue(templates).find((entry) => cleanText(entry.id) === drawn.id);
        if (row) { row.thumbnail = drawn.thumbnail; paintTiles(drawn.id); }
      });
      const onClose = () => {
        offThumbnails?.();
        options.onClose?.();
        if (ret && !handedOff && state.returnTo === ret) finishDocumentReturn(null);
      };
      let modal;
      if (options.inlineHost) {
        ensureInlineStyles();
        const host = options.inlineHost;
        host.innerHTML = `<div class="fmdx-inline-wrap"><div class="fmdx-modal fmdx-create-modal">${contentHtml}</div></div>`;
        const el = host.querySelector('.fmdx-modal');
        modal = {
          el,
          body: el,
          close(){
            host.innerHTML = '';
            onClose();
          }
        };
      } else {
        // On a phone the first step is a tray; picking a template grows it to full screen (FM-570).
        modal = openModal(contentHtml, { onClose, className: 'fmdx-create-modal', tray: true });
      }
      if (ret) {
        // The wizard's own closes (the X and the scrim call onClose directly) all hand the person on.
        const close = modal.close;
        modal.close = () => { handedOff = true; if (!ret.armed && state.returnTo === ret) state.returnTo = null; close(); };
      }
      const body = modal.el.querySelector('[data-create-body]');
      // What was loaded before paints at once; the fresh copy replaces it when it comes (FM-572).
      const fresh = loadPickerData();
      const shared = loadProposalSetup();
      const shown = state.pickerData || await fresh;
      // The proposal setup Operations runs too (GP-221): when a proposal is set up, and how its setup is played.
      const proposalSetup = await shared;
      if (!modal.el.isConnected) return;
      let { catalog, templates, pinSettings, typeSettings } = shown;
      const wizard = { type: cleanText(prefill.document_type).toLowerCase(), template: null, departmentId: state.departmentId };

      function typesList(){
        const types = arrayValue(catalog.types);
        if (types.length) return types;
        return Object.keys(TYPE_META).filter((k) => k !== 'receipt').map((id) => ({ id, label: typeMeta(id).label, icon: TYPE_META[id].icon }));
      }

      // One screen: search, the organization's pinned templates, then the
      // whole library filtered by type (and department). Picking a template
      // starts the document; Upload is its own button.
      const savedPins = () => objectValue(objectValue(pinSettings).settings).pinned_template_ids;
      const picker = { query: '', departments: null, pins: Array.isArray(savedPins()) ? savedPins().map(cleanText) : null, pinsTouched: false, typesTouched: false };
      const PIN_LIMIT = 12;
      // System templates (payment receipts, payroll reports) are produced by
      // other apps and are never started by hand.
      const activeTemplates = () => arrayValue(templates).filter((t) => cleanText(t.status).toLowerCase() !== 'archived' && objectValue(t.metadata).system !== true);
      // Document types are the organization's own groupings. Each has a kind:
      // the built-in behavior a blank document of that type gets.
      const org = {};
      function readTypes(){
        Object.assign(org, { types: arrayValue(objectValue(typeSettings).types).map(objectValue), assignments: objectValue(objectValue(typeSettings).assignments), kinds: arrayValue(objectValue(typeSettings).kinds).map(objectValue) });
        if (!org.types.length) org.types = typesList().map((type) => ({ id: firstText(type.id, type.type), label: firstText(type.label, typeMeta(firstText(type.id, type.type)).label), kind: firstText(type.id, type.type), color: '', icon: '', department_ids: [], archived: false }));
      }
      readTypes();
      const liveTypes = () => org.types.filter((type) => type.archived !== true);
      const TYPE_COLORS = ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#db2777', '#0891b2', '#65a30d', '#b45309', '#4f46e5', '#be123c', '#059669', '#9333ea'];
      /**
       * The type's own color, else one of a spread of distinct hues by its place in the list (never two alike until they
       * run out). `list` is the list it is in: the type editor's draft holds copies (GP-98).
       */
      function typeColor(type, list = org.types){
        if (cleanText(type.color)) return type.color;
        const taken = new Set(list.map((entry) => cleanText(entry.color).toLowerCase()).filter(Boolean));
        const free = TYPE_COLORS.filter((color) => !taken.has(color));
        const unset = list.filter((entry) => !cleanText(entry.color));
        return (free.length ? free : TYPE_COLORS)[Math.max(0, unset.indexOf(type)) % (free.length || TYPE_COLORS.length)];
      }
      const typeView = (type, list) => { const base = typeMeta(type.kind, catalog.types); return { id: type.id, label: firstText(type.label, base.label), color: typeColor(type, list), icon: firstText(type.icon, base.icon), kind: firstText(type.kind, 'generic') }; };
      /** The type a template is filed under: where it was moved, else the first type of its kind. */
      function typeOf(tpl){
        const moved = liveTypes().find((type) => type.id === cleanText(org.assignments[cleanText(tpl.id)]));
        return moved || liveTypes().find((type) => cleanText(type.kind) === cleanText(tpl.document_type)) || null;
      }
      const OTHER = { id: '__other__', label: 'Other', color: '#667085', icon: 'fa-file', kind: 'generic' };
      const viewOf = (tpl) => { const type = typeOf(tpl); return type ? typeView(type) : OTHER; };
      const isUploadTemplate = (tpl) => cleanText(objectValue(tpl.metadata).intake) === 'upload';
      const departments = () => (state.departmentContext.enabled ? arrayValue(state.departmentContext.departments).map(objectValue) : []);
      /** The user's own departments to start with; everything when they have none or see them all. */
      function selectedDepartments(){
        if (picker.departments) return picker.departments;
        const own = arrayValue(state.departmentContext.member_department_ids).filter((id) => departments().some((entry) => entry.id === id));
        picker.departments = new Set(own.length ? own : departments().map((entry) => entry.id));
        return picker.departments;
      }
      function inDepartments(tpl){
        const all = departments();
        if (!all.length) return true;
        const chosen = selectedDepartments();
        if (chosen.size === all.length) return true;
        // A type belongs to departments; a template may narrow that further.
        const allows = (ids) => !arrayValue(ids).length || arrayValue(ids).some((id) => chosen.has(id));
        return allows(objectValue(typeOf(tpl)).department_ids) && allows(tpl.department_ids);
      }
      /** Until the organization pins its own, the everyday documents: a proposal, an invoice, a change order and a completion certificate. */
      function defaultPins(){
        const list = activeTemplates().filter((tpl) => !isUploadTemplate(tpl));
        const named = arrayValue(objectValue(objectValue(pinSettings).settings).default_pinned_template_ids).map(cleanText).filter((id) => list.some((tpl) => cleanText(tpl.id) === id));
        if (named.length) return named;
        return ['proposal', 'invoice', 'change_order', 'completion_certificate']
          .map((type) => list.filter((tpl) => cleanText(tpl.document_type) === type))
          .map((group) => group.find((tpl) => objectValue(tpl.metadata).default === true) || group[0])
          .filter(Boolean).map((tpl) => cleanText(tpl.id));
      }
      const pins = () => (picker.pins || defaultPins()).filter((id) => activeTemplates().some((tpl) => cleanText(tpl.id) === id));
      async function togglePin(id){
        const next = pins().includes(id) ? pins().filter((entry) => entry !== id) : [...pins(), id].slice(0, PIN_LIMIT);
        picker.pins = next;
        picker.pinsTouched = true;
        state.pickerWrites += 1;
        if (state.pickerData) state.pickerData = { ...state.pickerData, pinSettings: { ...objectValue(state.pickerData.pinSettings), settings: { ...objectValue(objectValue(state.pickerData.pinSettings).settings), pinned_template_ids: next } } };
        renderStepOne();
        try { await api().documents.pinTemplates(orgId(), next); }
        catch (error) { showToast('Documents', errorMessage(error, 'The pinned templates could not be saved.'), false); }
      }
      /**
       * Proposals the organization has not set up (GP-98): the library's proposals are one Proposal, and starting one
       * opens the documents setup on how they write proposals. Their own proposal (the setup's, or one they made or
       * edited) is set up; library copies (`metadata.preset`) are not.
       */
      const isLibraryCopy = (tpl) => objectValue(tpl.metadata).preset === true || !!objectValue(tpl.metadata).library;
      const isLibraryProposal = (tpl) => cleanText(tpl.document_type) === 'proposal' && isLibraryCopy(tpl) && !isUploadTemplate(tpl);
      const proposalsUnused = () => proposalSetup ? !proposalSetup.proposalsSetUp(activeTemplates()) : !activeTemplates().some((tpl) => cleanText(tpl.document_type) === 'proposal' && !isLibraryCopy(tpl) && !isUploadTemplate(tpl));
      /** The library proposal started when the setup cannot be played (the person may not run it). */
      function libraryProposal(){
        const list = activeTemplates().filter(isLibraryProposal);
        return list.find((tpl) => objectValue(tpl.metadata).default === true) || list.find((tpl) => cleanText(tpl.id) === 'tpl_instant_roofing_detailed') || list[0] || null;
      }
      function setupGuides(){
        const guides = typeof guidesRuntime === 'function' ? guidesRuntime() : null;
        return guides && proposalSetup && guides.experience?.(proposalSetup.PROPOSAL_SETUP) ? guides : null;
      }
      /**
       * Sets up proposals once the person has picked Proposal here; false when they may not set documents up (the library
       * proposal then starts). The kind is asked first, here (GP-389): New document no longer plays the guided setup's
       * own kind question. A proposal's setup is Generate Proposal (the agentic one, launch point documents.setup's
       * default, GP-317), opened at once with no selector; the guided proposal questions only when it cannot open. A
       * host's return (Ops' quick start) runs when the person leaves that proposal, or once the guided setup ends.
       */
      function startProposalSetup(){
        const guides = setupGuides();
        if (!guides) return false;
        const back = ret && state.returnTo === ret ? ret : null;
        // Closing the wizard hands the person on without returning them (its close drops the unarmed return).
        modal.close();
        // The one guided proposal setup (proposal-setup.js), the one Operations' "Create a proposal" plays.
        const guided = () => Promise.resolve().then(() => proposalSetup.playProposalSetup(guides.play))
          .catch(() => null)
          .then(() => { try { back?.onFinish(null); } catch (error) { console.warn('Returning from the documents setup failed', error); } });
        openFirstProposal(PROPOSAL_FLOW_ID, { onFinish: back?.onFinish })
          .then((opened) => { if (!opened && !state.destroyed) guided(); }, () => { if (!state.destroyed) guided(); });
        return true;
      }
      /** The library's one Proposal, standing for its proposals until the organization sets up its own. */
      const PROPOSAL_ENTRY = '__proposal__';
      function proposalEntry(){
        const base = libraryProposal();
        if (!base) return null;
        const type = liveTypes().find((entry) => cleanText(entry.kind) === 'proposal');
        return { ...base, id: PROPOSAL_ENTRY, name: type ? firstText(type.label, 'Proposal') : 'Proposal', description: 'How you write proposals: set them up once, then every proposal starts from your own.', standsFor: base };
      }

      /**
       * A pinned tile is one word in its type's color: the template's short name (the setup's contingency agreement),
       * else the type's name when it is the only pinned template of that type, else the template's own name.
       */
      /**
       * A tile's picture is the template's own (documents/thumbnails.ts), painted once the tile is on the page; its
       * type's icon stands where there is no picture: an upload, and a template with nothing on it.
       */
      const pictureRow = (tpl) => { const row = tpl.standsFor || tpl; return !isUploadTemplate(tpl) && api()?.thumbnails?.of(row) ? row : null; };
      const tilePictureHtml = (tpl, icon) => `<span class="fmdx-thumb" data-tile-picture="${esc(cleanText((tpl.standsFor || tpl).id))}">${pictureRow(tpl) ? '' : `<span class="fmdx-tpl-icon"><i class="fas ${esc(icon)}"></i></span>`}</span>`;
      function paintTiles(only = ''){
        body.querySelectorAll('[data-tile-picture]').forEach((el) => {
          const tpl = (!only || el.dataset.tilePicture === only) && arrayValue(templates).find((entry) => cleanText(entry.id) === el.dataset.tilePicture);
          if (tpl && pictureRow(tpl)) api().thumbnails.paint(el, orgId(), 'template', { id: tpl.id, thumbnail: tpl.thumbnail });
        });
      }
      function tileHtml(tpl, pinned, pinnedList = []){
        const meta = viewOf(tpl.standsFor || tpl);
        const upload = isUploadTemplate(tpl);
        const id = cleanText(tpl.id);
        const name = firstText(tpl.name, 'Template');
        if (pinned) {
          const alone = meta.id !== OTHER.id && pinnedList.filter((entry) => viewOf(entry).id === meta.id).length === 1;
          const label = firstText(objectValue(tpl.metadata).short_name, alone ? meta.label : name);
          return `
          <div class="fmdx-tpl pinned" style="--fmdx-type:${esc(meta.color)}" title="${esc(name)}">
            <button type="button" class="fmdx-tpl-open" data-pick-template="${esc(id)}" aria-label="${esc(label)}">
              ${tilePictureHtml(tpl, upload ? 'fa-file-arrow-up' : meta.icon)}
              <span class="fmdx-tpl-text"><strong>${esc(label)}</strong></span>
            </button>
          </div>`;
        }
        const entry = id === PROPOSAL_ENTRY;
        const isPinned = pins().includes(id);
        return `
          <div class="fmdx-tpl" style="--fmdx-type:${esc(meta.color)}" title="${esc(firstText(tpl.description, tpl.name))}">
            <button type="button" class="fmdx-tpl-open" data-pick-template="${esc(id)}">
              ${tilePictureHtml(tpl, upload ? 'fa-file-arrow-up' : meta.icon)}
              <span class="fmdx-tpl-text"><strong>${esc(name)}</strong><small>${esc(entry && setupGuides() ? 'Not set up yet' : meta.label)}</small></span>
            </button>
            ${entry ? '' : `<button type="button" class="fmdx-tpl-pin ${isPinned ? 'on' : ''}" data-pin-template="${esc(id)}" title="${isPinned ? 'Unpin for everyone' : 'Pin for everyone'}" aria-pressed="${isPinned}"><i class="fas fa-thumbtack"></i></button>`}
          </div>`;
      }

      function renderStepOne(){
        modal.shape?.(true, drawStepOne);
      }
      function drawStepOne(){
        const query = picker.query.trim().toLowerCase();
        const matches = (tpl) => !query || [tpl.name, tpl.description, viewOf(tpl.standsFor || tpl).label].some((value) => cleanText(value).toLowerCase().includes(query));
        // Asked for one type (picker.onlyType): only that type's templates, with no upload, scan or folder (GP-503).
        const ofOnlyType = (tpl) => !picker.onlyType || cleanText(objectValue(tpl.standsFor || tpl).document_type) === picker.onlyType;
        const pinned = query ? [] : pins().map((id) => activeTemplates().find((tpl) => cleanText(tpl.id) === id)).filter(Boolean).filter(inDepartments).filter(ofOnlyType);
        // One flat set of color-coded tiles, A to Z (GP-98): no rows per type. The library's proposals are not tiles of
        // their own: until the organization has a proposal of its own they are one Proposal, after it they are theirs.
        // Pinned templates are above, not here again.
        const entry = !picker.onlyType && proposalsUnused() && !pinned.some(isLibraryProposal) ? proposalEntry() : null;
        const shown = activeTemplates().filter((tpl) => !isLibraryProposal(tpl) || pinned.includes(tpl)).filter(ofOnlyType);
        const all = [...shown, ...(entry ? [entry] : [])].filter((tpl) => inDepartments(tpl.standsFor || tpl)).filter(matches);
        // A library template a pinned one was made from (the documents setup's invoice from the library's) is that pinned
        // template already: never under More beside it, nor in a search (GP-616).
        const madeFrom = new Set(pins().map((id) => activeTemplates().find((tpl) => cleanText(tpl.id) === id)).filter(Boolean)
          .map((tpl) => cleanText(objectValue(objectValue(tpl.metadata).document_setup).based_on)).filter(Boolean));
        const pinnedAlready = (tpl) => isLibraryCopy(tpl) && madeFrom.has(firstText(objectValue(tpl.metadata).preset_id, tpl.id));
        const library = all.filter((tpl) => (query || !pinned.includes(tpl)) && !pinnedAlready(tpl)).sort((a, b) => cleanText(a.name).localeCompare(cleanText(b.name)));
        // Other (GP-616): any document there is no tile for. The assistant looks for a template (the library holds more
        // than New document shows) and builds one with the person when none fits.
        const other = picker.onlyType ? '' : `
          <div class="fmdx-tpl" style="--fmdx-type:${esc(OTHER.color)}" title="Tell the assistant what you need: it finds a template for it or builds one with you">
            <button type="button" class="fmdx-tpl-open" data-create-other>
              <span class="fmdx-thumb"><span class="fmdx-tpl-icon"><i class="fas fa-comment-dots"></i></span></span>
              <span class="fmdx-tpl-text"><strong>Other</strong><small>Ask the assistant</small></span>
            </button>
          </div>`;
        // The pinned tiles are the way in: the rest of the library folds behind More until it is asked for. A search
        // always shows its results; with nothing pinned there is nothing to fold behind.
        const foldable = !query && pinned.length > 0 && !picker.onlyType;
        const folded = foldable && !picker.libraryOpen;
        // While it searches the dialog stays at its full height, so the search box does not move as it types; otherwise
        // it is as tall as what it shows, the opened library too (GP-124).
        modal.body.classList.toggle('fmdx-tray-tall', !!query);
        modal.body.classList.toggle('fmdx-create-folded', folded);
        modal.body.classList.toggle('fmdx-create-fit', !query);
        const deptChips = departments().length > 1 ? `
          <div class="fmdx-fchips" role="group" aria-label="${esc(state.departmentContext.departments_label || 'Departments')}">
            ${departments().map((dept) => `<button type="button" class="fmdx-fchip ${selectedDepartments().has(dept.id) ? 'on' : ''}" data-pick-department="${esc(dept.id)}" aria-pressed="${selectedDepartments().has(dept.id)}">${esc(dept.label)}</button>`).join('')}
          </div>` : '';
        const focused = document.activeElement === body.querySelector('[data-tpl-search]');
        // A host's own file upload (the Docs tab on a phone, where New is its
        // only button) is the phone's one Upload; elsewhere Upload is the
        // paper intake. There is no Blank here (FM-562).
        const filesUpload = typeof options.onUploadFiles === 'function';
        // Scan (GP-273, documents.scanner) opens the camera on a phone. A scan is saved through the paper intake
        // (documents.ingestion) or into the project's files (Project Docs): with neither, it has nowhere to go and
        // is not offered.
        const scanner = capabilityEnabled('documents.scanner') && (capabilityEnabled('documents.ingestion') || capabilityEnabled('platform.project_docs'));
        // Folder (GP-277) only for a host that has folders (the Docs tab with documents.project_folders): it makes one there.
        const folder = typeof options.onCreateFolder === 'function';
        // Search on its own row, then Upload, Scan and Folder in one row, then the templates (GP-277).
        body.innerHTML = `
          <div class="fmdx-create-head">
            <label class="fmdx-create-search"><i class="fas fa-magnifying-glass"></i><input type="search" data-tpl-search value="${esc(picker.query)}" placeholder="Search templates" autocomplete="off"></label>
            <div class="fmdx-create-top">
              ${filesUpload ? '<button type="button" class="fmdx-btn fmdx-phone-only" data-create-files title="Add files to this project: PDFs, photos, spreadsheets"><i class="fas fa-arrow-up-from-bracket"></i> Upload</button>' : ''}
              <button type="button" class="fmdx-btn ${filesUpload ? 'fmdx-desk-only' : ''}" data-create-upload title="A PDF or photo of a paper document; add fields during review"><i class="fas fa-arrow-up-from-bracket"></i> Upload</button>
              ${scanner ? '<button type="button" class="fmdx-btn fmdx-phone-only" data-create-scan title="Scan a paper document with the camera, or a picture of one"><i class="fas fa-camera"></i> Scan</button>' : ''}
              ${folder ? '<button type="button" class="fmdx-btn" data-create-folder title="A folder for this project\'s documents and files"><i class="fas fa-folder-plus"></i> Folder</button>' : ''}
            </div>
          </div>
          ${pinned.length ? `
            <p class="fmdx-section-label">Pinned</p>
            <div class="fmdx-tpl-row">${pinned.map((tpl) => tileHtml(tpl, true, pinned)).join('')}</div>` : ''}
          ${foldable ? `<button type="button" class="fmdx-library-toggle" data-library-toggle aria-expanded="${!folded}"><i class="fas fa-grip fmdx-library-toggle-icon"></i>${folded ? 'More' : 'Less'} <small>${library.length}</small><i class="fas fa-chevron-down"></i></button>` : ''}
          ${folded ? '' : `
            <div class="fmdx-create-library-head">
              ${foldable ? deptChips || '<span></span>' : `<p class="fmdx-section-label">${query ? 'Results' : 'Library'}</p>${deptChips}`}
              <button type="button" class="fmdx-fchip quiet" data-manage-types title="Rename, color, add or retire document types, and choose their departments"><i class="fas fa-sliders"></i> Edit types</button>
            </div>
            ${library.length ? '' : `<p class="fmdx-data-hint">${query ? 'No template matches that search.' : 'No templates here yet. Upload a paper document to start one.'}</p>`}
            ${library.length || other ? `<div class="fmdx-tpl-scroll"><div class="fmdx-tpl-grid">${library.map((tpl) => tileHtml(tpl, false)).join('')}${other}</div></div>` : ''}`}`;
        paintTiles();
        if (picker.onlyType) { body.querySelector('.fmdx-create-top')?.remove(); body.querySelector('[data-manage-types]')?.remove(); }
        const search = body.querySelector('[data-tpl-search]');
        if (focused) { search.focus(); search.setSelectionRange(picker.query.length, picker.query.length); }
        search.addEventListener('input', (event) => { picker.query = event.target.value; renderStepOne(); });
        body.querySelectorAll('[data-pick-department]').forEach((btn) => btn.addEventListener('click', () => {
          const chosen = selectedDepartments();
          const id = btn.dataset.pickDepartment;
          if (chosen.has(id) && chosen.size > 1) chosen.delete(id); else chosen.add(id);
          renderStepOne();
        }));
        body.querySelector('[data-library-toggle]')?.addEventListener('click', () => { picker.libraryOpen = !picker.libraryOpen; renderStepOne(); });
        body.querySelector('[data-create-other]')?.addEventListener('click', () => {
          const asked = picker.query.trim();
          modal.close();
          askAssistantForDocument(asked ? `I need a ${asked}.` : 'I need a document: ');
        });
        body.querySelector('[data-manage-types]')?.addEventListener('click', () => renderTypeEditor());
        body.querySelectorAll('[data-pin-template]').forEach((btn) => btn.addEventListener('click', () => togglePin(btn.dataset.pinTemplate)));
        body.querySelectorAll('[data-pick-template]').forEach((btn) => btn.addEventListener('click', () => {
          const picked = btn.dataset.pickTemplate;
          let tpl = picked === PROPOSAL_ENTRY ? libraryProposal() : activeTemplates().find((item) => cleanText(item.id) === picked);
          if (!tpl) return;
          // A library proposal while the organization has none of its own: how they write proposals comes first.
          if (isLibraryProposal(tpl) && proposalsUnused() && startProposalSetup()) return;
          wizard.type = cleanText(tpl.document_type);
          wizard.template = tpl;
          proceed(btn);
        }));
        /** Upload needs to know what kind of document: ask. */
        const withType = (anchor, run) => {
          const menu = openMenu(anchor, `<p class="fmdx-menu-label">What kind of document?</p>${liveTypes().map((type) => typeView(type)).map((meta) => `<button type="button" class="fmdx-menu-item" data-menu-type="${esc(meta.kind)}"><i class="fas ${esc(meta.icon)}" style="color:${esc(meta.color)}"></i><span>${esc(meta.label)}</span></button>`).join('')}`);
          (menu?.el || document.querySelector('.fmdx-menu'))?.querySelectorAll('[data-menu-type]').forEach((item) => item.addEventListener('click', () => { document.querySelector('.fmdx-menu')?.remove(); run(item.dataset.menuType); }));
        };
        body.querySelector('[data-create-upload]').addEventListener('click', (event) => withType(event.currentTarget, (type) => { wizard.type = type; wizard.template = '__upload__'; proceed(body.querySelector('[data-create-upload]')); }));
        // The scan only needs a document type when it goes through the paper intake.
        body.querySelector('[data-create-scan]')?.addEventListener('click', (event) => {
          const scan = (type) => startDocumentScan('', type, { onAddFiles: options.onAddFiles, onDone: () => modal.close() });
          if (capabilityEnabled('documents.ingestion')) withType(event.currentTarget, scan); else scan('');
        });
        // The file picker opens inside the same tap, so the browser allows it.
        body.querySelector('[data-create-files]')?.addEventListener('click', () => { modal.close(); options.onUploadFiles(); });
        body.querySelector('[data-create-folder]')?.addEventListener('click', () => { modal.close(); options.onCreateFolder(); });
      }

      /** The organization edits its own types here: name, color, departments, order, and where each template is filed. */
      function renderTypeEditor(){
        const draft = { types: clone(org.types), assignments: { ...org.assignments } };
        const palette = ['#2563eb', '#0f766e', '#7c3aed', '#c2410c', '#be185d', '#0369a1', '#4d7c0f', '#b45309', '#475467'];
        const draw = () => {
          const live = draft.types.filter((type) => type.archived !== true);
          const filedUnder = (tpl) => { const moved = live.find((type) => type.id === cleanText(draft.assignments[cleanText(tpl.id)])); return (moved || live.find((type) => cleanText(type.kind) === cleanText(tpl.document_type)) || {}).id || ''; };
          body.innerHTML = `
            <div class="fmdx-create-top fmdx-types-top">
              <button type="button" class="fmdx-btn" data-types-back><i class="fas fa-arrow-left"></i> Back</button>
              <strong class="fmdx-types-title">Document types</strong>
              <button type="button" class="fmdx-btn" data-types-add><i class="fas fa-plus"></i> Add type</button>
              <button type="button" class="fmdx-btn primary" data-types-save>Save</button>
            </div>
            <p class="fmdx-data-hint" style="margin:0">Types are how your templates are grouped. Rename them, give them a color and the ${esc((state.departmentContext.departments_label || 'departments').toLowerCase())} that use them, or add your own.</p>
            <div class="fmdx-types-grid">
              ${draft.types.map((type, index) => { const view = typeView(type, draft.types); const filed = activeTemplates().filter((tpl) => filedUnder(tpl) === type.id && type.id).length; return `
                <div class="fmdx-type-card ${type.archived ? 'archived' : ''}" data-type-row="${index}" style="--fmdx-type:${esc(view.color)}">
                  <div class="fmdx-type-card-head">
                    <label class="fmdx-type-swatch" title="Color"><i class="fas ${esc(view.icon)}"></i><input type="color" data-type-color value="${esc(view.color)}" list="fmdx-type-colors" aria-label="Color"></label>
                    <input type="text" class="fmdx-type-name" data-type-label value="${esc(type.label)}" maxlength="60" placeholder="Type name" aria-label="Type name">
                    <button type="button" class="fmdx-icon-btn" data-type-archive title="${type.archived ? 'Bring back' : 'Retire this type'}"><i class="fas ${type.archived ? 'fa-rotate-left' : 'fa-box-archive'}"></i></button>
                  </div>
                  <label class="fmdx-type-field"><span>Starts as</span><select class="fmdx-type-select" data-type-kind title="What a blank document of this type is">${org.kinds.map((kind) => `<option value="${esc(kind.id)}" ${cleanText(type.kind) === kind.id ? 'selected' : ''}>${esc(kind.label)}</option>`).join('')}</select></label>
                  ${departments().length > 1 ? `<div class="fmdx-type-field"><span>${esc(state.departmentContext.departments_label || 'Departments')}</span><span class="fmdx-fchips">${departments().map((entry) => `<button type="button" class="fmdx-fchip ${arrayValue(type.department_ids).includes(entry.id) ? 'on' : ''}" data-type-department="${esc(entry.id)}" title="${arrayValue(type.department_ids).length ? '' : 'No department chosen: every department sees this type'}">${esc(entry.label)}</button>`).join('')}</span></div>` : ''}
                  <div class="fmdx-type-card-foot">
                    <small>${type.archived ? 'Retired' : `${filed} template${filed === 1 ? '' : 's'}`}</small>
                    <span class="fmdx-type-move"><button type="button" data-type-up title="Move earlier" aria-label="Move earlier" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left"></i></button><button type="button" data-type-down title="Move later" aria-label="Move later" ${index === draft.types.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-right"></i></button></span>
                  </div>
                </div>`; }).join('')}
              <datalist id="fmdx-type-colors">${palette.map((color) => `<option value="${color}"></option>`).join('')}</datalist>
            </div>
            <p class="fmdx-section-label">Templates</p>
            <div class="fmdx-types-templates">
              ${activeTemplates().map((tpl) => { const under = live.find((type) => type.id === filedUnder(tpl)); return `
                <label class="fmdx-type-tpl" style="--fmdx-type:${esc(under ? typeView(under, draft.types).color : OTHER.color)}"><i class="fmdx-fchip-dot"></i><span>${esc(firstText(tpl.name, 'Template'))}</span>
                  <select class="fmdx-type-select" data-template-type="${esc(tpl.id)}">${live.filter((type) => type.id).map((type) => `<option value="${esc(type.id)}" ${filedUnder(tpl) === type.id ? 'selected' : ''}>${esc(type.label)}</option>`).join('')}${filedUnder(tpl) ? '' : '<option value="" selected>Other</option>'}</select>
                </label>`; }).join('')}
            </div>`;
          body.querySelector('[data-types-back]').addEventListener('click', () => renderStepOne());
          body.querySelector('[data-types-add]').addEventListener('click', () => { draft.types.push({ id: '', label: 'New type', color: palette[draft.types.length % palette.length], icon: '', kind: 'generic', department_ids: [], archived: false }); draw(); body.querySelector(`[data-type-row="${draft.types.length - 1}"] [data-type-label]`)?.select(); });
          body.querySelectorAll('[data-type-row]').forEach((row) => {
            const index = Number(row.dataset.typeRow);
            const type = draft.types[index];
            const swap = (to) => { [draft.types[index], draft.types[to]] = [draft.types[to], draft.types[index]]; draw(); };
            row.querySelector('[data-type-up]')?.addEventListener('click', () => swap(index - 1));
            row.querySelector('[data-type-down]')?.addEventListener('click', () => swap(index + 1));
            row.querySelector('[data-type-label]').addEventListener('change', (event) => { type.label = cleanText(event.target.value) || type.label; draw(); });
            row.querySelector('[data-type-color]').addEventListener('input', (event) => { type.color = event.target.value; row.style.setProperty('--fmdx-type', type.color); });
            row.querySelector('[data-type-kind]').addEventListener('change', (event) => { type.kind = event.target.value; });
            row.querySelectorAll('[data-type-department]').forEach((chip) => chip.addEventListener('click', () => {
              const ids = new Set(arrayValue(type.department_ids));
              if (ids.has(chip.dataset.typeDepartment)) ids.delete(chip.dataset.typeDepartment); else ids.add(chip.dataset.typeDepartment);
              type.department_ids = [...ids];
              draw();
            }));
            row.querySelector('[data-type-archive]').addEventListener('click', () => { type.archived = !type.archived; draw(); });
          });
          body.querySelectorAll('[data-template-type]').forEach((select) => select.addEventListener('change', () => {
            // New types get their id when saved; until then they are told apart by position.
            const target = live.find((type) => type.id === select.value);
            if (target && target.id) draft.assignments[select.dataset.templateType] = target.id; else delete draft.assignments[select.dataset.templateType];
            select.closest('.fmdx-type-tpl')?.style.setProperty('--fmdx-type', target ? typeView(target, draft.types).color : OTHER.color);
          }));
          body.querySelector('[data-types-save]').addEventListener('click', async (event) => {
            event.currentTarget.disabled = true;
            try {
              const saved = objectValue(await api().documents.saveTypes(orgId(), draft.types, draft.assignments));
              org.types = arrayValue(saved.types).map(objectValue);
              org.assignments = objectValue(saved.assignments);
              picker.typesTouched = true;
              state.pickerWrites += 1;
              if (state.pickerData) state.pickerData = { ...state.pickerData, typeSettings: { ...objectValue(state.pickerData.typeSettings), types: org.types, assignments: org.assignments } };
              renderStepOne();
            } catch (error) {
              showToast('Documents', errorMessage(error, 'The document types could not be saved.'), false);
              event.currentTarget.disabled = false;
            }
          });
        };
        modal.shape?.(false, () => { modal.body.classList.remove('fmdx-create-folded', 'fmdx-create-fit'); draw(); });
      }

      /** Start the chosen document: paper intake, its workflow, or the inputs form. */
      let proceeding = false;
      async function proceed(button){
        const uploadTemplateId = wizard.template === '__upload__'
          ? ''
          : (cleanText(objectValue(wizard.template?.metadata).intake) === 'upload' ? cleanText(wizard.template.id) : '');
        if (wizard.template === '__upload__' || uploadTemplateId) {
          startPaperUpload(uploadTemplateId, wizard.type, () => modal.close());
          return;
        }
        // Workflow-first (§8): when the chosen type/template declares a
        // workflow, skip the params form and open the stepper instead. Any
        // failure along the way falls back to the classic params form.
        const workflowHint = createWorkflowHint();
        if (workflowHint) {
          if (proceeding) return;
          // A proposal starts in the flow its launch point picks (GP-317): the agentic Generate Proposal, or its
          // template's own steps. On development a selector asks; closing it stays in the dialog.
          // An invoice is Generate Invoice (GP-390): the agent makes the project's invoice with the person, in this tab.
          if (wizard.type === 'invoice' && projectId() && assistantOnForFlows()) {
            modal.close();
            if (await openInvoiceFlow()) return;
          }
          // A change order or completion certificate is its agentic flow (GP-395), on the draft made here.
          const documentFlow = documentFlowFor(wizard.type) && assistantOnForFlows() && await loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION) ? documentFlowFor(wizard.type) : '';
          const flow = wizard.type === 'proposal' ? await chooseProposalFlow() : documentFlow ? `agentic:${documentFlow}` : 'stepped';
          const agenticFlow = flow && flow.startsWith('agentic:') ? flow.slice('agentic:'.length) : '';
          if (!flow || !modal.el.isConnected) return;
          proceeding = true;
          const label = button ? button.innerHTML : '';
          body.querySelectorAll('button').forEach((entry) => { entry.disabled = true; });
          if (button) button.classList.add('busy');
          const opening = options.inlineHost ? null : showOpeningScreen(firstText(prefill.title, wizard.template?.name, typeMeta(wizard.type, catalog.types).label));
          let stepBack = null;
          if (opening && modal.away) stepBack = modal.away();
          else if (opening) modal.el.style.display = 'none';
          const started = await tryWorkflowFirstCreate(workflowHint, { agenticFlow });
          proceeding = false;
          if (started || !modal.el.isConnected) return;
          // Nothing was created: back to the dialog, on its details form.
          if (opening) { opening.cancel(); stepBack?.(); modal.el.style.display = ''; }
          body.querySelectorAll('button').forEach((entry) => { entry.disabled = false; });
          if (button) { button.classList.remove('busy'); button.innerHTML = label; }
        }
        renderStepTwo();
      }

      /** Workflow id declared by the picked template or the catalog type. */
      function createWorkflowHint(){
        const catalogType = arrayValue(catalog.types).find((t) => firstText(t.id, t.type) === wizard.type) || {};
        // Templates pin their workflow in metadata; one that opts out of the
        // type's default opens straight in the editor.
        const templateMeta = objectValue(wizard.template?.metadata);
        if (templateMeta.disable_default_workflow === true) return '';
        return firstText(
          templateMeta.default_workflow_id,
          wizard.template?.workflow_id,
          wizard.template?.default_workflow_id,
          objectValue(wizard.template?.definition).workflow_id,
          catalogType.default_workflow_id,
          catalogType.workflow_id
        );
      }

      /** Load runtime + definition, create the draft, open the stepper.
       *  Returns false (nothing created) when any prerequisite is missing. */
      async function tryWorkflowFirstCreate(workflowId, how = {}){
        try {
          // The runtime, the workflow and the template's defaults load together.
          const [runtime, record, templateDef] = await Promise.all([
            ensureWorkflowRuntime(),
            api().workflows?.get ? api().workflows.get(orgId(), workflowId).then(normalizeWorkflowRecord).catch(() => null) : null,
            wizard.template ? templateDefinition(wizard.template).catch(() => null) : null
          ]);
          if (!runtime) return false;
          if (!record) return false; // route/definition missing → params form
          if (!modal.el.isConnected) return true;
          // Defaults only — the workflow gathers everything else.
          const catalogType = arrayValue(catalog.types).find((t) => firstText(t.id, t.type) === wizard.type) || {};
          const defs = { ...objectValue(catalogType.param_schema), ...objectValue(templateDef?.params) };
          const params = { ...objectValue(prefill.params) };
          Object.entries(defs).forEach(([key, def]) => {
            if (params[key] === undefined) {
              params[key] = window.FMDocModel?.paramDefaultValue ? window.FMDocModel.paramDefaultValue(def) : (objectValue(def).default ?? null);
            }
          });
          const meta = typeMeta(wizard.type, catalog.types);
          const res = await createDocumentRecord({
            document_type: wizard.type,
            template_id: wizard.template?.id || null,
            workflow_id: workflowId,
            title: firstText(prefill.title, meta.label),
            params
          });
          const doc = objectValue(res.document || res.doc || res);
          if (!doc.id) return false;
          if (ret) ret.armed = true;
          modal.close();
          rememberStandaloneDoc(doc);
          loadDocs({ silent: true });
          // A draft made a moment ago has no saved step state to fetch: open on the workflow in hand.
          if (how.agenticFlow) openProposalBuilder(doc, record, how.agenticFlow); else openWorkflowView(doc, record);
          return true;
        } catch (error) {
          console.warn('Workflow-first create failed — using the params form', error);
          return false;
        }
      }

      async function renderStepTwo(){
        modal.shape?.(false, () => { modal.body.classList.remove('fmdx-create-fit'); body.innerHTML = '<div class="fmdx-state" style="min-height:140px"><div class="fmdx-spinner"></div></div>'; });
        const meta = typeMeta(wizard.type, catalog.types);
        const catalogType = arrayValue(catalog.types).find((t) => firstText(t.id, t.type) === wizard.type) || {};
        const templateDef = wizard.template ? await templateDefinition(wizard.template) : null;
        if (!modal.el.isConnected) return;
        // Params: type base schema + template additions (template wins).
        const defs = { ...objectValue(catalogType.param_schema), ...objectValue(templateDef?.params) };
        const prefillParams = objectValue(prefill.params);
        const values = {};
        Object.entries(defs).forEach(([key, def]) => {
          values[key] = prefillParams[key] !== undefined
            ? clone(prefillParams[key])
            : (window.FMDocModel?.paramDefaultValue ? window.FMDocModel.paramDefaultValue(def) : (def?.default ?? null));
        });
        // Prefilled params the schema doesn't know about (e.g. source_document_id
        // on amend when the template omits it) still ride along on create.
        Object.entries(prefillParams).forEach(([key, value]) => {
          if (values[key] === undefined) values[key] = clone(value);
        });
        const scopeEditors = new Map();
        const fieldsHtml = Object.entries(defs)
          .map(([key, def]) => paramFieldHtml(key, objectValue(def), values[key], { project: project() }))
          .join('');
        body.innerHTML = `
          <div class="fmdx-form-grid">
            <label class="fmdx-field wide"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_29dbd3d8b69f55","Title") ?? "Title")}</span><input type="text" data-create-title value="${String(esc(firstText(prefill.title, meta.label)))}"></label>
            ${String(fieldsHtml || `<p class="fmdx-data-hint wide">${(globalThis.PlatformLanguage?.htmlText("documents","m_8c43f5efc8b00c","This template has no inputs — you can add data later from the editor’s Data panel.") ?? "This template has no inputs — you can add data later from the editor’s Data panel.")}</p>`)}
          </div>
          <div class="fmdx-modal-foot">
            <button type="button" class="fmdx-btn ghost spacer" data-create-back><i class="fas fa-arrow-left"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_206d31a7c795c4"," Back") ?? " Back")}</button>
            <button type="button" class="fmdx-btn primary" data-create-go><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_af2b65d24b9260"," Create document") ?? " Create document")}</button>
          </div>`;
        let richHandles = new Map();
        body.querySelectorAll('[data-scope-editor-for]').forEach((holder) => {
          const key = holder.dataset.scopeEditorFor;
          scopeEditors.set(key, mountScopeEditor(holder, arrayValue(values[key]).map(normalizeScopeItem), {
            // §7 bridge: a completed scope workflow also feeds the
            // measurements param and refreshes its required-inputs view.
            onScopeWorkflow: (scope) => {
              const measurements = objectValue(scope.measurements);
              const measHolder = body.querySelector('[data-rich-param-for][data-rich-kind="measurements"]');
              if (measHolder && Object.keys(measurements).length) richParamState(measHolder).write(measurements);
              richHandles.forEach((handle) => handle?.rerender?.());
            }
          }));
        });
        richHandles = mountRichParamEditors(body, {
          project: project(),
          orgId: orgId(),
          getScopeItems: () => {
            for (const editor of scopeEditors.values()) return editor.getItems();
            return arrayValue(values.scope_items);
          }
        });
        body.querySelector('[data-create-back]')?.addEventListener('click', () => renderStepOne());
        body.querySelector('[data-create-go]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const extras = Object.fromEntries(Object.entries(values).filter(([key]) => !(key in defs)));
            const params = { ...extras, ...collectParamValues(body, defs, scopeEditors) };
            const res = await createDocumentRecord({
              document_type: wizard.type,
              template_id: wizard.template?.id || null,
              title: cleanText(body.querySelector('[data-create-title]')?.value) || undefined,
              params
            });
            if (ret) ret.armed = true;
            modal.close();
            const doc = objectValue(res.document || res.doc || res);
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_07b310dcc0f93e","Document created.") ?? "Document created."), true);
            rememberStandaloneDoc(doc);
            await loadDocs({ silent: true });
            openEditor(doc);
          } catch (error) {
            button.disabled = false;
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not create the document.'), false);
          }
        });
      }

      // A prefilled type (Amend → Change Order) starts that type's own
      // template, in its workflow when it has one.
      if (wizard.type) {
        const ofType = activeTemplates().filter((tpl) => cleanText(tpl.document_type) === wizard.type && !isUploadTemplate(tpl));
        // A host that lets the person choose (`choose: true`, the project Overview's New proposal, GP-503) asks which
        // template among this type's only, as the picker offers them (the library's proposals only when pinned); with
        // one, it starts that one with no question.
        const choices = prefill.choose === true ? ofType.filter(inDepartments).filter((tpl) => !isLibraryProposal(tpl) || pins().includes(cleanText(tpl.id))) : [];
        if (choices.length > 1) {
          picker.onlyType = wizard.type;
          const heading = modal.el.querySelector('h2');
          if (heading) heading.innerHTML = `<i class="fas fa-file-medical"></i> New ${esc(cleanText(typeMeta(wizard.type).label || wizard.type).toLowerCase())}`;
          renderStepOne();
          return;
        }
        wizard.template = choices[0] || ofType.find((tpl) => objectValue(tpl.metadata).default === true) || ofType[0] || null;
        // A proposal asked for by type (Ops' Create proposal, a doc-first New Proposal) goes through the same gate as the
        // picker's Proposal (GP-159): while the organization has none of its own, how they write proposals comes first.
        if (wizard.template && isLibraryProposal(wizard.template) && proposalsUnused() && startProposalSetup()) return;
        proceed();
      } else renderStepOne();
      // The fresh copy redraws the first step if it changed anything, keeping what the person picked, searched and saved.
      fresh.then((next) => {
        if (next === shown || !modal.el.isConnected || !body.querySelector('[data-tpl-search]')) return;
        if (JSON.stringify(next) === JSON.stringify(shown)) return;
        ({ catalog, templates } = next);
        if (!picker.pinsTouched) {
          pinSettings = next.pinSettings;
          picker.pins = Array.isArray(savedPins()) ? savedPins().map(cleanText) : null;
        }
        if (!picker.typesTouched) {
          typeSettings = next.typeSettings;
          readTypes();
        }
        renderStepOne();
      }).catch(() => {});
    }

    // ============================================================== editor
    /** Slide the project modal's left column out and go fullscreen while the
     * editor is open — the same focus treatment the Photos viewer uses. */
    function setEditorFocus(active){
      // A host showing the document in a frame of its own (embed.focus false, the document setup) keeps the window as it is.
      if (embedded && embed.focus === false) return;
      const win = root.closest?.('.r-win');
      if (win) win.classList.toggle('photo-focus', !!active);
      const overlay = root.closest?.('.r-overlay') || document.getElementById('rOverlay');
      const fullscreenNow = !!overlay?.classList?.contains('fullscreen');
      const toggleBtn = document.getElementById('rFullscreenToggle');
      if (active && overlay && !fullscreenNow && toggleBtn) {
        state.forcedFullscreen = true;
        toggleBtn.click();
      } else if (!active && state.forcedFullscreen) {
        state.forcedFullscreen = false;
        if (overlay?.classList?.contains('fullscreen')) toggleBtn?.click();
      }
      // Re-fit the canvas once the slide/expand transition settles.
      if (active) setTimeout(() => { try { state.editorHandle?.zoom?.('fit-width'); } catch (e) {} }, 620);
    }

    // Building a document is a flow that needs the window's width (GP-100): from the moment a picked kind starts opening
    // one, the proposal builder opens, or a document opens on its steps, until the person leaves it, the project window's
    // details tray steps aside (its host's holdDetailsTray) and opens again after if this closed it. Leaving the tab ends
    // that run; coming back to the document starts another. Browsing the documents (the Docs tab's gallery) is not a
    // flow and keeps the tray (GP-358); a document opened from it (the viewer or the editor, a locked one too) takes the
    // width as a flow does (GP-577, Jack). Hosts without the tray (no holdDetailsTray, or a frame of their own) keep the
    // window as it is.
    function syncDetailsTrayHold(){
      const runs = !state.destroyed && state.active && !(embedded && embed.focus === false)
        && (state.openingDoc || state.view === 'proposal_builder' || (state.view === 'editor' && !!cleanText(state.doc?.id)));
      if (runs && !state.trayRelease) {
        const release = context.host?.holdDetailsTray?.('documents.new');
        state.trayRelease = typeof release === 'function' ? release : null;
      } else if (!runs && state.trayRelease) {
        const release = state.trayRelease;
        state.trayRelease = null;
        try { release(); } catch (error) { console.warn('The project details tray could not be given back', error); }
      }
    }

    /** One document screen shell for BOTH views. options:
     *  { view: 'editor'|'workflow', workflow?: {definition,state} } */
    async function openDocScreen(docRecord, options = {}){
      closeAgenticViewer();
      destroyWorkflowView();
      destroyEditor();
      setEditorFocus(true);
      state.openingDoc = false;
      state.view = 'editor';
      state.doc = objectValue(docRecord);
      // The document a host's create wizard just made is the one to come back from; any other one ends that return.
      if (state.returnTo?.armed && !state.returnTo.docId) state.returnTo.docId = cleanText(state.doc.id);
      else if (state.returnTo?.docId && state.returnTo.docId !== cleanText(state.doc.id)) state.returnTo = null;
      const record = objectValue(options.workflow);
      state.docWorkflow = arrayValue(objectValue(record.definition).steps).length ? record : null;
      // A document that has steps always opens on them, at the step it was
      // left on; the editor is "Edit manually" on the last step. A locked
      // document has nothing left to step through.
      const stepsFirst = () => !!state.docWorkflow && options.manual !== true && !isReadOnlyStatus(state.doc?.status);
      // The record usually says whether it has steps, so the right surface
      // shows at once instead of after the workflow has been fetched.
      const expectsSteps = !!firstText(objectValue(state.doc.workflow_ref).workflow_id) && options.manual !== true && !isReadOnlyStatus(state.doc?.status);
      state.docView = stepsFirst() || expectsSteps ? 'workflow' : 'editor';
      if (state.docView === 'workflow') state.flowDocIds.add(cleanText(state.doc.id));
      syncDetailsTrayHold();
      state.canPresent = false;
      state.presentOptions = null;
      state.resolved = null;
      state.working = null;
      state.workingDoc = null;
      state.dirty = false;
      state.baseOverrides = [];
      state.pendingOps = [];
      state.saveFailures = 0;
      state.saveState = 'idle';
      state.forceScopeSection = false;
      state.editorLoaded = false;
      state.editorLoading = false;
      state.workflowTouched = false;
      state.workflowWrites = { params: {}, outputs: {} };
      state.cardTotalCents = null;
      state.cardTotalWaits = false;
      // Viewing a document (not its steps, nor the editor Generate Proposal's Edit manually opened) has the agent in it.
      state.viewerWanted = state.docView === 'editor' && options.manual !== true && agenticViewerWanted();
      renderDocScreen();
      syncBack();
      if (state.viewerWanted) attachAgenticViewer();
      // Attach the instance's workflow when the caller didn't hand one over
      // (silent — reveals the [Workflow | Editor] toggle when found).
      if (!state.docWorkflow) {
        const opened = state.doc.id;
        const waiting = root.querySelector('[data-fmdx-wfrun-main]');
        if (waiting && state.docView === 'workflow') waiting.innerHTML = '<div class="fmdx-state" style="margin:48px auto"><div class="fmdx-spinner"></div><strong>Opening\u2026</strong></div>';
        ensureWorkflowRuntime(); // fetched alongside the workflow, not after it
        await loadDocWorkflow();
        if (state.destroyed || state.view !== 'editor' || state.doc?.id !== opened) return;
        const next = stepsFirst() ? 'workflow' : 'editor';
        if (next !== state.docView) {
          state.docView = next;
          if (next === 'workflow') { state.flowDocIds.add(cleanText(opened)); syncDetailsTrayHold(); }
          if (waiting) waiting.innerHTML = '';
          updateModeToggle();
          syncDocViewVisibility();
        }
      }
      if (state.docView === 'workflow') {
        mountWorkflowHost();
        loadCatalog(); // warm the catalog for the editor switch
      } else {
        loadEditorView();
      }
    }

    function openEditor(docRecord){
      // A draft an agentic flow made or edited opens in that flow, in its conversation (GP-331, metadata.agentic_flow_id).
      const doc = objectValue(docRecord), flowId = cleanText(objectValue(doc.metadata).agentic_flow_id);
      if (flowId && doc.id && !isReadOnlyStatus(doc.status) && window.Portal?.can?.('apps.assistant') !== false) return openProposalBuilder(doc, null, flowId);
      return openDocScreen(docRecord, { view: 'editor' });
    }

    /*
     * The agentic document viewer (GP-577, Jack): a document opened to look at is a workspace like Generate Proposal's,
     * the conversation about it on the left, on when it opens, and the document (the viewer or the editor) on the right
     * as the flow's `preview` widget (`flow_template/document_view`, the agent's side in documents/viewer-flow.ts). The
     * screen's top bar (title, History, Send) stays above both, across the whole width (GP-605, Jack): the workspace sits
     * in the screen under it, on the document's own background (the viewer's grey for a locked one). The screen draws in
     * the tab at once; when the player is ready its body moves into the widget, so nothing waits for the conversation. The project window's Agent button
     * (registered with PlatformAssistant.dock.host, project-trays.js) turns the conversation off and on, and the screen
     * has no Agent button of its own (GP-611, Jack): the window's own agent never slides over the document. Phones (their agent bar), a host's own frame and organizations without the assistant keep
     * the plain screen, as does a document whose flow cannot open.
     */
    const VIEWER_FLOW_ID = 'document_view';
    function agenticViewerWanted(){
      return !(embedded && embed.focus === false) && !phoneWorkflow() && !state.backToBuilder
        && window.Portal?.can?.('apps.assistant') !== false && assistantOnForFlows();
    }
    function attachAgenticViewer(){
      const docId = cleanText(state.doc?.id);
      if (!docId) return;
      const token = state.viewerToken = (state.viewerToken || 0) + 1;
      const current = () => token === state.viewerToken && !state.destroyed && state.view === 'editor' && cleanText(state.doc?.id) === docId;
      loadLibraryScript('flows/agentic.js', () => !!window.FirstMateAgenticFlow?.open, FLOWS_VERSION).then((ready) => {
        if (!ready || !current()) return;
        ensureProposalBuilderStyles();
        const host = document.createElement('div');
        host.className = 'fmdx-pb-host fmdx-agentic-viewer';
        host.dataset.fmdxAgenticViewer = '';
        host.hidden = true;
        const viewer = { host, docId, flow: null, pane: null, release: null };
        state.viewer = viewer;
        if (!placeAgenticViewer(viewer)) root.append(host);
        // The document screen's body is the widget: moved in as it is (its viewer or editor stays mounted), drawn there after.
        const screen = {
          size: 'large',
          mount(el){
            el.classList.add('fmdx-viewer-pane');
            viewer.pane = el;
            if (!placeAgenticViewer(viewer)) renderDocScreen();
            host.hidden = false;
            syncViewerChat();
            return { refresh: () => reloadViewedDocument(), destroy(){ if (viewer.pane === el) viewer.pane = null; } };
          }
        };
        try {
          viewer.flow = window.FirstMateAgenticFlow.open(host, {
            orgId: orgId(),
            flowId: VIEWER_FLOW_ID,
            header: false,
            open: 'preview',
            title: firstText(state.doc?.title, 'Document'),
            subject: { document_id: docId },
            // Send is the builder's (the dialog drawn in place; Cancel comes back to the document).
            widgets: { preview: screen, send: proposalWidgets(docId).send },
            getContext: () => ({ ...(projectId() ? { projectId: projectId() } : {}) }),
            files: [{ label: 'Document viewer agent (server)', path: 'public/v1/documents/viewer-flow.ts' }, { label: 'Document editing tools (server)', path: 'public/v1/documents/editing-assistant.ts' }, { label: 'Agentic flows (server)', path: 'public/v1/flows/agentic.ts' }],
            // The agent changed the document: the open screen reads it again.
            onReply: (message) => { if (arrayValue(objectValue(message?.data).changes).length && state.viewer === viewer) void reloadViewedDocument(); },
            onClose: () => { if (state.viewer === viewer) closeAgenticViewer({ keep: true }); }
          });
        } catch (error) {
          console.warn('The agentic document viewer could not open; the document stays as it is', error);
          closeAgenticViewer({ keep: true });
          return;
        }
        viewer.release = window.PlatformAssistant?.dock?.host?.(host, { isOpen: () => !host.hidden && !!viewer.flow && !viewer.flow.chatHidden, toggle: () => setViewerChat(!!viewer.flow?.chatHidden) }) || null;
      });
    }
    /**
     * The workspace in the document screen, under its top bar (GP-605), and the screen's body in the preview widget once
     * it is drawn. False when there is no screen to go in.
     */
    function placeAgenticViewer(viewer){
      const body = root.querySelector('[data-fmdx-editor-screen] > [data-fmdx-editor-body]');
      if (!body) return false;
      body.before(viewer.host);
      if (viewer.pane) viewer.pane.replaceChildren(body);
      return true;
    }
    /** Ends the viewer's workspace; `keep` (still on this document) puts its screen's body back under the top bar as it is. */
    function closeAgenticViewer({ keep = false } = {}){
      state.viewerToken = (state.viewerToken || 0) + 1;
      const viewer = state.viewer;
      if (!viewer) return;
      state.viewer = null;
      const body = viewer.pane?.querySelector(':scope > [data-fmdx-editor-body]');
      if (keep && body && viewer.host.isConnected && state.view === 'editor' && !state.destroyed) { state.viewerWanted = false; viewer.host.replaceWith(body); renderDocScreen(); }
      // Leaving the document: its screen goes with the workspace, as it did when the whole screen was the widget.
      else if (body) viewer.host.closest('.fmdx-shell')?.remove();
      try { viewer.release?.(); } catch (e) {}
      try { viewer.flow?.close?.(); } catch (e) {}
      viewer.host.remove();
      syncViewerChat();
    }
    /** The conversation on (true) or off; the window's Agent button follows. */
    function setViewerChat(open){
      state.viewer?.flow?.setChatHidden?.(!open);
      syncViewerChat();
      // The document is laid out again for the width it now has.
      setTimeout(() => { try { state.editorHandle?.zoom?.('fit-width'); } catch (e) {} }, 320);
    }
    function syncViewerChat(){
      window.dispatchEvent(new CustomEvent('fm:project-trays:tabs'));
    }
    /** After the agent changed the open document: the screen shows it as it is now (not over unsaved edits of its own). */
    async function reloadViewedDocument(){
      const docId = cleanText(state.doc?.id);
      const same = () => !state.destroyed && state.view === 'editor' && state.docView === 'editor' && state.editorLoaded && cleanText(state.doc?.id) === docId && !state.dirty && !arrayValue(state.pendingOps).length;
      if (!docId || !same()) return;
      try {
        const fresh = objectValue(await freshDoc(docId));
        if (!same()) return;
        if (fresh.id) state.doc = { ...state.doc, ...fresh };
        renderDocScreen();
        await refreshResolvedEditor();
      } catch (error) { console.warn('The document could not be read again after the agent changed it', error); }
    }

    /** Resolve + mount the editor canvas into the unified screen (lazy: only
     *  runs when the editor view is first shown). */
    async function loadEditorView(){
      if (state.editorLoading || !state.doc?.id) return;
      state.editorLoading = true;
      try {
        await loadCatalog();
        const [detailRes, resolvedRes] = await Promise.all([
          api().documents.get(orgId(), state.doc.id),
          api().documents.resolve(orgId(), state.doc.id)
        ]);
        if (state.destroyed || state.view !== 'editor') return;
        const detail = objectValue(detailRes.document || detailRes.doc || detailRes);
        if (detail.id) state.doc = { ...state.doc, ...detail };
        state.resolved = objectValue(resolvedRes);
        captureResolvedTotal(state.resolved);
        state.baseOverrides = arrayValue(state.doc.overrides).map((op) => clone(op));
        state.working = isReadOnlyStatus(state.doc.status) ? null : await instanceWorkingDefinition();
        if (state.destroyed || state.view !== 'editor') return;
        state.editorLoaded = true;
        state.workflowTouched = false;
        renderDocScreen();
        mountEditorCanvas();
        renderDataPanel();
      } catch (error) {
        if (state.destroyed) return;
        const canvas = root.querySelector('[data-fmdx-canvas]');
        if (canvas) canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-cloud-bolt"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_804ccab73a4f98","Couldn’t open this document") ?? "Couldn’t open this document")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
      } finally {
        state.editorLoading = false;
      }
    }

    /** Working definition for the editor: the instance's overrides applied to
     * its template version (never binding-resolved — the editor previews
     * bindings live through resolveScope). Falls back to the server-resolved
     * copy when the template can't be fetched, with bound values baked in. */
    async function instanceWorkingDefinition(){
      const ref = objectValue(state.doc?.template_ref);
      const FM = window.FMDocModel;
      if (firstText(ref.template_id) && FM?.applyOverrides) {
        try {
          let version = Number(ref.version || 0);
          if (!version) {
            const detail = await api().templates.get(orgId(), ref.template_id);
            version = Number(objectValue(detail.template || detail).current_version || 0);
          }
          const definition = await templateDefinition({ id: ref.template_id, current_version: version });
          if (definition) {
            const applied = FM.applyOverrides(definition, arrayValue(state.doc.overrides));
            return { definition: applied.document, fromTemplate: true };
          }
        } catch (error) {
          console.warn('Template definition unavailable — editing the resolved copy', error);
        }
      }
      const resolvedDefinition = clone(objectValue(state.resolved).resolved_definition);
      return { definition: resolvedDefinition, fromTemplate: false };
    }

    function closeDocScreen(){
      // Edit manually from Generate Proposal (GP-317): leaving the editor goes back to that conversation.
      const back = state.backToBuilder;
      if (back && cleanText(state.doc?.id) === back.docId) {
        state.backToBuilder = null;
        flushAutosave();
        flushWorkflowWrites();
        closeAgenticViewer();
        destroyEditor();
        openProposalBuilder(state.doc, back.workflow, back.flowId);
        return;
      }
      const closing = state.doc;
      flushAutosave();
      flushWorkflowWrites();
      closeAgenticViewer();
      state.viewerWanted = false;
      destroyWorkflowView();
      destroyEditor();
      setEditorFocus(false);
      state.view = 'list';
      state.doc = null;
      if (closing?.id) state.flowDocIds.delete(cleanText(closing.id));
      syncDetailsTrayHold();
      state.docWorkflow = null;
      state.resolved = null;
      state.editorLoaded = false;
      state.docView = 'editor';
      render();
      syncBack();
      loadDocs({ silent: true });
      if (closing?.id && cleanText(state.returnTo?.docId) === cleanText(closing.id)) finishDocumentReturn(closing);
    }

    // A host that started a document (Materials' "Create proposal") passes options.onFinish: the person goes back to it
    // when they are done with that document (they leave its screen, or close Send's Done) instead of to the Docs list,
    // and when they close the create wizard without starting one (onFinish(null)). Opening another document drops it.
    function finishDocumentReturn(doc){
      const target = state.returnTo;
      state.returnTo = null;
      if (typeof target?.onFinish !== 'function') return;
      try { target.onFinish(doc ? objectValue(doc) : null); } catch (error) { console.warn('Returning from the document failed', error); }
    }

    function destroyEditor(){
      rememberDocumentViewport();
      clearTimeout(state.saveTimer);
      state.saveTimer = 0;
      destroyDocAgent();
      try { state.editorHandle?.destroy?.(); } catch (e) {}
      state.editorHandle = null;
      state.mountedEditorDocumentId = '';
      state.workingDoc = null;
    }

    function rememberDocumentViewport(){
      const canvas = root.querySelector('.fmde-canvas');
      const documentId = cleanText(state.mountedEditorDocumentId);
      if (!canvas || !documentId) return;
      state.editorCanvasViewport = {
        documentId,
        left: canvas.scrollLeft,
        top: canvas.scrollTop
      };
    }

    function restoreDocumentViewport(){
      const saved = objectValue(state.editorCanvasViewport);
      if (!saved.documentId || saved.documentId !== cleanText(state.doc?.id)) return;
      const apply = () => {
        if (state.destroyed || state.view !== 'editor') return;
        const canvas = root.querySelector('.fmde-canvas');
        if (!canvas) return;
        canvas.scrollLeft = Number(saved.left) || 0;
        canvas.scrollTop = Number(saved.top) || 0;
      };
      requestAnimationFrame(() => {
        apply();
        requestAnimationFrame(apply);
      });
      setTimeout(apply, 120);
    }

    // ── Right-tray subtabs: Setup (the data panel) | Agent (doc copilot) ──
    function setTrayTab(tab){
      state.trayTab = tab === 'agent' ? 'agent' : 'data';
      const panel = root.querySelector('[data-fmdx-data-panel]');
      if (!panel) return;
      panel.querySelectorAll('[data-fmdx-tray-tab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.fmdxTrayTab === state.trayTab));
      const dataPane = panel.querySelector('[data-fmdx-tray-data]');
      const agentPane = panel.querySelector('[data-fmdx-tray-agent]');
      if (dataPane) dataPane.hidden = state.trayTab !== 'data';
      if (agentPane) agentPane.hidden = state.trayTab !== 'agent';
      if (state.trayTab === 'agent' && agentPane && !state.docAgent) mountDocAgent(agentPane);
    }

    function destroyDocAgent(){
      try { state.docAgent?.destroy?.(); } catch (e) {}
      state.docAgent = null;
    }

    /** Apply an agent-staged full document to the live editor + autosave. */
    function applyAgentDocument(docModel){
      try { state.editorHandle?.setDocument?.(clone(docModel), { source: 'agent' }); } catch (error) { console.warn('Agent document apply failed', error); }
      state.workingDoc = clone(state.editorHandle?.getDocument?.() || docModel);
      // Autosave as coarse doc.set override ops through the normal op log so
      // revision handling and conflict rebase stay on one path.
      for (const op of coarseOverrideOps(state.workingDoc)) state.pendingOps.push(op);
      state.dirty = true;
      if (state.saveState !== 'saving') { state.saveState = 'dirty'; updateSaveState(); }
      scheduleAutosave();
      syncTrayOffset();
    }

    function mountDocAgent(host){
      destroyDocAgent();
      if (!window.FMDocAgentPanel?.create) {
        host.innerHTML = `<div class="fmdx-state" style="margin:14px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_b81cd219469c9b","The document copilot library is not loaded.") ?? "The document copilot library is not loaded.")}</span></div>`;
        return;
      }
      state.docAgent = window.FMDocAgentPanel.create(host, {
        orgId: orgId(),
        subjectId: firstText(state.doc?.id),
        title: (globalThis.PlatformLanguage?.text("documents","m_ec99d1d510fb3c","Document copilot") ?? "Document copilot"),
        placeholder: (globalThis.PlatformLanguage?.text("documents","m_a6794f2378bc40","Describe the change…") ?? "Describe the change…"),
        welcome: 'Tell me what should change on this document — wording, layout, sections — and I’ll edit it in real time.',
        suggestions: [
          'Rewrite the intro paragraph to be warmer',
          'Add a page with our 5-year workmanship warranty',
          'Make the totals section more prominent'
        ],
        getInput: () => ({
          mode: 'document',
          subject: {
            id: firstText(state.doc?.id),
            name: firstText(state.doc?.title),
            status: cleanText(state.doc?.status) || 'draft',
            document_type: cleanText(state.doc?.document_type) || 'generic'
          },
          definition: objectValue(state.workingDoc || state.editorHandle?.getDocument?.() || objectValue(state.working).definition)
        }),
        onAction: (action) => {
          if (cleanText(objectValue(action).type) !== 'document.set_definition') return;
          if (isReadOnlyStatus(state.doc?.status)) return;
          const docModel = clone(objectValue(objectValue(action).document));
          if (!arrayValue(docModel.pages).length && !docModel.root) return;
          applyAgentDocument(docModel);
        }
      });
    }

    /** Show/hide the editor body vs the workflow host (both stay mounted so
     *  switching preserves state), and keep the Data button editor-only. */
    function syncDocViewVisibility(){
      const body = root.querySelector('[data-fmdx-editor-body]');
      const wfHost = root.querySelector('[data-fmdx-workflow-host]');
      const workflowMode = state.docView === 'workflow';
      if (body) body.hidden = workflowMode;
      if (wfHost) wfHost.hidden = !workflowMode;
      root.querySelector('[data-fmdx-editor-screen]')?.classList.toggle('workflow-view', workflowMode);
      const dataBtn = root.querySelector('[data-fmdx-data-toggle]');
      if (dataBtn) {
        dataBtn.disabled = workflowMode;
        dataBtn.title = workflowMode ? 'The Data tray lives in the editor view' : 'Data';
      }
      syncDeliverableButtons();
      syncTrayOffset();
    }

    /** ONE top bar for BOTH views (owner direction): back, title, status,
     *  save state, [Workflow | Editor] toggle, then Data (editor only),
     *  Theme, History, Preview, PDF, Send — all working from either view. */
    function renderDocScreen(){
      rememberDocumentViewport();
      if ((!capabilityEnabled('documents.agent') || state.viewerWanted) && state.trayTab === 'agent') state.trayTab = 'data';
      if (state.view !== 'editor') return;
      // Several paths render the doc screen without going through render() —
      // make sure the embedded host surface is revealed on every one of them.
      if (embedded) embed.onDocScreen?.();
      const doc = state.doc || {};
      const readOnly = isReadOnlyStatus(doc.status);
      // Preserve canvas/panel/workflow hosts between chrome refreshes when
      // already present in the right mode; rebuild when read-only flips.
      const existing = root.querySelector('[data-fmdx-editor-screen]');
      if (existing && existing.dataset.readonly === String(readOnly)) {
        // The status can move without the lock flipping (draft to sent).
        const chip = existing.querySelector('.fmdx-editor-top > .fmdx-chip:not(.locked)');
        if (chip) chip.outerHTML = progressChip(doc);
        updateSaveState();
        updateModeToggle();
        syncDocViewVisibility();
        renderDocCard();
        return;
      }
      const statusLabel = STATUS_LABELS[cleanText(doc.status).toLowerCase()] || 'locked';
      // The agentic viewer (GP-577) has the conversation, turned off and on by the project window's Agent button (no
      // second one here, GP-611), and the editor's copilot tab is not offered beside it (one agent on screen).
      const docAgent = !readOnly && !state.viewerWanted && capabilityEnabled('documents.agent');
      // The viewer's workspace (GP-605) is kept as it is while the screen around it is drawn again, then put back.
      const viewer = state.viewer?.host?.isConnected ? state.viewer : null;
      viewer?.host.remove();
      root.innerHTML = `
        <div class="fmdx-shell">
          <div class="fmdx-editor-screen ${String(!readOnly && state.dataPanelOpen ? 'data-open' : '')}" data-fmdx-editor-screen data-readonly="${String(readOnly)}">
            <header class="fmdx-editor-top">
              <button type="button" class="fmdx-icon-btn" data-fmdx-back title="${(globalThis.PlatformLanguage?.htmlText("documents","m_2e600c57ddd018","Back to documents") ?? "Back to documents")}"><i class="fas fa-arrow-left"></i></button>
              ${String(readOnly
                ? `<strong class="fmdx-doc-title-input" style="border-color:transparent">${esc(firstText(doc.title, 'Document'))}</strong>`
                : `<input class="fmdx-doc-title-input" data-fmdx-title value="${esc(firstText(doc.title, 'Untitled document'))}" spellcheck="false">`)}
              ${String(readOnly ? `<span class="fmdx-chip locked" tabindex="0" title="${esc(`This document is ${statusLabel.toLowerCase()} and locked. ${isAmendableStatus(doc.status) ? 'Amend it with a change order to make revisions.' : 'It can no longer be edited.'}`)}"><i class="fas fa-lock"></i>Locked</span>` : '')}
              ${String(progressChip(doc))}
              <span class="fmdx-top-total" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_9403c7637d4905","Total") ?? "Total")}"><b data-card-total>—</b></span>
              <span class="fmdx-save-state" data-fmdx-save-state></span>
              <button type="button" class="fmdx-btn" data-fmdx-mode-toggle data-fmdx-mode="workflow" title="Go back to this document's steps" hidden><i class="fas fa-list-check"></i> Back to steps</button>
              <div class="fmdx-doc-actions" style="margin-left:auto;display:flex;gap:7px;align-items:center;flex-wrap:wrap">
                ${String(readOnly ? '' : `<button type="button" class="fmdx-btn fmdx-btn-icon ${state.dataPanelOpen ? 'active' : ''}" data-fmdx-data-toggle title="Data"><i class="fas fa-database"></i></button>`)}
                ${String(docAgent ? `<button type="button" class="fmdx-btn fmdx-btn-icon" data-fmdx-agent-btn title="Agent"><i class="fas fa-wand-magic-sparkles"></i></button>` : '')}
                ${String(readOnly ? '' : `<button type="button" class="fmdx-btn fmdx-btn-icon" data-fmdx-theme title="Theme"><i class="fas fa-palette"></i></button>`)}
                <button type="button" class="fmdx-btn fmdx-btn-icon" data-fmdx-history title="History"><i class="fas fa-clock-rotate-left"></i></button>
                ${String(readOnly ? '' : `<button type="button" class="fmdx-btn fmdx-btn-icon" data-fmdx-preview title="Preview"><i class="fas fa-eye"></i></button>
                <button type="button" class="fmdx-btn fmdx-btn-icon" data-fmdx-pdf title="Download PDF"><i class="fas fa-download"></i></button>`)}
                <button type="button" class="fmdx-btn fmdx-btn-more" data-fmdx-more title="More actions"><i class="fas fa-ellipsis"></i></button>
                ${String(readOnly ? '' : `<button type="button" class="fmdx-btn" data-fmdx-present title="Present this estimate to the customer" hidden><i class="fas fa-chalkboard-user"></i> Present</button>`)}
                ${String(readOnly && isAmendableStatus(doc.status)
                  ? `<button type="button" class="fmdx-btn primary" data-fmdx-amend><i class="fas fa-file-medical"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_4986fc99e268e8"," Amend → Change Order") ?? " Amend → Change Order")}</button>`
                  : `<button type="button" class="fmdx-btn primary" data-fmdx-send><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c66c415b0e5570"," Send") ?? " Send")}</button>`)}
              </div>
            </header>
            <div class="fmdx-doc-card-row" data-fmdx-doc-card-row hidden>
              <div class="fmdx-doc-card" data-fmdx-doc-card></div>
            </div>
            <div class="fmdx-editor-main" data-fmdx-editor-body>
              <div class="fmdx-editor-canvas" data-fmdx-canvas>
                <div class="fmdx-state" style="margin:20px"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_b86508131600f7","Opening document") ?? "Opening document")}</strong></div>
              </div>
              ${String(readOnly ? '' : `<aside class="fmdx-data-panel ${state.dataPanelOpen ? '' : 'collapsed'}" data-fmdx-data-panel>
                <div class="fmdx-tray-tabs">
                  <button type="button" class="fmdx-tray-tab ${state.trayTab === 'agent' ? '' : 'active'}" data-fmdx-tray-tab="data"><i class="fas fa-database"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_6b124d14be8596"," Setup") ?? " Setup")}</button>
                  ${docAgent ? `<button type="button" class="fmdx-tray-tab ${state.trayTab === 'agent' ? 'active' : ''}" data-fmdx-tray-tab="agent"><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_6132f8a9f6606d"," Agent") ?? " Agent")}</button>` : ''}
                </div>
                <div class="fmdx-tray-pane" data-fmdx-tray-data ${state.trayTab === 'agent' ? 'hidden' : ''}></div>
                ${docAgent ? `<div class="fmdx-tray-pane" data-fmdx-tray-agent ${state.trayTab === 'agent' ? '' : 'hidden'}></div>` : ''}
              </aside>`)}
            </div>
            <div class="fmdx-workflow-host" data-fmdx-workflow-host hidden>
              <div class="fmdx-wfrun-main" data-fmdx-wfrun-main></div>
              ${String(!docAgent ? '' : `<aside class="fmdx-wfrun-agent ${state.wfAgentOpen ? '' : 'collapsed'}" data-fmdx-wfrun-agent></aside>`)}
            </div>
          </div>
        </div>`;
      if (viewer) placeAgenticViewer(viewer);
      root.querySelector('[data-fmdx-back]')?.addEventListener('click', () => closeDocScreen());
      root.querySelectorAll('[data-fmdx-mode]').forEach((button) => {
        button.addEventListener('click', () => setDocView(button.dataset.fmdxMode));
      });
      root.querySelector('[data-fmdx-data-toggle]')?.addEventListener('click', () => {
        if (state.docView !== 'editor') return;
        setDataPanelOpen(!state.dataPanelOpen);
      });
      root.querySelectorAll('[data-fmdx-tray-tab]').forEach((button) => {
        button.addEventListener('click', () => setTrayTab(button.dataset.fmdxTrayTab));
      });
      if (state.trayTab === 'agent') setTrayTab('agent');
      // One Agent button for both views: the Data-tray Agent tab in editor
      // view, the docked copilot aside beside the stepper in workflow view.
      root.querySelector('[data-fmdx-agent-btn]')?.addEventListener('click', () => {
        if (state.docView === 'workflow') { setWfRunAgentOpen(!state.wfAgentOpen); return; }
        setDataPanelOpen(true);
        setTrayTab('agent');
      });
      if (state.wfAgentOpen && state.docView === 'workflow') setWfRunAgentOpen(true);
      root.querySelector('[data-fmdx-theme]')?.addEventListener('click', async (event) => {
        const anchor = event.currentTarget;
        await flushAllWrites();
        openThemeMenu(anchor);
      });
      root.querySelector('[data-fmdx-history]')?.addEventListener('click', (event) => openHistoryMenu(event.currentTarget));
      root.querySelector('[data-fmdx-more]')?.addEventListener('click', (event) => openMoreMenu(event.currentTarget));
      // One preview: in a workflow it is the docked live preview (which has
      // its own full-screen button); elsewhere it opens full screen.
      root.querySelector('[data-fmdx-preview]')?.addEventListener('click', async () => {
        // A phone has no room for the docked preview: it always opens full screen.
        if (state.docView === 'workflow' && !isPhone() && state.workflowHandle?.togglePreview?.()) return;
        await flushAllWrites();
        openPreview(state.doc);
      });
      root.querySelector('[data-fmdx-pdf]')?.addEventListener('click', async (event) => {
        const anchor = event.currentTarget;
        await flushAllWrites();
        downloadPdf(state.doc, anchor);
      });
      root.querySelector('[data-fmdx-send]')?.addEventListener('click', async () => {
        await flushAllWrites();
        openSendModal(state.doc);
      });
      const presentButton = root.querySelector('[data-fmdx-present]');
      if (presentButton) {
        presentButton.addEventListener('click', () => openPresentation());
        presentationOptions(doc.id).then((options) => {
          if (state.destroyed || state.doc?.id !== doc.id) return;
          state.presentOptions = objectValue(options);
          state.canPresent = canPresent(options);
          syncDeliverableButtons();
        });
      }
      syncDeliverableButtons();
      root.querySelector('[data-fmdx-amend]')?.addEventListener('click', () => amendToChangeOrder(state.doc));
      const titleInput = root.querySelector('[data-fmdx-title]');
      titleInput?.addEventListener('change', async () => {
        const title = cleanText(titleInput.value) || 'Untitled document';
        try {
          const res = await api().documents.patch(orgId(), state.doc.id, { title });
          state.doc = objectValue(res.document || res.doc) || { ...state.doc, title };
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_f5a2169ab59181","Title updated.") ?? "Title updated."), true);
          renderDocCard();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not rename the document.'), false);
        }
      });
      updateSaveState();
      updateModeToggle();
      syncDocViewVisibility();
      renderDocCard();
    }

    // Amend gesture (§10.3): a signed/completed document is never edited —
    // revisions start a change order against it. The change order lists only
    // what changes; the signed scope stays on the source document.
    function amendToChangeOrder(doc){
      const source = objectValue(doc);
      const params = objectValue(source.params);
      openCreateModal({
        document_type: 'change_order',
        params: {
          source_document_id: firstText(source.id),
          ...(params.tax_percent !== undefined ? { tax_percent: params.tax_percent } : {})
        }
      });
    }

    // ==================================== rail document card + variants
    // A persistent card representing the DOCUMENT itself, pinned to the top
    // of the step rail in workflow view (visually continuous with the fmdw
    // rail) and shown as a slim band in editor view. Carries title, status,
    // live total, Duplicate, and — for proposals — the variant mechanics
    // (Add variant / jump / rename / remove). General rail furniture, not a
    // workflow step.
    const OPTION_SLOTS = [
      { slot: 'a', step: 'st_option_a', fallback: 'Good' },
      { slot: 'b', step: 'st_option_b', fallback: 'Better' },
      { slot: 'c', step: 'st_option_c', fallback: 'Best' }
    ];
    const MULTI_OPTION_TEMPLATE_ID = 'tpl_three_option_proposal';
    const MULTI_OPTION_WORKFLOW_ID = 'wfl_three_option_proposal';

    function variantSlots(params){
      const source = objectValue(params);
      return OPTION_SLOTS.map((def) => ({
        ...def,
        items: arrayValue(source[`option_${def.slot}_items`]),
        label: firstText(source[`option_${def.slot}_label`], def.fallback)
      }));
    }

    /** Multi-option proposal: the three-option template, or any filled slot. */
    function isMultiOptionDoc(doc, params){
      if (firstText(objectValue(objectValue(doc).template_ref).template_id) === MULTI_OPTION_TEMPLATE_ID) return true;
      return OPTION_SLOTS.some((def) => arrayValue(objectValue(params)[`option_${def.slot}_items`]).length > 0);
    }

    /** Live total off a /resolve payload (computed chain first). Returns
     *  true when a total was captured. */
    function captureResolvedTotal(payload){
      const computed = objectValue(objectValue(objectValue(payload).resolved_definition).computed_values);
      // A view made without a connection for a document the server has not priced yet carries no total: the
      // top bar waits for it too, instead of showing this page's own estimate of the lines.
      state.cardTotalWaits = objectValue(objectValue(payload).offline).pending === true && !Object.keys(computed).length;
      if (state.cardTotalWaits) { updateDocCardTotal(); return false; }
      for (const key of ['total_cents', 'contract_total_cents', 'subtotal_cents']) {
        const value = Number(computed[key]);
        if (computed[key] !== null && computed[key] !== undefined && Number.isFinite(value)) {
          state.cardTotalCents = Math.round(value);
          return true;
        }
      }
      return false;
    }

    function docCardTotalCents(){
      return state.cardTotalCents !== null && state.cardTotalCents !== undefined
        ? state.cardTotalCents
        : docTotalCents(state.doc || {});
    }

    function updateDocCardTotal(){
      const el = root.querySelector('[data-fmdx-editor-screen] [data-card-total]');
      if (!el) return;
      if (state.cardTotalWaits) {
        const waits = 'Updates when you reconnect';
        el.textContent = '…';
        el.title = globalThis.PlatformLanguage?.text?.('shared', 'offline_document_value_stale', waits) ?? waits;
        return;
      }
      el.removeAttribute('title');
      const total = docCardTotalCents();
      el.textContent = total ? moneyFromCents(total) : '—';
    }

    /** Variant chips for multi-option proposals. The document's title, status
     *  and total live in the top bar; this row only exists while there are
     *  variants to jump between. */
    function renderDocCard(){
      const row = root.querySelector('[data-fmdx-doc-card-row]');
      const card = root.querySelector('[data-fmdx-doc-card]');
      if (!row || !card || !state.doc) return;
      const doc = state.doc;
      const readOnly = isReadOnlyStatus(doc.status);
      const params = objectValue(doc.params);
      const isProposal = cleanText(doc.document_type).toLowerCase() === 'proposal';
      const multi = isProposal && isMultiOptionDoc(doc, params);
      const filled = multi ? variantSlots(params).filter((slot) => slot.items.length) : [];
      row.hidden = !filled.length;
      card.innerHTML = filled.length ? `
          <div class="fmdx-doc-card-variants">
            ${filled.map((slot) => `
              <span class="fmdx-variant-chip ${readOnly ? 'static' : ''}" data-variant-chip="${esc(slot.slot)}">
                <button type="button" class="jump" data-variant-jump="${esc(slot.slot)}" ${readOnly ? 'disabled' : ''} title="${readOnly ? esc(slot.label) : `Open ${esc(slot.label)} · double-click to rename`}">${esc(slot.label)}</button>
                ${!readOnly && slot.slot !== 'a' ? `<button type="button" class="x" data-variant-remove="${esc(slot.slot)}" title="${((v1) => globalThis.PlatformLanguage?.htmlText("documents","m_ade5cd0266b010",`Remove ${v1}`,{v1}) ?? `Remove ${v1}`)(esc(slot.label))}"><i class="fas fa-xmark"></i></button>` : ''}
              </span>`).join('')}
          </div>` : '';
      updateDocCardTotal();
      card.querySelectorAll('[data-variant-jump]').forEach((button) => {
        button.addEventListener('click', () => jumpToVariant(button.dataset.variantJump));
        button.addEventListener('dblclick', () => renameVariant(button.dataset.variantJump));
      });
      card.querySelectorAll('[data-variant-remove]').forEach((button) => {
        button.addEventListener('click', () => removeVariant(button.dataset.variantRemove));
      });
    }

    /** Jump the stepper to a variant's step (switching to workflow view
     *  first — the card renders in editor view too). refresh() is used over
     *  goTo() so a freshly revealed `when` step is reachable even while an
     *  earlier step is still incomplete. */
    async function jumpToVariant(slot){
      const def = OPTION_SLOTS.find((entry) => entry.slot === slot);
      if (!def || !state.docWorkflow || isReadOnlyStatus(state.doc?.status)) return;
      if (state.docView !== 'workflow') await setDocView('workflow');
      if (!state.workflowHandle) return;
      try { state.workflowHandle.refresh({ current_step: def.step }); } catch (e) { /* stepper keeps its position */ }
      persistWorkflowStepState({ current_step: def.step });
    }

    async function renameVariant(slot){
      const def = OPTION_SLOTS.find((entry) => entry.slot === slot);
      if (!def || !state.doc?.id || isReadOnlyStatus(state.doc.status)) return;
      const params = objectValue(state.doc.params);
      const current = firstText(params[`option_${slot}_label`], def.fallback);
      const next = cleanText(window.prompt((globalThis.PlatformLanguage?.text("documents","m_ca125d59fcd810","Option name") ?? "Option name"), current));
      if (!next || next === current) return;
      try {
        await flushAllWrites();
        const res = await api().documents.patch(orgId(), state.doc.id, { params: { [`option_${slot}_label`]: next } });
        const updated = objectValue(res.document || res.doc);
        state.doc = updated.id ? { ...state.doc, ...updated } : { ...state.doc, params: { ...params, [`option_${slot}_label`]: next } };
        renderDocCard();
        try { state.workflowHandle?.refresh?.({ params: clone(objectValue(state.doc.params)) }); } catch (e) {}
        try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
        state.workflowTouched = true;
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not rename the option.'), false);
      }
    }

    async function removeVariant(slot){
      const def = OPTION_SLOTS.find((entry) => entry.slot === slot);
      if (!def || slot === 'a' || !state.doc?.id || isReadOnlyStatus(state.doc.status)) return;
      const params = objectValue(state.doc.params);
      const label = firstText(params[`option_${slot}_label`], def.fallback);
      const prompt = `Remove option "${label}"? Its line items are cleared and its workflow step disappears.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await flushAllWrites();
        const res = await api().documents.patch(orgId(), state.doc.id, {
          params: { [`option_${slot}_items`]: [], [`option_${slot}_label`]: null, [`option_${slot}_summary`]: null }
        });
        const updated = objectValue(res.document || res.doc);
        state.doc = updated.id ? { ...state.doc, ...updated } : {
          ...state.doc,
          params: { ...params, [`option_${slot}_items`]: [], [`option_${slot}_label`]: null, [`option_${slot}_summary`]: null }
        };
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), ((v0) => globalThis.PlatformLanguage?.text("documents","m_bc9bc7845f96a4",`Removed option "${v0}".`,{v0}) ?? `Removed option "${v0}".`)(label), true);
        renderDocCard();
        // Hand the stepper the pruned params — the `when` gate hides the step
        // live; if it was current the stepper falls back to the first open step.
        try { state.workflowHandle?.refresh?.({ params: clone(objectValue(state.doc.params)) }); } catch (e) {}
        try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
        state.workflowTouched = true;
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not remove the option.'), false);
      }
    }

    /** Add variant: on a multi-option doc, fill the first empty slot with a
     *  copy of the active option's items; on a standard proposal, convert to
     *  the three-option template/workflow (draft re-template PATCH). */
    async function addVariant(button){
      if (!state.doc?.id || isReadOnlyStatus(state.doc.status)) return;
      if (cleanText(state.doc.document_type).toLowerCase() !== 'proposal') return;
      if (button) button.disabled = true;
      try {
        await flushAllWrites();
        const params = objectValue(state.doc.params);
        if (!isMultiOptionDoc(state.doc, params)) {
          await convertToMultiOption();
          return;
        }
        const slots = variantSlots(params);
        const empty = slots.find((slot) => !slot.items.length);
        if (!empty) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_85161446d68515","All three option slots are in use — proposals support up to three options (Good / Better / Best).") ?? "All three option slots are in use — proposals support up to three options (Good / Better / Best)."), false);
          return;
        }
        // Copy the ACTIVE option's items: the slot whose step is current in
        // the stepper, else the first filled slot, else the contract scope.
        const currentStepId = firstText(
          objectValue(state.workflowHandle?.state?.()).current_step,
          objectValue(objectValue(state.docWorkflow).state).current_step
        );
        const active = slots.find((slot) => slot.step === currentStepId && slot.items.length)
          || slots.find((slot) => slot.items.length);
        const sourceItems = active ? clone(active.items) : clone(arrayValue(params.scope_items));
        const label = cleanText(window.prompt((globalThis.PlatformLanguage?.text("documents","m_5dda250ebcbba7","Name the new option") ?? "Name the new option"), empty.fallback)) || empty.fallback;
        const res = await api().documents.patch(orgId(), state.doc.id, {
          params: { [`option_${empty.slot}_items`]: sourceItems, [`option_${empty.slot}_label`]: label }
        });
        const updated = objectValue(res.document || res.doc);
        state.doc = updated.id ? { ...state.doc, ...updated } : {
          ...state.doc,
          params: { ...params, [`option_${empty.slot}_items`]: sourceItems, [`option_${empty.slot}_label`]: label }
        };
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), ((v0,v1) => globalThis.PlatformLanguage?.text("documents","m_245d50f1a7e006",`Added option "${v0}"${v1}.`,{v0,v1}) ?? `Added option "${v0}"${v1}.`)(label,active ? ` from ${active.label}` : ''), true);
        state.workflowTouched = true;
        renderDocCard();
        // Reveal the `when` step and land on it.
        if (state.docView !== 'workflow' && state.docWorkflow) await setDocView('workflow');
        try { state.workflowHandle?.refresh?.({ params: clone(objectValue(state.doc.params)), current_step: empty.step }); } catch (e) {}
        persistWorkflowStepState({ current_step: empty.step });
        try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not add the option.'), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    /** Standard proposal → multi-option: current scope becomes Option A, a
     *  copy becomes Option B, and the draft is re-pointed at the three-option
     *  template + workflow (backend draft re-template support). */
    async function convertToMultiOption(){
      const doc = state.doc;
      const params = objectValue(doc.params);
      const items = arrayValue(params.scope_items);
      const prompt = 'Convert to a multi-option proposal? Your current line items become Option A, and a copy becomes Option B for you to adjust. The customer compares the options and picks one.';
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      const res = await api().documents.patch(orgId(), doc.id, {
        params: {
          option_a_items: clone(items),
          option_a_label: 'Option A',
          option_b_items: clone(items),
          option_b_label: 'Option B'
        },
        template_ref: { template_id: MULTI_OPTION_TEMPLATE_ID },
        workflow_ref: { workflow_id: MULTI_OPTION_WORKFLOW_ID }
      });
      const updated = objectValue(res.document || res.doc);
      if (updated.id) state.doc = { ...state.doc, ...updated };
      showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_c4129b381059c3","Converted to a multi-option proposal.") ?? "Converted to a multi-option proposal."), true);
      // Template + workflow changed under the open screen: drop every cached
      // surface, re-attach the new workflow, and land on Option B.
      state.editorLoaded = false;
      state.editorLoading = false;
      state.working = null;
      state.resolved = null;
      state.cardTotalCents = null;
      state.cardTotalWaits = false;
      state.workflowTouched = false;
      state.baseOverrides = arrayValue(state.doc.overrides).map((op) => clone(op));
      state.pendingOps = [];
      destroyEditor();
      destroyWorkflowView();
      const attached = await loadDocWorkflow();
      renderDocCard();
      if (attached) {
        state.docView = 'workflow';
        updateModeToggle();
        syncDocViewVisibility();
        await mountWorkflowHost();
        try { state.workflowHandle?.refresh?.({ current_step: 'st_option_b' }); } catch (e) {}
        persistWorkflowStepState({ current_step: 'st_option_b' });
        try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
      } else {
        state.docView = 'editor';
        updateModeToggle();
        syncDocViewVisibility();
        loadEditorView();
      }
    }

    function openThemeMenu(anchor){
      const doc = state.doc || {};
      const themes = arrayValue(state.catalog?.themes);
      // A theme pinned only because the document has none of its own (documents/style-pins.ts) is the template default.
      const currentId = objectValue(doc.theme_ref).implied === true ? '' : firstText(objectValue(doc.theme_ref).theme_id);
      const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
      // With no theme chosen the server draws the document type's default
      // theme (documents/service.ts resolveInstanceTheme): sample that one, in
      // the company's colors, not the card's fallback blue (GP-105).
      const docType = cleanText(doc.document_type);
      const typeThemeId = firstText(objectValue(arrayValue(state.catalog?.types).find((type) => cleanText(type.id) === docType)).default_theme_id, 'thm_margin');
      const templateTheme = themes.find((theme) => firstText(theme.id, theme.theme_id) === typeThemeId);
      const menu = openMenu(anchor, `
        <div class="fmdx-menu-note">${(globalThis.PlatformLanguage?.htmlText("documents","m_d056fb485eea2e","Org themes restyle the whole document") ?? "Org themes restyle the whole document")}</div>
        ${String(themeCardHtml({
          definition: templateTheme ? objectValue(templateTheme.definition) : null,
          branding,
          value: '',
          name: 'Template default',
          sub: 'Whatever the template shipped with',
          current: !currentId
        }))}
        ${String(themes.length ? themes.map((theme) => themeCardHtml({
          definition: objectValue(theme.definition),
          branding,
          value: firstText(theme.id, theme.theme_id),
          name: firstText(theme.name, theme.id, 'Theme'),
          current: firstText(theme.id, theme.theme_id) === currentId
        })).join('') : `<div class="fmdx-menu-note">${(globalThis.PlatformLanguage?.htmlText("documents","themes_none_template_studio","No published themes yet — create them in Template Studio.") ?? "No published themes yet — create them in Template Studio.")}</div>`)}`);
      menu.el.classList.add('fmdx-theme-menu');
      // A document keeps the theme version and branding it was made with (v1/documents/style-pins.ts): when newer
      // ones exist the menu offers them, and moving is this one click.
      if (!isReadOnlyStatus(doc.status)) api().documents.styleStatus?.(orgId(), doc.id).then((res) => {
        const status = objectValue(res?.style);
        if (status.newer_available !== true || !menu.el.isConnected) return;
        const note = document.createElement('div');
        note.className = 'fmdx-menu-note fmdx-theme-newer';
        const words = status.theme?.newer
          ? (globalThis.PlatformLanguage?.text("documents","theme_newer_version_available","A newer version of this theme is available.") ?? "A newer version of this theme is available.")
          : (globalThis.PlatformLanguage?.text("documents","theme_newer_branding_available","Your company's branding has changed since this document was made.") ?? "Your company's branding has changed since this document was made.");
        note.innerHTML = `<span>${esc(words)}</span> <button type="button" class="fmdx-theme-newer-use">${esc(globalThis.PlatformLanguage?.text("documents","theme_newer_use","Use the newest") ?? "Use the newest")}</button>`;
        menu.el.insertBefore(note, menu.el.firstChild);
        note.querySelector('button').addEventListener('click', async () => {
          menu.close();
          try {
            await flushAutosave();
            const res = await api().documents.patch(orgId(), state.doc.id, { style_update: true });
            const updated = objectValue(res.document || res.doc);
            if (updated.id) state.doc = { ...state.doc, ...updated };
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","theme_newer_applied","Now using the newest theme and branding.") ?? "Now using the newest theme and branding."), true);
            await refreshResolvedEditor();
            try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
          } catch (error) {
            showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not change the theme.'), false);
          }
        });
      }).catch(() => {});
      // The card layout is wider than the default menu — re-clamp to viewport.
      menu.el.style.left = `${Math.max(8, Math.min(parseFloat(menu.el.style.left) || 8, window.innerWidth - menu.el.offsetWidth - 8))}px`;
      menu.el.querySelectorAll('[data-menu-theme]').forEach((button) => button.addEventListener('click', async () => {
        const themeId = cleanText(button.dataset.menuTheme);
        menu.close();
        try {
          await flushAutosave();
          // A page style brings its own layout (margins, orientation, artwork):
          // rendering applies it (FMDocModel.applyThemeLayout), so only theme_ref changes.
          const res = await api().documents.patch(orgId(), state.doc.id, { theme_ref: themeId ? { theme_id: themeId } : null });
          const updated = objectValue(res.document || res.doc);
          if (updated.id) state.doc = { ...state.doc, ...updated };
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), themeId ? 'Theme applied.' : 'Reverted to the template theme.', true);
          await refreshResolvedEditor();
          // The workflow live preview re-resolves on its own writes only —
          // out-of-band changes like a theme switch must push a refresh.
          try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not change the theme.'), false);
        }
      }));
    }

    /** Less-used document actions, kept out of the top bar. */
    function openMoreMenu(anchor){
      const doc = state.doc || {};
      const readOnly = isReadOnlyStatus(doc.status);
      const isProposal = cleanText(doc.document_type).toLowerCase() === 'proposal';
      const multi = isProposal && isMultiOptionDoc(doc, objectValue(doc.params));
      // A phone's top bar keeps Preview, Send and this menu; the rest of the
      // bar's actions are here, each pressing the bar's own button.
      const barButton = (selector) => {
        const button = root.querySelector(`[data-fmdx-editor-screen] ${selector}`);
        return button && !button.hidden && !button.disabled ? button : null;
      };
      const phoneItems = isPhone() ? [
        ['[data-fmdx-data-toggle]', 'fa-database', (globalThis.PlatformLanguage?.text("documents","m_6b124d14be8596"," Setup") ?? " Setup").trim()],
        ['[data-fmdx-agent-btn]', 'fa-wand-magic-sparkles', (globalThis.PlatformLanguage?.text("documents","m_6132f8a9f6606d"," Agent") ?? " Agent").trim()],
        ['[data-fmdx-theme]', 'fa-palette', (globalThis.PlatformLanguage?.text("documents","m_e352b4d5acce2e","Theme") ?? "Theme")],
        ['[data-fmdx-history]', 'fa-clock-rotate-left', (globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History")],
        ['[data-fmdx-pdf]', 'fa-download', 'Download PDF'],
        ['[data-fmdx-present]', 'fa-chalkboard-user', 'Present'],
        ['[data-fmdx-amend]', 'fa-file-medical', (globalThis.PlatformLanguage?.text("documents","m_4986fc99e268e8"," Amend → Change Order") ?? " Amend → Change Order").trim()]
      ].filter(([selector]) => barButton(selector)) : [];
      const menu = openMenu(anchor, `
        ${phoneItems.map(([selector, icon, label]) => `<button type="button" class="fmdx-menu-item" data-more-bar="${esc(selector)}"><i class="fas ${icon}"></i> ${esc(label)}</button>`).join('')}
        ${phoneItems.length ? '<span class="fmdx-menu-sep"></span>' : ''}
        ${!readOnly && multi ? `<button type="button" class="fmdx-menu-item" data-more-variant title="${multi ? 'Add another option to this proposal' : 'Turn this into a multi-option (Good/Better/Best) proposal'}"><i class="fas fa-code-branch"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_95299bfa43bab3"," Add variant") ?? " Add variant")}</button>` : ''}
        <button type="button" class="fmdx-menu-item" data-more-duplicate title="${(globalThis.PlatformLanguage?.htmlText("documents","m_eab1f6b49f7769","Create a draft copy of this document") ?? "Create a draft copy of this document")}"><i class="fas fa-copy"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_7eec37dfa2be3f"," Duplicate") ?? " Duplicate")}</button>
        ${!readOnly && state.canPresent ? `${window.FMPresentationEditorHost ? '<button type="button" class="fmdx-menu-item" data-more-edit-presentation title="Open this presentation in the visual editor"><i class="fas fa-chalkboard"></i> Edit presentation</button>' : ''}${arrayValue(objectValue(state.presentOptions).offers).includes('send_presentation') ? '<button type="button" class="fmdx-menu-item" data-more-send-presentation title="Email the customer a link to go through the presentation themselves"><i class="fas fa-share-from-square"></i> Email presentation link</button>' : ''}` : ''}`);
      menu.el.querySelectorAll('[data-more-bar]').forEach((item) => item.addEventListener('click', () => {
        menu.close();
        barButton(item.dataset.moreBar)?.click();
      }));
      menu.el.querySelector('[data-more-edit-presentation]')?.addEventListener('click', () => { menu.close(); editPresentation(objectValue(objectValue(state.presentOptions).presentation).moduleId); });
      menu.el.querySelector('[data-more-send-presentation]')?.addEventListener('click', () => { menu.close(); sendPresentation(); });
      menu.el.querySelector('[data-more-variant]')?.addEventListener('click', (event) => {
        const button = event.currentTarget;
        menu.close();
        addVariant(button);
      });
      menu.el.querySelector('[data-more-duplicate]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        menu.close();
        await flushAllWrites();
        await duplicateDoc(state.doc, button);
      });
    }

    // Document history (docs/architecture/document-history.md): every revision
    // with who or what made it, what changed between any two, a view of any
    // version, and restore as a new revision. Sent and signed versions view as
    // their frozen snapshot.
    const HISTORY_CUTS = {
      created: ['fa-file-circle-plus', (globalThis.PlatformLanguage?.text("documents","m_dc002b01a36e6f","Created") ?? "Created")],
      baseline: ['fa-flag', (globalThis.PlatformLanguage?.text("documents","m_e6b6d3d1964041","History starts here") ?? "History starts here")],
      edit: ['fa-pen', (globalThis.PlatformLanguage?.text("documents","m_0137fa44ab2c7b","Edited") ?? "Edited")],
      named: ['fa-bookmark', (globalThis.PlatformLanguage?.text("documents","m_c8ea6794e4d453","Named version") ?? "Named version")],
      restore: ['fa-rotate-left', (globalThis.PlatformLanguage?.text("documents","m_7a6d09ae711ddb","Restored an earlier version") ?? "Restored an earlier version")],
      present: ['fa-display', (globalThis.PlatformLanguage?.text("documents","m_903fdc2cf28a25","Presented") ?? "Presented")],
      present_choices: ['fa-list-check', (globalThis.PlatformLanguage?.text("documents","m_690eceaadb30dd","Presentation choices applied") ?? "Presentation choices applied")],
      snapshot: ['fa-camera', (globalThis.PlatformLanguage?.text("documents","m_71455a79e35b80","Snapshot taken") ?? "Snapshot taken")],
      pdf: ['fa-file-pdf', (globalThis.PlatformLanguage?.text("documents","m_c7b3d1f3ea66cb","PDF prepared") ?? "PDF prepared")],
      issue: ['fa-stamp', (globalThis.PlatformLanguage?.text("documents","m_103d1f897eea51","Issued") ?? "Issued")],
      send: ['fa-paper-plane', (globalThis.PlatformLanguage?.text("documents","m_3468b446cb1456","Sent") ?? "Sent")],
      view: ['fa-eye', (globalThis.PlatformLanguage?.text("documents","m_2239713bcd2f00","Viewed by the customer") ?? "Viewed by the customer")],
      response: ['fa-reply', (globalThis.PlatformLanguage?.text("documents","m_df6de9f6437847","Response recorded") ?? "Response recorded")],
      payment: ['fa-credit-card', (globalThis.PlatformLanguage?.text("documents","m_e14ce2b0e5f1e9","Payment recorded") ?? "Payment recorded")],
      sign: ['fa-signature', (globalThis.PlatformLanguage?.text("documents","m_ab7ec8db303996","Signed") ?? "Signed")],
      seal: ['fa-lock', (globalThis.PlatformLanguage?.text("documents","m_3b8d377d02332b","Sealed") ?? "Sealed")],
      complete: ['fa-circle-check', (globalThis.PlatformLanguage?.text("documents","m_3c4d2141b2fa1c","Completed") ?? "Completed")],
      decline: ['fa-circle-xmark', (globalThis.PlatformLanguage?.text("documents","m_bf5390659e3677","Declined") ?? "Declined")],
      void: ['fa-ban', (globalThis.PlatformLanguage?.text("documents","m_9629786e01442d","Voided") ?? "Voided")],
      expire: ['fa-hourglass-end', (globalThis.PlatformLanguage?.text("documents","m_e685fe954b1758","Expired") ?? "Expired")],
      workflow: ['fa-diagram-next', (globalThis.PlatformLanguage?.text("documents","m_7b27447fdce391","Workflow step") ?? "Workflow step")],
      upload: ['fa-upload', (globalThis.PlatformLanguage?.text("documents","m_cd35b3ca1cde41","Upload confirmed") ?? "Upload confirmed")],
      manual_edit: ['fa-hand', (globalThis.PlatformLanguage?.text("documents","m_781df8b1112a51","Edited manually") ?? "Edited manually")],
      publish: ['fa-upload', (globalThis.PlatformLanguage?.text("documents","m_fcef580bdd8824","Published") ?? "Published")]
    };
    const HISTORY_SECTIONS = {
      title: (globalThis.PlatformLanguage?.text("documents","m_29dbd3d8b69f55","Title") ?? "Title"), status: (globalThis.PlatformLanguage?.text("documents","m_1352cafa75b8da","Status") ?? "Status"), params: (globalThis.PlatformLanguage?.text("documents","m_d90dd04a0cd959","Inputs") ?? "Inputs"), outputs: (globalThis.PlatformLanguage?.text("documents","m_4ea0d63d1e0b6f","Responses") ?? "Responses"), workflow_state: (globalThis.PlatformLanguage?.text("documents","m_7dbbeae35a4717","Workflow") ?? "Workflow"),
      delivery: (globalThis.PlatformLanguage?.text("documents","m_b73185deef6d79","Delivery") ?? "Delivery"), contact_ids: (globalThis.PlatformLanguage?.text("documents","m_c1791596944182","Recipients") ?? "Recipients"), tags: (globalThis.PlatformLanguage?.text("documents","m_562d2cd3a48b8f","Tags") ?? "Tags"), theme_ref: (globalThis.PlatformLanguage?.text("documents","m_e352b4d5acce2e","Theme") ?? "Theme"), theme_overrides: (globalThis.PlatformLanguage?.text("documents","m_e352b4d5acce2e","Theme") ?? "Theme"),
      template_ref: (globalThis.PlatformLanguage?.text("documents","m_587d96db750df7","Template") ?? "Template"), metadata: (globalThis.PlatformLanguage?.text("documents","m_b3ecc234f63212","Details") ?? "Details"), overrides: (globalThis.PlatformLanguage?.text("documents","m_89f6b80ae9b0fe","Content") ?? "Content"), signing: (globalThis.PlatformLanguage?.text("documents","m_d3dec34e595431","Signing") ?? "Signing"), pdf: (globalThis.PlatformLanguage?.text("documents","m_2440c46d7ac5f3","PDF") ?? "PDF")
    };
    const historyCut = (cut) => HISTORY_CUTS[cut] || ['fa-circle', cleanText(cut).replace(/_/g, ' ')];
    const historySection = (key) => HISTORY_SECTIONS[key] || cleanText(key).replace(/_/g, ' ');
    function historyActor(revision){
      const source = objectValue(revision.source);
      const label = cleanText(revision.actor_label);
      if (source.kind === 'person' && cleanText(revision.actor_name)) return cleanText(revision.actor_name);
      if (label === 'customer') return (globalThis.PlatformLanguage?.text("documents","m_ae8e4953e07d70","Customer") ?? "Customer");
      if (label) return label;
      return ({ person: (globalThis.PlatformLanguage?.text("documents","m_96895caa53f69d","Someone") ?? "Someone"), agent: (globalThis.PlatformLanguage?.text("documents","m_b8071e017821d8","Agent") ?? "Agent"), automation: (globalThis.PlatformLanguage?.text("documents","m_a888fe79af378e","Automation") ?? "Automation"), module: (globalThis.PlatformLanguage?.text("documents","m_7e535c1105c21b","Custom code") ?? "Custom code"), generator: (globalThis.PlatformLanguage?.text("documents","m_866a03fce1595b","Generated") ?? "Generated") })[source.kind] || (globalThis.PlatformLanguage?.text("documents","m_9df9882cf648fb","System") ?? "System");
    }
    function historyTitle(revision){
      const [, label] = historyCut(revision.cut);
      if (revision.cut === 'named' && cleanText(revision.label)) return cleanText(revision.label);
      if (revision.cut === 'restore' && objectValue(revision.attributes).restored_from) return `${label} (#${Number(objectValue(revision.attributes).restored_from)})`;
      return label;
    }
    function historyWhen(value){
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? cleanText(value) : date.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
    function historyValue(value, key){
      if (value === undefined || value === null || value === '') return `<em>${esc((globalThis.PlatformLanguage?.text("documents","m_4e4914655c7461","empty") ?? "empty"))}</em>`;
      if (typeof value === 'number' && /_cents$/.test(cleanText(key))) return esc((value / 100).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.(), { style: 'currency', currency: 'USD' }));
      if (typeof value === 'boolean') return esc(value ? (globalThis.PlatformLanguage?.text("documents","m_549ccd0e27a3d4","Yes") ?? "Yes") : (globalThis.PlatformLanguage?.text("documents","m_2f0222913078f4","No") ?? "No"));
      if (typeof value !== 'object') return esc(String(value));
      // A line item or other record reads as its plain fields; nested data stays compact JSON.
      if (Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object')) return esc(value.join(', '));
      if (!Array.isArray(value)) {
        const parts = Object.entries(value)
          .filter(([field, item]) => field !== 'id' && item !== null && item !== '' && typeof item !== 'object')
          .slice(0, 8)
          .map(([field, item]) => `${field.replace(/_/g, ' ')}: ${typeof item === 'number' && /_cents$/.test(field) ? (item / 100).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.(), { style: 'currency', currency: 'USD' }) : String(item)}`);
        if (parts.length) return esc(parts.join(' · '));
      }
      const text = JSON.stringify(value);
      return `<code>${esc(text.length > 160 ? `${text.slice(0, 160)}…` : text)}</code>`;
    }
    function historyDiffHtml(diff){
      const parts = [];
      const content = objectValue(diff.content);
      const blocks = [];
      for (const changed of arrayValue(content.changed_blocks)) {
        blocks.push(`<div class="fmdx-hist-block">${arrayValue(changed.word_diff).map((part) => part.type === 'add' ? `<ins>${esc(part.text)}</ins>` : part.type === 'del' ? `<del>${esc(part.text)}</del>` : esc(part.text)).join(' ')}</div>`);
      }
      for (const added of arrayValue(content.added_blocks)) blocks.push(`<div class="fmdx-hist-block"><ins>${esc(added.text)}</ins></div>`);
      for (const removed of arrayValue(content.removed_blocks)) blocks.push(`<div class="fmdx-hist-block"><del>${esc(removed.text)}</del></div>`);
      if (Number(content.other_changes || 0)) blocks.push(`<div class="fmdx-hist-note"><i class="fas fa-shapes"></i> ${esc(String(Number(content.other_changes)))} ${esc((globalThis.PlatformLanguage?.text("documents","m_882efc6285bf29","layout or design changes") ?? "layout or design changes"))}</div>`);
      if (blocks.length) parts.push(`<section><h4>${esc((globalThis.PlatformLanguage?.text("documents","m_89f6b80ae9b0fe","Content") ?? "Content"))}</h4>${blocks.join('')}</section>`);
      const groups = new Map();
      for (const field of arrayValue(diff.fields)) {
        const key = cleanText(field.section);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(field);
      }
      for (const [section, fields] of groups) {
        const rows = fields.map((field) => {
          const path = arrayValue(field.path).map((part) => cleanText(part).replace(/_/g, ' ')).join(' › ');
          const key = arrayValue(field.path).slice(-1)[0] || section;
          const change = field.change === 'added'
            ? `<ins>${historyValue(field.after, key)}</ins>`
            : field.change === 'removed'
              ? `<del>${historyValue(field.before, key)}</del>`
              : `<del>${historyValue(field.before, key)}</del> <i class="fas fa-arrow-right"></i> <ins>${historyValue(field.after, key)}</ins>`;
          return `<div class="fmdx-hist-field">${path ? `<span class="fmdx-hist-path">${esc(path)}</span>` : ''}<span class="fmdx-hist-change">${change}</span></div>`;
        }).join('');
        parts.push(`<section><h4>${esc(historySection(section))}</h4>${rows}</section>`);
      }
      if (diff.truncated) parts.push(`<div class="fmdx-hist-note">${esc((globalThis.PlatformLanguage?.text("documents","m_060bcc38b4ed51","Only the first changes are shown.") ?? "Only the first changes are shown."))}</div>`);
      return parts.join('') || `<div class="fmdx-hist-note">${esc((globalThis.PlatformLanguage?.text("documents","m_35920add51d770","Nothing in the document changed in this version.") ?? "Nothing in the document changed in this version."))}</div>`;
    }

    async function openHistoryMenu(){
      const doc = state.doc || {};
      if (!doc.id || !api()?.revisions) return;
      await flushAllWrites().catch(() => null);
      const modal = openModal(`
        <h2><i class="fas fa-clock-rotate-left"></i> ${esc((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"))}</h2>
        <p class="fmdx-modal-sub">${esc((globalThis.PlatformLanguage?.text("documents","m_fdb6907ae482e8","Every change to this document, newest first. Pick a version to see what changed.") ?? "Every change to this document, newest first. Pick a version to see what changed."))}</p>
        <div class="fmdx-hist">
          <div class="fmdx-hist-list" data-hist-list><div class="fmdx-hist-note"><div class="fmdx-spinner" style="width:16px;height:16px;border-width:2px"></div></div></div>
          <div class="fmdx-hist-detail" data-hist-detail></div>
        </div>
        <div class="fmdx-modal-foot">
          <input class="fmdx-hist-name" data-hist-name maxlength="200" placeholder="${esc((globalThis.PlatformLanguage?.text("documents","m_3036003f9a87e7","Name this version (optional)") ?? "Name this version (optional)"))}">
          <button type="button" class="fmdx-btn" data-hist-mark><i class="fas fa-bookmark"></i> ${esc((globalThis.PlatformLanguage?.text("documents","m_9752fa609808f4","Save version") ?? "Save version"))}</button>
          <span class="spacer"></span>
          <button type="button" class="fmdx-btn primary" data-hist-done>${esc((globalThis.PlatformLanguage?.text("documents","m_8cb6b086a0e69c","Done") ?? "Done"))}</button>
        </div>`, { className: 'fmdx-history-modal' });
      const listEl = modal.body.querySelector('[data-hist-list]');
      const detailEl = modal.body.querySelector('[data-hist-detail]');
      modal.body.querySelector('[data-hist-done]').addEventListener('click', () => modal.close());
      const editable = !isReadOnlyStatus(doc.status);
      let revisions = [];
      let selected = 0;
      let compareWith = '';
      const showError = (target, error) => { target.innerHTML = `<div class="fmdx-hist-note">${esc(errorMessage(error, (globalThis.PlatformLanguage?.text("documents","m_2dfab372d45ea4","History is unavailable right now.") ?? "History is unavailable right now.")))}</div>`; };

      async function showDetail(){
        const revision = revisions.find((entry) => entry.seq === selected);
        if (!revision) { detailEl.innerHTML = ''; return; }
        const older = revisions.filter((entry) => entry.seq < revision.seq);
        const base = compareWith || (older[0] ? String(older[0].seq) : '');
        const newest = revisions[0]?.seq === revision.seq;
        const options = [
          ...older.map((entry) => `<option value="${entry.seq}" ${String(entry.seq) === base ? 'selected' : ''}>#${entry.seq} · ${esc(historyTitle(entry))} · ${esc(historyWhen(entry.updated_at))}</option>`),
          ...(newest ? [] : [`<option value="current" ${base === 'current' ? 'selected' : ''}>${esc((globalThis.PlatformLanguage?.text("documents","m_b76c509b48201b","The current document") ?? "The current document"))}</option>`])
        ].join('');
        detailEl.innerHTML = `
          <div class="fmdx-hist-head">
            <button type="button" class="fmdx-icon-btn fmdx-phone-only fmdx-hist-back" data-hist-back title="${esc((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"))}" aria-label="${esc((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"))}"><i class="fas fa-arrow-left"></i></button>
            <div><strong>#${revision.seq} · ${esc(historyTitle(revision))}</strong><span>${esc(historyActor(revision))} · ${esc(historyWhen(revision.updated_at))}${revision.edits > 1 ? ` · ${esc(String(revision.edits))} ${esc((globalThis.PlatformLanguage?.text("documents","m_e7d6a2abb9c654","saves") ?? "saves"))}` : ''}</span></div>
            <div class="fmdx-hist-actions">
              <button type="button" class="fmdx-btn" data-hist-view><i class="fas fa-eye"></i> ${esc((globalThis.PlatformLanguage?.text("documents","m_2b8e4c9b866e80","View") ?? "View"))}</button>
              ${editable && !newest ? `<button type="button" class="fmdx-btn" data-hist-restore><i class="fas fa-rotate-left"></i> ${esc((globalThis.PlatformLanguage?.text("documents","m_954a04d61ae9d6","Restore") ?? "Restore"))}</button>` : ''}
            </div>
          </div>
          ${options ? `<label class="fmdx-hist-compare">${esc((globalThis.PlatformLanguage?.text("documents","m_94754f592bcf0a","Changes since") ?? "Changes since"))} <select data-hist-compare>${options}</select></label>` : `<div class="fmdx-hist-note">${esc((globalThis.PlatformLanguage?.text("documents","m_44e85409fb9fb7","This is the first version in the history.") ?? "This is the first version in the history."))}</div>`}
          <div class="fmdx-hist-diff" data-hist-diff>${options ? '<div class="fmdx-hist-note"><div class="fmdx-spinner" style="width:16px;height:16px;border-width:2px"></div></div>' : ''}</div>`;
        detailEl.querySelector('[data-hist-compare]')?.addEventListener('change', (event) => { compareWith = event.currentTarget.value; showDetail(); });
        // A phone shows the list or one version, not both: Back returns to the list.
        detailEl.querySelector('[data-hist-back]')?.addEventListener('click', () => modal.body.classList.remove('show-detail'));
        detailEl.querySelector('[data-hist-view]').addEventListener('click', async () => {
          try {
            const view = objectValue(await api().revisions.view(orgId(), doc.id, revision.seq));
            openPreview(state.doc, { title: `${firstText(doc.title, 'Document')} — #${revision.seq} ${historyTitle(revision)}`, resolved: objectValue(view.resolved) });
          } catch (error) { showToast((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"), errorMessage(error, (globalThis.PlatformLanguage?.text("documents","m_7b12830102712d","That version could not be shown.") ?? "That version could not be shown.")), false); }
        });
        detailEl.querySelector('[data-hist-restore]')?.addEventListener('click', async (event) => {
          if (!window.confirm((globalThis.PlatformLanguage?.text("documents","m_8684300865e50c","Put this version's content back? It becomes a new version; nothing in the history is lost.") ?? "Put this version's content back? It becomes a new version; nothing in the history is lost."))) return;
          event.currentTarget.disabled = true;
          try {
            const restored = objectValue(await api().revisions.restore(orgId(), doc.id, revision.seq));
            modal.close();
            showToast((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"), (globalThis.PlatformLanguage?.text("documents","m_2e72e049730ed5","The earlier version was restored.") ?? "The earlier version was restored."), true);
            // The screen keeps its header while the lock state is unchanged; rebuild it from the restored document.
            root.querySelector('[data-fmdx-editor-screen]')?.remove();
            if (objectValue(restored.document).id) await openDocScreen(restored.document, { manual: state.docView === 'editor' });
          } catch (error) {
            event.currentTarget.disabled = false;
            showToast((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"), errorMessage(error, (globalThis.PlatformLanguage?.text("documents","m_67d2f3e074f783","That version could not be restored.") ?? "That version could not be restored.")), false);
          }
        });
        if (!base) return;
        const diffEl = detailEl.querySelector('[data-hist-diff]');
        try {
          const result = objectValue(await api().revisions.diff(orgId(), doc.id, base, revision.seq));
          if (selected === revision.seq) diffEl.innerHTML = historyDiffHtml(objectValue(result.diff));
        } catch (error) { showError(diffEl, error); }
      }

      // Steps the workflow saved on its own, one after another by the same person, read as one
      // row with a count; it opens to list each version.
      const openRuns = new Set();
      function historyRuns(){
        const runs = [];
        for (const revision of revisions) {
          const last = runs[runs.length - 1];
          const auto = revision.cut === 'workflow';
          if (auto && last?.auto && historyTitle(last.items[0]) === historyTitle(revision) && historyActor(last.items[0]) === historyActor(revision)) last.items.push(revision);
          else runs.push({ auto, items: [revision] });
        }
        return runs;
      }
      function historySpan(newest, oldest){
        const from = new Date(oldest.updated_at), to = new Date(newest.updated_at);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return historyWhen(newest.updated_at);
        const locale = globalThis.PlatformLanguage?.formatLocale?.();
        const time = (date) => date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
        if (from.toDateString() !== to.toDateString()) return `${historyWhen(oldest.updated_at)} – ${historyWhen(newest.updated_at)}`;
        const day = to.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
        return time(from) === time(to) ? `${day}, ${time(to)}` : `${day}, ${time(from)} – ${time(to)}`;
      }
      function historyRowHtml(revision){
        const [icon] = historyCut(revision.cut);
        const sections = arrayValue(revision.sections).filter((key) => key !== '*').map(historySection);
        const summary = [...new Set(sections)].slice(0, 4).join(' · ');
        return `<button type="button" class="fmdx-hist-row ${revision.seq === selected ? 'active' : ''}" data-hist-seq="${revision.seq}">
            <i class="fas ${icon}"></i>
            <span><strong>${esc(historyTitle(revision))}</strong><small>${esc(historyActor(revision))} · ${esc(historyWhen(revision.updated_at))}</small>${summary ? `<small class="fmdx-hist-sections">${esc(summary)}</small>` : ''}</span>
            <em>#${revision.seq}</em>
          </button>`;
      }
      function renderList(){
        listEl.innerHTML = historyRuns().map((run) => {
          if (!run.auto || run.items.length < 2) return run.items.map(historyRowHtml).join('');
          const newest = run.items[0], oldest = run.items[run.items.length - 1];
          const key = String(oldest.seq);
          const open = openRuns.has(key);
          const holdsSelected = run.items.some((revision) => revision.seq === selected);
          const [icon] = historyCut(newest.cut);
          const count = run.items.length;
          return `<button type="button" class="fmdx-hist-row fmdx-hist-run ${!open && holdsSelected ? 'active' : ''}" data-hist-run="${esc(key)}" aria-expanded="${open}">
            <i class="fas ${icon}"></i>
            <span><strong>${esc(historyTitle(newest))}<b class="fmdx-hist-count">${esc(globalThis.PlatformLanguage?.text("documents", "history_run_count", `${count} versions`, { count }) ?? `${count} versions`)}</b></strong><small>${esc(historyActor(newest))} · ${esc(historySpan(newest, oldest))}</small></span>
            <em>#${oldest.seq}–${newest.seq} <i class="fas fa-chevron-down fmdx-hist-chev" aria-hidden="true"></i></em>
          </button>${open ? `<div class="fmdx-hist-run-items">${run.items.map(historyRowHtml).join('')}</div>` : ''}`;
        }).join('') || `<div class="fmdx-hist-note">${esc((globalThis.PlatformLanguage?.text("documents","m_e417a816d3eaee","No history yet.") ?? "No history yet."))}</div>`;
        listEl.querySelectorAll('[data-hist-run]').forEach((button) => button.addEventListener('click', () => {
          const key = button.dataset.histRun;
          if (openRuns.has(key)) openRuns.delete(key); else openRuns.add(key);
          renderList();
        }));
        listEl.querySelectorAll('[data-hist-seq]').forEach((button) => button.addEventListener('click', () => {
          selected = Number(button.dataset.histSeq);
          compareWith = '';
          modal.body.classList.add('show-detail');
          renderList();
          showDetail();
        }));
      }

      async function load(){
        try {
          revisions = arrayValue(objectValue(await api().revisions.list(orgId(), doc.id)).revisions).map(objectValue);
          if (!revisions.some((entry) => entry.seq === selected)) selected = revisions[0]?.seq || 0;
          renderList();
          showDetail();
        } catch (error) { showError(listEl, error); }
      }
      modal.body.querySelector('[data-hist-mark]').addEventListener('click', async (event) => {
        const input = modal.body.querySelector('[data-hist-name]');
        event.currentTarget.disabled = true;
        try {
          await api().revisions.mark(orgId(), doc.id, { label: cleanText(input.value) });
          input.value = '';
          selected = 0;
          await load();
        } catch (error) { showToast((globalThis.PlatformLanguage?.text("documents","m_3fe33cd11f8a29","History") ?? "History"), errorMessage(error, (globalThis.PlatformLanguage?.text("documents","m_fe67033c3dac77","The version could not be saved.") ?? "The version could not be saved.")), false); }
        event.currentTarget.disabled = false;
      });
      load();
    }

    function updateSaveState(){
      const el = root.querySelector('[data-fmdx-save-state]');
      if (!el) return;
      const map = {
        idle: ['', ''],
        dirty: ['dirty', 'Unsaved changes'],
        saving: ['saving', 'Saving…'],
        saved: ['saved', 'Saved'],
        error: ['error', 'Save failed — retrying'],
        conflict: ['error', 'Autosave paused — reopen this document to retry']
      };
      const [cls, text] = map[state.saveState] || map.idle;
      el.className = `fmdx-save-state ${cls}`;
      el.innerHTML = text ? `<i class="fas ${state.saveState === 'saving' ? 'fa-circle-notch fa-spin' : (state.saveState === 'saved' ? 'fa-check' : 'fa-circle')}"></i> ${esc(text)}` : '';
    }

    function editorScope(){
      const doc = state.doc || {};
      return {
        params: objectValue(doc.params),
        outputs: objectValue(doc.outputs),
        project: project(),
        customer: objectValue(project().customer),
        org: { id: orgId() }
      };
    }

    function mediaBridge(){
      const oid = orgId();
      /** The organization's photos and videos as picker items, this project's first. */
      function libraryMedia(response){
        const pid = projectId();
        const items = arrayValue(objectValue(response).media || objectValue(response).items).map(objectValue).map(libraryItem)
          .filter((item) => /^(image|video)\//i.test(firstText(item.content_type, item.mime_type)));
        const ofProject = (item) => cleanText(objectValue(item.metadata).project_id || (cleanText(objectValue(item.owner).type) === 'project' ? objectValue(item.owner).id : '')) === pid;
        return [...items.filter(ofProject), ...items.filter((item) => !ofProject(item))];
      }
      function libraryItem(item){
        return { ...item, media_id: firstText(item.media_id, item.id), label: firstText(item.label, objectValue(item.metadata).label, item.file_name, item.name) };
      }
      async function uploadAll(files){
        const uploaded = [];
        for (const file of Array.from(files || [])) {
          const result = await window.PlatformAPI.media.upload(oid, file, { ownerType: 'document', ownerId: firstText(state.doc?.id, projectId()), collection: 'documents' });
          const item = objectValue(objectValue(result).media || result);
          if (Object.keys(item).length) uploaded.push(libraryItem(item));
        }
        return uploaded;
      }
      return {
        async pick(){
          if (!window.PlatformAPI?.media?.list || !window.Portal?.PhotoFeed?.openProjectMediaPicker) throw new Error('The media tray is unavailable.');
          const media = libraryMedia(await window.PlatformAPI.media.list(oid));
          return new Promise((resolve) => {
            let complete = false;
            const finish = (value) => { if (!complete) { complete = true; resolve(value || null); } };
            window.Portal.PhotoFeed.openProjectMediaPicker({
              id: 'project-document-media-picker', title: (globalThis.PlatformLanguage?.text("documents","m_a02452f60b6418","Add Media") ?? "Add Media"),
              subtitle: (globalThis.PlatformLanguage?.text("documents","m_9dd0cc66d2569b","Choose an image or video from your media library.") ?? "Choose an image or video from your media library."),
              photos: media, getPhotos: () => media, multiple: false, imageOnly: false, accept: 'image/*,video/*',
              onConfirm: (chosen) => {
                const item = objectValue(arrayValue(chosen)[0]);
                if (!firstText(item.id, item.media_id, item.url, item.src)) return false;
                finish({ media_id: firstText(item.media_id, item.id), variant: 'original', content_type: firstText(item.content_type, item.mime_type, item.type), name: firstText(item.name, item.filename, item.label), url: firstText(item.url, item.src, item.original_url) });
                return true;
              },
              onUpload: async (files) => {
                const uploaded = await uploadAll(files);
                media.unshift(...uploaded);
                return { photos: uploaded, selectedIds: uploaded.map((item) => item.media_id).filter(Boolean) };
              },
              onClose: () => finish(null)
            });
          });
        },
        /** The same library as pick(), mounted inside the caller's element as the media.picker widget. */
        async mount(host, options){
          const opts = objectValue(options);
          const media = libraryMedia(await window.PlatformAPI.media.list(oid));
          const idOf = (item) => firstText(objectValue(item).media_id, objectValue(item).id);
          return window.FirstMateWidgets.mount(host, {
            id: 'media.picker', version: '1',
            config: { multiple: false, kind: 'image_video', prompt: (globalThis.PlatformLanguage?.text("documents","m_9dd0cc66d2569b","Choose an image or video from your media library.") ?? "Choose an image or video from your media library.") },
            ...(opts.selected ? { state: { media_ids: [opts.selected] } } : {})
          }, {
            surface: 'project',
            target: { scope: 'project', organizationId: oid, projectId: projectId() },
            data: { 'media.picker': { items: media } },
            onSize: () => opts.onResize?.(),
            onUpload: async (files) => {
              const uploaded = await uploadAll(files);
              media.unshift(...uploaded);
              return { photos: uploaded, selectedIds: uploaded.map(idOf).filter(Boolean) };
            },
            onSelect: (value, detail) => {
              const id = firstText(arrayValue(objectValue(value).media_ids)[0]);
              if (!objectValue(detail).confirmed || !id) return;
              const item = objectValue(media.find((entry) => idOf(entry) === id));
              opts.onPick?.({ media_id: id, variant: 'original', content_type: firstText(item.content_type, item.mime_type, item.type), name: firstText(item.name, item.filename, item.label), url: firstText(item.url, item.src, item.original_url) });
            }
          });
        },
        url(mediaRef, variant){
          const ref = typeof mediaRef === 'string' ? { media_id: mediaRef } : objectValue(mediaRef);
          if (ref.url) return ref.url;
          if (!window.PlatformAPI?.media?.fileUrl) return '';
          return window.PlatformAPI.media.fileUrl(oid, firstText(ref.media_id, ref.id), variant || ref.variant || 'original');
        }
      };
    }

    // Read-only rendering for signed/completed/declined/void/expired docs —
    // exactly what the customer sees, straight from the resolver.
    // A locked document is shown as the customer has it: the snapshot they
    // were sent, with their signature and payment, rendered from exactly the
    // inputs the customer portal uses (snapshotRenderOptions). Only when no
    // snapshot exists does it fall back to the live resolution.
    function mountReadOnlyCanvas(canvas){
      try { state.readonlyViewer?.destroy?.(); } catch (e) {}
      const doc = state.doc || {};
      const live = {
        document: state.resolved.resolved_definition,
        theme: state.resolved.theme,
        themeContext: { overrides: objectValue(state.resolved?.theme_vars) },
        widgetData: state.resolved.widget_data,
        widgetContext: { outputs: objectValue(doc.outputs) }
      };
      canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_b86508131600f7","Opening document") ?? "Opening document")}</strong></div>`;
      frozenRenderOptions(doc).then((frozen) => {
        if (!canvas.isConnected || state.doc !== doc) return;
        // Opened at the width it has (GP-611, Jack); Fit still shows the whole page.
        state.readonlyViewer = mountDocViewer(canvas, { doc, initialZoom: 'width', renderOptions: frozen || live });
      });
    }

    /** The current snapshot of a sent document, or null. */
    async function currentSnapshot(doc){
      if (!doc?.id || !api()?.documents?.snapshots) return null;
      try {
        const list = arrayValue(objectValue(await api().documents.snapshots(orgId(), doc.id)).snapshots);
        const currentId = cleanText(objectValue(doc.delivery).current_snapshot_id);
        const snapshot = objectValue(list.find((entry) => cleanText(entry.id) === currentId) || list[list.length - 1]);
        return snapshot.resolved_definition ? snapshot : null;
      } catch (error) {
        return null;
      }
    }
    async function frozenRenderOptions(doc){
      const snapshot = await currentSnapshot(doc);
      return snapshot ? snapshotRenderOptions(snapshot) : null;
    }
    /** Render inputs for a snapshot: the same ones the customer portal uses,
     *  so both show the identical document (theme_vars are fully resolved,
     *  branding and overrides included, when the snapshot is made). */
    function snapshotRenderOptions(snapshot){
      return {
        document: snapshot.resolved_definition,
        theme: snapshot.theme || null,
        themeContext: { overrides: objectValue(snapshot.theme_vars) },
        widgetData: objectValue(snapshot.widget_data),
        widgetContext: { outputs: objectValue(snapshot.outputs) }
      };
    }

    /**
     * A rendered document with its view controls floating top left: zoom out,
     * Fit (the whole page), zoom in, fit width, fit height (GP-577), print and download. Shared by
     * the locked document view and Preview; Preview passes onClose for its X.
     */
    function mountDocViewer(host, options = {}){
      const doc = objectValue(options.doc);
      let renderOptions = objectValue(options.renderOptions);
      if (!window.FMDocRenderer?.render) {
        host.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-eye-slash"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc865c9558abcb","Preview unavailable") ?? "Preview unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_97e3a8c68504bb","The document renderer library is not loaded.") ?? "The document renderer library is not loaded.")}</span></div>`;
        return { destroy(){} };
      }
      host.innerHTML = `
        <div class="fmdx-viewer-scroll" data-viewer-scroll><div class="fmdx-viewer-stage" data-viewer-stage></div></div>
        <div class="fmdx-viewer-tools" role="toolbar" aria-label="View">
          <button type="button" data-viewer-zoom-out title="Zoom out" aria-label="Zoom out"><i class="fas fa-minus"></i></button>
          <button type="button" class="fmdx-viewer-fit" data-viewer-fit title="Fit the page">Fit</button>
          <button type="button" data-viewer-zoom-in title="Zoom in" aria-label="Zoom in"><i class="fas fa-plus"></i></button>
          <button type="button" data-viewer-width title="Fit width" aria-label="Fit width"><i class="fas fa-arrows-left-right"></i></button>
          <button type="button" data-viewer-height title="Fit height" aria-label="Fit height"><i class="fas fa-arrows-up-down"></i></button>
          <span class="fmdx-viewer-sep" aria-hidden="true"></span>
          <button type="button" data-viewer-print title="Print" aria-label="Print"><i class="fas fa-print"></i></button>
          ${doc.id ? '<button type="button" data-viewer-download title="Download PDF" aria-label="Download PDF"><i class="fas fa-download"></i></button>' : ''}
        </div>
        ${options.onClose ? '<button type="button" class="fmdx-viewer-close" data-viewer-close title="Close" aria-label="Close"><i class="fas fa-xmark"></i></button>' : ''}`;
      const scroll = host.querySelector('[data-viewer-scroll]');
      const stage = host.querySelector('[data-viewer-stage]');
      const viewNote = offlineViewNote(options.resolved);
      if (viewNote) scroll.prepend(viewNote);
      const fitButton = host.querySelector('[data-viewer-fit]');
      const widthButton = host.querySelector('[data-viewer-width]');
      const heightButton = host.querySelector('[data-viewer-height]');
      const dims = window.FMDocModel?.paperDimensions?.(objectValue(renderOptions.document)) || { w_pt: 612, h_pt: 792 };
      const pageWidth = dims.w_pt * (96 / 72);
      const pageHeight = (dims.h_pt || 792) * (96 / 72);
      let zoom = options.initialZoom || 'width'; // 'width' | 'page' | 'height' | a scale
      let handle = null;
      let lastScale = 0;
      const scaleFor = (mode) => {
        // Fit inside the scroll's own padding (the phone Preview pads more).
        const pad = getComputedStyle(scroll);
        const padX = (parseFloat(pad.paddingLeft) || 0) + (parseFloat(pad.paddingRight) || 0) + 16;
        const padY = (parseFloat(pad.paddingTop) || 0) + (parseFloat(pad.paddingBottom) || 0) + 8;
        const byWidth = Math.min(1.6, Math.max(0.2, (scroll.clientWidth - padX) / pageWidth));
        if (mode === 'width') return byWidth;
        const byHeight = Math.max(0.2, (scroll.clientHeight - padY) / pageHeight);
        if (mode === 'page') return Math.min(byWidth, byHeight);
        // One page top to bottom, however wide that makes it (GP-577, Jack).
        if (mode === 'height') return Math.min(2.5, byHeight);
        return mode;
      };
      const clampZoom = (value) => Math.min(2.5, Math.max(0.25, value));
      const render = () => {
        const scale = scaleFor(zoom);
        fitButton.textContent = zoom === 'page' ? 'Fit' : `${Math.round(scale * 100)}%`;
        fitButton.classList.toggle('active', zoom === 'page');
        widthButton.classList.toggle('active', zoom === 'width');
        heightButton.classList.toggle('active', zoom === 'height');
        if (handle && Math.abs(scale - lastScale) < 0.002) return;
        lastScale = scale;
        // Zoom in place (the renderer's fast path) so the scroll position can
        // be set straight after; rebuild only when there is nothing to rescale.
        if (handle?.setScale) {
          try { handle.setScale(scale); return; } catch (e) { /* rebuild below */ }
        }
        try { handle?.destroy?.(); } catch (e) {}
        stage.innerHTML = '';
        try {
          handle = window.FMDocRenderer.render(stage, { ...renderOptions, mode: 'static', scale }) || {};
        } catch (error) {
          stage.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_315a295c7205d8","Render failed") ?? "Render failed")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
        }
      };
      const step = (delta) => { zoom = clampZoom(scaleFor(zoom) + delta); render(); };
      // Two-finger pinch (the portal turns off page zoom, so the viewer zooms
      // itself): the stage follows the fingers as a transform, then renders
      // at the new scale with the point under the fingers kept in place.
      let pinch = null;
      const touchMid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
      // The page nearest the fingers is the anchor (the gap between pages does not scale).
      const anchorBox = (index) => {
        const pages = [...stage.querySelectorAll('.fmdoc-page')];
        return (pages[index] || pages[0] || stage).getBoundingClientRect();
      };
      const anchorAt = (point) => {
        const pages = [...stage.querySelectorAll('.fmdoc-page')];
        let index = 0;
        pages.forEach((page, i) => { const r = page.getBoundingClientRect(); if (point.y >= r.top - 10) index = i; });
        const rect = anchorBox(index);
        return { index, fx: rect.width ? (point.x - rect.left) / rect.width : 0.5, fy: rect.height ? (point.y - rect.top) / rect.height : 0.5 };
      };
      const onTouchStart = (event) => {
        if (event.touches.length !== 2) return;
        const [a, b] = event.touches;
        const mid = touchMid(a, b);
        const rect = stage.getBoundingClientRect();
        pinch = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, mid0: mid, mid, z0: scaleFor(zoom), s: 1, anchor: anchorAt(mid), raf: 0 };
        stage.style.transformOrigin = `${mid.x - rect.left}px ${mid.y - rect.top}px`;
        host.classList.add('is-pinching');
        if (event.cancelable) event.preventDefault();
      };
      const onTouchMove = (event) => {
        const pin = pinch;
        if (!pin || event.touches.length < 2) return;
        if (event.cancelable) event.preventDefault();
        const [a, b] = event.touches;
        pin.mid = touchMid(a, b);
        pin.s = clampZoom(pin.z0 * (Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1) / pin.d0) / pin.z0;
        if (!pin.raf) pin.raf = requestAnimationFrame(() => {
          pin.raf = 0;
          if (pinch === pin) stage.style.transform = `translate(${pin.mid.x - pin.mid0.x}px,${pin.mid.y - pin.mid0.y}px) scale(${pin.s})`;
        });
      };
      const onTouchEnd = (event) => {
        const pin = pinch;
        if (!pin || event.touches.length >= 2) return;
        cancelAnimationFrame(pin.raf);
        pinch = null;
        stage.style.transform = '';
        stage.style.transformOrigin = '';
        host.classList.remove('is-pinching');
        const next = clampZoom(pin.z0 * pin.s);
        if (Math.abs(next - pin.z0) < 0.005) return;
        zoom = next;
        render();
        const rect = anchorBox(pin.anchor.index);
        scroll.scrollLeft += rect.left + pin.anchor.fx * rect.width - pin.mid.x;
        scroll.scrollTop += rect.top + pin.anchor.fy * rect.height - pin.mid.y;
      };
      scroll.addEventListener('touchstart', onTouchStart, { passive: false });
      scroll.addEventListener('touchmove', onTouchMove, { passive: false });
      scroll.addEventListener('touchend', onTouchEnd);
      scroll.addEventListener('touchcancel', onTouchEnd);
      // Safari's own pinch events (trackpads; iOS also sends touches).
      let gestureZoom = 0;
      const onGesture = (event) => {
        event.preventDefault();
        if (pinch) return;
        if (event.type === 'gesturestart') gestureZoom = scaleFor(zoom);
        else if (event.type === 'gesturechange' && gestureZoom) { zoom = clampZoom(gestureZoom * event.scale); render(); }
        else gestureZoom = 0;
      };
      ['gesturestart', 'gesturechange', 'gestureend'].forEach((type) => scroll.addEventListener(type, onGesture));
      host.querySelector('[data-viewer-zoom-out]').addEventListener('click', () => step(-0.15));
      host.querySelector('[data-viewer-zoom-in]').addEventListener('click', () => step(0.15));
      fitButton.addEventListener('click', () => { zoom = 'page'; render(); });
      widthButton.addEventListener('click', () => { zoom = 'width'; render(); });
      heightButton.addEventListener('click', () => { zoom = 'height'; render(); });
      host.querySelector('[data-viewer-print]').addEventListener('click', () => printRenderedDocument(renderOptions));
      host.querySelector('[data-viewer-download]')?.addEventListener('click', (event) => downloadPdf(doc, event.currentTarget));
      host.querySelector('[data-viewer-close]')?.addEventListener('click', () => options.onClose());
      // A fitted view follows the space it has.
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (typeof zoom === 'string') render(); }) : null;
      resize?.observe(scroll);
      render();
      return {
        // A fresh resolution drawn in place, at the same zoom and scroll (click to edit, GP-330).
        update(next){ renderOptions = objectValue(next); try { handle?.destroy?.(); } catch (e) {} handle = null; render(); },
        destroy(){ resize?.disconnect(); try { handle?.destroy?.(); } catch (e) {} }
      };
    }

    /** Print a document at full size, on its own, then tidy up. */
    function printRenderedDocument(renderOptions){
      const sheet = document.createElement('div');
      sheet.className = 'fmdx-print-sheet';
      document.body.appendChild(sheet);
      let handle = null;
      try { handle = window.FMDocRenderer.render(sheet, { ...renderOptions, mode: 'static', scale: 1 }); }
      catch (error) { sheet.remove(); showToast('Print', errorMessage(error, 'Could not prepare the document for printing.'), false); return; }
      document.body.classList.add('fmdx-print-mode');
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        document.body.classList.remove('fmdx-print-mode');
        window.removeEventListener('afterprint', done);
        try { handle?.destroy?.(); } catch (e) {}
        sheet.remove();
      };
      window.addEventListener('afterprint', done);
      // Let images in the sheet start loading before the print dialog opens.
      setTimeout(() => { window.print(); setTimeout(done, 1500); }, 120);
    }

    function mountEditorCanvas(){
      const canvas = root.querySelector('[data-fmdx-canvas]');
      if (!canvas || !state.resolved) return;
      if (isReadOnlyStatus(state.doc?.status)) { mountReadOnlyCanvas(canvas); return; }
      if (!window.FMDocEditor?.mount) {
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-pen-ruler"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_d08399aef41777","Editor unavailable") ?? "Editor unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_ef10e4987f32bc","The document editor library is not loaded. You can still preview, send, and download this document.") ?? "The document editor library is not loaded. You can still preview, send, and download this document.")}</span></div>`;
        return;
      }
      canvas.innerHTML = '';
      canvas.parentElement?.querySelector(':scope > [data-fmdx-offline-note]')?.remove();
      const editorNote = offlineViewNote(state.resolved);
      if (editorNote) canvas.before(editorNote);
      const workingDefinition = objectValue(state.working).definition || state.resolved.resolved_definition;
      const fromTemplate = objectValue(state.working).fromTemplate === true;
      try {
        // Shared visual-editor chrome: instance documents open in Doc mode
        // (chrome hidden); switching to Visual gets the same rail/panels as
        // the Web Editor, applied to the document.
        const mountEditor = window.FMVisualEditor?.mount || window.FMDocEditor.mount;
        const chromeOpts = window.FMVisualEditor?.mount ? { chrome: {
          contentKind: 'document',
          orgId: window.Portal?.cfg?.orgId || undefined,
          upload: { ownerType: 'document', ownerId: firstText(state.doc?.id, 'document'), collection: 'documents' }
        } } : {};
        state.editorHandle = mountEditor(canvas, {
          ...chromeOpts,
          document: clone(workingDefinition),
          theme: state.resolved.theme,
          themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding), overrides: { ...objectValue(state.resolved?.theme_vars), ...objectValue(state.doc?.theme_overrides) } },
          profile: 'document',
          // Documents open in the word-processor surface by default; the
          // in-editor mode control switches to Visual (Canva) or Preview.
          mode: 'doc',
          allowedModes: designerAllowed() ? ['doc', 'visual', 'preview'] : ['doc', 'preview'],
          agentEnabled: capabilityEnabled('documents.agent'),
          editPolicy: editPolicyFor(workingDefinition),
          widgetData: state.resolved.widget_data,
          resolveScope: objectValue(state.resolved.scope).params ? state.resolved.scope : editorScope(),
          // Instances open with resolved data showing (templates keep raw
          // {{tokens}} — studio does not pass this).
          dataPreview: true,
          catalog: state.catalog,
          collaboration: { actor: objectValue(window.Portal?.util?.currentActor?.()) },
          // Document history for Tools ▸ Compare; the History button opens the
          // documents History panel (documentActions.versions).
          versionsApi: state.doc?.id && window.DocumentsAPI?.revisions ? {
            list: async () => ({ checkpoints: arrayValue(objectValue(await window.DocumentsAPI.revisions.list(orgId(), state.doc.id)).revisions).map((row) => ({ id: String(row.seq), name: cleanText(row.label) || `#${row.seq}`, reason: row.cut, created_at: row.updated_at })) }),
            get: async (seq) => ({ definition: objectValue(await window.DocumentsAPI.revisions.get(orgId(), state.doc.id, seq)).definition }),
            create: (body) => window.DocumentsAPI.revisions.mark(orgId(), state.doc.id, { label: cleanText(objectValue(body).name) }),
            diff: async (a, b) => ({ diff: objectValue(objectValue(objectValue(await window.DocumentsAPI.revisions.diff(orgId(), state.doc.id, a, b)).diff).content) })
          } : null,
          // Phase-1 realtime collaboration (presence + serialized command log).
          collab: state.doc?.id && window.DocumentsAPI?.collab ? {
            actor: objectValue(window.Portal?.util?.currentActor?.()),
            connect: (handlers) => window.DocumentsAPI.collab.connect(state.doc.id, handlers, orgId())
          } : null,
          documentActions: {
            new: () => { closeDocScreen(); openCreateModal({}); },
            open: () => closeDocScreen(),
            copy: async () => {
              await flushAllWrites();
              const source = state.doc || {};
              const res = await createDocumentRecord({ document_type: source.document_type, template_id: objectValue(source.template_ref).template_id || null, template_version: objectValue(source.template_ref).version || undefined, workflow_id: objectValue(source.workflow_ref).workflow_id || null, title: ((v0) => globalThis.PlatformLanguage?.text("documents","m_69a8e411deda5e",`${v0} (copy)`,{v0}) ?? `${v0} (copy)`)(firstText(source.title, 'Document')), params: clone(objectValue(source.params)), theme_ref: clone(objectValue(source.theme_ref)) });
              const created = objectValue(res.document || res.doc || res);
              rememberStandaloneDoc(created);
              showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_a571fd03354b1f","Copy created.") ?? "Copy created."), true);
              if (created.id) openDocScreen(created);
            },
            share: async () => {
              const data = { title: firstText(state.doc?.title, 'Document'), url: window.location.href };
              if (navigator.share) await navigator.share(data);
              else { await navigator.clipboard?.writeText?.(data.url); showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_83b3cddc831f9d","Document link copied.") ?? "Document link copied."), true); }
            },
            email: async () => { await flushAllWrites(); openSendModal(state.doc); },
            download: async ({ format = 'pdf', document: documentDef } = {}) => { await flushAllWrites(); if (format === 'pdf') downloadPdf(state.doc, null); else downloadDocumentData(documentDef || objectValue(state.working).definition, format, state.doc?.title); },
            rename: () => { const input = root.querySelector('[data-fmdx-title]'); input?.focus(); input?.select(); },
            versions: () => { const anchor = root.querySelector('[data-fmdx-history]'); if (anchor) openHistoryMenu(anchor); },
            trash: async () => {
              const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(((v0) => globalThis.PlatformLanguage?.text("documents","m_374f3cd66d87e4",`Move "${v0}" to trash?`,{v0}) ?? `Move "${v0}" to trash?`)(firstText(state.doc?.title, 'this document'))) : window.confirm((globalThis.PlatformLanguage?.text("documents","m_4f4fab5c316170","Move this document to trash?") ?? "Move this document to trash?"));
              if (!confirmed) return;
              await api().documents.archive(orgId(), state.doc.id);
              showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_f7c00219137166","Document moved to trash.") ?? "Document moved to trash."), true);
              closeDocScreen();
            },
            agent: ({ task } = {}) => {
              setDataPanelOpen(true);
              setTrayTab('agent');
              if (firstText(task)) state.docAgent?.send?.(task);
            }
          },
          media: mediaBridge(),
          onDictate: () => transcribeDocumentDictation(orgId(), state.doc?.title),
          onChange: (docModel) => {
            state.workingDoc = docModel;
            state.dirty = true;
            if (state.saveState !== 'saving') { state.saveState = 'dirty'; updateSaveState(); }
            scheduleAutosave();
          },
          onCommand: (cmd) => queueEditorCommand(cmd),
          onRequestData: (kind, cb) => {
            if (kind === 'scope_items') openPricebookPicker({ onDone: (items) => cb?.(items) });
          }
        });
        state.mountedEditorDocumentId = cleanText(state.doc?.id);
        restoreDocumentViewport();
        playPhoneEditorTour();
        // Line-items affordance (§bug 3): selection chip + double-click.
        try { state.editorHandle.on?.('selection', (ids) => updateLineItemsChip(ids)); } catch (e) { /* optional */ }
        if (canvas.dataset.fmdxDblBound !== '1') {
          canvas.dataset.fmdxDblBound = '1';
          canvas.addEventListener('dblclick', () => {
            const ids = state.editorHandle?.selection?.() || [];
            if (selectedLineItemsNode(ids)) openScopeItemsSection();
          });
        }
        if (!fromTemplate) {
          canvas.insertAdjacentHTML('afterbegin', `<div class="fmdx-float-note"><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c8553a97311096"," Editing a resolved copy — the source template could not be loaded, so data bindings are baked in for this session.") ?? " Editing a resolved copy — the source template could not be loaded, so data bindings are baked in for this session.")}</div>`);
        }
      } catch (error) {
        console.warn('FMDocEditor mount failed', error);
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61445ee660b4e6","Editor failed to start") ?? "Editor failed to start")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
      }
      // Dock the Data tray under the editor's toolbar row (owner bug #1).
      syncTrayOffset();
      setTimeout(() => syncTrayOffset(), 80);
    }

    /** The first time someone opens the editor on a phone: a short tour of its
     *  gestures (two fingers zoom and move, one finger selects, press and hold
     *  to move). A config library guided_experience; the runtime keeps who has
     *  seen it. */
    function playPhoneEditorTour(){
      if (!document.documentElement.hasAttribute('data-fm-doc-phone')) return;
      const guides = window.FirstMateGuides;
      const known = guides?.experience?.(PHONE_EDITOR_TOUR);
      if (!guides?.play || (known?.progress && known.progress.status !== 'started')) return;
      const opened = state.doc?.id;
      // Asked again by the runtime after it reads the server (GP-209): an editor closed meanwhile gets no tour.
      const showing = () => !state.destroyed && state.view === 'editor' && state.docView === 'editor' && state.doc?.id === opened;
      setTimeout(() => {
        if (!showing()) return;
        guides.play(PHONE_EDITOR_TOUR, { showing }).catch?.(() => {});
      }, 700);
    }

    // Accumulate command→override ops (collapsing consecutive same-target
    // sets) so autosave PATCHes an append-only op log, not document blobs.
    function queueEditorCommand(cmd){
      if (isReadOnlyStatus(state.doc?.status)) return;
      const ops = commandToOps(cmd, state.editorHandle, state.workingDoc);
      if (!ops.length) return;
      for (const op of ops) {
        if (state.pendingOps.length && sameSetTarget(state.pendingOps[state.pendingOps.length - 1], op)) {
          state.pendingOps[state.pendingOps.length - 1] = op;
        } else {
          state.pendingOps.push(op);
        }
      }
      state.dirty = true;
      if (state.saveState !== 'saving') { state.saveState = 'dirty'; updateSaveState(); }
      scheduleAutosave();
    }

    // Autosave. Preferred path: the editor's command stream, mapped 1:1 onto
    // override ops (queueEditorCommand), APPENDED to the instance's existing
    // override log and PATCHed with expected_revision. Fallback path (an
    // editor build without onCommand): a coarse-but-correct whole-document
    // doc.set snapshot from the working copy. Conflicts rebase optimistically:
    // re-GET the record, replay unsent ops on the fresh override log, retry.
    function scheduleAutosave(){
      clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(() => { flushAutosave(); }, 1200);
    }

    function coarseOverrideOps(docModel){
      const ops = [];
      if (docModel?.pages) ops.push({ op: 'doc.set', prop: 'pages', value: docModel.pages });
      if (docModel?.root) ops.push({ op: 'doc.set', prop: 'root', value: docModel.root });
      if (docModel?.settings) ops.push({ op: 'doc.set', prop: 'settings', value: docModel.settings });
      return ops;
    }

    async function flushAutosave(){
      clearTimeout(state.saveTimer);
      state.saveTimer = 0;
      if (!state.doc?.id || state.saving || isReadOnlyStatus(state.doc.status)) return;
      if (!state.pendingOps.length && !state.dirty) return;
      const usingCommandOps = state.pendingOps.length > 0;
      let sending = [];
      let batch = [];
      if (usingCommandOps) {
        sending = state.pendingOps.splice(0, state.pendingOps.length);
        batch = collapseOps([...state.baseOverrides, ...sending]);
      } else if (state.workingDoc) {
        batch = coarseOverrideOps(state.workingDoc);
        if (!batch.length) { state.dirty = false; updateSaveState(); return; }
      } else {
        state.dirty = false;
        updateSaveState();
        return;
      }
      state.saving = true;
      state.saveState = 'saving';
      updateSaveState();
      try {
        const res = await api().documents.patch(orgId(), state.doc.id, {
          overrides: batch,
          expected_revision: Number(state.doc.revision || 0) || undefined
        });
        const updated = objectValue(res.document || res.doc);
        if (updated.id) state.doc = { ...state.doc, ...updated };
        state.baseOverrides = batch;
        state.saveFailures = 0;
        state.dirty = state.pendingOps.length > 0;
        state.saveState = state.dirty ? 'dirty' : 'saved';
      } catch (error) {
        if (usingCommandOps) state.pendingOps = [...sending, ...state.pendingOps];
        state.saveFailures += 1;
        if (Number(error?.status) === 409) {
          // Someone else advanced the revision — rebase on their overrides and
          // retry with ours replayed on top.
          try {
            const freshRes = await api().documents.get(orgId(), state.doc.id);
            const fresh = objectValue(freshRes.document || freshRes.doc || freshRes);
            if (fresh.id) {
              state.doc = { ...state.doc, ...fresh };
              state.baseOverrides = arrayValue(fresh.overrides).map((op) => clone(op));
            }
          } catch (refreshError) {
            console.warn('Conflict rebase failed', refreshError);
          }
        }
        state.dirty = true;
        if (state.saveFailures >= 5) {
          state.saveState = 'conflict';
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_98b208db341db5","Autosave keeps failing — check your connection, then reopen this document.") ?? "Autosave keeps failing — check your connection, then reopen this document."), false);
        } else {
          state.saveState = 'error';
          scheduleAutosave();
        }
      } finally {
        state.saving = false;
        updateSaveState();
        if ((state.dirty || state.pendingOps.length) && !state.saveTimer && state.saveState !== 'conflict') scheduleAutosave();
      }
    }

    // Re-resolve the instance and remount the editor so bound values (params,
    // widget data) refresh live after a data change.
    async function refreshResolvedEditor(){
      // Editor never loaded (e.g. theme changed from the workflow view): the
      // next switch to editor view resolves fresh anyway — nothing to remount.
      if (!state.editorLoaded) return;
      try {
        const res = await api().documents.resolve(orgId(), state.doc.id);
        if (state.destroyed || state.view !== 'editor') return;
        state.resolved = objectValue(res);
        captureResolvedTotal(state.resolved);
        renderDocCard();
        state.baseOverrides = arrayValue(state.doc?.overrides).map((op) => clone(op));
        state.pendingOps = [];
        state.working = isReadOnlyStatus(state.doc?.status) ? null : await instanceWorkingDefinition();
        if (state.destroyed || state.view !== 'editor') return;
        destroyEditor();
        state.dirty = false;
        state.saveState = 'saved';
        updateSaveState();
        mountEditorCanvas();
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not refresh the document.'), false);
      }
    }

    // ---------------------------------------------------------- data panel
    /** ONE open/close path for the Data drawer (§bug 2): the toolbar toggle,
     *  the drawer's X, and the line-items chip all go through here, so the
     *  editor inspector (hidden while data-open) is always restored. */
    function setDataPanelOpen(open){
      state.dataPanelOpen = !!open;
      root.querySelector('[data-fmdx-data-toggle]')?.classList.toggle('active', state.dataPanelOpen);
      root.querySelector('[data-fmdx-data-panel]')?.classList.toggle('collapsed', !state.dataPanelOpen);
      root.querySelector('[data-fmdx-editor-screen]')?.classList.toggle('data-open', state.dataPanelOpen);
      syncTrayOffset();
      // The tray pushes the canvas (flex sibling) — refit so the page stays
      // centered in the remaining width instead of hanging off one side.
      setTimeout(() => { try { state.editorHandle?.zoom?.('fit-width'); } catch (e) {} }, 60);
    }

    /** Owner bug #1: the Data tray used to sit flush with the screen top and
     *  cover the editor's own toolbar row (zoom/page controls). Offset the
     *  tray below that row by measuring the mounted editor's .fmde-toolbar
     *  height (recomputed on window resize; 0 when no editor is mounted). */
    function syncTrayOffset(){
      const panel = root.querySelector('[data-fmdx-data-panel]');
      if (!panel) return;
      let offset = 0;
      // Only a tray laid over the editor (narrow screens) can cover its toolbar;
      // beside it, an offset is just a gap above Setup / Agent (GP-169).
      if (state.docView === 'editor' && getComputedStyle(panel).position === 'absolute') {
        try {
          const toolbar = root.querySelector('[data-fmdx-canvas] .fmde-toolbar');
          if (toolbar) offset = Math.round(toolbar.getBoundingClientRect().height);
        } catch (e) { offset = 0; }
      }
      panel.style.marginTop = offset > 0 ? `${offset}px` : '';
      panel.classList.toggle('below-toolbar', offset > 0);
    }

    // §bug 3: selecting a doc.line_items widget surfaces an "Edit line items"
    // chip that opens the Data drawer scrolled to the scope-items section.
    function selectedLineItemsNode(ids){
      const list = arrayValue(ids);
      if (list.length !== 1) return null;
      const FM = window.FMDocModel;
      const doc = state.workingDoc || (state.editorHandle?.getDocument ? state.editorHandle.getDocument() : null);
      if (!doc || !FM?.findNode) return null;
      const found = FM.findNode(doc, list[0]);
      const node = objectValue(found?.node);
      if (cleanText(node.type) !== 'widget') return null;
      const widgetId = cleanText(objectValue(node.props).widget).split('@')[0];
      return widgetId === 'doc.line_items' ? node : null;
    }

    function updateLineItemsChip(ids){
      const canvas = root.querySelector('[data-fmdx-canvas]');
      if (!canvas) return;
      const existing = canvas.querySelector('[data-fmdx-li-chip]');
      if (isReadOnlyStatus(state.doc?.status) || !selectedLineItemsNode(ids)) {
        existing?.remove();
        return;
      }
      if (existing) return;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'fmdx-selection-chip';
      chip.setAttribute('data-fmdx-li-chip', '1');
      chip.innerHTML = '<i class="fas fa-table-list"></i> Edit line items';
      chip.addEventListener('click', () => openScopeItemsSection());
      canvas.appendChild(chip);
    }

    function openScopeItemsSection(){
      state.forceScopeSection = true;
      setDataPanelOpen(true);
      setTrayTab('data');
      const panel = root.querySelector('[data-fmdx-data-panel]');
      if (!panel) return;
      if (!panel.querySelector('[data-scope-editor-for]')) renderDataPanel();
      const holder = panel.querySelector('[data-scope-editor-for]');
      const field = holder?.closest('.fmdx-field') || holder;
      if (!field) return;
      // Wait a beat for the drawer slide-in, then scroll + flash-highlight.
      setTimeout(() => {
        try { field.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { field.scrollIntoView(); }
        field.classList.remove('fmdx-flash');
        void field.offsetWidth;
        field.classList.add('fmdx-flash');
        setTimeout(() => field.classList.remove('fmdx-flash'), 1900);
      }, 180);
    }

    function instanceParamDefs(){
      const doc = state.doc || {};
      const fromInstance = objectValue(doc.param_defs);
      if (Object.keys(fromInstance).length) return fromInstance;
      const catalogType = arrayValue(state.catalog?.types).find((t) => firstText(t.id, t.type) === cleanText(doc.document_type));
      return objectValue(catalogType?.param_schema);
    }

    function renderDataPanel(){
      const panel = root.querySelector('[data-fmdx-data-panel]');
      if (!panel || !state.doc) return;
      const pane = panel.querySelector('[data-fmdx-tray-data]') || panel;
      const defs = instanceParamDefs();
      const params = objectValue(state.doc.params);
      const entries = Object.entries(defs);
      const scopeEditors = new Map();
      // Always offer a scope_items section for project docs even when the
      // schema omits it — the roofing flow stores line items there.
      const hasScopeParam = entries.some(([key, def]) => isScopeItemsParam(key, objectValue(def)));
      const extraScope = !hasScopeParam && (Array.isArray(params.scope_items) || state.forceScopeSection === true);
      pane.innerHTML = `
        <div class="fmdx-data-head">
          <strong><i class="fas fa-database"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_afc71019d2978d"," Data") ?? " Data")}</strong>
          <button type="button" class="fmdx-icon-btn" data-data-close title="${(globalThis.PlatformLanguage?.htmlText("documents","m_2c2a1aeb49b92d","Hide panel") ?? "Hide panel")}"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="fmdx-data-body" data-data-fields>
          ${String(entries.length || extraScope ? '' : `<p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_1c093aace018f2","This document has no data inputs. Params defined on its template will appear here.") ?? "This document has no data inputs. Params defined on its template will appear here.")}</p>`)}
          ${String(entries.map(([key, def]) => paramFieldHtml(key, objectValue(def), params[key], { project: project() })).join(''))}
          ${String(extraScope ? paramFieldHtml('scope_items', { type: 'list', items: { type: 'pricebook_line' }, label: (globalThis.PlatformLanguage?.htmlText("documents","m_3b9617d28d534e","Scope line items") ?? "Scope line items") }, params.scope_items, { project: project() }) : '')}
          <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_081725d329b5ee","Values here feed the document’s bound fields and widgets — line items, totals, customer info — wherever the template references them.") ?? "Values here feed the document’s bound fields and widgets — line items, totals, customer info — wherever the template references them.")}</p>
        </div>
        <div class="fmdx-data-foot">
          <button type="button" class="fmdx-btn primary" data-data-save><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f88972b3f98242"," Save & refresh") ?? " Save & refresh")}</button>
        </div>`;
      let richHandles = new Map();
      panel.querySelectorAll('[data-scope-editor-for]').forEach((holder) => {
        const key = holder.dataset.scopeEditorFor;
        scopeEditors.set(key, mountScopeEditor(holder, arrayValue(params[key]).map(normalizeScopeItem), {
          onScopeWorkflow: (scope) => {
            const measurements = objectValue(scope.measurements);
            const measHolder = panel.querySelector('[data-rich-param-for][data-rich-kind="measurements"]');
            if (measHolder && Object.keys(measurements).length) richParamState(measHolder).write(measurements);
            richHandles.forEach((handle) => handle?.rerender?.());
          }
        }));
      });
      richHandles = mountRichParamEditors(panel, {
        project: project(),
        orgId: orgId(),
        getScopeItems: () => {
          for (const editor of scopeEditors.values()) return editor.getItems();
          return arrayValue(params.scope_items);
        }
      });
      panel.querySelector('[data-data-close]')?.addEventListener('click', () => setDataPanelOpen(false));
      panel.querySelector('[data-data-save]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await flushAutosave();
          const values = collectParamValues(panel.querySelector('[data-data-fields]'), defs, scopeEditors);
          const res = await api().documents.patch(orgId(), state.doc.id, {
            params: { ...params, ...values },
            expected_revision: Number(state.doc.revision || 0) || undefined
          });
          const updated = objectValue(res.document || res.doc);
          if (updated.id) state.doc = { ...state.doc, ...updated };
          else state.doc = { ...state.doc, params: { ...params, ...values } };
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("documents","m_c60565e4d90e99","Data saved.") ?? "Data saved."), true);
          await refreshResolvedEditor();
          renderDataPanel();
          try { state.workflowHandle?.refreshPreview?.(); } catch (e) {}
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), errorMessage(error, 'Could not save the data.'), false);
        } finally {
          button.disabled = false;
        }
      });
    }

    // ===================================================== scope line items
    function mountScopeEditor(holder, initialItems = [], hooks = {}){
      let items = arrayValue(initialItems).map(normalizeScopeItem);
      holder.classList.add('fmdx-scope-editor');

      // Media services for the shared attach popover (FMDocWorkflow.openMediaAttach)
      // — same project-photo bridge workflowServices() hands the stepper.
      const attachMediaServices = {
        media: {
          photos: () => projectPhotoRefs(project()).map((photo) => ({
            ...photo,
            url: window.PlatformAPI?.media?.thumbnailUrl?.(orgId(), photo.media_id, 320) || ''
          })),
          url: (mediaId) => window.PlatformAPI?.media?.thumbnailUrl?.(orgId(), mediaId, 320) || ''
        }
      };
      // Attached photo/video indicator (item.media[0] / item.video —
      // persisted with params.scope_items, rendered by doc.line_items).
      function attachThumbHtml(item){
        const entry = objectValue(arrayValue(item.media)[0]);
        const hasVideo = !!firstText(objectValue(item.video).url);
        let url = firstText(entry.url);
        if (!url && firstText(entry.media_id)) url = window.PlatformAPI?.media?.thumbnailUrl?.(orgId(), entry.media_id, 160) || '';
        if (url) return `<span class="fmdx-scope-thumb" title="${esc(firstText(entry.caption, 'Attached photo'))}"><img src="${esc(url)}" alt=""></span>`;
        if (firstText(entry.media_id) || hasVideo) return `<span class="fmdx-scope-thumb video"><i class="fas ${hasVideo ? 'fa-circle-play' : 'fa-image'}"></i></span>`;
        return '';
      }
      const itemHasAttachment = (item) => arrayValue(item.media).length > 0 || !!firstText(objectValue(item.video).url);

      function renderRows(){
        const rows = [];
        const pushRow = (item, depth) => {
          rows.push(`
            <div class="fmdx-scope-row ${String(depth ? 'child' : '')}" data-scope-id="${String(esc(item.id))}">
              <div class="fmdx-scope-name">
                <span class="fmdx-scope-name-line">
                  ${String(attachThumbHtml(item))}
                  <strong>${String(esc(firstText(item.display_name, item.name, 'Line item')))}</strong>
                </span>
                ${String(item.description ? `<small>${esc(item.description)}</small>` : (item.included ? `<small>${(globalThis.PlatformLanguage?.htmlText("documents","m_f02be43cb91cd2","Included") ?? "Included")}</small>` : ''))}
              </div>
              <input class="qty" type="number" step="any" min="0" value="${String(esc(item.quantity))}" data-scope-qty title="${(globalThis.PlatformLanguage?.htmlText("documents","m_9c689ddee2f502","Quantity") ?? "Quantity")}">
              <span class="unit">${String(esc(item.unit || 'ea'))}</span>
              <input type="number" step="0.01" min="0" value="${String(esc(Number(item.unit_price || 0).toFixed(2)))}" data-scope-price title="${(globalThis.PlatformLanguage?.htmlText("documents","m_c68827ddeaf565","Unit price ($)") ?? "Unit price ($)")}">
              <button type="button" class="fmdx-icon-btn ${String(itemHasAttachment(item) ? 'has-media' : '')}" data-scope-attach title="${(globalThis.PlatformLanguage?.htmlText("documents","m_74c8aa88118d1c","Attach photo or video") ?? "Attach photo or video")}"><i class="fas fa-camera"></i></button>
              <button type="button" class="fmdx-icon-btn danger" data-scope-remove title="${(globalThis.PlatformLanguage?.htmlText("documents","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>
            </div>`);
          arrayValue(item.children).forEach((child) => pushRow(child, depth + 1));
        };
        items.forEach((item) => pushRow(item, 0));
        holder.innerHTML = `
          <div class="fmdx-scope-toolbar">
            <button type="button" class="fmdx-btn" data-scope-load><i class="fas fa-clipboard-list"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f3cabca64844e0"," Load from scope") ?? " Load from scope")}</button>
            <button type="button" class="fmdx-btn" data-scope-pricebook><i class="fas fa-book-open"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c38fcf1b64a2ea"," Pricebook") ?? " Pricebook")}</button>
            <button type="button" class="fmdx-btn" data-scope-manual><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_8e13db264d4c9f"," Add row") ?? " Add row")}</button>
          </div>
          <div class="fmdx-scope-list">
            ${String(rows.length ? rows.join('') : `<div class="fmdx-scope-empty">${(globalThis.PlatformLanguage?.htmlText("documents","m_aded42d45a9ae8","No line items yet. Load them from the project scope, pick from the pricebook, or add a row.") ?? "No line items yet. Load them from the project scope, pick from the pricebook, or add a row.")}</div>`)}
          </div>
          ${String(rows.length ? `<div class="fmdx-scope-total"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_9403c7637d4905","Total") ?? "Total")}</span> ${esc(moneyFromDollars(scopeItemsTotal(items)))}</div>` : '')}`;
        bindRows();
      }

      function findItem(list, id){
        for (const item of arrayValue(list)) {
          if (item.id === id) return { item, list };
          const found = findItem(item.children, id);
          if (found) return found;
        }
        return null;
      }

      function bindRows(){
        holder.querySelectorAll('[data-scope-id]').forEach((row) => {
          const id = row.dataset.scopeId;
          row.querySelector('[data-scope-qty]')?.addEventListener('change', (event) => {
            const found = findItem(items, id);
            if (found) { found.item.quantity = String(Math.max(0, Number(event.target.value || 0))); renderRows(); }
          });
          row.querySelector('[data-scope-price]')?.addEventListener('change', (event) => {
            const found = findItem(items, id);
            if (found) { found.item.unit_price = Math.max(0, Number(event.target.value || 0)); renderRows(); }
          });
          row.querySelector('[data-scope-remove]')?.addEventListener('click', () => {
            const found = findItem(items, id);
            if (found) { found.list.splice(found.list.indexOf(found.item), 1); renderRows(); }
          });
          row.querySelector('[data-scope-attach]')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            const found = findItem(items, id);
            if (!found) return;
            // The popover lives in the workflow runtime — lazy-load it the
            // first time (same script mountWorkflowHost pulls in).
            const runtime = window.FMDocWorkflow?.openMediaAttach ? window.FMDocWorkflow : await ensureWorkflowRuntime();
            if (!runtime?.openMediaAttach) {
              showToast((globalThis.PlatformLanguage?.text("documents","m_49e775f365e4e6","Media") ?? "Media"), (globalThis.PlatformLanguage?.text("documents","m_941ad0eeacdd91","The media attach editor could not be loaded.") ?? "The media attach editor could not be loaded."), false);
              return;
            }
            runtime.openMediaAttach({
              anchor: button,
              item: found.item,
              services: attachMediaServices,
              onSave: (patch) => {
                const applied = objectValue(patch);
                found.item.media = arrayValue(applied.media);
                found.item.video = applied.video && firstText(objectValue(applied.video).url) ? applied.video : null;
                found.item.display = cleanText(applied.display) === 'popup' ? 'popup' : 'inline';
                renderRows();
              }
            });
          });
        });
        holder.querySelector('[data-scope-load]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const loaded = await loadScopeFromProject();
            if (!loaded.length) { showToast((globalThis.PlatformLanguage?.text("documents","m_9d3e82ecfd10ec","Scope") ?? "Scope"), (globalThis.PlatformLanguage?.text("documents","m_bd5b322492b17f","No scope line items were found on this project’s proposals.") ?? "No scope line items were found on this project’s proposals."), false); return; }
            items = loaded.map(normalizeScopeItem);
            renderRows();
            showToast((globalThis.PlatformLanguage?.text("documents","m_9d3e82ecfd10ec","Scope") ?? "Scope"), ((v0,v1) => globalThis.PlatformLanguage?.text("documents","m_f71f7a7671c20d",`Loaded ${v0} line item${v1} from the project scope.`,{v0,v1}) ?? `Loaded ${v0} line item${v1} from the project scope.`)(loaded.length,loaded.length === 1 ? '' : 's'), true);
          } finally { button.disabled = false; }
        });
        holder.querySelector('[data-scope-pricebook]')?.addEventListener('click', () => {
          openPricebookPicker({ onDone: (picked) => { items = [...items, ...picked.map(normalizeScopeItem)]; renderRows(); } });
        });
        holder.querySelector('[data-scope-manual]')?.addEventListener('click', () => {
          const name = window.prompt((globalThis.PlatformLanguage?.text("documents","m_eea3c1be9ead94","Line item name") ?? "Line item name"));
          if (!cleanText(name)) return;
          items.push(makeScopeItem({ name: cleanText(name), display_name: cleanText(name) }));
          renderRows();
        });
      }

      renderRows();
      return {
        getItems: () => clone(items),
        setItems: (next) => { items = arrayValue(next).map(normalizeScopeItem); renderRows(); }
      };
    }

    // Source 1: the project's own defined scope (project.scope.root_items —
    // what the scope builder / proposals app writes via saveProjectScope).
    // Source 2: the latest proposal that carries editable.scope.root_items.
    async function loadScopeFromProject(){
      const projectScope = objectValue(project().scope);
      const scopeRoots = arrayValue(projectScope.root_items || projectScope.rootItems);
      if (scopeRoots.length) return clone(scopeRoots);
      try {
        if (window.ProposalsAPI?.projects?.list) {
          const res = await window.ProposalsAPI.projects.list(orgId(), projectId());
          const proposals = arrayValue(res?.proposals)
            .filter((p) => !['archived', 'void', 'discarded'].includes(cleanText(p.status).toLowerCase()))
            .sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
          for (const proposal of proposals) {
            const rootItems = arrayValue(proposal?.editable?.scope?.root_items || proposal?.data?.editable?.scope?.root_items);
            if (rootItems.length) return clone(rootItems);
          }
        }
      } catch (error) {
        console.warn('Unable to load proposal scope', error);
      }
      // Fallback: proposals kept on the local project object.
      for (const proposal of arrayValue(project().proposals)) {
        const rootItems = arrayValue(proposal?.editable?.scope?.root_items);
        if (rootItems.length) return clone(rootItems);
      }
      return [];
    }

    // Source 2: the pricebook picker (search + category filter + qty).
    function pricebookModule(){
      return window.FirstMatePricebook || window.Portal?.modules?.pricebook || null;
    }

    function openPricebookPicker(options = {}){
      const pricebook = pricebookModule();
      if (!pricebook?.getState) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_f574625863d5b7","Pricebook") ?? "Pricebook"), (globalThis.PlatformLanguage?.text("documents","m_76fed630572456","The pricebook is not loaded for this session.") ?? "The pricebook is not loaded for this session."), false);
        return;
      }
      const modal = openModal(`<h2><i class="fas fa-book-open"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f9a23e8ae26123"," Add from pricebook") ?? " Add from pricebook")}</h2><div data-pb-body><div class="fmdx-state" style="min-height:120px"><div class="fmdx-spinner"></div></div></div>`);
      const body = modal.el.querySelector('[data-pb-body]');
      const picked = [];
      Promise.resolve(pricebook.loadState?.() || null).catch(() => null).then(() => {
        if (!modal.el.isConnected) return;
        const pbState = objectValue(pricebook.getState?.());
        const allItems = arrayValue(pbState.items);
        const categories = [...new Set(allItems.map((item) => cleanText(item.category)).filter(Boolean))];
        const filters = { search: '', category: '' };

        function filteredItems(){
          const needle = filters.search.toLowerCase();
          return allItems.filter((item) => {
            if (filters.category && cleanText(item.category) !== filters.category) return false;
            if (!needle) return true;
            return `${item.name || ''} ${item.description || ''} ${item.category || ''}`.toLowerCase().includes(needle);
          }).slice(0, 200);
        }

        function renderPicker(){
          const list = filteredItems();
          body.innerHTML = `
            <div class="fmdx-pb-controls">
              <input type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_f8e59b2816f580","Search pricebook items…") ?? "Search pricebook items…")}" value="${String(esc(filters.search))}" data-pb-search>
              <select data-pb-category>
                <option value="">${(globalThis.PlatformLanguage?.htmlText("documents","m_0abe1295afa55b","All categories") ?? "All categories")}</option>
                ${String(categories.map((cat) => `<option value="${esc(cat)}" ${filters.category === cat ? 'selected' : ''}>${esc(pricebook.getCategoryLabel?.(cat) || cat.replace(/_/g, ' '))}</option>`).join(''))}
              </select>
            </div>
            <div class="fmdx-pb-list">
              ${String(list.length ? list.map((item) => `
                <div class="fmdx-pb-row" data-pb-item="${esc(item.id)}">
                  <div class="fmdx-pb-main">
                    <strong>${esc(firstText(item.display_name, item.name, 'Item'))}</strong>
                    <small>${esc([pricebook.getCategoryLabel?.(item.category) || item.category, item.description].filter(Boolean).join(' · '))}</small>
                  </div>
                  <span class="price">${esc(moneyFromDollars(item.unit_price ?? item.base_price ?? item.basePrice ?? 0))}${item.unit ? ` / ${esc(item.unit)}` : ''}</span>
                  <input class="qty" type="number" step="any" min="0" value="1" data-pb-qty title="${(globalThis.PlatformLanguage?.htmlText("documents","m_9c689ddee2f502","Quantity") ?? "Quantity")}">
                  <button type="button" class="fmdx-btn" data-pb-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_8803dece55359d"," Add") ?? " Add")}</button>
                </div>`).join('') : `<div class="fmdx-scope-empty">${(globalThis.PlatformLanguage?.htmlText("documents","m_18c4bf2309f871","No pricebook items matched.") ?? "No pricebook items matched.")}</div>`)}
            </div>
            <div class="fmdx-modal-foot">
              <span class="fmdx-data-hint spacer" data-pb-count>${String(picked.length ? `${picked.length} item${picked.length === 1 ? '' : 's'} queued` : '')}</span>
              <button type="button" class="fmdx-btn primary" data-pb-done ${String(picked.length ? '' : 'disabled')}><i class="fas fa-check"></i>${((v5) => globalThis.PlatformLanguage?.htmlText("documents","m_620963be2953a9",` Add ${v5} to document`,{v5}) ?? ` Add ${v5} to document`)(picked.length || '')}</button>
            </div>`;
          body.querySelector('[data-pb-search]')?.addEventListener('input', (event) => {
            filters.search = event.target.value;
            renderPicker();
            const input = body.querySelector('[data-pb-search]');
            input?.focus();
            input?.setSelectionRange(input.value.length, input.value.length);
          });
          body.querySelector('[data-pb-category]')?.addEventListener('change', (event) => {
            filters.category = event.target.value;
            renderPicker();
          });
          body.querySelectorAll('[data-pb-item]').forEach((row) => {
            row.querySelector('[data-pb-add]')?.addEventListener('click', () => {
              const item = allItems.find((entry) => cleanText(entry.id) === row.dataset.pbItem);
              if (!item) return;
              const quantity = Math.max(0, Number(row.querySelector('[data-pb-qty]')?.value || 1)) || 1;
              const measurements = objectValue(project().measurements);
              // Preferred: the pricebook's own scope-item factory (keeps
              // formulas, components, variations exactly proposal-shaped).
              const viaFactory = pricebook.scopeItemFromPricebook?.(item.id, measurements, { quantity, manualQuantity: true });
              picked.push(viaFactory || makeScopeItem({
                name: firstText(item.name, 'Item'),
                display_name: firstText(item.display_name, item.name),
                description: cleanText(item.description),
                unit: firstText(item.unit, 'ea'),
                quantity: String(quantity),
                unit_price: Number(item.unit_price ?? item.base_price ?? item.basePrice ?? 0) || 0,
                base_price: Number(item.base_price ?? item.basePrice ?? item.unit_price ?? 0) || 0,
                pricebook_ref: { item_id: item.id, catalog_item_id: item.id }
              }));
              renderPicker();
            });
          });
          body.querySelector('[data-pb-done]')?.addEventListener('click', () => {
            modal.close();
            options.onDone?.(clone(picked));
          });
        }
        renderPicker();
      });
    }

    // ============================================================= preview
    // options.resolved: preloaded { resolved_definition, theme, widget_data }
    // (used for snapshot history views); otherwise resolves live.
    async function openPreview(docRecord, options = {}){
      const doc = objectValue(docRecord);
      if (!doc.id && !options.resolved) return;
      if (!window.FMDocRenderer?.render) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_afff48796c3165","Preview") ?? "Preview"), (globalThis.PlatformLanguage?.text("documents","m_97e3a8c68504bb","The document renderer library is not loaded.") ?? "The document renderer library is not loaded."), false);
        return;
      }
      const overlay = document.createElement('div');
      overlay.className = 'fmdx-preview-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', firstText(options.title, doc.title, 'Document preview'));
      overlay.innerHTML = `<div class="fmdx-state" style="min-width:320px;margin:auto"><div class="fmdx-spinner"></div><strong style="color:#e7ecf5">${(globalThis.PlatformLanguage?.htmlText("documents","m_6c82cfd4965b22","Rendering preview") ?? "Rendering preview")}</strong></div>`;
      document.body.appendChild(overlay);
      let viewer = null;
      const close = () => {
        try { viewer?.destroy?.(); } catch (e) {}
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        if (state.previewCleanup === close) state.previewCleanup = null;
        syncBack();
      };
      const onKey = (event) => { if (event.key === 'Escape') close(); };
      document.addEventListener('keydown', onKey);
      state.previewCleanup = close;
      syncBack();

      let resolved = objectValue(options.resolved);
      const frozen = !resolved.resolved_definition && isReadOnlyStatus(doc.status) ? await frozenRenderOptions(doc) : null;
      if (frozen) {
        if (!overlay.isConnected) return;
        viewer = mountDocViewer(overlay, { doc, onClose: close, initialZoom: 'page', renderOptions: frozen });
        return;
      }
      if (!resolved.resolved_definition) {
        try {
          resolved = objectValue(await api().documents.resolve(orgId(), doc.id));
        } catch (error) {
          overlay.innerHTML = `<div class="fmdx-state" style="min-width:320px;margin:auto"><i class="fas fa-cloud-bolt"></i><strong style="color:#e7ecf5">${(globalThis.PlatformLanguage?.htmlText("documents","m_fc865c9558abcb","Preview unavailable") ?? "Preview unavailable")}</strong><span style="color:#9aa6bd">${String(esc(errorMessage(error, '')))}</span><button type="button" class="fmdx-btn" data-preview-close><i class="fas fa-xmark"></i> Close</button></div>`;
          overlay.querySelector('[data-preview-close]').addEventListener('click', close);
          return;
        }
      }
      if (!overlay.isConnected) return;
      viewer = mountDocViewer(overlay, {
        doc,
        onClose: close,
        initialZoom: 'page',
        resolved,
        renderOptions: {
          document: resolved.resolved_definition,
          theme: resolved.theme,
          themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding), overrides: objectValue(resolved?.theme_vars || state.resolved?.theme_vars) },
          widgetData: resolved.widget_data
        }
      });
    }

    /**
     * The document as it reads, in a host's own frame, with the viewer's controls (zoom, print, download): the
     * company document viewer (GP-69, libraries/doc-viewer) shows documents with it. A locked document shows as it
     * was sent, anything else as it resolves now, as Preview does.
     */
    function mountEmbeddedViewer(host, docRecord, options = {}){
      const doc = objectValue(docRecord);
      let viewer = null;
      let inline = null;
      let gone = false;
      // Click to edit (GP-330): a draft resolves traced and FMDocInlineEdit saves through as-sent.
      const editable = options.edit === true && !!doc.id && !isReadOnlyStatus(doc.status);
      const optionsFor = (res) => ({
        document: res.resolved_definition,
        theme: res.theme,
        themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding), overrides: objectValue(res.theme_vars) },
        widgetData: res.widget_data,
        widgetContext: { outputs: objectValue(doc.outputs) }
      });
      host.innerHTML = `<div class="fmdx-state" style="margin:20px"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_b86508131600f7","Opening document") ?? "Opening document")}</strong></div>`;
      (async () => {
        if (!doc.id) throw new Error('This document has nothing to show yet.');
        let renderOptions = isReadOnlyStatus(doc.status) ? await frozenRenderOptions(doc) : null;
        let resolved = null;
        if (!renderOptions) {
          const [res, canEdit] = await Promise.all([
            api().documents.resolve(orgId(), doc.id, editable ? { trace: true } : {}),
            editable ? loadLibraryScript('doc-inline-edit/doc-inline-edit.js', () => !!window.FMDocInlineEdit?.attach, INLINE_EDIT_VERSION) : false
          ]);
          resolved = objectValue(res);
          renderOptions = optionsFor(resolved);
          if (gone || !host.isConnected) return;
          viewer = mountDocViewer(host, { doc, initialZoom: options.initialZoom || 'width', resolved, renderOptions });
          if (canEdit) inline = window.FMDocInlineEdit.attach(host, { orgId: orgId(), documentId: doc.id, payload: resolved, api: api().documents, media: window.PlatformAPI?.media, render: (next) => viewer?.update?.(optionsFor(objectValue(next))), onSaved: options.onSaved });
          return;
        }
        if (gone || !host.isConnected) return;
        viewer = mountDocViewer(host, { doc, initialZoom: options.initialZoom || 'width', resolved, renderOptions });
      })().catch((error) => {
        if (gone || !host.isConnected) return;
        host.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-eye-slash"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc865c9558abcb","Preview unavailable") ?? "Preview unavailable")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
      });
      return {
        // Resolve again and draw in place, at the same zoom and scroll (the assistant changed it, GP-373); false when it
        // is not drawn yet or is a frozen version.
        async reload(){
          if (gone || !doc.id || !viewer?.update || isReadOnlyStatus(doc.status)) return false;
          const res = objectValue(await api().documents.resolve(orgId(), doc.id, editable ? { trace: true } : {}));
          if (gone || !viewer) return false;
          if (inline?.update) inline.update(res); else viewer.update(optionsFor(res));
          return true;
        },
        destroy(){ gone = true; try { inline?.destroy?.(); } catch (e) {} inline = null; try { viewer?.destroy?.(); } catch (e) {} viewer = null; host.innerHTML = ''; }
      };
    }

    /**
     * "Edit manually": the full document editor (the one Template Studio uses), for
     * every organization; the Template Studio flag only hides the global tab.
     * Back returns to the steps (docBackDepth).
     */
    async function openFullEditor(){
      if (!state.doc?.id) return;
      // Straight onto the page: the Setup / Agent tray starts closed here.
      if (state.dataPanelOpen) setDataPanelOpen(false);
      await setDocView('editor');
    }

    // ================================================================= pdf
    async function downloadPdf(docRecord, button){
      const doc = objectValue(docRecord);
      if (!doc.id) return;
      const original = button?.innerHTML;
      if (button) { button.disabled = true; button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>'; }
      try {
        const res = objectValue(await api().documents.generatePdf(orgId(), doc.id));
        const pdf = objectValue(res.pdf);
        const url = firstText(res.pdf_url, res.url, pdf.url) || api().documents.pdfUrl(orgId(), doc.id, { media_id: firstText(pdf.latest_media_id, pdf.media_id, res.media_id) });
        window.open(url, '_blank', 'noopener');
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("documents","m_2440c46d7ac5f3","PDF") ?? "PDF"), errorMessage(error, 'Could not generate the PDF.'), false);
      } finally {
        if (button) { button.disabled = false; button.innerHTML = original; }
      }
    }

    function downloadDocumentData(documentDef, format, name){
      const base = firstText(name, 'Document').replace(/[\\/:*?"<>|]+/g, '-');
      const lines = [];
      const visit = (node) => { if (node?.type === 'text') for (const block of arrayValue(node.props?.blocks)) lines.push(arrayValue(block.runs).map((run) => cleanText(run.text)).join('')); for (const child of arrayValue(node?.children)) visit(child); };
      for (const page of arrayValue(documentDef?.pages)) visit(page);
      let blob; let ext;
      if (format === 'json') { blob = new Blob([JSON.stringify(documentDef, null, 2)], { type:'application/json' }); ext = 'json'; }
      else if (format === 'txt') { blob = new Blob([lines.join('\n')], { type:'text/plain;charset=utf-8' }); ext = 'txt'; }
      else { blob = new Blob([`<!doctype html><meta charset="utf-8"><title>${base}</title><body>${lines.map((line) => `<p>${esc(line) || '&nbsp;'}</p>`).join('')}</body>`], { type:'application/msword' }); ext = 'doc'; }
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${base}.${ext}`; document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // ============================================================= present
    const canPresent = (options) => arrayValue(objectValue(options).offers).includes('present') && !!objectValue(options).presentation && !!window.FMDocPresent && !!window.FMDocParts;
    /**
     * Send and Present in the header wait for the workflow: until it stands on
     * its last step the deliverables are not ready, and the buttons say so.
     * Outside a workflow there is nothing to wait for.
     */
    function syncDeliverableButtons(ready){
      const host = state.root || document;
      const inWorkflow = state.docView === 'workflow' && !!state.workflowHandle;
      const isReady = !inWorkflow || (ready === undefined ? state.workflowHandle?.deliverablesReady?.() !== false : ready === true);
      // On the steps, Present and Send are the last step's own buttons; the
      // header carries them only while editing manually. No presentation, no Present.
      const onSteps = state.docView === 'workflow';
      host.querySelectorAll('[data-fmdx-send]').forEach((button) => { button.hidden = onSteps; });
      host.querySelectorAll('[data-fmdx-present]').forEach((button) => { button.hidden = onSteps || state.canPresent !== true; });
      host.querySelectorAll('[data-fmdx-present],[data-fmdx-send]').forEach((button) => {
        if (!button.dataset.readyTitle) button.dataset.readyTitle = button.getAttribute('title') || '';
        button.disabled = !isReady;
        button.setAttribute('title', isReady ? button.dataset.readyTitle : 'Finish the steps before Review & send first');
      });
    }
    /** Open the workflow's presentation in the visual editor; saving publishes a new version for new proposals. */
    async function editPresentation(moduleId){
      if (!moduleId || !window.FMPresentationEditorHost) return;
      const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
      const sample = window.FMRoofingPresentation;
      try {
        const result = objectValue(await window.FMPresentationEditorHost.open({
          orgId: orgId(), moduleId,
          scope: { org: { name: firstText(branding.name, window.__APP?.orgName, window.Portal?.cfg?.orgName), logo_url: firstText(branding.logo_url, branding.logoUrl, objectValue(branding.logo).url) }, customer: { name: firstText(objectValue(project().customer).name, 'your customer') } },
          ...(sample ? { sampleState: sample.priceSample(sample.sampleState()), priceSample: sample.priceSample } : {})
        }));
        if (result.saved) showToast('Presentation', 'Saved. New proposals use this version.', true);
      } catch (error) { showToast('Presentation', errorMessage(error, 'The presentation editor could not be opened.'), false); }
    }
    /** Email the customer a link to go through the presentation on their own. */
    async function sendPresentation(options = {}){
      const request = presentationRequest();
      const documentId = cleanText(state.doc?.id);
      if (!documentId) return false;
      // The proposal builder's Present card (GP-613) is the question itself: it asks nothing more.
      if (options.confirmed !== true && !window.confirm('Email the customer a link to this presentation? They can make their own choices; you review them before a contract goes out.')) return false;
      try {
        await flushAllWrites();
        const read = (response) => objectValue(objectValue(response).presentation);
        const open = arrayValue((await presentationOptions(documentId)).presentations).map(objectValue).find((entry) => entry.frozen !== true);
        let current = open ? read(await request(`/presentations/${encodeURIComponent(open.id)}`)) : read(await request('/presentations', 'POST', { documentId }));
        if (open) current = read(await request(`/presentations/${encodeURIComponent(open.id)}/evaluate`, 'POST', { expectedRevision: current.revision, refresh: true }));
        const contact = objectValue(projectContacts().find((entry) => entry.primary && entry.email) || projectContacts().find((entry) => entry.email));
        if (!cleanText(contact.email)) { showToast('Presentation', 'Add the customer\u2019s email to the project first.', false); return false; }
        const shared = objectValue(await request(`/presentations/${encodeURIComponent(current.id)}/shares`, 'POST', { expectedRevision: current.revision, access: 'choose', deliver: true, recipients: [{ name: firstText(contact.name, contact.email), email: cleanText(contact.email) }] }));
        const missed = undeliveredEmails(shared);
        showToast('Presentation', missed.length ? undeliveredText(missed) : `${firstText(contact.name, contact.email)} has been emailed a link.`, !missed.length);
        return !missed.length;
      } catch (error) { showToast('Presentation', errorMessage(error, 'The presentation could not be sent.'), false); return false; }
    }
    /** The company's colors as the variables slides use, for a deck opened before the document's theme has resolved. */
    function presentationColors(presentation){
      const colors = { ...objectValue(objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding).colors), ...objectValue(objectValue(objectValue(presentation).org).colors) };
      const primary = firstText(colors.primary, colors.brand, colors.accent);
      return primary ? { '--fm-primary': primary, '--fm-color-primary': primary, ...(firstText(colors.secondary) ? { '--fm-accent': firstText(colors.secondary) } : {}) } : {};
    }
    /** Calls the presentation routes of the document-modules API for this organization. */
    function presentationRequest(){
      const platform = window.PlatformAPI;
      const base = new URL(platform.baseUrl().replace(/\/platform\/?$/, '/document-modules'), location.href).href.replace(/\/$/, '');
      return (path, method = 'GET', body) => platform.request(`${base}/organizations/${encodeURIComponent(orgId())}${path}`, { method, ...(body === undefined ? {} : { body }) });
    }
    /** What this draft's last step offers: { offers, presentation, presentations }. Empty when it offers nothing. */
    async function presentationOptions(documentId){
      try { return objectValue(await presentationRequest()(`/documents/${encodeURIComponent(documentId)}/presentation`)); } catch (error) { return {}; }
    }
    /**
     * Present the estimate: the document's presentation, full screen, on the
     * live prices of this draft. Choices are saved on the presentation; "sign"
     * or "send" on its last slide writes them to the draft and opens Send.
     */
    async function openPresentation(){
      const request = presentationRequest();
      const parts = window.FMDocParts;
      const documentId = cleanText(state.doc?.id);
      if (!documentId || !window.FMDocPresent || !parts) return;
      const read = (response) => objectValue(objectValue(response).presentation);
      let current;
      try {
        await flushAllWrites();
        // Carry on with the presentation already started for this draft, on its latest lines.
        const open = arrayValue((await presentationOptions(documentId)).presentations).map(objectValue).find((entry) => entry.frozen !== true);
        if (open) {
          current = read(await request(`/presentations/${encodeURIComponent(open.id)}`));
          current = read(await request(`/presentations/${encodeURIComponent(open.id)}/evaluate`, 'POST', { expectedRevision: current.revision, refresh: true }));
        } else current = read(await request('/presentations', 'POST', { documentId }));
      } catch (error) { showToast('Present', errorMessage(error, 'The presentation could not be opened.'), false); return; }
      if (state.destroyed || !current.id) return;

      const overlay = document.createElement('div');
      overlay.className = 'fmdx-present-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483540;background:#0b0d12'; // above the project window
      document.body.appendChild(overlay);
      let player = null;
      // Writes go one at a time, each on the revision the one before returned.
      let writes = Promise.resolve();
      const close = () => { try { player?.destroy(); } catch (e) {} overlay.remove(); };
      // Everything from here happens in front of the customer, so it stays in
      // the presentation: nothing of the app shows until the device is handed back.
      const company = firstText(objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding).name, window.__APP?.orgName, window.Portal?.cfg?.orgName, 'our team');
      const reopen = async () => {
        close();
        try {
          const response = await api().documents.get(orgId(), documentId);
          await openDocScreen(objectValue(response.document || response.doc || response));
        } catch (error) { /* the list still shows it */ }
      };
      // A full-screen presentation shows only its own element: sheets go inside it.
      const stage = () => (document.fullscreenElement && overlay.contains(document.fullscreenElement) ? document.fullscreenElement : overlay);
      const sheetOf = (html) => {
        overlay.querySelector('[data-present-sheet]')?.remove();
        const sheet = document.createElement('div');
        sheet.dataset.presentSheet = '';
        sheet.style.cssText = 'position:absolute;inset:0;z-index:2147483600;background:#0b0d12;color:#fff;display:grid;place-items:center;padding:24px;font-family:var(--fm-body-font,Montserrat),Segoe UI,Arial,sans-serif';
        sheet.innerHTML = html;
        stage().appendChild(sheet);
        return sheet;
      };
      /** Where the presentation is left: a thank-you the customer can hold, and a quiet way out for whoever takes it back. */
      const rest = (headline, detail) => {
        const sheet = sheetOf(`
          <div style="max-width:560px;text-align:center">
            <div style="width:76px;height:76px;border-radius:50%;background:var(--fm-primary,#d93025);display:grid;place-items:center;margin:0 auto 26px;font-size:34px;font-weight:800">✓</div>
            <h1 style="margin:0 0 12px;font-size:34px;font-weight:800;line-height:1.15">${esc(headline)}</h1>
            <p style="margin:0 0 30px;font-size:17px;line-height:1.5;color:#c9ced8">${esc(detail)}</p>
            <p style="margin:0;font-size:14px;color:#8b93a3">You can hand this back to ${esc(company)} now.</p>
          </div>
          <button type="button" data-present-finish title="Close the presentation" style="position:absolute;right:16px;bottom:14px;border:0;background:none;color:#5b6272;font:600 12px/1 inherit;padding:10px;cursor:pointer">Finish</button>`);
        Object.entries(presentationColors(current)).forEach(([name, value]) => sheet.style.setProperty(name, value));
        sheet.querySelector('[data-present-finish]').addEventListener('click', reopen);
      };
      /** "Send me the estimate": ask only where to send it, send it, and say so. */
      const finish = () => {
        const contact = objectValue(projectContacts().find((entry) => entry.primary) || projectContacts()[0]);
        const field = 'width:100%;box-sizing:border-box;border:1px solid #2c3342;border-radius:12px;background:#141821;color:#fff;font:600 16px/1.2 inherit;padding:14px 16px;margin-top:6px';
        const sheet = sheetOf(`
          <form data-present-send style="width:min(460px,100%)">
            <h1 style="margin:0 0 8px;font-size:28px;font-weight:800">Where should we send it?</h1>
            <p style="margin:0 0 22px;font-size:15px;line-height:1.5;color:#c9ced8">We\u2019ll email your estimate with everything you chose today, so you can read it and approve it when you\u2019re ready.</p>
            <label style="display:block;font-size:12px;font-weight:700;color:#8b93a3;margin-bottom:14px">Name<input data-present-name autocomplete="name" value="${esc(firstText(contact.name))}" style="${field}"></label>
            <label style="display:block;font-size:12px;font-weight:700;color:#8b93a3">Email<input data-present-email type="email" inputmode="email" autocomplete="email" value="${esc(firstText(contact.email))}" style="${field}"></label>
            <p data-present-error role="alert" style="min-height:18px;margin:10px 0 0;font-size:13px;font-weight:700;color:#ff8a80"></p>
            <div style="display:flex;gap:10px;margin-top:10px">
              <button type="button" data-present-back style="flex:none;border:1px solid #2c3342;border-radius:12px;background:none;color:#c9ced8;font:700 15px/1 inherit;padding:15px 20px;cursor:pointer">Back</button>
              <button type="submit" data-present-go style="flex:1;border:0;border-radius:12px;background:var(--fm-primary,#d93025);color:#fff;font:800 15px/1 inherit;padding:15px 20px;cursor:pointer">Send my estimate</button>
            </div>
          </form>`);
        Object.entries(presentationColors(current)).forEach(([name, value]) => sheet.style.setProperty(name, value));
        const error = sheet.querySelector('[data-present-error]');
        const go = sheet.querySelector('[data-present-go]');
        sheet.querySelector('[data-present-back]').addEventListener('click', () => sheet.remove());
        sheet.querySelector('[data-present-send]').addEventListener('submit', async (event) => {
          event.preventDefault();
          const name = cleanText(sheet.querySelector('[data-present-name]').value);
          const email = cleanText(sheet.querySelector('[data-present-email]').value);
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { error.textContent = 'Enter the email address to send it to.'; sheet.querySelector('[data-present-email]').focus(); return; }
          error.textContent = '';
          go.disabled = true;
          go.textContent = 'Sending\u2026';
          let result;
          try {
            await writes.catch(() => {});
            result = await deliverDocument({ id: documentId }, { recipients: [{ signer_id: customerSignerRole(), role: 'customer', name: name || email, email }] }, { request, presentation: current });
            current = objectValue(result.presentation).id ? objectValue(result.presentation) : current;
          } catch (failure) {
            go.disabled = false;
            go.textContent = 'Send my estimate';
            error.textContent = sendFailure(failure).message;
            current = await rereadPresentation(current);
            return;
          }
          const missed = undeliveredEmails(result);
          if (missed.length) { rest('Your estimate is ready.', `${undeliveredText(missed)} ${company} will get it to you.`); return; }
          rest(name ? `Thank you, ${name.split(/\s+/)[0]}.` : 'Thank you.', `Your estimate is on its way to ${email}.`);
        });
        setTimeout(() => { try { sheet.querySelector(firstText(contact.email) ? '[data-present-go]' : '[data-present-email]').focus(); } catch (e) {} }, 50);
      };
      /**
       * Accept & sign. Whoever is presenting says who signs and attests they
       * will witness it; the agreement is issued to that person from what was
       * chosen (no invitation email: they sign here), then the customer signs on
       * this screen with the contract beside the signature. Signing runs on the
       * documents engine's presenter route; the sealed executed copy is emailed
       * to them by the engine.
       */
      let issued = null;
      const openSigning = () => {
        const signing = window.FMPresentSigning;
        if (!signing) { rest('Thank you.', `Your agreement is ready. ${company} will send it to you to sign.`); return; }
        const platform = window.PlatformAPI;
        const base = new URL(platform.baseUrl().replace(/\/platform\/?$/, '/documents'), location.href).href.replace(/\/$/, '')
          + `/organizations/${encodeURIComponent(orgId())}/documents/${encodeURIComponent(issued.documentId)}/signing/present`;
        const totals = objectValue(objectValue(current.pricing).totals);
        signing.open(stage(), {
          base,
          request: (url, options) => platform.request(url, options),
          signer: issued.signer,
          title: firstText(issued.title, state.doc?.title, 'Your agreement'),
          total: totals.total_cents !== undefined && Number.isFinite(Number(totals.total_cents)) ? moneyFromCents(Number(totals.total_cents)) : '',
          company,
          presenterAttested: true,
          onBack: () => {},
          onDone: () => rest('Thank you.', `Your signed agreement is on its way to ${issued.signer.email}.`)
        });
      };
      const sign = () => {
        if (issued) { openSigning(); return; }
        const contact = objectValue(projectContacts().find((entry) => entry.primary) || projectContacts()[0]);
        const field = 'width:100%;box-sizing:border-box;border:1px solid #2c3342;border-radius:12px;background:#141821;color:#fff;font:600 16px/1.2 inherit;padding:14px 16px;margin-top:6px';
        const presenter = firstText(window.__APP?.userName, window.Portal?.cfg?.userName, 'I');
        const sheet = sheetOf(`
          <form data-present-signer style="width:min(480px,100%)">
            <h1 style="margin:0 0 8px;font-size:28px;font-weight:800">Who is signing?</h1>
            <p style="margin:0 0 22px;font-size:15px;line-height:1.5;color:#c9ced8">The agreement is made out to this person. They review and sign it on this screen, and a sealed copy is emailed to them.</p>
            <label style="display:block;font-size:12px;font-weight:700;color:#8b93a3;margin-bottom:14px">Full name<input data-present-name autocomplete="name" value="${esc(firstText(contact.name))}" style="${field}"></label>
            <label style="display:block;font-size:12px;font-weight:700;color:#8b93a3">Email<input data-present-email type="email" inputmode="email" autocomplete="email" value="${esc(firstText(contact.email))}" style="${field}"></label>
            <label style="display:flex;gap:10px;align-items:flex-start;margin-top:18px;font-size:13px;line-height:1.45;color:#c9ced8;cursor:pointer"><input type="checkbox" data-present-witness style="flex:none;width:18px;height:18px;margin:1px 0 0;accent-color:var(--fm-primary,#d93025)"><span>${esc(presenter === 'I' ? 'I' : `I, ${presenter},`)} am presenting this agreement in person and will witness this person review and sign it on this screen.</span></label>
            <p data-present-error role="alert" style="min-height:18px;margin:10px 0 0;font-size:13px;font-weight:700;color:#ff8a80"></p>
            <div style="display:flex;gap:10px;margin-top:10px">
              <button type="button" data-present-back style="flex:none;border:1px solid #2c3342;border-radius:12px;background:none;color:#c9ced8;font:700 15px/1 inherit;padding:15px 20px;cursor:pointer">Back</button>
              <button type="submit" data-present-go style="flex:1;border:0;border-radius:12px;background:var(--fm-primary,#d93025);color:#fff;font:800 15px/1 inherit;padding:15px 20px;cursor:pointer">Continue to sign</button>
            </div>
          </form>`);
        Object.entries(presentationColors(current)).forEach(([name, value]) => sheet.style.setProperty(name, value));
        const error = sheet.querySelector('[data-present-error]');
        const go = sheet.querySelector('[data-present-go]');
        sheet.querySelector('[data-present-back]').addEventListener('click', () => sheet.remove());
        sheet.querySelector('[data-present-signer]').addEventListener('submit', async (event) => {
          event.preventDefault();
          const name = cleanText(sheet.querySelector('[data-present-name]').value);
          const email = cleanText(sheet.querySelector('[data-present-email]').value);
          if (!name) { error.textContent = 'Enter the full name of the person signing.'; sheet.querySelector('[data-present-name]').focus(); return; }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { error.textContent = 'Enter their email address: the signed copy goes there.'; sheet.querySelector('[data-present-email]').focus(); return; }
          if (!sheet.querySelector('[data-present-witness]').checked) { error.textContent = 'Confirm that you are presenting this in person.'; sheet.querySelector('[data-present-witness]').focus(); return; }
          error.textContent = '';
          go.disabled = true;
          go.textContent = 'Preparing the agreement\u2026';
          try {
            await writes.catch(() => {});
            // In person: no invitation email, they sign here; the engine emails the sealed copy.
            const result = await deliverDocument({ id: documentId }, { recipients: [{ signer_id: customerSignerRole(), role: 'customer', name, email }], include_portal: false, include_pdf: false }, { request, presentation: current });
            current = objectValue(result.presentation).id ? objectValue(result.presentation) : current;
            issued = { documentId: firstText(objectValue(result.document).id, documentId), title: firstText(objectValue(result.document).title), signer: { name, email } };
          } catch (failure) {
            go.disabled = false;
            go.textContent = 'Continue to sign';
            error.textContent = sendFailure(failure).message;
            current = await rereadPresentation(current);
            return;
          }
          sheet.remove();
          openSigning();
        });
        setTimeout(() => { try { sheet.querySelector(firstText(contact.name) && firstText(contact.email) ? '[data-present-witness]' : (firstText(contact.name) ? '[data-present-email]' : '[data-present-name]')).focus(); } catch (e) {} }, 50);
      };
      /** After a refused send the presentation may have moved on (its contract was written): carry on from where it is. */
      const rereadPresentation = async (known) => {
        try { return read(await request(`/presentations/${encodeURIComponent(known.id)}`)); } catch (e) { return known; }
      };
      player = window.FMDocPresent.mount(overlay, {
        document: current.layout,
        widgetData: objectValue(current.widgetData),
        orgId: orgId(),
        theme: objectValue(state.resolved?.theme),
        themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding), overrides: { ...presentationColors(current), ...objectValue(state.resolved?.theme_vars) } },
        mediaUrl: (ref, variant) => mediaBridge().url(ref, variant),
        live: {
          state: parts.stateFromPresentation(current),
          readonly: current.frozen === true,
          onInput: (input) => (writes = writes.catch(() => {}).then(async () => {
            const write = parts.inputWrite(input);
            if (!write) return null;
            current = read(await request(`/presentations/${encodeURIComponent(current.id)}/inputs`, 'PATCH', { expectedRevision: current.revision, ...write }));
            return parts.stateFromPresentation(current);
          })),
          onError: (error) => showToast('Present', errorMessage(error, 'That choice could not be saved.'), false)
        },
        onAction: (name) => { if (name === 'sign') sign(); else if (name === 'send') finish(); },
        onExit: close
      });
      try { player.fullscreen(); } catch (e) { /* needs a user gesture; the top bar has the button */ }
    }

    // ================================================================ send
    /**
     * Send (GP-27): who gets it and what it says on the left, the email as they will get it on the right (on a phone,
     * Email and Preview tabs). The contact for paper copies an agreement's signers are given is the company's own
     * (signing/service.ts companyConsentContact), so the dialog does not ask for it.
     */
    // options.host: the dialog drawn in that element instead of over the page (the proposal builder's Send widget,
    // GP-317), the same dialog; options.onClose when it closes there.
    async function openSendModal(docRecord, options = {}){
      const doc = objectValue(docRecord);
      if (!doc.id) return;
      const branchId = firstText(doc.branch_id, project().branch_id, window.Portal?.branchModules?.currentBranchId?.(), 'default');
      const [settings, firstPreview] = await Promise.all([
        Promise.race([api().documents.settings(orgId(), branchId), new Promise((resolve) => setTimeout(() => resolve({}), 2500))]).catch(() => ({})),
        readSendPreview(doc.id)
      ]);
      if (state.destroyed) return;
      const deliveryDefaults = objectValue(objectValue(settings).settings);
      let preview = firstPreview;
      // The first send with no company email set up: its setup first (skippable), then the dialog.
      if (objectValue(preview.email).on === false && objectValue(preview.email).can_set_up === true) {
        const outcome = await playSendEmailSetup();
        if (state.destroyed) return;
        if (outcome && outcome.status !== 'done') preview = { ...preview, ...(await readSendPreview(doc.id)) };
      }
      const emailValid = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanText(value));
      // A private document (a purchase order, GP-231) is never the customer's: it goes to the supplier it names, as a
      // PDF, with no portal link.
      const privateDoc = arrayValue((await loadCatalog().catch(() => null))?.types).some((type) => firstText(type.id, type.type) === cleanText(doc.document_type) && type.private === true);
      if (state.destroyed) return;
      const supplier = objectValue(objectValue(doc.params).supplier);
      const contacts = !privateDoc ? projectContacts()
        : cleanText(supplier.email) || cleanText(supplier.name) ? [{ name: firstText(supplier.name, supplier.email), email: cleanText(supplier.email), phone: '', role: 'supplier', supplier: true }] : [];
      const roleOf = (d) => cleanText(d.signer_id) || (['internal','company'].includes(d.party || d.signer) ? 'company' : 'customer');
      const signerRoles = [...new Set(Object.values(objectValue(doc.output_defs)).filter(d => d?.type === 'signature').map(roleOf))];
      const roleName = (role) => role === 'customer' ? 'Customer' : role === 'company' ? 'Your company' : role.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
      const signerContacts = {};
      const signerRows = signerRoles.map((role) => {
        const required = Object.values(objectValue(doc.output_defs)).some(d => d?.type === 'signature' && roleOf(d) === role && (d.required === true || ['signed','completed'].includes(d.required_for)));
        const prior = arrayValue(doc.delivery?.recipients).find(r => (r.signer_id || r.role || 'customer') === role);
        // The customer who signs is the project's primary contact (else its first) with an email, or its only contact.
        const withEmail = contacts.filter((entry) => emailValid(entry.email));
        const contact = signerContacts[role] = objectValue(prior || (role === 'customer' ? withEmail.find((entry) => entry.primary) || withEmail[0] || (contacts.length === 1 ? contacts[0] : {}) : {}));
        return `<div class="fmdx-send-signer" role="group" aria-label="${esc(`${roleName(role)} signs`)}" data-signer-role="${esc(role)}" data-signer-required="${required}">
          <span class="fmdx-send-signer-role"><i class="fas fa-signature" aria-hidden="true"></i>${esc(roleName(role))}${required ? '' : ` <small>${esc('optional')}</small>`}</span>
          <div class="fmdx-send-signer-fields">
            <input data-signer-name value="${esc(contact.name || '')}" placeholder="${esc('Name')}" aria-label="${esc('Name')}" autocomplete="off">
            <input type="email" data-signer-email value="${esc(contact.email || '')}" placeholder="${esc('Email')}" aria-label="${esc('Email')}" autocomplete="off">
          </div>
          <details class="fmdx-send-more"><summary>${esc('Signing order and capacity')}</summary>
          <label>${(globalThis.PlatformLanguage?.htmlText("documents","m_2673fb88cdc226","Organization user ID (for a signed-in company signer)") ?? "Organization user ID (for a signed-in company signer)")}<input data-signer-user value="${esc(contact.user_id || '')}"></label>
          <label>${(globalThis.PlatformLanguage?.htmlText("documents","m_f8bc5a366f36e4","Signing order (same number signs in parallel)") ?? "Signing order (same number signs in parallel)")}<input type="number" min="0" max="1000" data-signer-order value="${Number(contact.order || 0)}"></label>
          <label>${(globalThis.PlatformLanguage?.htmlText("documents","m_32d13195480127","Capacity, such as homeowner or authorized representative") ?? "Capacity, such as homeowner or authorized representative")}<input data-signer-capacity value="${esc(contact.capacity || '')}"></label></details>
        </div>`;
      }).join('');
      // Someone already signing gets their own email: a copy to them too starts unticked.
      const signing = (email) => Object.values(signerContacts).some((contact) => cleanText(contact.email).toLowerCase() === cleanText(email).toLowerCase());
      const contactRows = contacts.map((contact, index) => `
            <label class="fmdx-check fmdx-recipient-row">
              <input type="checkbox" data-send-contact="${index}" ${emailValid(contact.email) ? (signing(contact.email) ? '' : 'checked') : 'disabled'}>
              <span class="who"><strong>${esc(contact.name)}</strong><small>${esc(contact.email || 'No email on file')}</small></span>
              ${contact.supplier ? `<span class="fmdx-chip plain">${esc('Supplier')}</span>` : contact.primary ? `<span class="fmdx-chip plain">${(globalThis.PlatformLanguage?.htmlText("documents","m_2436076ece8629","Primary") ?? "Primary")}</span>` : ''}
            </label>`).join('');
      const toggle = (attr, on, title, note, disabled = false) => `<label class="fmdx-send-toggle"><input type="checkbox" ${attr} ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span><strong>${esc(title)}</strong><small>${esc(note)}</small></span></label>`;
      const modal = openModal(`
        <h2><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_bb59e0b2a090e3"," Send document") ?? " Send document")}</h2>
        <p class="fmdx-modal-sub">${esc(firstText(doc.title, 'Document'))}</p>
        <div class="fmdx-send" data-tab="compose">
          <div class="fmdx-send-tabs" role="tablist">
            <button type="button" role="tab" data-send-tab="compose" aria-selected="true"><i class="fas fa-pen" aria-hidden="true"></i>${esc('Email')}</button>
            <button type="button" role="tab" data-send-tab="preview" aria-selected="false"><i class="fas fa-eye" aria-hidden="true"></i>${esc('Preview')}</button>
          </div>
          <section class="fmdx-send-form" data-send-pane="compose">
            ${signerRoles.length ? `<div class="fmdx-send-group"><span class="fmdx-send-label">${esc('Who signs')}</span>${signerRows}</div>` : ''}
            <div class="fmdx-send-group"><span class="fmdx-send-label">${esc(signerRoles.length ? 'Send a copy to' : privateDoc ? 'Send to the supplier' : 'Send to')}</span>
              ${contacts.length ? `<div class="fmdx-recipient-list">${contactRows}</div>` : ''}
              <label class="fmdx-send-add"><i class="fas fa-plus" aria-hidden="true"></i><input type="email" data-send-extra placeholder="${esc(contacts.length ? 'Add another email' : 'Add an email address')}" aria-label="${esc('Add an email address')}" autocomplete="off"></label>
            </div>
            <label class="fmdx-send-group"><span class="fmdx-send-label">${esc('Message')}</span><textarea data-send-message rows="4" placeholder="${esc(firstText(preview.default_message, 'A short note for the email (optional)'))}"></textarea></label>
            ${privateDoc ? `<div class="fmdx-send-group"><span class="fmdx-send-label">${esc('Include')}</span>${toggle('data-send-pdf', true, 'PDF attachment', 'It is never shown to the customer.', true)}</div>` : `<div class="fmdx-send-group"><span class="fmdx-send-label">${esc('Include')}</span>
              ${toggle('data-send-portal', signerRoles.length || deliveryDefaults.send_include_portal !== false, signerRoles.length ? 'Link to read, sign and pay' : 'Link to view and pay online', signerRoles.length ? 'Needed to sign online.' : 'Each person gets their own link.', signerRoles.length > 0)}
              ${toggle('data-send-pdf', deliveryDefaults.send_include_pdf !== false, 'PDF attachment', 'A copy they can save or print.')}
            </div>`}
          </section>
          <section class="fmdx-send-preview" data-send-pane="preview" aria-label="${esc('Email preview')}" data-send-preview></section>
        </div>
        <div class="fmdx-modal-foot">
          <span class="fmdx-send-error" data-send-error role="alert" hidden></span>
          <button type="button" class="fmdx-btn fmdx-desk-only" data-send-cancel>${esc('Cancel')}</button>
          <button type="button" class="fmdx-btn primary" data-send-go><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_c66c415b0e5570"," Send") ?? " Send")}</button>
        </div>`, { className: 'fmdx-send-modal', host: options.host, onClose: options.onClose });
      const $ = (selector) => modal.el.querySelector(selector);
      const tabs = $('.fmdx-send');
      const showTab = (tab) => {
        if (tabs) tabs.dataset.tab = tab;
        modal.el.querySelectorAll('[data-send-tab]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.sendTab === tab)));
      };
      modal.el.querySelectorAll('[data-send-tab]').forEach((button) => button.addEventListener('click', () => showTab(button.dataset.sendTab)));
      $('[data-send-cancel]')?.addEventListener('click', () => modal.close());

      // Who the email goes to as the dialog stands, signers first: for the preview only (Send checks them).
      const previewPeople = () => {
        const people = [];
        const add = (name, email, signs) => {
          if (!emailValid(email) || people.some((person) => person.email.toLowerCase() === cleanText(email).toLowerCase())) return;
          people.push({ name: cleanText(name), email: cleanText(email), signs });
        };
        modal.el.querySelectorAll('[data-signer-role]').forEach((row) => add(row.querySelector('[data-signer-name]')?.value, row.querySelector('[data-signer-email]')?.value, true));
        modal.el.querySelectorAll('[data-send-contact]').forEach((input) => { if (input.checked) { const contact = contacts[Number(input.dataset.sendContact || 0)]; if (contact) add(contact.name, contact.email, false); } });
        const extra = cleanText($('[data-send-extra]')?.value);
        if (extra) add('', extra, false);
        return people;
      };
      let drawnPreview = '';
      function drawPreview(){
        const host = $('[data-send-preview]');
        if (!host) return;
        const from = objectValue(preview.from), email = objectValue(preview.email);
        const people = previewPeople();
        const first = people[0];
        const message = cleanText($('[data-send-message]')?.value);
        const withLink = !privateDoc && $('[data-send-portal]')?.checked !== false;
        const withPdf = privateDoc || $('[data-send-pdf]')?.checked !== false;
        const template = cleanText(preview.text) ? String(preview.text) : 'Hi {name},\n\n{message}\n\nReview and respond here: {link}';
        // The body keeps its spaces and line breaks: esc() trims (the runtime's escapeHtml cleans the text).
        const raw = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        // The server's own words, with the recipient's name, the note and their link put in; without the link, no link line.
        const body = template.split('\n').filter((line) => withLink || !line.includes('{link}')).join('\n').replace(/\n{3,}/g, '\n\n').trim()
          .split(/(\{name\}|\{message\}|\{link\})/).map((part) => part === '{name}' ? esc(first?.name || 'there')
            : part === '{message}' ? (message ? raw(message) : `<span class="fmdx-send-default">${esc(firstText(preview.default_message, 'Your document is ready to review.'))}</span>`)
              : part === '{link}' ? `<span class="fmdx-send-link">${esc(signerRoles.length ? 'their own link to read, sign and pay' : 'their own link to view it online')}</span>`
                : raw(part)).join('');
        const sender = `<span>${from.address ? `${esc(from.name || from.address)} <span class="fmdx-send-addr">&lt;${esc(from.address)}&gt;</span>` : `${esc(firstText(from.name, 'Your company'))} <span class="fmdx-send-addr">${esc('· FirstMate Mail')}</span>`}</span>`;
        const to = people.length
          ? people.map((person) => `<span class="fmdx-send-to">${esc(person.name || person.email)}${person.name && person.name !== person.email ? ` <span class="fmdx-send-addr">&lt;${esc(person.email)}&gt;</span>` : ''}${person.signs ? ` <em>${esc('signs')}</em>` : ''}</span>`).join('')
          : `<span class="fmdx-send-addr">${esc('Nobody yet')}</span>`;
        const domain = from.kind === 'domain';
        const note = !Object.keys(preview).length ? ''
          : domain ? { icon: 'fa-circle-check', text: 'Sent from your company’s domain. Replies land in Communications.', action: '' }
            : email.on ? { icon: 'fa-envelope', text: 'Sent from your FirstMate Mail address. Replies land in Communications.', action: email.can_set_up ? 'Use your own domain' : '' }
              : { icon: 'fa-envelope', text: 'Sent from FirstMate Mail. Set up your company email to read replies in Communications.', action: email.can_set_up ? 'Set up email' : '' };
        const html = `
          <span class="fmdx-send-label">${esc('Email preview')}</span>
          ${!withLink && !withPdf ? `<p class="fmdx-send-warn"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc('With no link and no PDF, no email goes out. You can copy their link after sending.')}</p>` : ''}
          <article class="fmdx-send-mail${!withLink && !withPdf ? ' off' : ''}">
            <dl class="fmdx-send-mail-head">
              <dt>${esc('From')}</dt><dd>${sender}</dd>
              <dt>${esc('To')}</dt><dd>${to}</dd>
            </dl>
            <h3 class="fmdx-send-subject">${esc(firstText(preview.subject, doc.title, 'Document'))}</h3>
            <div class="fmdx-send-mail-body">${body}</div>
            ${withPdf ? `<span class="fmdx-send-attach"><i class="fas fa-file-pdf" aria-hidden="true"></i>${esc(firstText(preview.attachment, `${firstText(doc.title, 'Document')}.pdf`))}</span>` : ''}
          </article>
          ${people.length > 1 ? `<p class="fmdx-send-hint">${esc(`Each of the ${people.length} people gets their own email${withLink ? ' and link' : ''}.`)}</p>` : ''}
          ${note ? `<p class="fmdx-send-from-note"><i class="fas ${note.icon}" aria-hidden="true"></i><span>${esc(note.text)}</span>${note.action ? `<button type="button" class="fmdx-btn" data-send-email-setup>${esc(note.action)}</button>` : ''}</p>` : ''}`;
        // Only what changed is redrawn: a field's change event (on blur, as a button is pressed) must not replace the
        // button under the pointer, or the press is lost.
        if (html === drawnPreview) return;
        drawnPreview = html;
        host.innerHTML = html;
        host.querySelector('[data-send-email-setup]')?.addEventListener('click', setUpEmail);
      }
      // The Communications email setup over the dialog, then the dialog back with where its email now comes from.
      async function setUpEmail(event){
        const button = event?.currentTarget;
        if (button) button.disabled = true;
        modal.el.style.visibility = 'hidden';
        try { await playSendEmailSetup(true); }
        finally { modal.el.style.visibility = ''; }
        if (!modal.el.isConnected) return;
        preview = { ...preview, ...(await readSendPreview(doc.id)) };
        drawPreview();
      }
      modal.el.addEventListener('input', drawPreview);
      modal.el.addEventListener('change', drawPreview);
      drawPreview();

      $('[data-send-go]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const errorEl = $('[data-send-error]');
        // Say what is wrong in the dialog and put the cursor on it.
        const problem = (message, field) => {
          if (errorEl) { errorEl.textContent = message; errorEl.hidden = !message; }
          if (field) { showTab('compose'); const more = field.closest('details'); if (more) more.open = true; try { field.focus(); field.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {} }
        };
        problem('');
        let recipients = [...modal.el.querySelectorAll('[data-send-contact]')]
          .filter((input) => input.checked)
          .map((input) => contacts[Number(input.dataset.sendContact || 0)])
          .filter((contact) => contact && emailValid(contact.email))
          .map((contact) => ({ name: contact.name, email: cleanText(contact.email), ...(contact.role ? { role: contact.role } : {}) }));
        const extra = cleanText($('[data-send-extra]')?.value);
        if (extra) {
          if (!emailValid(extra)) { problem('That email address is not valid.', $('[data-send-extra]')); return; }
          if (!recipients.some((r) => r.email.toLowerCase() === extra.toLowerCase())) recipients.push({ name: '', email: extra, role: privateDoc ? 'supplier' : 'customer' });
        }
        if (signerRoles.length) {
          recipients = recipients.map(r => ({ ...r, role: 'copy' }));
          for (const row of modal.el.querySelectorAll('[data-signer-role]')) {
            const email = cleanText(row.querySelector('[data-signer-email]').value);
            const user_id = cleanText(row.querySelector('[data-signer-user]').value);
            if (!email && !user_id && row.dataset.signerRequired !== 'true') continue;
            if ((!emailValid(email) && !user_id) || (email && !emailValid(email))) { problem('Enter an email address for the person who signs.', row.querySelector('[data-signer-email]')); return; }
            recipients.push({ signer_id: row.dataset.signerRole, name: cleanText(row.querySelector('[data-signer-name]').value), email, user_id, order: Number(row.querySelector('[data-signer-order]').value), capacity: cleanText(row.querySelector('[data-signer-capacity]').value) });
          }
          recipients = recipients.filter(r => r.role !== 'copy' || !recipients.some(s => s.signer_id && s.email && s.email.toLowerCase() === r.email.toLowerCase()));
        }
        if (!recipients.length) {
          problem('Choose at least one person with an email address.', $('[data-send-extra]'));
          return;
        }
        button.disabled = true;
        button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Sending…';
        try {
          const res = await deliverDocument(doc, {
            recipients,
            include_portal: !privateDoc && $('[data-send-portal]')?.checked !== false,
            include_pdf: privateDoc || $('[data-send-pdf]')?.checked !== false,
            message: cleanText($('[data-send-message]')?.value)
          });
          if (state.doc?.id === doc.id) {
            const updated = objectValue(res.document);
            if (updated.id) state.doc = { ...state.doc, ...updated };
          }
          loadDocs({ silent: true });
          // What was sent is a short list, not the composer: the dialog narrows to it.
          (modal.body || modal.el.querySelector('.fmdx-modal'))?.classList.add('fmdx-send-done');
          renderSendSuccess(modal, res);
          // The draft is now a sent document: reopen it so the screen says so.
          if (state.view === 'editor' && state.doc?.id === doc.id) openDocScreen(state.doc);
        } catch (error) {
          button.disabled = false;
          button.innerHTML = '<i class="fas fa-paper-plane"></i> Send';
          problem(sendFailure(error).message);
        }
      });
    }

    /**
     * The setup a manager is offered the first time they send while the company's email is not set up (GP-27): the
     * Communications email setup (comms.setup's widget, email only), a config library guided_experience the runtime
     * plays once per person and that can be skipped.
     */
    const SEND_EMAIL_SETUP = 'documents.send_email_setup';
    /** The proposal setup shared with Operations (GP-221), loaded once; null when it cannot be (the picker works without it). */
    let proposalSetupModule = null;
    function loadProposalSetup(){
      if (!proposalSetupModule) proposalSetupModule = import('/libraries/guided-experiences/proposal-setup.js?v=20261124-gp221').catch((error) => { proposalSetupModule = null; console.warn('Proposal setup unavailable', error); return null; });
      return proposalSetupModule;
    }
    function guidesRuntime(){
      if (typeof window.FirstMateGuides?.play === 'function') return window.FirstMateGuides;
      try { return typeof window.top?.FirstMateGuides?.play === 'function' ? window.top.FirstMateGuides : null; } catch (e) { return null; }
    }
    /** What Send previews (documents/service.ts documentSendPreview): from, subject, text, whether email is set up. {} when unread. */
    async function readSendPreview(documentId){
      try {
        return objectValue(await Promise.race([
          api().request(`/organizations/${encodeURIComponent(orgId())}/documents/${encodeURIComponent(documentId)}/send/preview`),
          new Promise((resolve) => setTimeout(() => resolve({}), 4000))
        ]));
      } catch (error) { return {}; }
    }
    /** Plays the email setup; `replay` from the dialog's own button, otherwise only if this person has not seen it. */
    async function playSendEmailSetup(replay = false){
      const guides = guidesRuntime();
      if (!guides) return null;
      const known = guides.experience?.(SEND_EMAIL_SETUP);
      if (!replay && known?.progress && known.progress.status !== 'started') return null;
      try { return objectValue(await guides.play(SEND_EMAIL_SETUP, replay ? { replay: true } : {})); } catch (error) { return null; }
    }

    /**
     * The one way a document goes to the customer, from the workflow's Send and
     * from a presentation alike: the documents send on the server, with the
     * same fields, read back the same way. From a presentation its choices are
     * first written onto the draft (contract/send), which then sends it.
     * Returns { document, emailed, signing, portal_url, preview_url, presentation }.
     */
    async function deliverDocument(docRecord, fields, via){
      const input = objectValue(fields);
      if (via?.presentation) {
        const sent = objectValue(await via.request(`/presentations/${encodeURIComponent(via.presentation.id)}/contract/send`, 'POST', {
          expectedRevision: via.presentation.revision, documentId: docRecord.id, recipients: arrayValue(input.recipients),
          ...(cleanText(input.consent_contact) ? { consentContact: cleanText(input.consent_contact) } : {}),
          ...(cleanText(input.message) ? { message: cleanText(input.message) } : {}),
          ...(input.include_pdf !== undefined ? { includePdf: input.include_pdf !== false } : {}),
          ...(input.include_portal !== undefined ? { includePortal: input.include_portal !== false } : {})
        }));
        return { document: objectValue(sent.document), emailed: arrayValue(sent.emailed), signing: sent.signing, portal_url: cleanText(sent.portalUrl), preview_url: cleanText(sent.previewUrl), presentation: objectValue(sent.presentation) };
      }
      return objectValue(await api().documents.send(orgId(), docRecord.id, { ...input, ...(input.include_portal !== undefined ? { include_portal_link: input.include_portal !== false } : {}) }));
    }
    /** Emails the send recorded as not delivered: [{ email, reason }]. */
    function undeliveredEmails(result){
      return arrayValue(objectValue(result).emailed).map(objectValue)
        .filter((entry) => entry.ok === false || entry.success === false)
        .map((entry) => ({ email: cleanText(entry.email), reason: cleanText(entry.error || entry.message) }));
    }
    /** The same words wherever a send could not email someone. */
    function undeliveredText(missed){
      const list = arrayValue(missed);
      const who = list.map((entry) => entry.email).filter(Boolean).join(', ');
      return `The email to ${who || 'the customer'} did not go out${list[0]?.reason ? ` (${list[0].reason.replace(/\.$/, '')})` : ''}.`;
    }
    /** What a refused send says, from either place. */
    function sendFailure(error){
      const code = cleanText(error?.data?.code || error?.data?.error || error?.code);
      const known = {
        signature_recipient_required: 'This agreement needs every signer named. Send it from the Docs screen to add the other signers.',
        signature_contact_required: 'Add your company’s email in Settings › Company first: signers are told to contact it for a paper copy.',
        presentation_frozen: 'This presentation was already sent. Open the sent document from the Docs screen.',
        presentation_contract_not_draft: 'This document was already sent. Void it on the Docs screen to send a new one.',
        presentation_incomplete: 'A choice is still missing. Go back and finish the presentation first.',
        module_revision: 'Something changed while this was open. Please try again.'
      };
      return { code, message: known[code] || errorMessage(error, 'The document could not be sent. Please try again.') };
    }
    /** The customer signer's role on this document (the send dialog's rule): its first outside signer. */
    function customerSignerRole(){
      const roles = Object.values(objectValue(state.doc?.output_defs)).filter((def) => def?.type === 'signature')
        .map((def) => cleanText(def.signer_id) || (['internal', 'company'].includes(def.party || def.signer) ? 'company' : 'customer'));
      return roles.find((role) => role !== 'company') || 'customer';
    }

    /**
     * What Send leaves on screen: who it went to, whether each email went
     * out, and the link each person was sent, to copy or open if they ask for
     * it again.
     */
    function renderSendSuccess(modal, result = {}){
      const body = modal.body;
      body.querySelectorAll(':scope > *:not(.fmdx-modal-close)').forEach((el) => el.remove());
      const emailed = arrayValue(result.emailed).map(objectValue);
      const failed = (email) => emailed.some((entry) => cleanText(entry.email).toLowerCase() === cleanText(email).toLowerCase() && (entry.ok === false || entry.success === false));
      const signers = arrayValue(result.signing?.invitations).map(objectValue);
      // Signers first, then anyone who only received a copy.
      const people = [
        ...signers.map((entry) => ({ name: firstText(entry.name, entry.email, entry.signer_id), email: cleanText(entry.email), link: entry.user_id ? '' : cleanText(entry.portal_url), role: entry.user_id ? 'Signs in the app' : 'To sign', account: !!entry.user_id })),
        ...emailed.filter((entry) => !signers.some((signer) => cleanText(signer.email).toLowerCase() === cleanText(entry.email).toLowerCase()))
          .map((entry) => ({ name: firstText(entry.name, entry.email), email: cleanText(entry.email), link: cleanText(result.portal_url), role: signers.length ? 'Copy' : '' }))
      ];
      const anyFailed = people.some((person) => person.email && failed(person.email));
      const names = people.map((person) => person.name).filter(Boolean);
      const to = names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ');
      const wrap = document.createElement('div');
      wrap.className = 'fmdx-send-success';
      wrap.innerHTML = `
        <div class="fmdx-sent-mark ${anyFailed ? 'warn' : ''}"><i class="fas ${anyFailed ? 'fa-triangle-exclamation' : 'fa-check'}"></i></div>
        <h2 class="fmdx-sent-title">${esc(anyFailed ? 'Sent, but an email did not go out' : (to ? `Sent to ${to}` : 'Document sent'))}</h2>
        <p class="fmdx-sent-sub">${esc(anyFailed
          ? 'Copy the link for anyone marked below and send it to them yourself, then check your email settings.'
          : (signers.length ? 'They have an email with a link to read it, sign and pay online.' : 'They have an email with a link to read it online.'))}</p>
        <div class="fmdx-sent-list">${people.map((person, index) => `
          <div class="fmdx-sent-row">
            <span class="fmdx-sent-avatar">${esc((person.name || '?').trim().charAt(0).toUpperCase())}</span>
            <span class="fmdx-sent-who"><strong>${esc(person.name)}</strong><small>${esc([person.email !== person.name ? person.email : '', person.role].filter(Boolean).join(' \u00b7 '))}</small></span>
            ${person.email ? `<span class="fmdx-sent-state ${failed(person.email) ? 'bad' : ''}"><i class="fas ${failed(person.email) ? 'fa-circle-xmark' : 'fa-circle-check'}"></i>${failed(person.email) ? ' Not emailed' : ' Emailed'}</span>` : ''}
            ${person.link ? `<button type="button" class="fmdx-btn fmdx-btn-icon" data-sent-copy="${index}" title="Copy their link"><i class="fas fa-link"></i></button>` : ''}${person.link && cleanText(result.preview_url) ? `<a class="fmdx-btn fmdx-btn-icon" href="${esc(cleanText(result.preview_url))}" target="_blank" rel="noopener" title="Preview what they see (nothing can be signed or paid)"><i class="fas fa-eye"></i></a>` : ''}
          </div>`).join('')}</div>
        <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-send-done>${(globalThis.PlatformLanguage?.htmlText("documents","m_8cb6b086a0e69c","Done") ?? "Done")}</button></div>`;
      body.appendChild(wrap);
      wrap.querySelectorAll('[data-sent-copy]').forEach((button) => button.addEventListener('click', async () => {
        const link = people[Number(button.dataset.sentCopy)]?.link;
        try { await navigator.clipboard.writeText(link); button.innerHTML = '<i class="fas fa-check"></i>'; button.title = 'Copied'; setTimeout(() => { button.innerHTML = '<i class="fas fa-link"></i>'; button.title = 'Copy their link'; }, 1600); }
        catch (error) { window.prompt('Copy this link', link); }
      }));
      wrap.querySelector('[data-send-done]')?.addEventListener('click', () => {
        modal.close();
        // Sent is the end of a document a host started: back to that host (finishDocumentReturn).
        if (state.view === 'editor' && state.doc?.id && state.returnTo?.docId === cleanText(state.doc.id)) closeDocScreen();
      });
      try { wrap.querySelector('[data-send-done]').focus(); } catch (e) {}
    }

    // ---------------------------------------------------------------- boot
    // The first New document's setup can be the agentic one (launch point documents.setup, GP-317): this tab opens it.
    // Registered whether or not the launch library has loaded yet (it takes the queue when it does).
    if (!(embedded && embed.focus === false)) {
      // Generate Proposal is its own setup (GP-317): picked here, it starts the first proposal and asks what it must.
      const opener = (candidate = {}) => !state.destroyed && cleanText(candidate.kind) === 'agentic' && cleanText(candidate.flow_id)
        ? (cleanText(candidate.flow_id) === PROPOSAL_FLOW_ID ? openFirstProposal(PROPOSAL_FLOW_ID) : openAgenticSetup(cleanText(candidate.flow_id))) : false;
      if (typeof window.FirstMateFlowLaunch?.registerOpener === 'function') window.FirstMateFlowLaunch.registerOpener('documents.setup', opener);
      else (window.__fmFlowLaunchOpeners ||= []).push(['documents.setup', opener]);
    }
    loadCatalog();
    // Once the tab has its documents, warm New document's first step so its tray paints at once (FM-572).
    loadDocs().finally(() => setTimeout(() => { if (!state.destroyed && api()) loadPickerData().catch(() => {}); }, 300));
    ensureWorkflowRuntime(); // warm, so the first document opens without waiting on it
    const onWindowResize = () => { if (state.view === 'editor' && !state.destroyed) syncTrayOffset(); };
    window.addEventListener('resize', onWindowResize);

    if (embedded) {
      embed.onReady?.({
        openCreateModal: (prefill = {}, opts = {}) => openCreateModal(objectValue(prefill), { onUploadFiles: typeof opts?.onUploadFiles === 'function' ? opts.onUploadFiles : null, onAddFiles: typeof opts?.onAddFiles === 'function' ? opts.onAddFiles : null, onCreateFolder: typeof opts?.onCreateFolder === 'function' ? opts.onCreateFolder : null, onFinish: typeof opts?.onFinish === 'function' ? opts.onFinish : null }),
        openCreateInline: (host, prefill = {}, opts = {}) => openCreateModal(objectValue(prefill), { inlineHost: host, onClose: opts.onClose }),
        openDocument: (doc, opts = {}) => {
          // Standalone sessions track their documents locally (no server list)
          // so the gallery and adopt-project handoff can see resumed drafts.
          rememberStandaloneDoc(objectValue(doc));
          // opts.onFinish: the person goes back to the host when they leave this document (finishDocumentReturn).
          if (typeof opts?.onFinish === 'function' && objectValue(doc).id) state.returnTo = { onFinish: opts.onFinish, docId: cleanText(objectValue(doc).id), armed: true };
          return openEditor(objectValue(doc));
        },
        startFromTemplate: (templateId, opts = {}) => startFromTemplate(cleanText(templateId), objectValue(opts)),
        // The agentic documents setup, chained into Generate Proposal (GP-317).
        openAgenticSetup: (opts = {}) => openAgenticSetup(cleanText(objectValue(opts).flowId) || 'documents_setup'),
        // A document flow whose project was just picked (GP-512): its draft here, the conversation going on (opts.thread).
        startDocumentFlow: (flowId, opts = {}) => startDocumentFlow(cleanText(flowId), objectValue(opts)),
        // A draft proposal in Generate Proposal (GP-317), or another agentic flow offered for proposals (opts.flowId).
        openProposalBuilder: async (doc, opts = {}) => {
          const record = objectValue(doc);
          if (!record.id) return null;
          const workflowId = firstText(objectValue(record.workflow_ref).workflow_id, record.workflow_id);
          const workflow = workflowId && api().workflows?.get ? await api().workflows.get(orgId(), workflowId).then(normalizeWorkflowRecord).catch(() => null) : null;
          rememberStandaloneDoc(record);
          return openProposalBuilder(record, workflow, cleanText(objectValue(opts).flowId) || PROPOSAL_FLOW_ID);
        },
        openPreview: (doc, options = {}) => openPreview(objectValue(doc), options),
        // The document as it reads, inside the host's own element (the company document viewer, GP-69). Returns { destroy }.
        mountViewer: (host, doc, options = {}) => mountEmbeddedViewer(host, objectValue(doc), objectValue(options)),
        openSendModal: (doc) => openSendModal(objectValue(doc)),
        openPresentation: () => openPresentation(),
        downloadPdf: (doc, button) => downloadPdf(objectValue(doc), button || null),
        duplicateDoc: (doc, button) => duplicateDoc(objectValue(doc), button || null),
        archiveDoc: (doc) => archiveDoc(objectValue(doc)),
        getDocs: () => state.docs,
        getCatalog: () => state.catalog,
        getCurrentDoc: () => (state.view === 'editor' ? state.doc : null),
        isDocScreenOpen: () => state.view === 'editor',
        // The running workflow's step ({ index, count }) and one step back, for a host with its own back history.
        workflowPosition: () => state.workflowHandle?.position?.() || null,
        workflowBack: () => { if (!(state.workflowHandle?.position?.().index > 0)) return false; state.workflowHandle.back(); return true; },
        closeDocScreen: () => closeDocScreen(),
        refresh: () => loadDocs({ silent: true })
      });
    }

    return {
      setActive(active){
        state.active = !!active;
        // Leaving the tab mid-edit must release the focus treatment so other
        // tabs get their left column back.
        const focused = state.view === 'editor';
        if (!active && focused) setEditorFocus(false);
        if (active && focused) setEditorFocus(true);
        syncDetailsTrayHold();
        if (active && state.loaded && state.view === 'list') loadDocs({ silent: true });
      },
      update(){ /* context refreshes handled lazily */ },
      destroy(){
        state.destroyed = true;
        clearTimeout(state.saveTimer);
        window.removeEventListener('resize', onWindowResize);
        if (state.documentFlowSaves) window.removeEventListener('fm:agentic-document:saved', state.documentFlowSaves);
        flushAutosave();
        flushWorkflowWrites();
        try { state.previewCleanup?.(); } catch (e) {}
        modalWatchers.delete(syncBack);
        backHistory?.release();
        try { setEditorFocus(false); } catch (e) {}
        syncDetailsTrayHold();
        closeAgenticViewer();
        destroyWorkflowView();
        destroyEditor();
        root.innerHTML = '';
      }
    };
  }

  runtime.registerApp({
    id: 'project.documents',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"),
    label: (globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"),
    icon: 'fa-file-signature',
    order: 26,
    // Docs-tab consolidation: this app no longer surfaces its own tab. The
    // unified "Docs" tab (apps/docs/project.js) mounts this module hidden via
    // runtime.mount + params.embed and reuses its create wizard + editor.
    // visible:false keeps it out of the tab bar while on-demand mounts work.
    visible: false,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml: '<div data-fmdx-panel style="height:100%"></div>',
    mount: (context = {}) => mountDocumentsTab(context)
  });
})();
