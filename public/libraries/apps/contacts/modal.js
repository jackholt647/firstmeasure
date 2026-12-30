/* public/libraries/apps/contacts/modal.js
 * Contact overview modal and contact-mode project navigation.
 */
(function(){
  if (!window.Portal) return;

  const shellReady=window.FirstMateWindowShell?Promise.resolve():import(new URL('../../window-manager/window-shell.js?v=20261123-gp153-minimized-bars',document.currentScript?.src||location.origin+'/libraries/apps/contacts/modal.js').href);
  const cfg = window.Portal.cfg || {};
  const state = {
    open: false,
    contact: {},
    originalContact: {},
    // Whether state.contact is a record in the contact store (docs/architecture/contacts.md).
    stored: false,
    saved: false,
    projects: [],
    loading: false,
    handle: null,
    addressAutocomplete: null,
    addressAutocompleteInput: null,
    catalog: [],
    trackTimeZones: false,
    relationshipMode: '',
    relationshipType: '',
    relationshipKinds: [],
    relationshipLabel: '',
    relationshipQuery: '',
    relationshipNames: {},
    relationshipContacts: {},
    returnToContact: null,
    mediaTab: false,
    docsTab: false,
    mediaLoading: false,
    todoController: null,
    secondaryPhoneOpen: false,
    // Which views are open (the window shell's panes), and on a phone whether Details shows instead.
    paneIds: [],
    phoneView: 'details'
  };
  // A phone (the window is full screen at the platform's 760px breakpoint).
  const PHONE_QUERY='(max-width:760px)';
  const isPhone=()=>{try{return !!window.matchMedia?.(PHONE_QUERY).matches;}catch(error){return false;}};
  /* On a phone a select opens the platform's dropdown (a listbox beside the field, as in
   * Settings › Reports defaults) instead of the browser's picker. The select stays the
   * source of truth: picking sets its value and fires input and change. The same copy is in
   * the contacts list (app.js), which can load without this file; whichever loads first defines it. */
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
      menu.innerHTML=`${name?`<div class="fm-selmenu-title">${esc(name)}</div>`:''}${search?`<input type="search" autocomplete="off" aria-label="${esc(name||'Search')}" placeholder="${esc(globalThis.PlatformLanguage?.text?.('contacts','select_menu_find','Find')??'Find')}">`:''}<div class="fm-selmenu-list" role="listbox" aria-label="${esc(name)}"></div>`;
      const list=menu.querySelector('.fm-selmenu-list'),input=menu.querySelector('input');
      const draw=()=>{
        const query=(input?.value||'').trim().toLowerCase();
        const shown=options.filter(option=>!query||option.textContent.toLowerCase().includes(query));
        list.innerHTML=shown.map(option=>`<button type="button" class="fm-selmenu-opt" role="option" data-value="${esc(option.value)}" aria-selected="${option.value===select.value}" ${option.disabled?'disabled':''}><span>${esc(option.textContent.trim())}</span>${option.value===select.value?'<i class="fas fa-check" aria-hidden="true"></i>':''}</button>`).join('')||`<div class="fm-selmenu-empty">${esc(globalThis.PlatformLanguage?.text?.('contacts','select_menu_none','Nothing matches.')??'Nothing matches.')}</div>`;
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
  let contactWindow = null;
  let contactShell=null,contactPanes=null,contactTrays=null,contactCamera=null,contactTodoTray=null;
  let saveTimer=null, savePromise=null, revision=0, savedRevision=0;
  let draftMedia=[];
  let openTicket=0;

  function $(selector, root = document){ return root.querySelector(selector); }
  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      if (value && typeof value === 'object') continue;
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }
  function contactRouteId(){ return firstText(state.contact?.id, state.contact?.contact_id); }
  function escapeHtml(value){
    return cleanText(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }
  const phoneLabels=['home','cell','work','other'];
  const timeZones=typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):['America/Los_Angeles','America/Denver','America/Chicago','America/New_York','UTC'];
  function nameParts(contact={}){
    const first=cleanText(contact.first_name),last=cleanText(contact.last_name);
    if(first||last)return {first,last};
    const full=cleanText(contact.name),split=full.lastIndexOf(' ');
    return split>0?{first:full.slice(0,split),last:full.slice(split+1)}:{first:full,last:''};
  }
  function phoneLabelOptions(){
    return `<option value="">Label…</option>${phoneLabels.map(label=>`<option value="${label}">${label[0].toUpperCase()+label.slice(1)}</option>`).join('')}`;
  }
  function formatPhone(value){
    const raw=cleanText(value),digits=raw.replace(/\D/g,'');
    if(raw.startsWith('+') && !(digits.length===11 && digits[0]==='1'))return raw;
    if(digits.length>11)return raw;
    if(digits.length===11 && digits[0]==='1')return `+1 (${digits.slice(1,4)}) ${digits.slice(4,7)}-${digits.slice(7)}`;
    if(digits.length>10)return raw;
    if(digits.length>7)return `(${digits.slice(0,3)}) ${digits.slice(3,6)}${digits.length>6?'-'+digits.slice(6):''}`;
    if(digits.length>3)return `${digits.slice(0,3)}-${digits.slice(3)}`;
    return digits;
  }
  function validPhone(value){
    const phone=cleanText(value),digits=phone.replace(/\D/g,'');
    return !phone || (/^[+\d\s().-]+$/.test(phone) && digits.length>=7 && digits.length<=15);
  }
  function formatPhoneInput(input){
    if(!input)return;
    const before=input.value,position=input.selectionStart ?? before.length;
    const digitOffset=before.slice(0,position).replace(/\D/g,'').length;
    const formatted=formatPhone(before);
    if(formatted===before)return;
    input.value=formatted;
    let cursor=0,digits=0;
    while(cursor<formatted.length && digits<digitOffset){if(/\d/.test(formatted[cursor]))digits++;cursor++;}
    input.setSelectionRange(cursor,cursor);
  }
  function orgId(){
    return firstText(cfg.userOrgId, cfg.orgId, window.__APP?.userOrgId);
  }
  function projectId(project = {}){
    project=project || {};
    return firstText(project.id, project.platform_project_id, project.base_project_id);
  }
  function projectTitle(project = {}){
    return firstText(project.title, project.project_title, project.project_name, project.projectName, project.address, 'Project');
  }
  function contactTitle(contact = {}){
    return firstText(contact.name, contact.email, contact.phone, contact.address, 'New Contact');
  }
  function contactHasLookupIdentity(contact = {}){
    return !!(
      firstText(contact.id, contact.project_id, contact.primary_project_id)
      || (Array.isArray(contact.project_ids) && contact.project_ids.some(cleanText))
    );
  }
  function ensureContactId(contact = {}){
    return firstText(contact.id, contact.contact_id) || `contact_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  function primaryContact(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    const contact = contacts.find((item) => firstText(item?.name, item?.email, item?.phone)) || {};
    const customer = project.customer && typeof project.customer === 'object' && !Array.isArray(project.customer) ? project.customer : {};
    const resident = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    return {
      id: firstText(contact.id, contact.contact_id, project.contact_id, project.primary_contact_id),
      name: firstText(contact.name, project.customer_name, project.customerName, project.primary_contact_name, project.resident_name, project.residentName, typeof project.resident === 'string' ? project.resident : '', customer.name, resident.name),
      first_name:firstText(contact.first_name),last_name:firstText(contact.last_name),time_zone:firstText(contact.time_zone),
      email: firstText(contact.email, project.customer_email, project.primary_contact_email, project.resident_email, project.residentEmail, customer.email, resident.email),
      phone: firstText(contact.phone, project.customer_phone, project.primary_contact_phone, project.resident_phone, project.residentPhone, customer.phone, resident.phone),
      address: firstText(contact.address, contact.default_address, project.contact_address, project.customer_address, project.primary_contact_address, customer.address, resident.address),
      company: firstText(contact.company),
      notes: firstText(contact.notes),
      birthday: firstText(contact.birthday),
      contact_kind: firstText(contact.contact_kind, 'human'),
      profile_media_id: firstText(contact.profile_media_id),
      tags: Array.isArray(contact.tags) ? contact.tags.map(cleanText).filter(Boolean) : [],
      imported_at: firstText(contact.imported_at),
      import_id: firstText(contact.import_id),
      import_source: firstText(contact.import_source),
      custom_field_values: {
        ...(project.contact_custom_field_values && typeof project.contact_custom_field_values === 'object' ? project.contact_custom_field_values : {}),
        ...(contact.custom_field_values && typeof contact.custom_field_values === 'object' ? contact.custom_field_values : {})
      }
    };
  }
  function normalizeContact(contact = {}, fallbackProject = null){
    const projectContact = fallbackProject ? primaryContact(fallbackProject) : {};
    return {
      id: firstText(contact.id, contact.contact_id, projectContact.id),
      project_id: firstText(contact.project_id, fallbackProject && projectId(fallbackProject)),
      project_ids: Array.isArray(contact.project_ids) ? contact.project_ids.map(cleanText).filter(Boolean) : [],
      name: firstText(contact.name, contact.customer_name, projectContact.name),
      first_name:firstText(contact.first_name,projectContact.first_name),last_name:firstText(contact.last_name,projectContact.last_name),time_zone:firstText(contact.time_zone,projectContact.time_zone),
      email: firstText(contact.email, projectContact.email),
      phone: firstText(contact.phone, projectContact.phone),
      address: firstText(contact.address, contact.default_address, contact.contact_address, projectContact.address, fallbackProject?.contact_address, fallbackProject?.customer_address, fallbackProject?.primary_contact_address),
      company: firstText(contact.company, projectContact.company),
      notes: firstText(contact.notes, projectContact.notes),
      birthday: firstText(contact.birthday, projectContact.birthday),
      contact_kind: firstText(contact.contact_kind, projectContact.contact_kind, 'human'),
      profile_media_id: firstText(contact.profile_media_id, projectContact.profile_media_id),
      tags: Array.isArray(contact.tags) && contact.tags.length
        ? contact.tags.map(cleanText).filter(Boolean)
        : (Array.isArray(projectContact.tags) ? projectContact.tags : []),
      imported_at: firstText(contact.imported_at, projectContact.imported_at),
      import_id: firstText(contact.import_id, projectContact.import_id),
      import_source: firstText(contact.import_source, projectContact.import_source),
      custom_field_values: {
        ...(fallbackProject?.contact_custom_field_values && typeof fallbackProject.contact_custom_field_values === 'object' ? fallbackProject.contact_custom_field_values : {}),
        ...(projectContact.custom_field_values && typeof projectContact.custom_field_values === 'object' ? projectContact.custom_field_values : {}),
        ...(contact.custom_field_values && typeof contact.custom_field_values === 'object' ? contact.custom_field_values : {})
      }
    };
  }
  function contactTokens(contact = {}){
    return {
      ids: [contact.project_id, contact.primary_project_id, ...(Array.isArray(contact.project_ids) ? contact.project_ids : [])].map(cleanText).filter(Boolean),
      contactId: firstText(contact.id, contact.contact_id)
    };
  }
  function contactSemanticKey(contact = {}){
    const email = cleanText(contact.email).toLowerCase();
    if (email) return `email:${email}`;
    const phone = cleanText(contact.phone).replace(/\D+/g, '');
    if (phone.length >= 7) return `phone:${phone}`;
    const name = cleanText(contact.name).toLowerCase().replace(/\s+/g, ' ');
    return name ? `name:${name}` : '';
  }
  function contactHasContent(contact = {}){
    return !!firstText(contact.name, contact.email, contact.phone, contact.address, contact.default_address);
  }
  function projectContactTokens(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    const aliases = [primaryContact(project), ...contacts];
    return aliases.map((contact) => ({
      id: firstText(contact?.id, contact?.contact_id)
    })).filter((contact) => contact.id);
  }
  function contactMatchesProject(contact = {}, project = {}){
    const tokens = contactTokens(contact);
    const id = projectId(project);
    if (id && tokens.ids.includes(id)) return true;
    const projectContactIds = [
      project.contact_id,
      project.primary_contact_id,
      ...(Array.isArray(project.contact_ids) ? project.contact_ids : [])
    ].map(cleanText).filter(Boolean);
    if (tokens.contactId && projectContactIds.includes(tokens.contactId)) return true;
    return projectContactTokens(project).some((row) => tokens.contactId && row.id && tokens.contactId === row.id);
  }
  function dedupeProjects(projects = []){
    const out = [];
    const seen = new Set();
    projects.forEach((project) => {
      if (!project || typeof project !== 'object') return;
      const id = projectId(project);
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ ...project, id });
    });
    return out;
  }
  function visibleProjects(projects = state.projects){
    return dedupeProjects(projects);
  }
  function projectFromDocument(doc = {}){
    const data = doc?.data && typeof doc.data === 'object' ? doc.data : {};
    const id = firstText(data.platform_project_id, data.base_project_id, data.id, doc.id);
    return id ? { ...data, id, platform_project_id: firstText(data.platform_project_id, id), base_project_id: firstText(data.base_project_id, id) } : null;
  }
  async function loadContactProjectSummaries(contact = {}){
    const oid = orgId();
    if (!oid || !window.PlatformAPI?.projects?.listForContact) return [];
    const result = await window.PlatformAPI.projects.listForContact(oid, contact);
    return (result.documents || []).map(projectFromDocument).filter(Boolean);
  }
  async function loadAllProjects(){
    const cached = (window.Portal.ProjectStore?.cachedIds?.() || [])
      .map((id) => window.Portal.ProjectStore?.get?.(id))
      .filter(Boolean);
    const oid = orgId();
    if (!oid || !window.PlatformAPI?.projects?.list) return dedupeProjects(cached);
    const result = await window.PlatformAPI.projects.list(oid).catch(() => ({ documents: [] }));
    const remote = (result.documents || []).map(projectFromDocument).filter(Boolean);
    remote.forEach((project) => window.Portal.ProjectStore?.cache?.(project));
    return dedupeProjects([...cached, ...remote]);
  }
  async function loadContactProjects(contact, provided = [], options = {}){
    const providedProjects = Array.isArray(provided) ? provided : [];
    if (options.complete && providedProjects.length) return dedupeProjects(providedProjects);
    let remote = [];
    try {
      remote = await loadContactProjectSummaries(contact);
    } catch (error) {
      remote = [];
    }
    if (!remote.length && !providedProjects.length) remote = await loadAllProjects();
    const source = dedupeProjects([...providedProjects, ...remote]);
    const matches = source.filter((project) => contactMatchesProject(contact, project));
    return dedupeProjects(matches);
  }
  function injectCSS(){
    if (document.getElementById('fm-contact-modal-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-contact-modal-css';
    style.textContent = `
      .fm-contact-overlay{position:fixed;inset:0;z-index:2147483100;background:rgba(11,16,24,.58);backdrop-filter:blur(8px);display:none;align-items:center;justify-content:center;opacity:0;transition:opacity .22s ease}
      .fm-contact-overlay.active{display:flex;opacity:1}
      #fmContactGallery[hidden],#fmContactProjects[hidden],#fmContactNewProject[hidden],#fmContactProjectCount[hidden]{display:none!important}#fmContactCustomFields{display:contents}.fm-contact-fields{align-content:start;grid-auto-rows:max-content}.fm-contact-profile{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:16px}.fm-contact-profile-image{width:100px;height:100px;object-fit:cover;border-radius:10px}.fm-contact-tabs{display:flex;gap:8px;padding:0 18px;margin-bottom:12px}#fmContactGallery{min-width:0;overflow:auto;flex:1;padding:0 18px 18px}
      .fm-contact-win{width:min(1480px,94vw);height:min(940px,90vh);background:#fff;box-shadow:0 36px 120px rgba(15,23,42,.28);overflow:hidden;display:flex;flex-direction:column;position:relative}
       .fm-contact-window-header{min-height:36px;border-bottom:1px solid rgba(15,23,42,.10);background:#fff;flex:0 0 auto}
      .fm-contact-window-identity{display:flex;align-items:center;gap:9px;min-width:0;flex:1;padding:0 16px;color:#101828;font-size:13px;font-weight:1000}
      .fm-contact-window-identity i,.fm-contact-title-icon{color:var(--primary-readable,var(--primary,#d93025));flex:0 0 auto}
      .fm-contact-window-identity span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-contact-content{display:flex;flex:1;min-height:0;min-width:0}
      /* GP-285: the photo is a round avatar with Remove as a badge on it. GP-552: it sits at the left of the details' first row with
         first and last name stacked beside it, and every other field underneath. */
      .fm-contact-head{display:flex;align-items:center;gap:14px;margin:2px 0 6px}.fm-contact-head>.fm-contact-name-fields{flex:1 1 auto;min-width:0;grid-template-columns:minmax(0,1fr)}
      /* GP-556: the profile photo cropper (a modal dialog over the contact window; the frame and dimming are drawn on the canvas). */
      .fm-contact-crop{width:min(460px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 24px);box-sizing:border-box;padding:20px;border:0;border-radius:16px;background:#fff;color:#101828;box-shadow:0 30px 90px rgba(15,23,42,.35);overflow:auto;font-family:inherit}
      .fm-contact-crop::backdrop{background:rgba(11,16,24,.58)}
      .fm-contact-crop-title{margin:0 0 14px;font-size:18px;font-weight:700}
      .fm-contact-crop-stage{position:relative;width:100%;aspect-ratio:1/1;border-radius:12px;overflow:hidden;background:#101828}
      .fm-contact-crop-stage canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab;outline:none;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
      .fm-contact-crop-stage canvas.dragging{cursor:grabbing}.fm-contact-crop-stage canvas.keyboard:focus{outline:3px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:-3px}
      .fm-contact-crop-hint{margin:8px 0 0;text-align:center;color:#667085;font-size:12px}
      .fm-contact-crop-zoom{display:flex;align-items:center;gap:10px;margin:12px 0 16px}.fm-contact-crop-zoom input{flex:1;min-width:0;accent-color:var(--primary,#d93025)}
      .fm-contact-crop-zoom button{width:32px;height:32px;flex:none;border:0;border-radius:50%;background:#f2f4f7;color:#475467;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}.fm-contact-crop-zoom button:hover{background:#eaecf0}
      .fm-contact-crop-actions{display:flex;align-items:center;gap:8px}.fm-contact-crop-actions>span{flex:1}.fm-contact-crop-actions .fm-contact-btn{min-height:38px;padding:0 14px;font-size:12px}
      .fm-contact-crop button:disabled{opacity:.55;cursor:default}
      @media(max-width:760px){.fm-contact-crop{padding:16px}.fm-contact-crop-actions .fm-contact-btn{min-height:44px;flex:1 1 0}.fm-contact-crop-actions>span{display:none}.fm-contact-crop-zoom button{width:40px;height:40px}}
      .fm-contact-photo-wrap{position:relative;flex:none}.fm-contact-photo-wrap>[data-contact-waiting]{position:absolute;left:-2px;bottom:2px}
      .fm-contact-photo-tile{width:120px;height:120px;border:1px dashed #cfd5df;border-radius:50%;background:#f8fafc;color:#667085;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;cursor:pointer;padding:0;overflow:hidden;font:inherit;font-size:12px}.fm-contact-photo-tile:has(>img){border-style:solid;border-color:#eaecf0}.fm-contact-photo-tile img{width:100%;height:100%;object-fit:cover}.fm-contact-photo-remove{position:absolute;right:-2px;bottom:2px;display:grid;place-items:center;width:30px;height:30px;padding:0;border:1px solid #e4e7ec;border-radius:50%;background:#fff;color:#667085;font-size:12px;cursor:pointer;box-shadow:0 1px 3px rgba(16,24,40,.12)}.fm-contact-photo-remove:hover{background:#fef3f2;color:#b42318}.fm-contact-tabs{padding:12px 20px;margin:0;gap:8px;flex:0 0 auto;background:#fff;border-bottom:1px solid #eaecf0}.fm-contact-tabs .fm-contact-btn.primary{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));box-shadow:none}.fm-contact-tabs>button{display:inline-flex;align-items:center;gap:6px}.fm-contact-tabs .fm-contact-btn{border-radius:9px;height:36px;flex:0 0 auto}.fm-contact-profile{margin:0;flex:none;flex-wrap:nowrap;justify-content:flex-start}.fm-contact-actions .fm-contact-btn{flex:1}.fm-contact-fields{flex:1 1 auto}.fm-contact-left{width:min(420px,42%);min-height:0;border-right:1px solid rgba(15,23,42,.08);padding:14px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;background:#fff;overflow:hidden}
      .fm-contact-right{flex:1;min-width:0;background:#f8fafc;display:flex;flex-direction:column;position:relative}
      .fm-contact-right .fm-shell-pane{padding:18px;box-sizing:border-box}
      #fmContactGallery{padding:0;min-height:0}
      .fm-contact-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
      .fm-contact-kicker{font-size:10px;font-weight:1000;color:#667085;letter-spacing:.08em;text-transform:uppercase}
      .fm-contact-title-line{display:flex;align-items:center;gap:9px;min-width:0}
      .fm-contact-title{margin:2px 0 0;font-size:20px;font-weight:1000;color:#101828;letter-spacing:0;line-height:1.15;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
       .fm-contact-close{position:absolute;top:0;right:5px;z-index:2;width:34px;height:34px;border-radius:10px;border:1px solid rgba(15,23,42,.10);background:#fff;color:#475467;display:flex;align-items:center;justify-content:center;cursor:pointer}
      .fm-contact-close:hover{color:#101828;background:#f8fafc}
      .fm-contact-fields{display:grid;flex:0 1 auto;min-height:0;gap:6px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:2px}
       .fm-contact-name-fields{display:grid;grid-template-columns:1fr 1fr;gap:6px}.fm-contact-relationship-actions{display:flex;gap:6px;flex-wrap:wrap}#fmContactTimeZoneField[hidden]{display:none!important}.fm-contact-relationship-match{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:850}.fm-contact-relationship-match button{border:0;background:none;color:#b42318;cursor:pointer}
      .fm-contact-relationship-match{align-items:flex-start;border:1px solid #e4e7ec;border-radius:9px;padding:9px;background:#fff;margin:5px 0}.fm-contact-relationship-details{display:grid;gap:4px;min-width:0;flex:1}.fm-contact-relationship-details strong{font-size:12px;color:#101828}.fm-contact-relationship-details span{font-weight:650;color:#667085;overflow-wrap:anywhere}.fm-contact-relationship-match .fm-contact-relationship-open{color:var(--primary-readable,var(--primary,#d93025));font-weight:900;padding:0;text-align:left}.fm-contact-relationship-match .fm-contact-relationship-remove{color:#b42318;font-size:10px}
      /* GP-510: the relationship picker is a dropdown over the details (and Call/Text/Email), anchored under its button. */
      .fm-contact-left{position:relative}
      .fm-contact-relationship-actions .fm-contact-btn i{font-size:10px}.fm-contact-relationship-actions .fm-contact-btn[aria-expanded="true"]{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.06)}
      .fm-contact-rel-pop{position:absolute;z-index:30;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;padding:10px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 18px 44px rgba(16,24,40,.2),0 2px 6px rgba(16,24,40,.06);overflow:hidden;transform-origin:var(--fm-rel-origin,50%) top;animation:fm-rel-pop-in .2s cubic-bezier(.2,.9,.3,1.15) both}
      .fm-contact-rel-pop[data-side="above"]{transform-origin:var(--fm-rel-origin,50%) bottom}
      .fm-contact-rel-pop.closing{animation:fm-rel-pop-out .14s ease-in both;pointer-events:none}
      @keyframes fm-rel-pop-in{from{opacity:0;transform:translateY(-6px) scale(.92)}to{opacity:1;transform:none}}
      @keyframes fm-rel-pop-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(-4px) scale(.9)}}
      .fm-contact-rel-pop-head{display:flex;align-items:center;gap:6px;min-height:28px}.fm-contact-rel-pop-head strong{flex:1;min-width:0;font-size:13px;font-weight:900;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-contact-rel-pop-icon{display:grid;place-items:center;width:28px;height:28px;flex:none;padding:0;border:0;border-radius:8px;background:none;color:#667085;font-size:13px;cursor:pointer}.fm-contact-rel-pop-icon:hover{background:#f2f4f7;color:#101828}
      .fm-contact-rel-pop-row{display:flex;gap:6px;align-items:stretch}.fm-contact-rel-pop-search{position:relative;flex:1;min-width:0}.fm-contact-rel-pop-search i{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:#98a2b3;font-size:12px;pointer-events:none}.fm-contact-rel-pop-search .fm-contact-input{width:100%;padding-left:31px;box-sizing:border-box}
      .fm-contact-rel-pop-row .fm-contact-btn{flex:none;white-space:nowrap}
      .fm-contact-rel-pop-results{display:flex;flex-direction:column;gap:1px;min-height:0;max-height:240px;overflow-y:auto;overscroll-behavior:contain;margin:0 -4px}
      .fm-contact-rel-pop-option{display:flex;align-items:center;gap:9px;width:100%;min-height:36px;box-sizing:border-box;padding:6px 10px;border:0;border-radius:8px;background:none;color:#101828;font:inherit;font-size:12px;font-weight:700;text-align:left;cursor:pointer}.fm-contact-rel-pop-option i{width:14px;color:#98a2b3;font-size:11px;text-align:center}.fm-contact-rel-pop-option span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-contact-rel-pop-option:hover,.fm-contact-rel-pop-option.active{background:#f2f4f7}
      .fm-contact-rel-pop-empty{padding:8px 10px;color:#98a2b3;font-size:12px;font-weight:650}
      /* GP-529: the kind filter beside the X: a small chip naming what is listed, opening People / Businesses checks. */
      .fm-contact-rel-pop-head{position:relative}.fm-contact-rel-pop-filter{display:inline-flex;align-items:center;gap:5px;flex:none;height:26px;padding:0 8px;border:1px solid #e4e7ec;border-radius:999px;background:#fff;color:#475467;font:inherit;font-size:11px;font-weight:800;cursor:pointer}.fm-contact-rel-pop-filter i{font-size:9px;color:#98a2b3}.fm-contact-rel-pop-filter:hover,.fm-contact-rel-pop-filter[aria-expanded="true"]{border-color:#d0d5dd;background:#f9fafb;color:#101828}
      .fm-contact-rel-pop-kinds{position:absolute;top:calc(100% + 4px);right:30px;z-index:2;display:grid;min-width:150px;padding:4px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;box-shadow:0 10px 28px rgba(16,24,40,.16)}.fm-contact-rel-pop-kinds[hidden]{display:none}
      .fm-contact-rel-pop-kinds button{display:flex;align-items:center;gap:8px;min-height:32px;padding:4px 8px;border:0;border-radius:7px;background:none;color:#101828;font:inherit;font-size:12px;font-weight:700;text-align:left;cursor:pointer}.fm-contact-rel-pop-kinds button:hover{background:#f2f4f7}.fm-contact-rel-pop-kinds button>i:first-child{width:14px;color:#98a2b3;font-size:11px;text-align:center}.fm-contact-rel-pop-kinds span{flex:1}.fm-contact-rel-pop-check{font-size:10px;color:var(--primary-readable,var(--primary,#d93025));visibility:hidden}.fm-contact-rel-pop-kinds [aria-checked="true"] .fm-contact-rel-pop-check{visibility:visible}
      .fm-contact-rel-pop-link{padding:0;border:0;background:none;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-weight:850;cursor:pointer}
      .fm-contact-relationship-open i{margin-right:5px;font-size:10px;color:#98a2b3}
      .fm-contact-rel-pop-body{display:grid;gap:7px;min-height:0;overflow-y:auto;overscroll-behavior:contain}.fm-contact-rel-pop label{display:grid;gap:3px;font-size:10px;font-weight:900;color:#667085}.fm-contact-rel-pop .fm-contact-name-fields{gap:6px}
      .fm-contact-rel-pop .fm-contact-input.invalid{border-color:#d92d20;box-shadow:0 0 0 3px rgba(217,45,32,.12)}
      @media(prefers-reduced-motion:reduce){.fm-contact-rel-pop,.fm-contact-rel-pop.closing{animation:none}}
      .fm-contact-right [data-contact-pane="media"]{position:relative;--fm-safe-bottom:0px}
      .fm-contact-docs.fm-docs-wrap{display:flex;flex:1 1 auto;min-height:0;height:100%;gap:0}.fm-contact-right .fm-shell-pane[data-contact-pane="docs"]:has(>.fm-docs-wrap){padding:0}
      .fm-contact-docs{display:grid;align-content:start;gap:12px;min-height:100%;padding-bottom:20px}.fm-contact-docs-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.fm-contact-docs-head h3{font-size:15px;margin:0}.fm-contact-doc-list{display:grid;align-content:start;gap:8px}.fm-contact-doc{display:flex;align-items:center;gap:10px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:12px;color:#344054;text-decoration:none}.fm-contact-doc:hover{border-color:var(--primary,#d93025)}.fm-contact-doc span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-contact-doc small{margin-left:auto;color:#667085;white-space:nowrap}
      #fmContactBackContact[hidden]{display:none!important}
      .fm-contact-field{display:grid;gap:3px}
      .fm-contact-field label{font-size:10px;font-weight:1000;color:#667085;letter-spacing:.06em;text-transform:uppercase}
      .fm-contact-input{width:100%;box-sizing:border-box;border:1px solid rgba(15,23,42,.14);border-radius:9px;min-height:34px;padding:6px 9px;font-size:12px;font-weight:850;color:#101828;outline:none}
      .fm-contact-input:focus{border-color:rgba(var(--primary-rgb,217,48,37),.55);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.10)}
      .fm-contact-phone-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}.fm-contact-phone-heading label{margin:0}.fm-contact-phone-add{border:0;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:900;cursor:pointer;padding:2px 0}.fm-contact-phone-controls{display:grid;grid-template-columns:minmax(0,1fr) 100px;gap:6px}.fm-contact-phone-actions{display:flex;gap:8px}.fm-contact-phone-actions button{border:0;background:transparent;color:#667085;font:inherit;font-size:11px;font-weight:850;cursor:pointer;padding:2px 0}.fm-contact-phone-actions button:hover{color:var(--primary-readable,var(--primary,#d93025))}#fmContactSecondaryField[hidden],#fmContactAddPhone[hidden]{display:none!important}
      .pac-container{z-index:2147483600!important}
      .fm-contact-actions{display:flex;flex:0 0 auto;gap:8px}
      .fm-contact-actions .fm-contact-btn{flex:1 1 0}
      .fm-contact-btn{border:1px solid rgba(15,23,42,.12);border-radius:10px;background:#fff;color:#344054;min-height:36px;padding:0 11px;font-size:11px;font-weight:1000;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px}
      .fm-contact-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-contact-btn:disabled{opacity:.58;cursor:not-allowed}
      .fm-contact-meta{flex:0 0 auto;font-size:11px;font-weight:850;color:#667085;line-height:1.3;min-height:14px}
      .fm-contact-right-head{height:64px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 20px;border-bottom:1px solid rgba(15,23,42,.08);background:#fff}
      .fm-contact-right-title{font-size:14px;font-weight:1000;color:#101828}
      .fm-contact-count{font-size:12px;font-weight:900;color:#667085}
      .fm-contact-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .fm-contact-required{display:none;font-size:10px;font-weight:1000;color:#b42318;letter-spacing:0;text-transform:none}
      .fm-contact-field.required .fm-contact-required{display:inline}
      .fm-contact-field.required .fm-contact-input{border-color:#d92d20;background:#fff5f4;box-shadow:0 0 0 4px rgba(217,45,32,.12)}
      .fm-contact-projects{padding:0 0 66px;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
      .fm-contact-project{border:1px solid rgba(15,23,42,.10);border-radius:8px;background:#fff;min-height:116px;padding:14px;text-align:left;cursor:pointer;box-shadow:0 12px 28px rgba(15,23,42,.06);display:flex;flex-direction:column;gap:8px}
      .fm-contact-project:hover{border-color:rgba(var(--primary-rgb,217,48,37),.28);box-shadow:0 16px 34px rgba(15,23,42,.10);transform:translateY(-1px)}
      .fm-contact-project strong{font-size:14px;font-weight:1000;color:#101828;line-height:1.25}
      .fm-contact-project span{font-size:12px;font-weight:850;color:#667085;line-height:1.35}
      .fm-contact-project small{margin-top:auto;font-size:11px;font-weight:1000;color:#98a2b3;text-transform:uppercase;letter-spacing:.04em}
      .fm-contact-empty{grid-column:1/-1;align-self:start;border:1px dashed rgba(15,23,42,.16);border-radius:8px;background:#fff;padding:28px;text-align:center;color:#667085;font-size:13px;font-weight:900}
      .fm-contact-new-project{position:absolute;right:22px;bottom:22px;z-index:4;border:0;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);min-height:46px;padding:0 17px;box-shadow:0 18px 34px rgba(var(--primary-rgb,217,48,37),.26),0 14px 32px rgba(15,23,42,.14);display:inline-flex;align-items:center;justify-content:center;gap:9px;font-size:13px;font-weight:1000;cursor:pointer}
      .fm-contact-new-project:hover{filter:brightness(.96);transform:translateY(-1px)}
      .fm-contact-tags{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
      .fm-contact-tag{display:inline-flex;align-items:center;gap:5px;border:1px solid #e4e7ec;border-radius:999px;background:#f8fafc;color:#344054;font-size:10px;font-weight:900;padding:3px 7px;line-height:1.2}
      .fm-contact-tag button{border:0;background:none;color:#98a2b3;cursor:pointer;padding:0;margin:0;display:inline-flex;align-items:center;font-size:10px;line-height:1}
      .fm-contact-tag button:hover{color:#b42318}
      .fm-contact-tag-input{border:1px dashed rgba(15,23,42,.18);border-radius:999px;background:#fff;min-width:82px;flex:0 1 auto;box-sizing:border-box;font-size:10px;font-weight:900;color:#101828;padding:3px 8px;outline:none}
      .fm-contact-tag-input:focus{border-color:rgba(var(--primary-rgb,217,48,37),.45);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}
      .fm-contact-import-meta{font-size:11px;font-weight:850;color:#98a2b3}
      .fm-contact-todos{display:flex;flex:1 1 180px;min-height:120px;flex-direction:column;gap:4px;overflow:hidden}
      .fm-contact-todos[hidden]{display:none}
      .fm-contact-todos>label{flex:0 0 auto;font-size:10px;font-weight:1000;color:#667085;letter-spacing:.06em;text-transform:uppercase}
      #fmContactTodoList{flex:1 1 auto;min-height:0;overflow:hidden}
      .fm-contact-overlay.window-managed .fm-contact-close{display:none}
      .fm-contact-overlay.window-managed .fm-window-controls{height:100%;gap:0}
      .fm-contact-overlay.window-managed .fm-window-controls button{height:100%;min-height:48px;width:34px;border-radius:0;border-left:1px solid #e4e7ec}
      .fm-contact-overlay.window-managed .fm-window-controls button[aria-pressed="true"]{background:#e4e7ec;color:#101828}
      .fm-contact-overlay.window-managed:not([data-window-mode="modal"]):not([data-window-mode="fullscreen"]){background:transparent;backdrop-filter:none;pointer-events:none}
      .fm-contact-overlay.window-managed .fm-contact-win{pointer-events:auto;transition:none}
      .fm-contact-overlay.window-managed .fm-contact-win[data-window="full"],.fm-contact-overlay.window-managed .fm-contact-win[data-window="fullscreen"]{border-radius:0}
      .fm-contact-overlay.window-managed .fm-contact-win[data-window="minimized"] .fm-contact-content{display:none}
      .fm-contact-overlay.window-managed .fm-contact-win[data-window="minimized"]{padding:0}
      /* The minimized bar itself is the shared one (window-shell.js, window-manager.js; GP-153): no sizes of its own here. */
      @media(max-width:760px){
        .fm-contact-win{width:100vw;height:100vh;border-radius:0}
        .fm-contact-content{flex-direction:column}
        .fm-contact-left{width:100%;height:52vh;border-right:0;border-bottom:1px solid rgba(15,23,42,.08)}
        .fm-contact-right .fm-shell-pane{padding:12px}
        .fm-contact-projects{grid-template-columns:1fr;padding:0 0 66px}
        .fm-contact-overlay.window-managed .fm-window-controls button{width:28px;min-height:39px}
      }
      /* Phone (the window is full screen): one scrolling column, thumb-sized fields and a fixed action bar; secondary actions sit in More. */
      @media(max-width:760px){
        .fm-contact-content{overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding-bottom:calc(53px + var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)))}
        .fm-contact-left{height:auto;flex:0 0 auto;overflow:visible;padding:14px 16px 16px;gap:10px}
        .fm-contact-fields{overflow:visible;padding-right:0;gap:10px;scrollbar-gutter:auto}
        .fm-contact-right{flex:1 0 auto;min-height:280px}
        .fm-contact-head{margin:4px 0 4px;gap:16px}
        .fm-contact-photo-tile,.fm-contact-profile-image{width:128px;height:128px;border-radius:50%}
        .fm-contact-photo-remove{width:36px;height:36px;font-size:14px}
        /* The window manager sizes the full-screen window to the whole-pixel innerWidth; a WebView a fraction wider showed
           the dark backdrop as a line down the right edge (GP-285). A white edge covers the fraction. */
        .fm-contact-overlay .fm-contact-win[data-window-mobile="true"]:not([data-window="minimized"]){box-shadow:0 0 0 2px #fff}
        .fm-contact-field label{font-size:11px}
        .fm-contact-input{min-height:46px;font-size:16px;font-weight:700;border-radius:12px;padding:8px 12px}
        .fm-contact-phone-controls{grid-template-columns:minmax(0,1fr) 112px}
        .fm-contact-phone-add,.fm-contact-phone-actions button{min-height:32px;font-size:13px}
        .fm-contact-tag{font-size:12px;padding:5px 10px}
        .fm-contact-tag-input{min-height:34px;font-size:14px}
        .fm-contact-relationship-actions .fm-contact-btn{flex:1 1 0;min-height:42px;border-radius:12px;font-size:13px;font-weight:800}
        .fm-contact-rel-pop{border-radius:14px;padding:12px}.fm-contact-rel-pop-option{min-height:44px;font-size:15px}.fm-contact-rel-pop-row .fm-contact-btn{min-height:46px;border-radius:12px;font-size:13px}.fm-contact-rel-pop-head strong{font-size:15px}.fm-contact-rel-pop-filter{height:32px;padding:0 11px;font-size:13px}.fm-contact-rel-pop-kinds button{min-height:44px;font-size:15px}.fm-contact-rel-pop-icon{width:36px;height:36px;font-size:16px}
        /* The footer bar is the project window's (project-trays.js, footer placement): grey icons in a pill over a small label. */
        .fm-contact-actions{position:fixed;left:0;right:0;bottom:0;z-index:6;display:flex;align-items:stretch;justify-content:space-around;gap:0;margin:0;padding:0 6px var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px));background:#fff;border-top:1px solid #e4e7ec;box-shadow:0 -1px 2px #1018280a}
        .fm-contact-actions .fm-contact-btn{position:relative;flex:1 1 0;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;max-width:112px;height:52px;min-height:52px;margin:0;padding:5px 2px 4px;border:0;border-radius:0;background:none;color:#667085;font-size:10.5px;line-height:13px;font-weight:600;letter-spacing:0;-webkit-tap-highlight-color:transparent;transition:color .18s ease}
        .fm-contact-actions .fm-contact-btn i{display:grid;place-items:center;width:48px;height:26px;border-radius:999px;font-size:16px;line-height:1;transition:background .2s ease,color .2s ease,transform .12s ease}
        .fm-contact-actions .fm-contact-btn span{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .fm-contact-actions .fm-contact-btn:active:not(:disabled){color:var(--primary-readable,var(--primary,#d93025))}
        .fm-contact-actions .fm-contact-btn:active:not(:disabled) i{transform:scale(.94);background:rgba(var(--primary-rgb,217,48,37),.13)}
        .fm-contact-actions .fm-contact-btn:focus-visible{outline:none}.fm-contact-actions .fm-contact-btn:focus-visible i{outline:2px solid var(--primary,#d93025);outline-offset:1px}
        .fm-contact-actions .fm-contact-btn:disabled{color:#c4cad4;opacity:1}
        .fm-contact-new-project{right:16px;bottom:16px}
        .fm-contact-projects{padding:0 0 76px}
        .fm-contact-project{min-height:0;padding:14px 16px;border-radius:14px;box-shadow:0 1px 2px rgba(16,24,40,.05)}
        .fm-contact-project:active{transform:scale(.985)}
      }
      /* Phone: Details is a tab like the others, so each tab shows only its own content. The
         Call/Text/Email bar stays along the bottom in every tab. */
      .fm-contact-details-tab{display:none!important}
      /* A view the person does not have, or unpinned and not open (GP-336), is not a tab on any device. */
      .fm-contact-overlay .fm-contact-win .fm-contact-tabs.fm-shell-tabs>button[hidden]{display:none!important}
      @media(max-width:760px){
        .fm-contact-overlay .fm-contact-details-tab{display:flex!important}
        .fm-contact-overlay[data-contact-view="details"] .fm-contact-right{display:none}
        .fm-contact-overlay[data-contact-view="details"] .fm-contact-content{background:#fff}
        .fm-contact-overlay[data-contact-view="details"] .fm-contact-left{border-bottom:0}
        .fm-contact-overlay[data-contact-view="pane"] .fm-contact-left{padding:0;border-bottom:0}
        .fm-contact-overlay[data-contact-view="pane"] .fm-contact-left>:not(.fm-contact-actions){display:none!important}
        .fm-contact-overlay[data-contact-view="pane"] .fm-contact-content{overflow:hidden}
        .fm-contact-overlay[data-contact-view="pane"] .fm-contact-right{flex:1 1 auto;min-height:0}
        .fm-contact-overlay[data-contact-view="pane"] .fm-contact-projects{flex:1 1 auto;min-height:0;align-content:start}
        .fm-contact-overlay .fm-contact-right .fm-shell-pane:is([data-contact-pane="media"],[data-contact-pane="docs"]){padding:0}
        .fm-contact-tag-input{height:40px;padding:0 14px}
      }
      @media(prefers-reduced-motion:reduce){.fm-contact-actions .fm-contact-btn,.fm-contact-actions .fm-contact-btn i{transition:none}}
    `;
    document.head.appendChild(style);
  }
  function syncContactWindowModalRegistration(){
    state.handle?.unregister?.();
    state.handle = null;
    const overlay = $('#fmContactOverlay');
    const mode = contactWindow?.state.mode || 'modal';
    if (overlay && contactWindow) {
      const parent = ['modal','fullscreen'].includes(mode) ? document.body : (document.querySelector('main.main') || document.querySelector('.main'));
      if (parent && overlay.parentElement !== parent) parent.append(overlay);
    }
    if (overlay?.classList.contains('active') && ['modal','fullscreen'].includes(mode)) {
      state.handle = window.Portal?.modals?.register?.(overlay, {
        id:'contact-modal', closeOnEscape:true, closeOnBackdrop:false, onClose:close
      }) || null;
    }
  }
  function ensureContactWindow(overlay){
    if (contactWindow || !window.FirstMateWindows) return;
    const element = overlay?.querySelector('.fm-contact-win');
    const host = document.querySelector('main.main') || document.querySelector('.main');
    if (!element || !host) return;
    contactWindow = window.FirstMateWindows.attach({
      element, host, stackElement:overlay, menuHost:overlay,
      header:element.querySelector('.fm-contact-window-header'),
      controlsHost:element.querySelector('.r-window-bar-actions'),
      title:element.querySelector('.fm-contact-window-identity'),
      contentTarget:document.getElementById('mainPanels'),
      customChrome:true, titleMenu:false, presentationModes:true, mobileFullscreen:true, viewportCoordinates:true, nativeModalLayout:true,
      name:'contact', label:'Contact', mode:'modal', width:1100, height:760,
      dockWidth:760, minWidth:360, minimizedHeight:32,
      topInset:() => document.getElementById('platformTopbar')?.offsetHeight || 0,
      onClose:() => close(),
      // Minimized, the bar shows the name and its tooltip adds the address (GP-153), as a project's does.
      minimizedTooltip:() => ({name:$('#fmContactWindowTitle')?.textContent, detail:cleanText(state.contact?.address) || cleanText($('#fmContactAddress')?.value)}),
      // A reload keeps the open contact's window where it was (GP-148).
      restoreKey:() => state.open && contactRouteId() ? 'contact:' + contactRouteId() : '',
      onChange:({mode}) => {
        overlay.dataset.windowMode = mode;
        syncContactWindowModalRegistration();
      }
    });
    overlay.classList.add('window-managed');
    overlay.dataset.windowMode = contactWindow.state.mode;
    contactWindow.setVisible(false);
  }
  function ensureContactShell(overlay){
    if(contactShell)return;
    const element=overlay.querySelector('.fm-contact-win'),right=element.querySelector('.fm-contact-right');
    const projects=document.createElement('section'),media=document.createElement('section'),docs=document.createElement('section'),container=document.createElement('div');
    projects.dataset.contactPane='projects';media.dataset.contactPane='media';docs.dataset.contactPane='docs';
    projects.append($('#fmContactProjects'),$('#fmContactNewProject'));media.append($('#fmContactGallery'));docs.append($('#fmContactDocs'));right.append(container);
    contactPanes=window.FirstMateWindowShell.localPanes({container,definitions:[{tab:'projects',element:projects},{tab:'media',element:media},{tab:'docs',element:docs}],onChange:ids=>{
      const wasMediaVisible=state.mediaTab;
      const wasDocsVisible=state.docsTab;
      state.mediaTab=ids.includes('media');
      state.docsTab=ids.includes('docs');
      state.paneIds=[...ids];
      $('#fmContactGallery').hidden=!state.mediaTab;$('#fmContactProjects').hidden=!ids.includes('projects');$('#fmContactNewProject').hidden=!ids.includes('projects');
      syncContactTabs();
      if(state.mediaTab&&!wasMediaVisible)void mountContactGallery();
      if(state.docsTab&&!wasDocsVisible)void mountContactDocs();
      syncExtraViews();
    }});
    for(const view of extraViews.values())attachExtraView(view);
    const header=element.querySelector('.fm-contact-window-header');
    contactTrays=window.FirstMateWindowShell.trayHost({container:element.querySelector('.fm-contact-content'),header,getContext:()=>({contact:state.contact,orgId:orgId()})});
    // Notes (GP-523): the contact's own notes, the project window's Notes workspace on the contact's thread. Shown
    // unless the person hides it under "Top right" in the window view editor; the trays reset when the contact changes.
    contactTrays.register({id:'notes',label:'Notes',icon:'fas fa-note-sticky',available:contactNotesAvailable,
      mount:(node)=>{
        if(!state.stored||!cleanText(state.contact?.id))return trayAfterSave(node,'notes_after_save','Notes can be added once the contact is saved.');
        return window.Portal.ProjectNotes.mount(trayBody(node),{contact:{id:cleanText(state.contact.id)}});
      }});
    // To Do and History (GP-533): the contact's to-dos (its own and its projects') and its history (its own changes, its
    // notes and its projects' activity), the project window's To Do and Activity trays for a contact. Shown unless hidden.
    contactTrays.register({id:'todo',label:'To Do',icon:'fas fa-list-check',available:contactTodoAvailable,
      mount:(node)=>{
        if(!state.stored||!cleanText(state.contact?.id))return trayAfterSave(node,'todo_after_save','To-dos can be added once the contact is saved.');
        const body=trayBody(node);body.style.padding='12px';body.style.boxSizing='border-box';
        contactTodoTray={node:body,controller:window.PlatformActionItems.renderTodayList(body,contactTodoOptions())};
        const tray=contactTodoTray;
        return {destroy(){tray.controller?.destroy?.();if(contactTodoTray===tray)contactTodoTray=null;}};
      }});
    contactTrays.register({id:'activity',label:'History',icon:'fas fa-clock-rotate-left',available:contactHistoryAvailable,
      mount:(node)=>{
        if(!state.stored||!cleanText(state.contact?.id))return trayAfterSave(node,'history_after_save','History starts once the contact is saved.');
        return window.FirstMateProjectTrays.mountContactActivity(trayBody(node),{orgId:orgId(),contactId:cleanText(state.contact.id),
          projectTitle:id=>{const project=(state.projects||[]).find(item=>projectId(item)===id);return project?projectTitle(project):'';}});
      }});
    // The Agent (GP-339): off until the person turns it on under "Top right" in the window view editor. It is the
    // person's assistant with this contact as where they are (ui_context surface 'contact', contactId).
    contactTrays.register({id:'agent',label:'Agent',icon:'fas fa-wand-magic-sparkles',available:contactAgentAvailable,
      mount:(node)=>window.PlatformAssistant.mountSurface(node,{orgId:orgId(),getContext:contactAgentContext}),
      // With the assistant docked (GP-338) the agent opens inside the open view, on the right, and the view moves over.
      inline:()=>!isPhone()&&window.PlatformAssistant?.dock?.windowInline?.()===true?{host:element.querySelector('.fm-contact-content'),panel:()=>right,bounds:()=>right,side:'right',widthKey:'fma:dock:contact-width'}:null});
    contactShell=window.FirstMateWindowShell.mount({element,header,identity:element.querySelector('.fm-contact-window-identity'),tabs:element.querySelector('.fm-contact-tabs'),sidebar:element.querySelector('.fm-contact-left'),panes:contactPanes,trays:contactTrays,headerRows:2,
      // The title opens and closes the details column, as the project window's title does its details tray (GP-152).
      sidebarToggle:{open:detailsStartOpen(),onChange:rememberDetailsOpen}});
  }
  /** A tray's content fills an element of its own: the tray panel's display stays the host's, which hides it. */
  function trayBody(node){
    const body=document.createElement('div');
    body.style.cssText='height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden';
    node.append(body);
    return body;
  }
  /** A tray opened on a contact that is not saved yet says what it waits for. */
  function trayAfterSave(node,key,words){
    const body=trayBody(node);body.style.cssText='padding:16px;color:#667085;font-size:13px';
    body.textContent=globalThis.PlatformLanguage?.text?.('contacts',key,words) ?? words;
    return null;
  }
  /** The tabs' selected state. On a phone Details is selected in place of the open view. */
  function syncContactTabs(){
    const details=isPhone()&&state.phoneView==='details';
    const detailsTab=$('#fmContactDetailsTab');
    if(detailsTab){detailsTab.setAttribute('aria-selected',String(details));detailsTab.classList.toggle('primary',details);}
    for(const [id,tab] of [['fmContactProjectsTab','projects'],['fmContactMediaTab','media'],['fmContactDocsTab','docs'],...[...extraViews.values()].map(view=>[view.buttonId,view.id])]){
      const button=$('#'+id);if(!button)continue;
      const on=!details&&state.paneIds.includes(tab);
      button.setAttribute('aria-selected',String(on));button.classList.toggle('primary',on);
    }
    syncContactViews();
  }
  /** Phone only: show the contact's details, or the open view (Projects, Photos & Media, Docs). */
  function setPhoneView(view){
    const next=view==='pane'?'pane':'details';
    const overlay=$('#fmContactOverlay');
    const changed=state.phoneView!==next;
    state.phoneView=next;
    if(overlay)overlay.dataset.contactView=next;
    syncContactTabs();
    if(changed&&isPhone()){const content=overlay?.querySelector('.fm-contact-content');if(content)content.scrollTop=0;}
  }
  /** A field that needs attention is in Details; a phone switches there before focusing it, a desktop opens the column. */
  function revealDetails(){ if(state.phoneView!=='details')setPhoneView('details'); if(!isPhone()&&contactShell&&!contactShell.sidebarOpen)contactShell.setSidebarOpen?.(true); }
  // Desktop details column (GP-152): a new contact opens with it, since its name is the work; otherwise the person's
  // last choice in this browser, open until they close it.
  const DETAILS_OPEN_KEY='fm.contacts.detailsOpen';
  function detailsStartOpen(contact){
    if(contact&&!contact.id)return true;
    try{return localStorage.getItem(DETAILS_OPEN_KEY)!=='false';}catch(error){return true;}
  }
  function rememberDetailsOpen(open){ try{localStorage.setItem(DETAILS_OPEN_KEY,String(!!open));}catch(error){/* private mode keeps the default */} }
  function ensureUI(){
    injectCSS();
    let overlay = $('#fmContactOverlay');
    if (overlay) { ensureContactWindow(overlay); ensureContactShell(overlay); return overlay; }
    overlay = document.createElement('div');
    overlay.className = 'fm-contact-overlay';
    overlay.id = 'fmContactOverlay';
    overlay.innerHTML = `
      <div class="fm-contact-win">
        <div class="fm-contact-window-header">
          <div class="fm-contact-window-identity"><i class="fas fa-address-card" aria-hidden="true"></i><span id="fmContactWindowTitle">${(globalThis.PlatformLanguage?.htmlText("contacts","m_90a1aa2fb77fc8","New Contact") ?? "New Contact")}</span></div>
          <button type="button" class="fm-contact-close" id="fmContactClose" data-fm-tooltip="Close"><i class="fas fa-times"></i></button>
           <div class="r-window-bar-actions"></div>
           <div class="fm-contact-tabs" role="tablist" aria-label="Contact sections"><button type="button" role="tab" class="fm-contact-details-tab" data-contact-details id="fmContactDetailsTab"><i class="fas fa-address-card" aria-hidden="true"></i><span class="pv-tab-label">${(globalThis.PlatformLanguage?.htmlText("contacts","contact_details_tab","Details") ?? "Details")}</span></button><button type="button" role="tab" data-tab="projects" id="fmContactProjectsTab"><i class="fas fa-folder-open" aria-hidden="true"></i><span class="pv-tab-label">Projects</span></button><button type="button" role="tab" data-tab="media" id="fmContactMediaTab"><i class="fas fa-images" aria-hidden="true"></i><span class="pv-tab-label">Photos &amp; Media</span></button><button type="button" role="tab" data-tab="docs" id="fmContactDocsTab"><i class="fas fa-file-lines" aria-hidden="true"></i><span class="pv-tab-label">Docs</span></button></div>
        </div>
        <div class="fm-contact-content">
        <section class="fm-contact-left">
          <div class="fm-contact-fields">
            <div class="fm-contact-head"><div class="fm-contact-profile" id="fmContactProfile"></div>
            <div class="fm-contact-name-fields"><div class="fm-contact-field" id="fmContactNameField"><label class="fm-contact-label-row" for="fmContactFirstName"><span>First name</span><span class="fm-contact-required">Required</span></label><input class="fm-contact-input" id="fmContactFirstName" autocomplete="given-name" required aria-required="true"></div><div class="fm-contact-field"><label for="fmContactLastName">Last name</label><input class="fm-contact-input" id="fmContactLastName" autocomplete="family-name"></div></div></div>
            <div class="fm-contact-field"><div class="fm-contact-phone-heading"><label for="fmContactPhone">Primary Phone</label><button type="button" class="fm-contact-phone-add" id="fmContactAddPhone" aria-label="Add secondary phone"><i class="fas fa-plus" aria-hidden="true"></i> Add phone</button></div><div class="fm-contact-phone-controls"><input class="fm-contact-input" id="fmContactPhone" type="tel" inputmode="tel" autocomplete="tel" aria-label="Primary Phone"><select class="fm-contact-input" id="fmContactPrimaryPhoneLabel" aria-label="Primary phone label">${phoneLabelOptions()}</select></div></div>
            <div class="fm-contact-field" id="fmContactSecondaryField" hidden><label for="fmContactSecondaryPhone">Secondary Phone</label><div class="fm-contact-phone-controls"><input class="fm-contact-input" id="fmContactSecondaryPhone" type="tel" inputmode="tel" autocomplete="tel-national" aria-label="Secondary Phone"><select class="fm-contact-input" id="fmContactSecondaryPhoneLabel" aria-label="Secondary phone label">${phoneLabelOptions()}</select></div><div class="fm-contact-phone-actions"><button type="button" id="fmContactMakeSecondaryPrimary">Set as primary</button><button type="button" id="fmContactRemoveSecondary">Remove</button></div></div>
            <div class="fm-contact-field"><label>${(globalThis.PlatformLanguage?.htmlText("contacts","m_5d2b9327181e33","Email") ?? "Email")}</label><input class="fm-contact-input" id="fmContactEmail" type="email" autocomplete="email"></div>
            <div class="fm-contact-field"><label>${(globalThis.PlatformLanguage?.htmlText("contacts","m_04774ec8f0f789","Default Address") ?? "Default Address")}</label><input class="fm-contact-input" id="fmContactAddress" autocomplete="street-address"></div>
            <div class="fm-contact-field" id="fmContactTimeZoneField" hidden><label for="fmContactTimeZone">Time zone</label><select class="fm-contact-input" id="fmContactTimeZone" aria-label="Contact time zone"></select></div>
            <div id="fmContactCustomFields"></div>
            <div class="fm-contact-field" id="fmContactTagsField">
              <label>${(globalThis.PlatformLanguage?.htmlText("contacts","m_562d2cd3a48b8f","Tags") ?? "Tags")}</label>
              <div class="fm-contact-tags" id="fmContactTags"></div>
              <div class="fm-contact-import-meta" id="fmContactImportMeta" hidden></div>
            </div>
            <button type="button" class="fm-contact-btn" id="fmContactBackContact" hidden></button>
            <div class="fm-contact-field" id="fmContactRelationships"><label>Relationships</label><div id="fmContactRelationshipMatches"></div><div class="fm-contact-relationship-actions"><button type="button" class="fm-contact-btn" data-add-relationship="employer" aria-expanded="false" aria-label="Add employer"><i class="fas fa-plus" aria-hidden="true"></i>Employer</button><button type="button" class="fm-contact-btn" data-add-relationship="spouse" aria-expanded="false" aria-label="Add spouse"><i class="fas fa-plus" aria-hidden="true"></i>Spouse</button><button type="button" class="fm-contact-btn" data-add-relationship="other" aria-expanded="false" aria-label="Add other relationship"><i class="fas fa-plus" aria-hidden="true"></i>Other</button></div></div>
          </div>
          <div class="fm-contact-todos" id="fmContactTodos" hidden>
            <label>${(globalThis.PlatformLanguage?.htmlText("contacts","m_a6534938817ec3","To-dos") ?? "To-dos")}</label>
            <div id="fmContactTodoList"></div>
          </div>
          <div class="fm-contact-meta" id="fmContactMeta"></div>
          <div class="fm-contact-actions">
            <button type="button" class="fm-contact-btn" id="fmContactCall"><i class="fas fa-phone"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_8d4eaa0da004be","Call") ?? "Call")}</span></button>
            <button type="button" class="fm-contact-btn" id="fmContactText"><i class="fas fa-comment-sms"></i><span>Text</span></button>
            <button type="button" class="fm-contact-btn" id="fmContactEmailAction"><i class="fas fa-envelope"></i><span>Email</span></button>
          </div>
        </section>
        <section class="fm-contact-right">
          <input type="file" multiple hidden id="fmContactMediaUpload"><input type="file" multiple hidden id="fmContactDocsUpload" accept=".pdf,.doc,.docx,.txt,.csv,.xlsx,.xls,.ppt,.pptx,.odt,.rtf"><div id="fmContactGallery" hidden></div><div class="fm-contact-docs" id="fmContactDocs"></div><div class="fm-contact-projects" id="fmContactProjects"></div>
          <button type="button" class="fm-contact-new-project" id="fmContactNewProject"><i class="fas fa-plus"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_0747045bf3d919","New Project") ?? "New Project")}</span></button>
        </section>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    ensureContactWindow(overlay);
    ensureContactShell(overlay);
    $('#fmContactClose', overlay)?.addEventListener('click', close);
    overlay.addEventListener('mousedown', (event) => { overlay.__downBackdrop = event.target === overlay; });
    overlay.addEventListener('mouseup', (event) => {
      if (overlay.__downBackdrop && event.target === overlay) close();
      overlay.__downBackdrop = false;
    });
    $('#fmContactDetailsTab', overlay)?.addEventListener('click',()=>setPhoneView('details'));
    try{window.matchMedia(PHONE_QUERY).addEventListener('change',syncContactTabs);}catch(error){/* older engines keep the tabs as they were */}
    SelectMenu.install('#fmContactOverlay',PHONE_QUERY);
    $('#fmContactProjectsTab', overlay)?.addEventListener('click',()=>showContactTab('projects'));
    $('#fmContactMediaTab', overlay)?.addEventListener('click',()=>showContactTab('media'));
    $('#fmContactDocsTab', overlay)?.addEventListener('click',()=>showContactTab('docs'));
    $('#fmContactMediaUpload',overlay)?.addEventListener('change',event=>uploadContactFiles(event.target.files));
    $('#fmContactDocs',overlay)?.addEventListener('click',event=>{if(event.target.closest('[data-contact-docs-add]'))$('#fmContactDocsUpload',overlay)?.click();});
    $('#fmContactDocsUpload',overlay)?.addEventListener('change',event=>uploadContactFiles(event.target.files,false,'document'));
    $('#fmContactBackContact',overlay)?.addEventListener('click',()=>{const back=state.returnToContact;if(back)void open(back.contact,{projects:back.projects,projectsComplete:true});});
    $('#fmContactCall', overlay)?.addEventListener('click',async()=>{
      const phone=window.Portal?.CustomerPhone,button=$('#fmContactCall');if(!state.contact?.phone)return;
      button.disabled=true;try{if(phone?.call)await phone.call({contact_id:firstText(state.contact.id,state.contact.contact_id),customer_name:state.contact.name,customer_number:state.contact.phone});else window.location.href='tel:'+state.contact.phone.replace(/[^+0-9*#,;]/g,'');}
      catch(error){window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("contacts","m_8d4eaa0da004be","Call") ?? "Call"),error.message,false);}finally{button.disabled=false;}
    });
    $('#fmContactText',overlay)?.addEventListener('click',()=>{const number=cleanText(state.contact.phone).replace(/[^+0-9*#,;]/g,'');if(number)window.location.href='sms:'+number;});
    $('#fmContactEmailAction',overlay)?.addEventListener('click',()=>{const email=cleanText(state.contact.email);if(email)window.location.href='mailto:'+encodeURIComponent(email);});
    $('#fmContactNewProject', overlay)?.addEventListener('click', createProjectForContact);
    ['fmContactFirstName','fmContactLastName','fmContactPhone','fmContactSecondaryPhone','fmContactEmail','fmContactAddress'].forEach((id) => {
      $(`#${id}`, overlay)?.addEventListener('input', () => {
        if(id==='fmContactPhone'||id==='fmContactSecondaryPhone')formatPhoneInput($(`#${id}`,overlay));
        readContactInputs();
        if (id === 'fmContactFirstName') setNameRequired(!cleanText(state.contact.name));
        renderHeader();
        scheduleAutosave();
      });
    });
    ['fmContactPrimaryPhoneLabel','fmContactSecondaryPhoneLabel'].forEach(id=>{
      $(`#${id}`,overlay)?.addEventListener('change',()=>{readContactInputs();scheduleAutosave();});
    });
    $('#fmContactAddPhone',overlay)?.addEventListener('click',()=>{
      state.secondaryPhoneOpen=true;updateSecondaryPhoneVisibility();$('#fmContactSecondaryPhone',overlay)?.focus();
    });
    $('#fmContactRemoveSecondary',overlay)?.addEventListener('click',()=>{
      $('#fmContactSecondaryPhone').value='';$('#fmContactSecondaryPhoneLabel').value='';
      state.secondaryPhoneOpen=false;updateSecondaryPhoneVisibility();readContactInputs();scheduleAutosave();
    });
    $('#fmContactMakeSecondaryPrimary',overlay)?.addEventListener('click',()=>{
      const primary=$('#fmContactPhone'),secondary=$('#fmContactSecondaryPhone');
      const primaryLabel=$('#fmContactPrimaryPhoneLabel'),secondaryLabel=$('#fmContactSecondaryPhoneLabel');
      if(!cleanText(secondary?.value))return;
      [primary.value,secondary.value]=[secondary.value,primary.value];
      [primaryLabel.value,secondaryLabel.value]=[secondaryLabel.value,primaryLabel.value];
      state.secondaryPhoneOpen=!!cleanText(secondary.value);updateSecondaryPhoneVisibility();
      readContactInputs();renderHeader();scheduleAutosave();
    });
    $('#fmContactCustomFields', overlay)?.addEventListener('input', () => scheduleAutosave());
    $('#fmContactCustomFields', overlay)?.addEventListener('change', () => scheduleAutosave());
    $('#fmContactTimeZone',overlay)?.addEventListener('change',()=>{readContactInputs();scheduleAutosave();});
    $('#fmContactRelationships',overlay)?.addEventListener('click',event=>{
      const add=event.target.closest('[data-add-relationship]');if(add)return toggleRelationship(add.dataset.addRelationship);
      const openProfile=event.target.closest('[data-open-relationship]');if(openProfile)return void openRelatedProfile(openProfile.dataset.openRelationship);
      const remove=event.target.closest('[data-remove-relationship]');if(remove)removeRelationship(remove.dataset.removeRelationship);
    });
    $('#fmContactAddress', overlay)?.addEventListener('focus', initAddressAutocomplete);
    $('#fmContactProjects', overlay)?.addEventListener('click', (event) => {
      const card = event.target.closest('[data-contact-project-id]');
      if (!card) return;
      const project = state.projects.find((item) => projectId(item) === card.dataset.contactProjectId);
      if (project) openProject(project);
    });
    return overlay;
  }
  function setMeta(message){
    const meta = $('#fmContactMeta');
    if (meta) meta.textContent = message || '';
  }
  function setNameRequired(on){
    const field = $('#fmContactNameField');
    const input = $('#fmContactFirstName');
    field?.classList.toggle('required', !!on);
    if (input) input.setAttribute('aria-invalid', on ? 'true' : 'false');
  }
  function validateName(options = {}){
    const name = cleanText($('#fmContactFirstName')?.value || state.contact?.first_name);
    const valid = !!name;
    setNameRequired(!valid);
    if (!valid) {
      setMeta('First name is required.');
      if (options.focus) { revealDetails(); $('#fmContactFirstName')?.focus(); }
    }
    return valid;
  }
  function readContactInputs(){
    const previousAddress = cleanText(state.contact?.address);
    const nextAddress = cleanText($('#fmContactAddress')?.value);
    const firstName=cleanText($('#fmContactFirstName')?.value),lastName=cleanText($('#fmContactLastName')?.value);
    const customValues={...(state.contact?.custom_field_values || {}),secondary_phone:cleanText($('#fmContactSecondaryPhone')?.value),primary_phone_label:cleanText($('#fmContactPrimaryPhoneLabel')?.value),secondary_phone_label:cleanText($('#fmContactSecondaryPhoneLabel')?.value)};
    state.contact = {
      ...state.contact,
      first_name:firstName,last_name:lastName,name:[firstName,lastName].filter(Boolean).join(' '),
      phone: cleanText($('#fmContactPhone')?.value),
      custom_field_values:customValues,
      email: cleanText($('#fmContactEmail')?.value),
      time_zone:cleanText($('#fmContactTimeZone')?.value),
      address: nextAddress,
      ...(previousAddress && nextAddress !== previousAddress ? { lat: '', lng: '', address_components: {} } : {})
    };
    return state.contact;
  }
  function writeContactInputs(){
    const contact = state.contact || {};
    const values=contact.custom_field_values || {};
    const names=nameParts(contact);
    if ($('#fmContactFirstName')) $('#fmContactFirstName').value = names.first;
    if ($('#fmContactLastName')) $('#fmContactLastName').value = names.last;
    if ($('#fmContactPhone')) $('#fmContactPhone').value = formatPhone(contact.phone || '');
    if ($('#fmContactSecondaryPhone')) $('#fmContactSecondaryPhone').value = formatPhone(values.secondary_phone || '');
    if ($('#fmContactPrimaryPhoneLabel')) $('#fmContactPrimaryPhoneLabel').value = phoneLabels.includes(values.primary_phone_label)?values.primary_phone_label:'';
    if ($('#fmContactSecondaryPhoneLabel')) $('#fmContactSecondaryPhoneLabel').value = phoneLabels.includes(values.secondary_phone_label)?values.secondary_phone_label:'';
    updateSecondaryPhoneVisibility();
    if ($('#fmContactEmail')) $('#fmContactEmail').value = contact.email || '';
    if ($('#fmContactAddress')) $('#fmContactAddress').value = contact.address || '';
    renderTimeZone();
  }
  function renderTimeZone(){
    const field=$('#fmContactTimeZoneField'),select=$('#fmContactTimeZone');if(!field||!select)return;
    field.hidden=!state.trackTimeZones;
    const value=cleanText(state.contact.time_zone),choices=value&&!timeZones.includes(value)?[value,...timeZones]:timeZones;
    select.innerHTML='<option value="">Select time zone…</option>'+choices.map(zone=>`<option value="${escapeHtml(zone)}">${escapeHtml(zone.replaceAll('_',' '))}</option>`).join('');
    select.value=value;
  }
  function updateSecondaryPhoneVisibility(){
    const secondary=$('#fmContactSecondaryField'),add=$('#fmContactAddPhone');
    const visible=state.secondaryPhoneOpen || !!cleanText($('#fmContactSecondaryPhone')?.value);
    if(secondary)secondary.hidden=!visible;
    if(add)add.hidden=visible;
  }
  function placeComponentsObject(place = {}){
    const out = {};
    (place.address_components || []).forEach((component) => {
      (component.types || []).forEach((type) => {
        out[type] = {
          long_name: component.long_name || '',
          short_name: component.short_name || ''
        };
      });
    });
    return out;
  }
  function applyAddressPlace(place = {}){
    const formatted = firstText(place.formatted_address, place.name);
    if (formatted && $('#fmContactAddress')) $('#fmContactAddress').value = formatted;
    state.contact = {
      ...state.contact,
      address: formatted || cleanText($('#fmContactAddress')?.value),
      lat: place.geometry?.location?.lat?.() ?? state.contact?.lat ?? '',
      lng: place.geometry?.location?.lng?.() ?? state.contact?.lng ?? '',
      address_components: placeComponentsObject(place)
    };
    renderHeader();
    scheduleAutosave();
  }
  function initAddressAutocomplete(){
    const input = $('#fmContactAddress');
    if (!input || !window.google?.maps?.places?.Autocomplete) return null;
    if (state.addressAutocomplete && state.addressAutocompleteInput === input) return state.addressAutocomplete;
    state.addressAutocompleteInput = input;
    state.addressAutocomplete = new window.google.maps.places.Autocomplete(input, {
      fields: ['formatted_address', 'geometry', 'address_components', 'name'],
      types: ['geocode']
    });
    state.addressAutocomplete.addListener('place_changed', () => {
      applyAddressPlace(state.addressAutocomplete.getPlace() || {});
    });
    return state.addressAutocomplete;
  }
  function renderHeader(){
    const callButton=$('#fmContactCall');if(callButton)callButton.disabled=!state.contact?.phone;
    const textButton=$('#fmContactText');if(textButton)textButton.disabled=!state.contact?.phone;
    const emailButton=$('#fmContactEmailAction');if(emailButton)emailButton.disabled=!state.contact?.email;
    const label = contactTitle(state.contact);
    const title = $('#fmContactTitle');
    if (title) title.textContent = label;
    const windowTitle = $('#fmContactWindowTitle');
    if (windowTitle) windowTitle.textContent = label;
    const back=$('#fmContactBackContact');
    if(back){back.hidden=!state.returnToContact;back.textContent=state.returnToContact?`← Back to ${contactTitle(state.returnToContact.contact)}`:'';}
  }
  function contactTags(){
    return Array.isArray(state.contact?.tags) ? state.contact.tags.map(cleanText).filter(Boolean) : [];
  }
  function addContactTag(value){
    const tag = cleanText(value).replace(/\s+/g, ' ').slice(0, 80);
    if (!tag || !state.catalog.some(row=>row.id===tag && row.enabled!==false)) return;
    if(tag==='org')state.contact.contact_kind='org';
    const tags = contactTags();
    if (tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) return;
    state.contact = { ...state.contact, tags: [...tags, tag] };
    renderTags();
    scheduleAutosave();
  }
  function removeContactTag(tag){
    if(tag==='org')state.contact.contact_kind='human';
    state.contact = { ...state.contact, tags: contactTags().filter((existing) => existing !== tag) };
    renderTags();
    scheduleAutosave();
  }
  function renderTags(){
    const mount = $('#fmContactTags');
    if (!mount) return;
    const tags = contactTags();
    const label=tag=>tag==='org'?orgLabel():catalogLabel(state.catalog.find(row=>row.id===tag)) || tag;
    mount.innerHTML = tags.map(tag=>`<span class="fm-contact-tag" data-contact-tag="${escapeHtml(tag)}">${escapeHtml(label(tag))}<button type="button" aria-label="Remove ${escapeHtml(label(tag))}"><i class="fas fa-times"></i></button></span>`).join('')
      + `<select class="fm-contact-tag-input" id="fmContactTagInput" aria-label="Add managed tag"><option value="">Add tag…</option>${state.catalog.filter(row=>row.enabled!==false && !tags.includes(row.id)).map(row=>`<option value="${escapeHtml(row.id)}">${escapeHtml(catalogLabel(row))}</option>`).join('')}</select>`;
    mount.querySelectorAll('[data-contact-tag] button').forEach(button=>button.addEventListener('click',()=>removeContactTag(button.closest('[data-contact-tag]').dataset.contactTag)));
    $('#fmContactTagInput')?.addEventListener('change',event=>addContactTag(event.target.value));
    const importMeta = $('#fmContactImportMeta');
    if (importMeta) {
      const importedAt = firstText(state.contact?.imported_at);
      if (importedAt) {
        const when = Number.isFinite(Date.parse(importedAt))
          ? new Date(importedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
          : importedAt;
        importMeta.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("contacts","m_7d397e7213fa4d",`Imported${v0} · ${v1}`,{v0,v1}) ?? `Imported${v0} · ${v1}`)(state.contact?.import_source ? ` from ${state.contact.import_source}` : '',when);
        importMeta.hidden = false;
      } else {
        importMeta.hidden = true;
      }
    }
  }
  // GP-510: employer and spouse are one linked contact each; "other" is a list of linked contacts, each with its own label.
  const RELATIONSHIP_TITLES={employer:'Employer',spouse:'Spouse',other:'Other relationship'};
  const RELATIONSHIP_SUGGESTIONS=['Parent','Child','Sibling','Partner','Relative','Friend','Assistant','Accountant','Attorney','Property manager','Landlord','Tenant','Referral partner'];
  // GP-529: which kinds of contact the picker lists. Each type starts with its natural kind (a spouse is a person, an
  // employer a business) and the filter beside the X shows the other kind too; the list is loaded once with both.
  const RELATIONSHIP_KINDS={spouse:['human'],employer:['org'],other:['human','org']};
  const KIND_WORDS={human:{icon:'fa-user',plural:'people',label:'People'},org:{icon:'fa-building',plural:'businesses',label:'Businesses'}};
  function kindIcon(kind){return KIND_WORDS[kind==='org'?'org':'human'].icon;}
  function shownKindsWord(kinds=state.relationshipKinds){return kinds.length===1?KIND_WORDS[kinds[0]].plural:'contacts';}
  /** What New creates: the one kind shown, or the type's own kind when both are. */
  function newRelationshipKind(){const kinds=state.relationshipKinds;return kinds.length===1?kinds[0]:(RELATIONSHIP_KINDS[state.relationshipType]||['human'])[0];}
  function relationshipValue(type){return state.contact?.custom_field_values?.relationships?.[type] || null;}
  function otherRelationships(){const list=relationshipValue('other');return Array.isArray(list)?list.filter(row=>row&&row.contact_id):[];}
  /** Every linked contact in order: { key, type, title, ref }. The key names one row (employer, spouse, other:<contact id>). */
  function relationshipRows(){
    const rows=['employer','spouse'].map(type=>({key:type,type,title:RELATIONSHIP_TITLES[type],ref:relationshipValue(type)})).filter(row=>row.ref?.contact_id);
    for(const row of otherRelationships())rows.push({key:'other:'+row.contact_id,type:'other',title:cleanText(row.label)||'Other',ref:{contact_id:row.contact_id}});
    return rows;
  }
  function writeRelationships(change){
    const values={...(state.contact.custom_field_values||{})};
    values.relationships=change({...(values.relationships||{})});
    state.contact.custom_field_values=values;
  }
  function setRelationship(type,reference,contact,label){
    const key=type==='other'?'other:'+reference.contact_id:type;
    writeRelationships(relationships=>{
      if(type!=='other')return {...relationships,[type]:reference};
      const others=otherRelationships().filter(row=>row.contact_id!==reference.contact_id);
      return {...relationships,other:[...others,{contact_id:reference.contact_id,label:cleanText(label).slice(0,80)}]};
    });
    const details=typeof contact==='string'?{name:contact}:contact || {};
    state.relationshipNames[key]=details.name || 'Linked contact';
    state.relationshipContacts[key]=details;
    closeRelationship();renderRelationships();scheduleAutosave();
    if(!details.phone&&!details.email&&!details.address)void loadRelationshipContact(key,reference);
  }
  function removeRelationship(key){
    const [type,contactId]=String(key).split(/:(.*)/);
    writeRelationships(relationships=>type==='other'?{...relationships,other:otherRelationships().filter(row=>row.contact_id!==contactId)}:{...relationships,[type]:null});
    delete state.relationshipContacts[key];delete state.relationshipNames[key];renderRelationships();scheduleAutosave();
  }
  async function loadRelationshipContact(key,reference){
    try{
      const result=await window.PlatformAPI.contacts.get(orgId(),reference);
      if(!state.open || !relationshipRows().some(row=>row.key===key&&row.ref.contact_id===reference.contact_id))return;
      state.relationshipContacts[key]=result.contact || {};
      state.relationshipNames[key]=result.contact?.name || state.relationshipNames[key] || 'Linked contact';
      renderRelationships();
    }catch(error){if(state.open)setMeta(error.message || 'Could not load linked contact.');}
  }
  function renderRelationships(){
    const matches=$('#fmContactRelationshipMatches');if(!matches)return;
    matches.innerHTML=relationshipRows().map(({key,title})=>{
      const details=state.relationshipContacts[key] || {},label=state.relationshipNames[key] || details.name || 'Linked contact',kind=details.contact_kind==='org'?'org':'human';
      const phone=cleanText(details.phone),email=cleanText(details.email),address=cleanText(details.address || details.default_address);
      return `<div class="fm-contact-relationship-match"><div class="fm-contact-relationship-details"><strong>${escapeHtml(title)}</strong><button type="button" class="fm-contact-relationship-open" data-open-relationship="${escapeHtml(key)}" aria-label="Open ${escapeHtml(title)} profile"><i class="fas ${kindIcon(kind)}" aria-hidden="true" data-fm-tooltip="${kind==='org'?'Business':'Person'}"></i>${escapeHtml(label)} · Open profile</button>${phone?`<span>Phone: ${escapeHtml(phone)}</span>`:''}${email?`<span>Email: ${escapeHtml(email)}</span>`:''}${address?`<span>Address: ${escapeHtml(address)}</span>`:''}</div><button type="button" class="fm-contact-relationship-remove" data-remove-relationship="${escapeHtml(key)}" aria-label="Remove ${escapeHtml(title)}">Remove</button></div>`;
    }).join('');
    placeRelationship();
  }
  async function openRelatedProfile(key){
    const ref=relationshipRows().find(row=>row.key===key)?.ref;if(!ref)return;
    readContactInputs();
    if(revision>savedRevision && !await flushAutosave())return;
    const back={contact:{...state.contact},projects:[...state.projects]};
    try{
      setMeta('Opening linked contact…');
      const found=await window.PlatformAPI.contacts.get(orgId(),ref);
      await open({...found.contact,id:found.contact?.id || ref.contact_id,project_ids:found.project_ids || []},{returnToContact:back});
    }catch(error){setMeta(error.message || 'Could not open linked contact.');}
  }
  // The picker: a dropdown under its button, over everything below it in the details column. The same button closes it.
  let relationshipPop=null,relationshipListeners=null,relationshipOptions=null;
  function toggleRelationship(type){
    if(!RELATIONSHIP_TITLES[type])return;
    if(relationshipPop&&!relationshipPop.classList.contains('closing')&&state.relationshipType===type)return closeRelationship();
    openRelationship(type);
  }
  function openRelationship(type){
    const left=$('#fmContactOverlay .fm-contact-left');if(!left)return;
    closeRelationship({immediate:true});
    state.relationshipType=type;state.relationshipKinds=[...RELATIONSHIP_KINDS[type]];state.relationshipMode='search';state.relationshipLabel='';state.relationshipQuery='';relationshipOptions=null;
    relationshipPop=document.createElement('div');
    relationshipPop.className='fm-contact-rel-pop';relationshipPop.id='fmContactRelationshipPanel';
    relationshipPop.setAttribute('role','dialog');relationshipPop.setAttribute('aria-label',`Add ${RELATIONSHIP_TITLES[type].toLowerCase()}`);
    left.append(relationshipPop);
    document.querySelectorAll('#fmContactRelationships [data-add-relationship]').forEach(button=>button.setAttribute('aria-expanded',String(button.dataset.addRelationship===type)));
    const onKey=event=>{
      // Window capture: Escape closes the picker before the modal stack sees it and closes the whole contact window.
      if(event.key!=='Escape'||!relationshipPop)return;
      event.preventDefault();event.stopImmediatePropagation();
      const menu=relationshipPop.querySelector('[data-relationship-kinds-menu]:not([hidden])');
      if(menu){menu.hidden=true;relationshipPop.querySelector('[data-relationship-filter]')?.setAttribute('aria-expanded','false');return;}
      if(state.relationshipMode==='new')return showRelationshipSearch();
      closeRelationship();$(`[data-add-relationship="${type}"]`)?.focus();
    };
    const onDown=event=>{if(relationshipPop&&!relationshipPop.contains(event.target)&&!event.target.closest?.('[data-add-relationship]'))closeRelationship();};
    const onScroll=event=>{if(relationshipPop&&!relationshipPop.contains(event.target))placeRelationship();};
    window.addEventListener('keydown',onKey,true);document.addEventListener('pointerdown',onDown,true);document.addEventListener('scroll',onScroll,true);window.addEventListener('resize',placeRelationship);
    relationshipListeners=()=>{window.removeEventListener('keydown',onKey,true);document.removeEventListener('pointerdown',onDown,true);document.removeEventListener('scroll',onScroll,true);window.removeEventListener('resize',placeRelationship);};
    showRelationshipSearch();
  }
  function closeRelationship({immediate=false}={}){
    const pop=relationshipPop;relationshipPop=null;state.relationshipMode='';
    relationshipListeners?.();relationshipListeners=null;
    document.querySelectorAll('#fmContactRelationships [data-add-relationship]').forEach(button=>button.setAttribute('aria-expanded','false'));
    if(!pop)return;
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if(immediate||reduced||!pop.isConnected)return pop.remove();
    pop.classList.add('closing');
    pop.addEventListener('animationend',()=>pop.remove(),{once:true});
    setTimeout(()=>pop.remove(),260);
  }
  /** Keep the open picker under (or, with no room, over) its button, inside whatever clips the details column. */
  function placeRelationship(){
    const pop=relationshipPop,left=pop?.parentElement,anchor=$(`[data-add-relationship="${state.relationshipType}"]`)?.closest('.fm-contact-relationship-actions');
    if(!pop||!left||!anchor)return;
    const host=left.getBoundingClientRect(),row=anchor.getBoundingClientRect(),button=$(`[data-add-relationship="${state.relationshipType}"]`).getBoundingClientRect();
    let top=0,bottom=window.innerHeight;
    for(let node=left;node&&node!==document.body;node=node.parentElement){
      const style=getComputedStyle(node);if(style.overflowY==='visible'&&style.overflowX==='visible')continue;
      const rect=node.getBoundingClientRect();top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);
    }
    const gap=6,margin=8,below=bottom-row.bottom-gap-margin,above=row.top-top-gap-margin;
    const side=below>=260||below>=above?'below':'above';
    pop.dataset.side=side;
    // As wide as the column's content, so it covers Call/Text/Email (a little wider than the fields) edge to edge.
    const style=getComputedStyle(left),inset=parseFloat(style.paddingLeft)||0,width=left.clientWidth-inset-(parseFloat(style.paddingRight)||0);
    pop.style.left=`${inset}px`;pop.style.width=`${width}px`;
    pop.style.setProperty('--fm-rel-origin',`${Math.round(button.left+button.width/2-(host.left+left.clientLeft+inset))}px`);
    if(side==='below'){pop.style.top=`${row.bottom-host.top+left.scrollTop+gap}px`;pop.style.bottom='';}
    else{pop.style.top='';pop.style.bottom=`${host.bottom-row.top+gap-left.scrollTop}px`;}
    pop.style.maxHeight=`${Math.max(160,Math.floor(side==='below'?below:above))}px`;
  }
  async function showRelationshipSearch(){
    const pop=relationshipPop,type=state.relationshipType;if(!pop)return;
    state.relationshipMode='search';
    const title=type==='other'?'Add a relationship':`Add ${RELATIONSHIP_TITLES[type].toLowerCase()}`;
    pop.innerHTML=`<div class="fm-contact-rel-pop-head"><strong>${escapeHtml(title)}</strong><button type="button" class="fm-contact-rel-pop-filter" data-relationship-filter aria-haspopup="true" aria-expanded="false" data-fm-tooltip="Choose what to list"></button><div class="fm-contact-rel-pop-kinds" data-relationship-kinds-menu role="menu" aria-label="Show" hidden>${Object.entries(KIND_WORDS).map(([kind,word])=>`<button type="button" role="menuitemcheckbox" data-relationship-kind="${kind}"><i class="fas ${word.icon}" aria-hidden="true"></i><span>${word.label}</span><i class="fas fa-check fm-contact-rel-pop-check" aria-hidden="true"></i></button>`).join('')}</div><button type="button" class="fm-contact-rel-pop-icon" data-relationship-close aria-label="Close" data-fm-tooltip="Close"><i class="fas fa-times" aria-hidden="true"></i></button></div>${type==='other'?`<label>Relationship<input class="fm-contact-input" data-relationship-label maxlength="80" autocomplete="off" list="fmContactRelationshipLabels" placeholder="e.g. Brother, Accountant" value="${escapeHtml(state.relationshipLabel||'')}"><datalist id="fmContactRelationshipLabels">${RELATIONSHIP_SUGGESTIONS.map(label=>`<option value="${escapeHtml(label)}">`).join('')}</datalist></label>`:''}<div class="fm-contact-rel-pop-row"><div class="fm-contact-rel-pop-search"><i class="fas fa-search" aria-hidden="true"></i><input class="fm-contact-input" type="search" data-relationship-search placeholder="Search ${shownKindsWord()}" aria-label="Search ${shownKindsWord()}" autocomplete="off" value="${escapeHtml(state.relationshipQuery||'')}"></div><button type="button" class="fm-contact-btn" data-relationship-new><i class="fas fa-plus" aria-hidden="true"></i>New</button></div><div class="fm-contact-rel-pop-results" data-relationship-results role="listbox" aria-label="Contacts"><div class="fm-contact-rel-pop-empty">Loading contacts…</div></div>`;
    placeRelationship();
    const label=pop.querySelector('[data-relationship-label]'),input=pop.querySelector('[data-relationship-search]'),results=pop.querySelector('[data-relationship-results]');
    pop.querySelector('[data-relationship-close]').onclick=()=>closeRelationship();
    pop.querySelector('[data-relationship-new]').onclick=()=>{if(!requireRelationshipLabel())return;showRelationshipNew();};
    if(label){label.oninput=()=>{state.relationshipLabel=label.value;label.classList.remove('invalid');};}
    (label&&!cleanText(label.value)?label:input).focus({preventScroll:true});
    let active=0,shown=[];
    const pick=row=>{if(!row||!requireRelationshipLabel())return;setRelationship(type,{contact_id:row.contact_id},{name:row.name,contact_kind:row.contact_kind},state.relationshipLabel);};
    const filter=pop.querySelector('[data-relationship-filter]'),menu=pop.querySelector('[data-relationship-kinds-menu]');
    const drawFilter=()=>{
      const kinds=state.relationshipKinds,word=shownKindsWord();
      filter.innerHTML=`<i class="fas fa-filter" aria-hidden="true"></i><span>${kinds.length===1?KIND_WORDS[kinds[0]].label:'All'}</span><i class="fas fa-chevron-down" aria-hidden="true"></i>`;
      filter.setAttribute('aria-label',`Showing ${kinds.length===1?word:'people and businesses'}. Change`);
      menu.querySelectorAll('[data-relationship-kind]').forEach(button=>button.setAttribute('aria-checked',String(kinds.includes(button.dataset.relationshipKind))));
      input.placeholder=`Search ${word}`;input.setAttribute('aria-label',`Search ${word}`);
    };
    const setKinds=kinds=>{state.relationshipKinds=['human','org'].filter(kind=>kinds.includes(kind));active=0;drawFilter();render();};
    filter.onclick=()=>{menu.hidden=!menu.hidden;filter.setAttribute('aria-expanded',String(!menu.hidden));};
    menu.onclick=event=>{
      const kind=event.target.closest('[data-relationship-kind]')?.dataset.relationshipKind;if(!kind)return;
      const kinds=state.relationshipKinds;
      // Never neither: unticking the only kind shown switches to the other one.
      setKinds(kinds.includes(kind)?(kinds.length>1?kinds.filter(k=>k!==kind):[kind==='org'?'human':'org']):[...kinds,kind]);
    };
    pop.onpointerdown=event=>{if(!menu.hidden&&!event.target.closest('[data-relationship-kinds-menu],[data-relationship-filter]')){menu.hidden=true;filter.setAttribute('aria-expanded','false');}};
    const render=()=>{
      if(!relationshipOptions){return;}
      const query=cleanText(input.value).toLowerCase();state.relationshipQuery=input.value;
      const kinds=state.relationshipKinds,ofKind=relationshipOptions.filter(row=>kinds.includes(row.contact_kind==='org'?'org':'human'));
      shown=ofKind.filter(row=>!query||cleanText(row.name).toLowerCase().includes(query)).slice(0,30);active=Math.min(active,Math.max(0,shown.length-1));
      if(shown.length){results.innerHTML=shown.map((row,index)=>`<button type="button" role="option" class="fm-contact-rel-pop-option${index===active&&query?' active':''}" data-contact-index="${index}"><i class="fas ${kindIcon(row.contact_kind)}" aria-hidden="true"></i><span>${escapeHtml(row.name)}</span></button>`).join('');return;}
      // Empty: say which kind is listed, and offer the other kind when it has matches.
      const other=kinds.length===1?(kinds[0]==='org'?'human':'org'):'',word=shownKindsWord();
      const otherHas=other&&relationshipOptions.some(row=>(row.contact_kind==='org'?'org':'human')===other&&(!query||cleanText(row.name).toLowerCase().includes(query)));
      results.innerHTML=`<div class="fm-contact-rel-pop-empty">${query?`No matching ${word}.`:`No ${word} yet.`} ${otherHas?`<button type="button" class="fm-contact-rel-pop-link" data-relationship-show="${other}">Show ${KIND_WORDS[other].plural} too</button>`:'Use New to add one.'}</div>`;
    };
    results.onclick=event=>{
      const show=event.target.closest('[data-relationship-show]');if(show)return setKinds([...state.relationshipKinds,show.dataset.relationshipShow]);
      const option=event.target.closest('[data-contact-index]');if(option)pick(shown[Number(option.dataset.contactIndex)]);
    };
    drawFilter();
    input.oninput=()=>{active=0;render();};
    input.onkeydown=event=>{
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();active=Math.max(0,Math.min(shown.length-1,active+(event.key==='ArrowDown'?1:-1)));render();results.querySelector('.active')?.scrollIntoView({block:'nearest'});}
      else if(event.key==='Enter'){event.preventDefault();if(cleanText(input.value)&&shown[active])pick(shown[active]);}
    };
    try{
      if(!relationshipOptions){
        const result=await window.PlatformAPI.contacts.options(orgId(),'either');
        if(pop!==relationshipPop||state.relationshipType!==type)return;
        relationshipOptions=(result.contacts||[]).filter(row=>row.contact_id!==state.contact.id);
      }
      render();
    }catch(error){if(pop===relationshipPop)results.innerHTML=`<div class="fm-contact-rel-pop-empty">${escapeHtml(error.message||'Could not load contacts.')}</div>`;}
  }
  function requireRelationshipLabel(){
    if(state.relationshipType!=='other'||cleanText(state.relationshipLabel))return true;
    const label=relationshipPop?.querySelector('[data-relationship-label]');label?.classList.add('invalid');label?.focus();return false;
  }
  function showRelationshipNew(){
    const pop=relationshipPop,type=state.relationshipType;if(!pop)return;
    state.relationshipMode='new';
    const org=newRelationshipKind()==='org',query=cleanText(state.relationshipQuery),split=query.lastIndexOf(' ');
    const first=org||split<0?query:query.slice(0,split),last=org||split<0?'':query.slice(split+1);
    const title=type==='other'?`New ${org?'business':'contact'} · ${cleanText(state.relationshipLabel)}`:`New ${RELATIONSHIP_TITLES[type].toLowerCase()}`;
    pop.innerHTML=`<div class="fm-contact-rel-pop-head"><button type="button" class="fm-contact-rel-pop-icon" data-relationship-back aria-label="Back to search" data-fm-tooltip="Back"><i class="fas fa-arrow-left" aria-hidden="true"></i></button><strong>${escapeHtml(title)}</strong><button type="button" class="fm-contact-rel-pop-icon" data-relationship-close aria-label="Close" data-fm-tooltip="Close"><i class="fas fa-times" aria-hidden="true"></i></button></div><div class="fm-contact-rel-pop-body">${org?`<label>Organization name<input class="fm-contact-input" data-related-first autocomplete="off" required value="${escapeHtml(first)}"></label>`:`<div class="fm-contact-name-fields"><label>First name<input class="fm-contact-input" data-related-first autocomplete="off" required value="${escapeHtml(first)}"></label><label>Last name<input class="fm-contact-input" data-related-last autocomplete="off" value="${escapeHtml(last)}"></label></div>`}<div class="fm-contact-name-fields"><label>Phone<input class="fm-contact-input" type="tel" inputmode="tel" data-related-phone></label><label>Phone label<select class="fm-contact-input" data-related-phone-label>${phoneLabelOptions()}</select></label></div><label>Email<input class="fm-contact-input" type="email" data-related-email></label><label>Address<input class="fm-contact-input" data-related-address></label>${state.trackTimeZones?`<label>Time zone<select class="fm-contact-input" data-related-time-zone><option value="">Select time zone…</option>${timeZones.map(zone=>`<option value="${escapeHtml(zone)}">${escapeHtml(zone.replaceAll('_',' '))}</option>`).join('')}</select></label>`:''}<label>Notes<textarea class="fm-contact-input" data-related-notes rows="2"></textarea></label></div><button type="button" class="fm-contact-btn primary" data-related-create data-related-kind="${org?'org':'human'}">Create and link</button>`;
    placeRelationship();
    pop.querySelector('[data-relationship-close]').onclick=()=>closeRelationship();
    pop.querySelector('[data-relationship-back]').onclick=()=>showRelationshipSearch();
    pop.querySelector('[data-related-create]').onclick=()=>createRelatedContact(type);
    pop.querySelector('[data-related-phone]').addEventListener('input',event=>formatPhoneInput(event.target));
    pop.querySelector('[data-related-first]').focus({preventScroll:true});
  }
  async function createRelatedContact(type){
    readContactInputs();
    if(!validateName({focus:true}))return;
    const panel=relationshipPop;if(!panel)return;
    const first=cleanText(panel.querySelector('[data-related-first]')?.value),last=cleanText(panel.querySelector('[data-related-last]')?.value);
    if(!first){panel.querySelector('[data-related-first]')?.focus();return;}
    const phone=cleanText(panel.querySelector('[data-related-phone]')?.value),emailInput=panel.querySelector('[data-related-email]');
    if(!validPhone(phone)){setMeta('Enter a valid phone number with 7 to 15 digits.');panel.querySelector('[data-related-phone]')?.focus();return;}
    if(emailInput?.value&&!emailInput.validity.valid){setMeta('Enter a valid email address.');emailInput.focus();return;}
    if(!state.stored){scheduleAutosave();}
    if(!await flushAutosave())return;
    const name=[first,last].filter(Boolean).join(' ');
    const related={first_name:first,last_name:last,name,phone,email:cleanText(emailInput?.value),address:cleanText(panel.querySelector('[data-related-address]')?.value),notes:cleanText(panel.querySelector('[data-related-notes]')?.value),time_zone:cleanText(panel.querySelector('[data-related-time-zone]')?.value),contact_kind:panel.querySelector('[data-related-create]')?.dataset.relatedKind==='org'?'org':'human',tags:panel.querySelector('[data-related-create]')?.dataset.relatedKind==='org'?['org']:[],custom_field_values:{primary_phone_label:cleanText(panel.querySelector('[data-related-phone-label]')?.value)}};
    const button=panel.querySelector('[data-related-create]');button.disabled=true;
    try{const saved=(await window.PlatformAPI.contacts.create(orgId(),related)).contact;setRelationship(type,{contact_id:saved.id},saved,state.relationshipLabel);await flushAutosave();}
    catch(error){setMeta(error.message||'Could not create the related contact.');button.disabled=false;}
  }
  function contactTodosEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return false;
    const canViewProjects = window.Portal?.util?.hasPerm?.('view_projects') === true;
    return canViewProjects
      && !!flags.has?.('platform', 'left_column_todo_list')
      && !!window.PlatformActionItems?.renderTodayList;
  }
  function destroyTodoController(){
    state.todoController?.destroy?.();
    state.todoController = null;
  }
  function mountContactTodos(){
    const section = $('#fmContactTodos');
    const mount = $('#fmContactTodoList');
    if (!section || !mount) return;
    const contactId = firstText(state.contact?.id, state.contact?.contact_id);
    const oid = orgId();
    if (!contactTodosEnabled() || !oid || !contactId) {
      section.hidden = true;
      destroyTodoController();
      return;
    }
    section.hidden = false;
    destroyTodoController();
    state.todoController = window.PlatformActionItems.renderTodayList(mount, contactTodoOptions());
  }
  /** The contact's to-do list: its own to-dos and its linked projects' (the left column's list and the To Do tray). */
  function contactTodoOptions(){
    const contactId = firstText(state.contact?.id, state.contact?.contact_id);
    return {
      orgId: orgId(),
      userId: firstText(cfg.userId, window.__APP?.userId, window.Portal?.currentUser?.id),
      contactId,
      contactName: firstText(state.contact?.name),
      contactEmail: firstText(state.contact?.email),
      contactPhone: firstText(state.contact?.phone),
      projectIds: visibleProjects(state.projects || []).map(projectId).filter(Boolean),
      completedOpen: false,
      futureOpen: false,
      dockDeferredSections: true,
      scrollItemsOnly: true,
      showUpcoming: true,
      showFuture: true,
      showProjectContext: true,
      query: { includeAll: true, includeFuture: true }
    };
  }
  /** An open To Do tray follows the contact's projects as they load. */
  function remountTodoTray(){
    const tray = contactTodoTray;
    if (!tray || !state.open) return;
    tray.controller?.destroy?.();
    tray.controller = window.PlatformActionItems.renderTodayList(tray.node, contactTodoOptions());
  }
  function projectStageLabel(project = {}){
    const projection = project.work_projection && typeof project.work_projection === 'object' ? project.work_projection : {};
    const active = Array.isArray(projection.active_instances)
      ? projection.active_instances
      : (Array.isArray(projection.instances) ? projection.instances.filter((instance) => instance && (instance.status === 'active' || instance.status === 'pending')) : []);
    const primary = active.find((instance) => instance?.sales === true) || active[0] || null;
    const label = firstText(primary?.stage_title, primary?.title);
    if (label) return label;
    const lifecycle = projection.lifecycle && typeof projection.lifecycle === 'object'
      ? projection.lifecycle
      : (project.lifecycle && typeof project.lifecycle === 'object' ? project.lifecycle : {});
    const status = firstText(lifecycle.status).toLowerCase();
    if (status === 'lost') return 'Lost';
    if (status === 'completed') return 'Completed';
    if (status === 'canceled' || status === 'cancelled') return 'Cancelled';
    return '';
  }
  function renderProjects(){
    const mount = $('#fmContactProjects');
    const count = $('#fmContactProjectCount');
    if (!mount) return;
    const projects = visibleProjects(state.projects || []);
    if (count) count.textContent = state.loading ? 'Loading...' : `${projects.length} project${projects.length === 1 ? '' : 's'}`;
    if (state.loading) {
      mount.innerHTML = `<div class="fm-contact-empty">${(globalThis.PlatformLanguage?.htmlText("contacts","m_86ecafe542db8d","Loading projects...") ?? "Loading projects...")}</div>`;
      return;
    }
    if (!projects.length) {
      mount.innerHTML = `<div class="fm-contact-empty">${(globalThis.PlatformLanguage?.htmlText("contacts","m_3d87fe0f297c41","No projects are linked to this contact yet.") ?? "No projects are linked to this contact yet.")}</div>`;
      return;
    }
    mount.innerHTML = projects.map((project) => {
      const contact = primaryContact(project);
      return `
        <button type="button" class="fm-contact-project" data-contact-project-id="${String(escapeHtml(projectId(project)))}">
          <strong>${String(escapeHtml(projectTitle(project)))}</strong>
          <span>${String(escapeHtml(firstText(project.address, project.project_type, projectStageLabel(project), 'No address')))}</span>
          <span>${String(escapeHtml(firstText(contact.name, contact.email, contact.phone)))}</span>
          <small>${(globalThis.PlatformLanguage?.htmlText("contacts","m_27136d1254783a","Open project") ?? "Open project")}</small>
        </button>
      `;
    }).join('');
  }
  function render(){
    renderHeader();
    renderRelationships();
    writeContactInputs();setNameRequired(false);
    renderProfile();
    renderHeader();
    renderProjects();
    renderTags();
    const customFields = $('#fmContactCustomFields');
    if (customFields && window.FirstMateCustomFields?.renderEditor) {
      window.FirstMateCustomFields.renderEditor(customFields, state.contact || {}, 'contact', {
        orgId:orgId(),
        location:'overview',
        showSave:false,
        flat:true,
        excludePaths:CONTACT_WINDOW_FIELDS,
        fieldClass:'fm-contact-field',
        inputClass:'fm-contact-input'
      });
    }
  }
  // Fields the window edits with its own controls (the photo, phones, relationships), not in the custom field editor.
  const CONTACT_WINDOW_FIELDS=['profile_photo','secondary_phone','primary_phone_label','secondary_phone_label','relationships.employer','relationships.spouse','relationships.other'];
  function scheduleAutosave(){
    revision++;clearTimeout(saveTimer);setMeta(cleanText(state.contact.name)?'Saving…':'Add a name to save automatically');
    saveTimer=setTimeout(()=>void flushAutosave(),550);
  }
  async function flushAutosave(){
    clearTimeout(saveTimer);if(savePromise)return savePromise;
    if(revision<=savedRevision)return true;
    if(!cleanText(state.contact.name))return false;
    savePromise=(async()=>{while(revision>savedRevision){if(!await saveContact())return false;}return true;})();
    try{return await savePromise;}finally{savePromise=null;}
  }
  /* GP-556: the profile photo cropper. The picture moves under a fixed round frame (drag, or the arrow keys), zooms by
   * slider, wheel or pinch, everything outside the frame is dimmed, and Apply uploads the square inside the frame through
   * the ordinary profile upload. The view is kept in image pixels (the point at the frame's centre and a zoom), so a
   * resize never moves the picture. A new upload opens here first; Replace picks another picture without leaving. */
  let photoCropper=null;
  async function editProfilePhoto(id){
    try {
      const response=await fetch(window.PlatformAPI.media.fileUrl(orgId(),id));if(!response.ok)throw Error('Could not open profile photo');
      await openPhotoCropper(await response.blob(),{title:'Edit profile photo'});
    }catch(error){setMeta(error.message);}
  }
  async function loadCropPicture(blob){
    const url=URL.createObjectURL(blob),image=new Image();image.src=url;
    try{await image.decode();}catch(error){URL.revokeObjectURL(url);throw error;}
    if(!image.naturalWidth||!image.naturalHeight){URL.revokeObjectURL(url);throw Error('Empty picture');}
    return {image,width:image.naturalWidth,height:image.naturalHeight,release(){URL.revokeObjectURL(url);}};
  }
  async function openPhotoCropper(blob,{title='Edit profile photo',uploadIfUnreadable=false}={}){
    photoCropper?.close();
    const identity=state.contact.id;let picture;
    try{picture=await loadCropPicture(blob);}catch(error){
      if(uploadIfUnreadable&&state.contact.id===identity)return uploadContactFiles([blob],true);
      setMeta('Could not open this picture.');return;
    }
    if(state.contact.id!==identity){picture.release();return;}
    injectCSS();
    const dialog=document.createElement('dialog');dialog.className='fm-contact-crop';dialog.setAttribute('aria-label',title);
    dialog.innerHTML=`<h3 class="fm-contact-crop-title">${escapeHtml(title)}</h3>
      <div class="fm-contact-crop-stage"><canvas tabindex="0" aria-label="Photo crop area. Drag or use the arrow keys to move the photo, scroll or pinch to zoom." data-crop-canvas></canvas></div>
      <p class="fm-contact-crop-hint">Drag to move · scroll or pinch to zoom</p>
      <div class="fm-contact-crop-zoom"><button type="button" data-crop-zoom="-1" aria-label="Zoom out"><i class="fas fa-magnifying-glass-minus" aria-hidden="true"></i></button><input type="range" min="1" max="4" step="0.01" value="1" aria-label="Zoom" data-crop-range><button type="button" data-crop-zoom="1" aria-label="Zoom in"><i class="fas fa-magnifying-glass-plus" aria-hidden="true"></i></button></div>
      <div class="fm-contact-crop-actions"><button type="button" class="fm-contact-btn" data-crop-replace><i class="fas fa-image" aria-hidden="true"></i>Replace</button><span></span><button type="button" class="fm-contact-btn" data-crop-cancel>Cancel</button><button type="button" class="fm-contact-btn primary" data-crop-apply autofocus>Apply</button></div>
      <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden data-crop-file>`;
    document.body.append(dialog);
    const canvas=dialog.querySelector('[data-crop-canvas]'),ctx=canvas.getContext('2d'),range=dialog.querySelector('[data-crop-range]');
    // The frame is this share of the stage; the dimmed picture shows around it.
    const FRAME=.84;
    let stage=0,zoom=1,maxZoom=1,cx=0,cy=0,frameId=0,busy=false;
    const minSide=()=>Math.min(picture.width,picture.height);
    // Stage pixels per image pixel: at zoom 1 the picture's short side fills the frame.
    const scale=()=>stage*FRAME/minSide()*zoom;
    const clamp=()=>{
      const half=minSide()/zoom/2;
      cx=Math.min(Math.max(cx,half),picture.width-half);cy=Math.min(Math.max(cy,half),picture.height-half);
    };
    const reset=()=>{
      maxZoom=Math.max(1,Math.min(5,minSide()/128));zoom=1;cx=picture.width/2;cy=picture.height/2;
      range.max=String(maxZoom);range.value='1';range.disabled=maxZoom<=1;
    };
    const draw=()=>{
      frameId=0;if(!stage)return;
      const dpr=window.devicePixelRatio||1,size=Math.round(stage*dpr);
      if(canvas.width!==size){canvas.width=size;canvas.height=size;}
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.imageSmoothingQuality='high';
      ctx.fillStyle='#101828';ctx.fillRect(0,0,stage,stage);
      const k=scale();ctx.drawImage(picture.image,stage/2-cx*k,stage/2-cy*k,picture.width*k,picture.height*k);
      const r=stage*FRAME/2;
      ctx.beginPath();ctx.rect(0,0,stage,stage);ctx.arc(stage/2,stage/2,r,0,Math.PI*2);ctx.fillStyle='rgba(16,24,40,.62)';ctx.fill('evenodd');
      ctx.beginPath();ctx.arc(stage/2,stage/2,r,0,Math.PI*2);ctx.lineWidth=2;ctx.strokeStyle='rgba(255,255,255,.92)';ctx.stroke();
    };
    const paint=()=>{if(!frameId)frameId=requestAnimationFrame(draw);};
    // Move the picture by a distance in stage pixels.
    const pan=(dx,dy)=>{const k=scale();cx-=dx/k;cy-=dy/k;clamp();paint();};
    // Zoom so the image point under (px,py) (stage pixels from the top left) stays under it.
    const zoomAt=(next,px=stage/2,py=stage/2)=>{
      const k=scale(),ix=cx+(px-stage/2)/k,iy=cy+(py-stage/2)/k;
      zoom=Math.min(Math.max(next,1),maxZoom);const k2=scale();cx=ix-(px-stage/2)/k2;cy=iy-(py-stage/2)/k2;
      clamp();range.value=String(zoom);paint();
    };
    const resize=()=>{stage=canvas.parentElement.clientWidth;paint();};
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(resize):null;observer?.observe(canvas.parentElement);
    const local=event=>{const box=canvas.getBoundingClientRect();return {x:event.clientX-box.left,y:event.clientY-box.top};};
    // Pointers on the stage: one drags, two pinch (zoom about their midpoint and follow it).
    const pointers=new Map();
    const pair=()=>{const [a,b]=[...pointers.values()];return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.hypot(a.x-b.x,a.y-b.y)||1};};
    canvas.addEventListener('pointerdown',event=>{
      if(event.button>0)return;canvas.classList.remove('keyboard');
      try{canvas.setPointerCapture(event.pointerId);}catch(_){}
      pointers.set(event.pointerId,local(event));canvas.classList.add('dragging');
    });
    canvas.addEventListener('pointermove',event=>{
      if(!pointers.has(event.pointerId))return;
      const point=local(event);
      if(pointers.size>1){const before=pair();pointers.set(event.pointerId,point);const after=pair();pan(after.x-before.x,after.y-before.y);zoomAt(zoom*after.d/before.d,after.x,after.y);return;}
      const last=pointers.get(event.pointerId);pointers.set(event.pointerId,point);pan(point.x-last.x,point.y-last.y);
    });
    const release=event=>{pointers.delete(event.pointerId);if(!pointers.size)canvas.classList.remove('dragging');};
    canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);canvas.addEventListener('lostpointercapture',release);
    canvas.addEventListener('wheel',event=>{event.preventDefault();const point=local(event);zoomAt(zoom*Math.exp(-event.deltaY*(event.deltaMode===1?.05:.0015)),point.x,point.y);},{passive:false});
    canvas.addEventListener('keydown',event=>{
      // The focus ring shows only while the keyboard moves the picture.
      if(event.key==='Tab')return;canvas.classList.add('keyboard');
      const step=event.shiftKey?40:10,moves={ArrowLeft:[step,0],ArrowRight:[-step,0],ArrowUp:[0,step],ArrowDown:[0,-step]};
      if(moves[event.key]){event.preventDefault();pan(...moves[event.key]);}
      else if(event.key==='+'||event.key==='='){event.preventDefault();zoomAt(zoom*1.1);}
      else if(event.key==='-'||event.key==='_'){event.preventDefault();zoomAt(zoom/1.1);}
    });
    range.addEventListener('input',()=>zoomAt(Number(range.value)));
    dialog.querySelectorAll('[data-crop-zoom]').forEach(button=>button.addEventListener('click',()=>zoomAt(zoom*(Number(button.dataset.cropZoom)>0?1.2:1/1.2))));
    const fileInput=dialog.querySelector('[data-crop-file]');
    dialog.querySelector('[data-crop-replace]').addEventListener('click',()=>fileInput.click());
    fileInput.addEventListener('change',async()=>{
      const file=fileInput.files?.[0];fileInput.value='';if(!file)return;
      try{const next=await loadCropPicture(file);if(!dialog.isConnected){next.release();return;}picture.release();picture=next;reset();paint();}
      catch(_){setMeta('Could not open this picture.');}
    });
    // Window capture: Escape closes the cropper before the modal stack sees it and closes the whole contact window.
    const onKey=event=>{if(event.key!=='Escape')return;event.preventDefault();event.stopImmediatePropagation();if(!busy)close();};
    const close=()=>{
      if(!dialog.isConnected)return;
      window.removeEventListener('keydown',onKey,true);observer?.disconnect();if(frameId)cancelAnimationFrame(frameId);
      picture.release();try{dialog.close();}catch(_){}dialog.remove();if(photoCropper?.dialog===dialog)photoCropper=null;
      $('#fmContactPhotoEdit')?.focus({preventScroll:true});
    };
    window.addEventListener('keydown',onKey,true);
    dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)close();});
    dialog.querySelector('[data-crop-cancel]').addEventListener('click',close);
    // The square inside the frame, at the picture's own resolution up to 1024 pixels a side.
    dialog.querySelector('[data-crop-apply]').addEventListener('click',()=>{
      if(busy)return;busy=true;dialog.querySelectorAll('button').forEach(button=>{button.disabled=true;});
      const side=minSide()/zoom,out=Math.max(1,Math.round(Math.min(1024,side))),output=document.createElement('canvas');
      output.width=out;output.height=out;const octx=output.getContext('2d');octx.imageSmoothingQuality='high';
      octx.fillStyle='#fff';octx.fillRect(0,0,out,out);octx.drawImage(picture.image,cx-side/2,cy-side/2,side,side,0,0,out,out);
      output.toBlob(async photo=>{
        busy=false;close();if(!photo){setMeta('Could not crop this picture.');return;}
        if(state.contact.id!==identity)return;
        await uploadContactFiles([new File([photo],'profile-photo.jpg',{type:'image/jpeg'})],true);
      },'image/jpeg',.92);
    });
    photoCropper={dialog,close};
    reset();dialog.showModal();resize();draw();
  }
  function orgLabel(){return window.PlatformTerminology?.get?.('contacts.org','Org') || 'Org';}
  // GP-257: the `vendor` tag is the Materials supplier; unless the organization renamed the tag, it says the supplier term.
  function catalogLabel(row){return row?.id==='vendor'&&['Supplier','Vendor',''].includes(cleanText(row.label))?(window.PlatformTerminology?.get?.('materials.supplier','Supplier') || 'Supplier'):cleanText(row?.label);}
  function setProfileInput(ref){
    const input=$('[data-fm-cf-input="profile_photo"]');if(!input)return;
    if(ref){const option=new Option('Profile photo',JSON.stringify(ref),true,true);input.appendChild(option);}else input.value='';
  }
  function renderProfile(){
    const mount=$('#fmContactProfile');if(!mount)return;
    const id=state.contact.profile_media_id || state.contact.custom_field_values?.profile_photo?.media_id;
    mount.innerHTML=`<div class="fm-contact-photo-wrap"><button type="button" class="fm-contact-photo-tile" id="fmContactPhotoEdit" aria-label="${id?'Edit profile photo':'Upload profile photo'}">${id?`<img src="${escapeHtml(window.PlatformAPI.media.thumbnailUrl(orgId(),id,320))}" alt="Contact profile photo">`:'<i class="fas fa-camera"></i><span>Upload</span>'}</button><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden id="fmContactPhotoUpload">${id?'<button class="fm-contact-photo-remove" type="button" id="fmContactPhotoRemove" aria-label="Remove profile photo" title="Remove photo"><i class="fas fa-trash-can"></i></button>':''}</div>`;
    const wrap=mount.firstElementChild;if(id){wrap.setAttribute('data-offline-record',id);wrap.setAttribute('data-offline-compact','');markWaiting(mount);}
    $('#fmContactPhotoEdit').addEventListener('click',()=>id?editProfilePhoto(id):$('#fmContactPhotoUpload').click());
    // GP-556: a new picture opens in the cropper before it uploads.
    $('#fmContactPhotoUpload')?.addEventListener('change',event=>{const file=event.target.files?.[0];event.target.value='';if(file)void openPhotoCropper(file,{title:'Crop profile photo',uploadIfUnreadable:true});});
    $('#fmContactPhotoRemove')?.addEventListener('click',()=>{
      state.contact.custom_field_values={...state.contact.custom_field_values,profile_photo:null};state.contact.profile_media_id='';setProfileInput(null);renderProfile();scheduleAutosave();
    });
  }
  // A file kept on this device until it uploads carries the offline UI's mark (docs/architecture/offline.md).
  function markWaiting(root){
    root?.querySelectorAll?.('[data-offline-record]').forEach(node=>{
      if(node.querySelector('[data-contact-waiting]'))return;
      let badge=null;
      try{badge=window.PlatformOfflineUI?.waitingBadge?.({record:node.dataset.offlineRecord,compact:node.hasAttribute('data-offline-compact')})||null;}catch(_){badge=null;}
      if(!badge)return;
      badge.setAttribute('data-contact-waiting','');
      const before=node.querySelector('small');
      if(before)before.before(badge);else node.append(badge);
    });
  }
  async function uploadContactFiles(files,profile=false,slot='media'){
    if(!files?.length)return;
    state.contact.id=ensureContactId(state.contact);
    const ref={contact_id:state.contact.id};
    try {
      setMeta('Uploading…');
      for(const file of files){
        const result=await window.PlatformAPI.media.upload(orgId(),file,{ownerType:'contact',ownerId:ref.contact_id,slot:profile?'profile':slot,collection:'contacts',scope:'contact',metadata:{contact_draft:!state.stored}});
        if(state.contact.id!==ref.contact_id)return;
        draftMedia.push(result.media);
        if(profile){state.contact.custom_field_values={...state.contact.custom_field_values,profile_photo:{media_id:result.media.id}};state.contact.profile_media_id=result.media.id;setProfileInput({media_id:result.media.id});}
      }
      // The photo is the contact's only once the contact is saved: a save that did not happen keeps its own message
      // (GP-557: "Saved" over a failed save left a profile photo that was gone after a refresh).
      scheduleAutosave();
      if(await flushAutosave())setMeta('Saved');else if(!cleanText(state.contact.name))setMeta('Add a name to save automatically');
      renderProfile();if(state.mediaTab)await mountContactGallery();if(state.docsTab)await mountContactDocs();
      if(slot==='document'&&$('#fmContactDocsUpload'))$('#fmContactDocsUpload').value='';
    }catch(error){setMeta(error.message || 'Could not upload media.');}
  }
  // Contact views are apps in App experience (docs/architecture/app-experience.md): contact.projects, contact.media, contact.docs.
  const BUILT_IN_CONTACT_VIEWS=['projects','media','docs'];
  // Views other apps add (docs/architecture/app-studio.md: an organization's own contact views). Each is a tab and a pane
  // the app draws into; whether a person has it is the registering app's own App experience check (`available`).
  const extraViews=new Map();
  const CONTACT_VIEWS={filter:(test)=>contactViewIds().filter(test),find:(test)=>contactViewIds().find(test)};
  const contactViewIds=()=>[...BUILT_IN_CONTACT_VIEWS,...extraViews.keys()];
  const contactViewAllowed=(tab)=>extraViews.has(tab)?extraViews.get(tab).available?.({contact:state.contact,orgId:orgId()})!==false:window.FirstMateEmbeddableApps?.appVisibleHere?.(`contact.${tab}`)!==false;
  function attachExtraView(view){
    if(!contactPanes||view.element)return;
    const tabs=document.querySelector('#fmContactOverlay .fm-contact-tabs');if(!tabs)return;
    view.element=document.createElement('section');view.element.dataset.contactPane=view.id;view.element.dataset.contactExtraView='';
    view.buttonId='fmContactExtraTab_'+view.id.replace(/[^A-Za-z0-9_-]/g,'_');
    const button=document.createElement('button'),icon=document.createElement('i'),label=document.createElement('span');
    button.type='button';button.setAttribute('role','tab');button.dataset.tab=view.id;button.id=view.buttonId;icon.className='fas '+(view.icon||'fa-cube');icon.setAttribute('aria-hidden','true');label.className='pv-tab-label';label.textContent=view.label||view.id;
    button.append(icon,label);button.addEventListener('click',()=>showContactTab(view.id));tabs.append(button);view.button=button;
    contactPanes.add({tab:view.id,element:view.element});syncContactViews();
  }
  /** Mount a visible extra view for the open contact; unmount one that is hidden or was drawn for another contact. */
  function syncExtraViews(){
    for(const view of extraViews.values()){
      if(!view.element)continue;
      const shown=state.open&&state.paneIds.includes(view.id),key=cleanText(state.contact?.id);
      if(view.handle&&(!shown||view.mountedFor!==key)){try{view.handle.destroy?.();}catch(_){}view.handle=null;view.element.replaceChildren();}
      if(shown&&!view.handle){view.mountedFor=key;try{view.handle=view.mount(view.element,{contact:state.contact,contactId:key,orgId:orgId()})||{};}catch(error){view.handle={};console.warn('Contact view '+view.id+' could not mount.',error);}}
    }
  }
  // A view the person unpinned in the window view editor (GP-336) is not a tab, except while it is open.
  const contactViewAppId=(tab)=>extraViews.has(tab)?cleanText(extraViews.get(tab).appId||tab):`contact.${tab}`;
  const contactViewPinned=(tab)=>window.FirstMateWindowViewEditor?.pinned?.('contact',contactViewAppId(tab),true)??true;
  function syncContactViews(){
    for(const [id,tab] of [['fmContactProjectsTab','projects'],['fmContactMediaTab','media'],['fmContactDocsTab','docs'],...[...extraViews.values()].map(view=>[view.buttonId,view.id])]){const button=$('#'+id);if(button)button.hidden=!contactViewAllowed(tab)||(!contactViewPinned(tab)&&!state.paneIds.includes(tab));}
    // The person's order (dragged in the editor); the + stays last (the editor puts it back).
    const strip=document.querySelector('#fmContactOverlay .fm-contact-tabs');
    const wanted=contactViewOrder(),drawn=strip?[...strip.querySelectorAll(':scope > [data-tab]')].map((button)=>button.dataset.tab):[];
    if(strip&&window.FirstMateWindowViewEditor&&drawn.join('|')!==wanted.filter((tab)=>drawn.includes(tab)).join('|'))for(const tab of wanted){const button=strip.querySelector(`:scope > [data-tab="${CSS.escape(tab)}"]`);if(button)strip.append(button);}
    contactViewEditor?.sync();
  }
  const contactViewOrder=()=>window.FirstMateWindowViewEditor?.sortByOrder?.('contact',contactViewIds(),contactViewAppId)||contactViewIds();
  // The window view editor (GP-336, docs/architecture/window-view-editor.md): the same "+" and editor as the project
  // window, over the contact's views. It closes the details column while it is open.
  let contactViewEditor=null,contactViewEditorLoading=null,contactViewEditorColumnWasOpen=false;
  function ensureContactViewEditor(){
    if(contactViewEditor||!contactShell)return;
    const create=(library)=>{
      if(!library||contactViewEditor)return;
      contactViewEditor=library.create({
        kind:'contact',
        title:'Edit contact view',
        strip:()=>document.querySelector('#fmContactOverlay .fm-contact-tabs'),
        cover:()=>document.querySelector('#fmContactOverlay .fm-contact-content'),
        apps:()=>contactViewOrder().filter(contactViewAllowed).map((tab)=>{
          const button=document.querySelector(`#fmContactOverlay .fm-contact-tabs [data-tab="${CSS.escape(tab)}"]`);
          const icon=[...(button?.querySelector('i')?.classList||[])].find((name)=>name.startsWith('fa-')&&name!=='fa-solid')||'';
          return {appId:contactViewAppId(tab),tabId:tab,label:cleanText(button?.querySelector('.pv-tab-label')?.textContent)||tab,icon,pinned:contactViewPinned(tab),defaultPinned:true,offered:false,active:state.paneIds.includes(tab)};
        }),
        header:()=>[...(contactNotesOffered()?[{id:'notes',label:'Notes',icon:'fa-note-sticky',shown:contactNotesShown(),defaultShown:true}]:[]),
          ...(contactTodoOffered()?[{id:'todo',label:'To Do',icon:'fa-list-check',shown:contactTodoShown(),defaultShown:true}]:[]),
          ...(contactHistoryOffered()?[{id:'activity',label:'History',icon:'fa-clock-rotate-left',shown:contactHistoryShown(),defaultShown:true}]:[]),
          ...(contactAgentOffered()?[{id:'agent',label:'Agent',icon:'fa-wand-magic-sparkles',shown:contactAgentShown(),defaultShown:true}]:[])],
        onOpenApp:(app)=>showContactTab(app.tabId),
        onChange:()=>{syncContactViews();contactTrays?.refresh();},
        onToggle:(open)=>{
          if(isPhone()||!contactShell.setSidebarOpen)return;
          if(open){contactViewEditorColumnWasOpen=contactShell.sidebarOpen;if(contactViewEditorColumnWasOpen)contactShell.setSidebarOpen(false);}
          else if(contactViewEditorColumnWasOpen){contactViewEditorColumnWasOpen=false;contactShell.setSidebarOpen(true);}
        }
      });
      syncContactViews();contactTrays?.refresh();
    };
    if(window.FirstMateWindowViewEditor){create(window.FirstMateWindowViewEditor);return;}
    contactViewEditorLoading||=new Promise((resolve)=>{
      const script=document.createElement('script');
      script.src=new URL('../libraries/window-view-editor/window-view-editor.js?v=20261206-unlisted-default-place',location.href).href;
      script.onload=()=>resolve(window.FirstMateWindowViewEditor||null);
      script.onerror=()=>{contactViewEditorLoading=null;resolve(null);};
      document.head.append(script);
    });
    void contactViewEditorLoading.then(create);
  }
  window.addEventListener('fm:window-views:updated',()=>{if(state.open){syncContactViews();contactTrays?.refresh();}});
  const contactAgentOffered=()=>window.Portal?.can?.('apps.assistant')!==false&&typeof window.PlatformAssistant?.mountSurface==='function';
  const contactAgentShown=()=>window.FirstMateWindowViewEditor?.headerShown?.('contact','agent',true)!==false;
  const contactAgentAvailable=()=>contactAgentOffered()&&contactAgentShown();
  const contactNotesOffered=()=>window.Portal?.can?.('channels.project_notes')!==false&&typeof window.Portal?.ProjectNotes?.mount==='function'&&!!window.ChannelsAPI;
  const contactNotesShown=()=>window.FirstMateWindowViewEditor?.headerShown?.('contact','notes',true)!==false;
  const contactNotesAvailable=()=>contactNotesOffered()&&contactNotesShown();
  const contactTodoOffered=()=>window.Portal?.util?.hasPerm?.('view_projects')===true&&typeof window.PlatformActionItems?.renderTodayList==='function';
  const contactTodoShown=()=>window.FirstMateWindowViewEditor?.headerShown?.('contact','todo',true)!==false;
  const contactTodoAvailable=()=>contactTodoOffered()&&contactTodoShown();
  const contactHistoryOffered=()=>typeof window.FirstMateProjectTrays?.mountContactActivity==='function'&&typeof window.PlatformAPI?.contacts?.activity==='function';
  const contactHistoryShown=()=>window.FirstMateWindowViewEditor?.headerShown?.('contact','activity',true)!==false;
  const contactHistoryAvailable=()=>contactHistoryOffered()&&contactHistoryShown();
  function contactAgentContext(){
    const contact=state.contact||{},id=cleanText(contact.id),name=cleanText(contact.name||[contact.first_name,contact.last_name].map(cleanText).filter(Boolean).join(' '));
    return {...(window.Portal?.assistantContext?.read?.()||{}),surface:'contact',...(id?{contactId:id}:{}),...(name?{contactName:name.slice(0,200)}:{})};
  }
  function showContactTab(tab){
    syncContactViews();
    const allowed=CONTACT_VIEWS.filter(contactViewAllowed);
    if(!allowed.length)return;
    setPhoneView('pane');
    contactPanes.apply([{tab:allowed.includes(tab)?tab:allowed[0],weight:1}]);
  }
  function isContactDoc(item){
    const type=cleanText(item.content_type || item.mime_type).toLowerCase();
    return !type.startsWith('image/')&&!type.startsWith('video/')&&!type.startsWith('audio/');
  }
  /** The contact's media records (its draft uploads before the contact is saved). */
  async function contactMediaRows(identity){
    const result=state.stored?await window.PlatformAPI.contacts.media(orgId(),identity):{media:draftMedia};
    return result.media || [];
  }
  /** Docs: the gallery the project Docs tab draws (cards, covers, search, tiles and list, the viewer) over the contact's files. */
  async function mountContactDocs(){
    const mount=$('#fmContactDocs');if(!mount)return;
    state.contact.id=ensureContactId(state.contact);
    const identity=state.contact.id;
    const gallery=window.Portal.ProjectDocsTab?.mountFileGallery;
    if(!mount.querySelector('[data-doc-gallery]'))mount.innerHTML='<div class="fm-contact-empty">Loading docs…</div>';
    try{
      const rows=await contactMediaRows(identity);
      if(!state.open||state.contact.id!==identity)return;
      const docs=rows.filter(isContactDoc);
      if(gallery){
        gallery(mount,{docs:docs.map(row=>({...row,media_id:row.id,title:row.file_name,uploaded_at:row.uploaded_at || row.created_at})),project:{id:identity,title:contactTitle(state.contact)},boundsTarget:mount.closest('.fm-contact-right') || mount,emptyMessage:'Upload PDFs or files for this contact.',onUpload:()=>$('#fmContactDocsUpload').click()});
        return;
      }
      mount.innerHTML=`<div class="fm-contact-docs-head"><h3>Contact docs</h3><button type="button" class="fm-contact-btn" data-contact-docs-add><i class="fas fa-plus" aria-hidden="true"></i> Add doc</button></div><div class="fm-contact-doc-list">${docs.length?docs.map(row=>`<a class="fm-contact-doc" data-offline-record="${escapeHtml(row.id)}" href="${escapeHtml(window.PlatformAPI.media.fileUrl(orgId(),row.id))}" target="_blank" rel="noopener noreferrer"><i class="fas fa-file-lines" aria-hidden="true"></i><span>${escapeHtml(row.file_name || 'Document')}</span><small>Open</small></a>`).join(''):'<div class="fm-contact-empty">No docs for this contact yet.</div>'}</div>`;
      markWaiting(mount);
    }catch(error){mount.textContent=error.message||'Could not load contact docs.';}
  }
  /** A photo from the phone camera bar: the contact's media, like Upload. */
  async function uploadContactCameraPhoto(file){
    state.contact.id=ensureContactId(state.contact);
    const identity=state.contact.id;
    const result=await window.PlatformAPI.media.upload(orgId(),file,{ownerType:'contact',ownerId:identity,slot:'media',collection:'contacts',scope:'contact',metadata:{contact_draft:!state.stored}});
    if(state.contact.id===identity){draftMedia.push(result.media);scheduleAutosave();}
    return result.media;
  }
  /** On a phone, the Take photos bar along the bottom of Photos & Media, as on the project Photos tab. */
  function mountContactCamera(gallery){
    const host=gallery?.parentElement;
    if(!host||!window.FirstMateCamera?.mount)return;
    if(contactCamera?.bar?.isConnected&&contactCamera.bar.parentElement===host)return;
    contactCamera?.destroy?.();
    contactCamera=window.FirstMateCamera.mount(host,{
      label:globalThis.PlatformLanguage?.text("photos","camera_bar","Take photos") ?? "Take photos",
      // The one camera (GP-287): Photo, Video and Scan, with tags and markup saved on the contact's media.
      orgId:orgId(),
      upload:uploadContactCameraPhoto,
      onDone:async(entries=[])=>{
        await Promise.all(entries.map(entry=>entry.settled));
        await flushAutosave();
        if(state.open&&state.mediaTab)await mountContactGallery();
      }
    });
  }
  function photoInAddress(){ const route=window.Portal?.navigation?.read?.() || {}; return route.photoScope==='contact' ? cleanText(route.photo) : ''; }
  /** The photos of the jobs this contact is on, by job, for whoever may see them: the Photos view kept to the contact. */
  async function contactJobPhotos(identity){
    const jobs=new Map();
    if(!state.stored||!window.PlatformAPI?.crm?.kindQuery)return [];
    try{
      let cursor='';
      for(let page=0;page<3;page++){
        const read=await window.PlatformAPI.crm.kindQuery(orgId(),'photos',{definition:{filter:{match:'all',rules:[{field:'satellite',operator:'equals',value:false}]},sort:[{key:'at',dir:'desc'}]},scope:{contact_id:identity},limit:100,...(cursor?{cursor}:{})});
        for(const row of read.rows||[]){
          if(!row.project_id)continue;
          if(!jobs.has(row.project_id))jobs.set(row.project_id,{id:row.project_id,title:row.project_title,photos:[]});
          jobs.get(row.project_id).photos.push({id:row.media_id,media_id:row.media_id,label:row.title,content_type:row.content_type,width:row.width,height:row.height,tags:row.tags,taken_at:row.at,uploaded_at:row.at,updated_at:row.revision,
            uploaded_by_user_id:row.person_id,uploaded_by_name:row.person_name,metadata:{duration_ms:row.duration_ms},...(row.marked_up?{markup_thumbnail:{revision:row.revision}}:{}),
            ...(row.direct_urls?{direct_urls:row.direct_urls,direct_urls_until:row.direct_urls_until}:{}),src:window.PlatformAPI.media.fileUrl(orgId(),row.media_id)});
        }
        cursor=read.next; if(!cursor)break;
      }
    }catch{ /* someone who may not see jobs sees the contact's own photos */ }
    return [...jobs.values()];
  }
  /** Photos & Media: the photo gallery (libraries/view-kinds/photo-gallery.js) over the contact's media and its jobs' photos. Contact media has
   *  no trash yet, so nothing here deletes. Read again, it draws only what differs. */
  async function mountContactGallery(){
    const mount=$('#fmContactGallery');
    if(!window.FirstMatePhotoGallery)await window.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/view-kinds/view-kinds.js','/libraries/view-kinds/photos.js','/libraries/view-kinds/photo-gallery.js']);
    if(!window.FirstMatePhotoGallery||!mount.isConnected)return;
    state.contact.id=ensureContactId(state.contact);
    const identity=state.contact.id;
    try {
      const [rows,jobs]=await Promise.all([contactMediaRows(identity),contactJobPhotos(identity)]);
      if(!state.open || state.contact.id!==identity)return;
      const photos=rows.filter(row=>!isContactDoc(row)).map(row=>({...row,media_id:row.id,label:row.file_name,uploaded_at:row.uploaded_at || row.created_at,tags:row.tags || row.metadata?.tags,src:window.PlatformAPI.media.fileUrl(orgId(),row.id)}));
      const open=window.FirstMatePhotoGallery.of(mount);
      const projects=[{id:'',title:'',photos},...jobs];
      if(open&&open.contact===identity)open.set(photos,{projects});
      else window.FirstMatePhotoGallery.mount(mount,{
        orgId:orgId(),photos,projects,scope:{contact_id:identity},openProject:id=>window.dispatchEvent(new CustomEvent('fm:projects:open',{detail:{project:{id}}})),project:{id:identity,title:contactTitle(state.contact)},remove:false,
        upload:()=>$('#fmContactMediaUpload').click(),addFiles:files=>uploadContactFiles(files),openId:photoInAddress(),
        empty:{icon:'fa-images',title:globalThis.PlatformLanguage?.text("feed_views","photos_none_yet","No photos yet") ?? "No photos yet"}
      }).contact=identity;
      mountContactCamera(mount);
    }catch(error){window.FirstMatePhotoGallery.of(mount)?.destroy();mount.textContent=error.message || 'Could not load contact media.';}
  }
  /** The contact service's fields of a contact; only what the window edits. */
  function contactChanges(contact = {}){
    return {
      contact_kind: contact.contact_kind || 'human',
      name: contact.name || '', first_name: contact.first_name || '', last_name: contact.last_name || '',
      email: contact.email || '', phone: contact.phone || '', address: contact.address || '', time_zone: contact.time_zone || '',
      company: contact.company || '', notes: contact.notes || '', birthday: contact.birthday || '',
      tags: Array.isArray(contact.tags) ? contact.tags.map(cleanText).filter(Boolean) : [],
      custom_field_values: { ...(contact.custom_field_values || {}) }
    };
  }
  /** Equal for saving: key order and empty entries ('' or null) do not count as a change. */
  function sameContactValue(a, b){
    const plain=(value)=>Array.isArray(value)?value.map(plain):value&&typeof value==='object'
      ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,plain(value[key])]).filter(([,entry])=>entry!==''&&entry!=null))
      :(value??'');
    return JSON.stringify(plain(a))===JSON.stringify(plain(b));
  }
  async function saveContact(){
    const savingRevision=revision;
    let contact = readContactInputs();
    if(!validPhone(contact.phone) || !validPhone(contact.custom_field_values?.secondary_phone)){
      setMeta('Enter a valid phone number with 7 to 15 digits.');
      revealDetails();
      (!validPhone(contact.phone)?$('#fmContactPhone'):$('#fmContactSecondaryPhone'))?.focus();
      return false;
    }
    const customFieldMount = $('#fmContactCustomFields');
    if (customFieldMount && window.FirstMateCustomFields?.editorValues) {
      // Only the fields the editor shows are checked here, read for this organization (GP-567: a hidden field failing
      // its check stopped every save, so an uploaded profile photo was gone after a refresh).
      const shown = window.FirstMateCustomFields.fieldsFor?.('contact', contact, { orgId:orgId(), location:'overview' })?.filter(field=>!CONTACT_WINDOW_FIELDS.includes(field.path));
      const validation = window.FirstMateCustomFields.validateEditor?.(customFieldMount, contact, 'contact', shown);
      if (validation && !validation.valid) {
        setMeta(validation.first?.message || 'Please check the custom fields.');
        revealDetails();
        customFieldMount.querySelector(`[data-fm-cf-input="${CSS.escape(validation.first?.key || '')}"]`)?.focus?.();
        return false;
      }
      contact = {
        ...contact,
        custom_field_values:validation?.values || window.FirstMateCustomFields.editorValues(customFieldMount, contact, 'contact')
      };
      state.contact = contact;
    }
    if (!validateName()) return false;
    contact.id = ensureContactId(contact);
    state.contact = contact;
    setMeta('Saving...');
    // A contact opened by id is a stored record; one that is not (yet) is created with the id its draft media already uses.
    let saved;
    try {
      const changes = contactChanges(contact);
      // A stored contact is patched with what this window changed only (GP-557): a field the window did not touch
      // keeps what the record has, even if the record changed elsewhere since it was read.
      const before = state.stored ? contactChanges(state.originalContact || {}) : null;
      if (before) for (const key of Object.keys(changes)) if (sameContactValue(changes[key], before[key])) delete changes[key];
      if (before && !Object.keys(changes).length) saved = { contact: { id: contact.id } };
      else if (state.stored) {
        saved = await window.PlatformAPI.contacts.update(orgId(), contact.id, changes).catch(error => {
          if (error?.code === 'contact_not_found' || error?.status === 404) return null;
          throw error;
        });
      }
      if (!saved) saved = await window.PlatformAPI.contacts.create(orgId(), { ...contactChanges(contact), id: contact.id });
      saved = saved?.contact;
    } catch(error){ setMeta(error.message || 'Could not save contact.'); return false; }
    if (!saved?.id) { setMeta('Could not save contact.'); return false; }
    // A new contact joins the route on its first save, as open() does for a stored one: the Contacts tab reloads on
    // fm:projects:refresh and closes a contact window the route does not name (GP-284).
    if (!state.stored && state.open && !window.Portal?.navigation?.applying && !cleanText(window.Portal?.navigation?.read?.()?.contact)) {
      window.Portal?.navigation?.push?.({ contact:saved.id }, { source:'contact-open', ownedKeys:['contact'] });
    }
    state.stored = true;
    state.contact = { ...(revision===savingRevision?contact:state.contact), id: saved.id };
    state.originalContact = { ...contact };
    state.saved = true;
    window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
    savedRevision=savingRevision;
    renderHeader();renderProjects();
    if (!state.todoController) mountContactTodos();
    setMeta(revision===savingRevision?'Saved':'Saving…');
    return true;
  }

  async function refreshProjects(provided = [], options = {}){
    state.loading = true;
    renderProjects();
    state.projects = visibleProjects(await loadContactProjects(state.contact, provided, options).catch(() => dedupeProjects(provided)));
    state.loading = false;
    renderProjects();
    // The project list feeds the to-do scope (project to-dos union contact
    // to-dos), so remount once the linked projects are known.
    if (state.open) { mountContactTodos(); remountTodoTray(); }
  }
  async function openProject(project){
    const contact = readContactInputs();
    let targetProject = project;
    if (project?._summary && orgId() && window.PlatformAPI?.projects?.get) {
      setMeta('Opening project...');
      const result = await window.PlatformAPI.projects.get(orgId(), projectId(project)).catch(() => null);
      targetProject = projectFromDocument(result?.document) || project;
    }
    const saved = window.Portal.ProjectStore?.save?.(targetProject) || targetProject;
    state.projects = visibleProjects([saved, ...state.projects]);
    const context = { contact, projects: visibleProjects(state.projects) };
    close({ skipHistory:true });
    if (window.Portal.modules?.request?.openProject) {
      window.Portal.modules.request.openProject(saved, { contactContext: context, history:'push' });
    } else {
      window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project: saved, contactContext: context } }));
    }
  }

  async function createProjectForContact(){
    const contact = readContactInputs();
    if (!validateName()) {
      return;
    }
    if (!state.saved || !firstText(state.contact.id)) {
      scheduleAutosave();const saved = await flushAutosave();
      if (!saved) return;
    }
    const savedContact = readContactInputs();
    const id = `project_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const base = {
      id,
      title: (globalThis.PlatformLanguage?.text("contacts","m_0747045bf3d919","New Project") ?? "New Project"),
      project_title: 'New Project',
      address: savedContact.address || '',
      project_type: 'residential',
      lat: savedContact.lat || '',
      lng: savedContact.lng || '',
      address_components: savedContact.address_components || {},
      project_notes: '',
      workflow_state: 'draft',
      measurement: {},
      measurement_project: {},
      events: [],
      proposals: [],
      photos: [],
      updated_at: new Date().toISOString()
    };
    // The project is created, then the contact is linked through the contacts API, which writes the project's contacts.
    let project;
    try {
      setMeta('Creating project...');
      if (!await window.Portal.ProjectStore.saveRemote(base)) throw Error('Could not create the project.');
      await window.PlatformAPI.contacts.setProjectContacts(orgId(), id, [{ contact_id: savedContact.id, primary: true }]);
      project = projectFromDocument((await window.PlatformAPI.projects.get(orgId(), id))?.document) || base;
      window.Portal.ProjectStore?.cache?.(project);
    } catch(error){ setMeta(error.message || 'Could not create the project.'); return; }
    setMeta('');
    state.projects = visibleProjects([project, ...state.projects]);
    window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
    openProject(project);
  }
  /* GP-557: one contact identity. Every way into a contact (search, a project's contact card, the Contacts tab, the
   * phone tray, comms, notifications, CRM, app host, flows) names it by id; the window then works on the stored record,
   * read fresh (a merged contact resolves to the one it was merged into). What the opener passed only fills a contact
   * that is not stored yet. `missing`: the id is not a contact here (an old project-copy or customer id), so it must not
   * be used for media or saved under; `unknown`: no id, or the record could not be read (offline). */
  async function resolveStoredContact(id){
    if(!id||!orgId()||!window.PlatformAPI?.contacts?.get)return {status:'unknown'};
    try{
      const result=await window.PlatformAPI.contacts.get(orgId(),id);
      return result?.contact?.id?{status:'stored',contact:result.contact,projectIds:Array.isArray(result.project_ids)?result.project_ids:[]}:{status:'unknown'};
    }catch(error){
      return error?.code==='contact_not_found'||error?.status===404?{status:'missing'}:{status:'unknown',error};
    }
  }
  async function open(contact = {}, options = {}){
    const ticket=++openTicket;
    await shellReady;
    if(state.open)await flushAutosave();
    const fallbackProject = contact?.project || (Array.isArray(options.projects) ? options.projects[0] : null);
    const offered = normalizeContact(contact || {}, fallbackProject);
    const resolved = await resolveStoredContact(offered.id);
    if(ticket!==openTicket)return false;
    if(resolved.status==='missing'&&options.fromRoute){
      // An address naming a contact that is not stored opens nothing (and says so in the address no longer).
      if(!window.Portal?.navigation?.applying)window.Portal?.navigation?.replace?.({contact:null},{source:'contact-missing',ownedKeys:['contact']});
      return false;
    }
    if(resolved.status==='unknown'&&offered.id&&!contactHasContent(offered))throw resolved.error||Error('This contact could not be opened.');
    const nextContact = resolved.status==='stored'
      ? {...normalizeContact(resolved.contact), project_ids:resolved.projectIds}
      : resolved.status==='missing' ? {...normalizeContact({...(contact || {}), id:'', contact_id:''}), id:''} : offered;
    const overlay = ensureUI();
    syncContactViews();
    contactViewEditor?.close({restoreFocus:false});
    ensureContactViewEditor();
    const firstView=contactViewOrder().find((tab)=>contactViewAllowed(tab)&&contactViewPinned(tab))||CONTACT_VIEWS.find(contactViewAllowed)||'projects';
    const wanted=options.tab||(options.fromRoute&&photoInAddress()?'media':''),requested=wanted&&contactViewAllowed(wanted)?wanted:firstView;
    const layout={panes:[{tab:requested}],...options.layout};
    contactShell.validate({...layout,tray:null});
    if(layout.tray!=null&&!contactTrays.available({contact:nextContact,orgId:orgId()}).includes(layout.tray))throw Error('Unavailable window tray: '+layout.tray);
    clearTimeout(saveTimer);revision=0;savedRevision=0;draftMedia=[];
    state.secondaryPhoneOpen=!!cleanText(nextContact.custom_field_values?.secondary_phone);
    closeRelationship({immediate:true});state.relationshipNames={};state.relationshipContacts={};state.returnToContact=options.returnToContact||null;
    contactTrays.reset();contactShell.reset();contactShell.setSidebarOpen?.(detailsStartOpen(nextContact));
    state.contact = nextContact;
    state.originalContact = { ...state.contact };
    const initialProjects = dedupeProjects(options.projects || (contact?.project ? [contact.project] : []));
    const projectsComplete = options.projectsComplete === true || options.complete === true;
    state.projects = visibleProjects(initialProjects);
    state.stored = resolved.status==='stored' || (resolved.status==='unknown' && !!state.contact.id);
    state.saved = !!(state.contact.id || state.projects.length);
    state.loading = false;
    state.open = true;
    overlay.classList.add('active');
    contactWindow?.setVisible(true);
    // There is one contact window: opening a contact while it is minimized brings it back (GP-544).
    if (contactWindow?.state?.mode === 'minimized') { contactWindow.restore?.(); contactWindow.focus?.(); }
    const routeContactId = contactRouteId();
    if (options.fromRoute && routeContactId) {
      const placement = window.FirstMateWindows?.takeReloadPlacement?.('contact:' + routeContactId);
      if (placement) contactWindow?.applyPlacement?.(placement);
    }
    if (routeContactId && !options.fromRoute && !window.Portal?.navigation?.applying) {
      window.Portal?.navigation?.push?.({
        tab:'contacts',
        contact:routeContactId,
        project:null,
        projectTab:null,
        photo:null,
        photoScope:null
      }, { source:'contact-open', ownedKeys:['contact'] });
    }
    syncContactWindowModalRegistration();
    state.mediaTab=false;state.docsTab=false;
    // A phone opens on Details unless a view was asked for.
    setPhoneView(options.tab&&contactViewAllowed(options.tab)?'pane':'details');
    contactShell.apply(layout);
    syncExtraViews();
    render();
    window.PlatformAPI?.contacts?.settings(orgId()).then(result=>{state.catalog=result.settings?.tags || [];state.trackTimeZones=result.settings?.track_time_zones===true;if(state.open){renderTags();renderTimeZone();}}).catch(error=>setMeta(error.message));
    for(const row of relationshipRows())void loadRelationshipContact(row.key,row.ref);
    mountContactTodos();
    if (projectsComplete && state.projects.length) {
      renderProjects();
    } else if (contactHasLookupIdentity(state.contact) || state.projects.length) {
      refreshProjects(state.projects, { complete: projectsComplete });
    } else {
      state.loading = false;
      state.projects = [];
      renderProjects();
    }
    setMeta('');
    setTimeout(() => {
      initAddressAutocomplete();
      // A phone would raise its keyboard over the contact; it waits for a tap.
      if (!isPhone()) $('#fmContactFirstName')?.focus();
    }, 40);
  }
  async function close(options = {}){
    contactViewEditor?.close({restoreFocus:false});
    if(revision>savedRevision && cleanText(state.contact.name) && !await flushAutosave())return;
    clearTimeout(saveTimer);
    state.handle?.unregister?.();
    state.handle = null;
    state.open = false;
    closeRelationship({immediate:true});
    if(contactCamera?.isOpen?.())contactCamera.close?.();
    contactTrays?.reset();
    syncExtraViews();
    destroyTodoController();
    $('#fmContactOverlay')?.classList.remove('active');
    contactWindow?.setVisible(false);
    if (!options.skipHistory && !options.fromRoute) {
      window.Portal?.navigation?.backOrClose?.(['contact'], { contact:null, userTab:null }, { source:'contact-close' });
    }
  }

  window.Portal.modules = window.Portal.modules || {};
  window.addEventListener('fm:contact-settings:updated',event=>{state.trackTimeZones=event.detail?.track_time_zones===true;if(state.open)renderTimeZone();});
  window.addEventListener('fm:contact-tags:updated',()=>{if(state.open)window.PlatformAPI?.contacts?.settings(orgId()).then(result=>{state.catalog=result.settings?.tags||[];renderTags();}).catch(()=>{});});
  window.Portal.modules.contacts = { open, close, openProject,
    async setLayout(layout){await shellReady;ensureUI();return contactShell.apply(layout);},
    async registerTray(definition){await shellReady;ensureUI();return contactTrays.register(definition);},
    /** Add a view (a tab and its pane) to every contact window: { id, label, icon, available?(context), mount(node, { contact, contactId, orgId }) -> { destroy? } }. */
    registerView(definition){
      const id=cleanText(definition?.id);
      if(!id||BUILT_IN_CONTACT_VIEWS.includes(id)||typeof definition.mount!=='function')throw Error('A contact view needs its own id and a mount function.');
      if(extraViews.has(id))return false;
      const view={id,label:cleanText(definition.label)||id,icon:cleanText(definition.icon),available:definition.available,mount:definition.mount,element:null,button:null,buttonId:'',handle:null,mountedFor:''};
      extraViews.set(id,view);attachExtraView(view);return true;
    },
    unregisterView(id){const view=extraViews.get(cleanText(id));if(!view)return false;try{view.handle?.destroy?.();}catch(_){}view.button?.remove();if(view.element)view.element.hidden=true;extraViews.delete(view.id);return true;}
  };
  // Views registered before this file loaded.
  for(const definition of window.Portal.contactViewQueue||[]){try{window.Portal.modules.contacts.registerView(definition);}catch(_){}}
  window.Portal.contactViewQueue=[];
})();
