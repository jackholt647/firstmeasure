/* public/libraries/apps/contacts/app.js
 * My Contacts portal tab.
 */
(function(){
  const Portal = window.Portal || {};
  const util = Portal.util || {};
  const escapeHtml = util.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[match])));
  const showToast = Portal.ui?.showToast || (() => {});
  /* On a phone a select opens the platform's dropdown (a listbox beside the field, as in
   * Settings › Reports defaults) instead of the browser's picker. The select stays the
   * source of truth: picking sets its value and fires input and change. The same copy is in
   * the contact window (modal.js), which can load without this file; whichever loads first defines it. */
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


  const TILE_PROJECT_LIMIT = 3;
  const LS_VIEW_KEY = 'fm_contacts_view_v2';
  const LS_SORT_KEY = 'fm_contacts_sort_v1';
  const LS_SORT_DIR_KEY = 'fm_contacts_sort_dir_v1';
  // GP-568: what the list is sorted by and in which order, both picked in one icon menu. Each key has a natural order
  // (names A to Z, the newest first, the most projects first) that a new key starts in.
  const SORT_KEYS = ['name','recent','projects'];
  const NATURAL_DIR = { name:'asc', recent:'desc', projects:'desc' };
  const storedSort = (() => { try { return localStorage.getItem(LS_SORT_KEY); } catch (_) { return null; } })();
  const initialSort = SORT_KEYS.includes(storedSort) ? storedSort : 'name';
  const storedSortDir = (() => { try { return localStorage.getItem(LS_SORT_DIR_KEY); } catch (_) { return null; } })();
  // GP-233: which kinds of contact show is the contact-type filter (contact-types.js), kept under this list name.
  const TYPE_LIST = 'contacts';
  const ContactTypes = () => window.FirstMateContactTypes || null;
  // The portal shows its mobile top bar (with this tab's title) at this width.
  const MOBILE_QUERY = '(max-width: 820px)';
  const isMobile = () => { try { return !!window.matchMedia?.(MOBILE_QUERY).matches; } catch (error) { return false; } };
  // On a phone (window-manager's phone width) import and contact settings open as a bottom sheet over the list.
  const SHEET_QUERY = '(max-width: 760px)';
  const usesSheet = () => { try { return !!window.FirstMateWindows?.attach && !!window.matchMedia?.(SHEET_QUERY).matches; } catch (error) { return false; } };
  const initialRoute = Portal.navigation?.read?.() || {};
  const state = {
    root: null,
    workspace: ['import','settings'].includes(initialRoute.contactsWorkspace) ? initialRoute.contactsWorkspace : 'list',
    settingsHandle: null,
    sheet: null,
    projects: [],
    contacts: [],
    view: localStorage.getItem(LS_VIEW_KEY) === 'tiles' ? 'tiles' : 'list',
    sort: initialSort,
    sortDir: ['asc','desc'].includes(storedSortDir) ? storedSortDir : NATURAL_DIR[initialSort],
    typeHidden: window.FirstMateContactTypes?.readHidden(TYPE_LIST) || new Set(),
    suppliers: [],
    loading: false,
    loadedAt: 0,
    tagCatalog:[],
    // GP-497: list rows whose projects are opened out under the row (desktop).
    expanded: new Set(),
    error: ''
  };

  function cleanText(...values){
    for (const value of values) {
      if (value && typeof value === 'object') continue;
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }

  function objectValue(source, ...keys){
    if (!source || typeof source !== 'object' || Array.isArray(source)) return '';
    for (const key of keys) {
      const text = cleanText(source[key]);
      if (text) return text;
    }
    return '';
  }

  function orgId(){
    return cleanText(Portal.cfg?.userOrgId, Portal.cfg?.orgId, window.__APP?.userOrgId, window.__APP?.orgId);
  }

  function projectFromDocument(document){
    const data = document?.data && typeof document.data === 'object' ? document.data : null;
    if (!data) return null;
    const documentId = cleanText(document.id);
    const id = cleanText(data.platform_project_id, data.base_project_id, data.id, documentId);
    const title = cleanText(data.title, data.project_title, data.project_name, data.projectName, data.name);
    return {
      ...data,
      id,
      platform_project_id: cleanText(data.platform_project_id, id),
      base_project_id: cleanText(data.base_project_id, id),
      title: title || cleanText(data.address, id),
      project_title: cleanText(data.project_title, title),
      contacts: Array.isArray(data.contacts) ? data.contacts : [],
      events: Array.isArray(data.events) ? data.events : []
    };
  }

  function projectId(project = {}){
    return cleanText(project.platform_project_id, project.base_project_id, project.id);
  }

  function projectTitle(project = {}){
    return cleanText(project.title, project.project_title, project.project_name, project.projectName, project.name, project.address, 'Project');
  }

  function projectAddress(project = {}){
    const address = cleanText(project.address, project.customer_address, project.primary_contact_address);
    if (address) return address;
    const parts = [
      project.street,
      project.city,
      project.state,
      project.zip || project.postal_code
    ].map(cleanText).filter(Boolean);
    return parts.join(', ');
  }

  function normalizeKey(value){
    return cleanText(value).toLowerCase().replace(/\s+/g, ' ');
  }

  function phoneDigits(value){
    return cleanText(value).replace(/[^\d]/g, '');
  }




  function parseDate(...values){
    const text = cleanText(...values);
    if (!text) return null;
    const date = new Date(text);
    return Number.isFinite(date.getTime()) ? date : null;
  }

  function projectDate(project = {}){
    return parseDate(
      project.updated_at,
      project.completed_at,
      project.created_at,
      project.appointment_at,
      project.scheduled_at,
      project.measurement?.submitted_at,
      project.measurement_project?.submitted_at
    ) || new Date(0);
  }

  function dateLabel(date){
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()) || date.getTime() === 0) return 'No date';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function stageLabel(project = {}){
    const projection = project.work_projection && typeof project.work_projection === 'object' ? project.work_projection : {};
    const active = Array.isArray(projection.active_instances)
      ? projection.active_instances
      : (Array.isArray(projection.instances) ? projection.instances.filter((instance) => instance && (instance.status === 'active' || instance.status === 'pending')) : []);
    const primary = active.find((instance) => instance?.sales === true) || active[0] || null;
    const label = cleanText(primary?.stage_title, primary?.title);
    if (label) return label;
    const lifecycle = projection.lifecycle && typeof projection.lifecycle === 'object'
      ? projection.lifecycle
      : (project.lifecycle && typeof project.lifecycle === 'object' ? project.lifecycle : {});
    const status = cleanText(lifecycle.status).toLowerCase();
    if (lifecycle.new_lead === true) return 'New lead';
    if (status === 'lost') return 'Lost';
    if (status === 'completed') return 'Completed';
    if (status === 'canceled' || status === 'cancelled') return 'Cancelled';
    return 'No stage';
  }

  // What a linked project says about its contacts (docs/architecture/opportunities.md):
  // a lead has a project with an open opportunity (a new lead counts) and no won one;
  // a customer has a project with a won one.
  function opportunityFacts(project = {}){
    const lifecycle = project.lifecycle && typeof project.lifecycle === 'object' ? project.lifecycle : {};
    const opportunities = lifecycle.opportunities && typeof lifecycle.opportunities === 'object' ? lifecycle.opportunities : {};
    const won = Number(opportunities.won || 0) > 0 || !!cleanText(lifecycle.sold_at);
    return { newLead: lifecycle.new_lead === true, openLead: Number(opportunities.open || 0) > 0 && !won, won };
  }

  function projectSummary(project = {}){
    const date = projectDate(project);
    return {
      id: projectId(project),
      title: projectTitle(project),
      address: projectAddress(project),
      stage: stageLabel(project),
      date,
      dateMs: date.getTime(),
      dateLabel: dateLabel(date),
      ...opportunityFacts(project),
      ...(ContactTypes()?.projectFacts(project) || {}),
      project
    };
  }


  // The list is the contact store (docs/architecture/contacts.md); projects add the work each person is on. GP-233:
  // each contact has its types (contact-types.js), and a supplier no contact stands for is listed as one of its own.
  function buildContacts(projects = [], stored = [], suppliers = []){
    const byId = new Map();
    stored.forEach((contact) => {
      if (!contact || !contact.id) return;
      byId.set(contact.id, {
        key: `id:${contact.id}`,
        id: contact.id,
        name: cleanText(contact.name, contact.email, contact.phone, 'Unknown contact'),
        email: cleanText(contact.email),
        phone: cleanText(contact.phone),
        address: cleanText(contact.address),
        contact_kind: contact.contact_kind || 'human',
        profile_media_id: contact.profile_media_id || '',
        custom_field_values: contact.custom_field_values || {},
        tags: (Array.isArray(contact.tags) ? contact.tags : []).map((tag) => cleanText(tag)).filter(Boolean),
        imported_at: cleanText(contact.imported_at),
        import_source: cleanText(contact.import_source),
        projects: [],
        projectIds: new Set(),
        latestDateMs: 0
      });
    });
    projects.forEach((project) => {
      const projectRef = projectSummary(project);
      (Array.isArray(project.contacts) ? project.contacts : []).forEach((linked) => {
        const record = byId.get(cleanText(linked?.id, linked?.contact_id));
        if (!record) return;
        if (record.projectIds.has(projectRef.id)) return;
        record.projectIds.add(projectRef.id);
        record.projects.push(projectRef);
        record.latestDateMs = Math.max(record.latestDateMs, projectRef.dateMs || 0);
      });
    });
    const types = ContactTypes();
    const supplierIndex = types?.supplierIndex(suppliers);
    const listed = Array.from(byId.values()).map((contact) => {
      contact.projects.sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0) || a.title.localeCompare(b.title));
      contact.projectCount = contact.projects.length;
      contact.latestDateLabel = dateLabel(new Date(contact.latestDateMs || 0));
      contact.types = types ? types.ofContact(contact, { projects:contact.projects, suppliers:supplierIndex }) : [];
      return contact;
    });
    const stands = new Set(listed.flatMap((contact) => [contact.email, contact.phone].map((value) => supplierIndex?.of(value)?.id).filter(Boolean)));
    const supplierRows = (Array.isArray(suppliers) ? suppliers : []).filter((supplier) => supplier?.id && !supplier.archived && !stands.has(supplier.id)).map((supplier) => ({
      key:`supplier:${supplier.id}`, id:'', name:cleanText(supplier.name, supplier.order_email, supplier.phone, 'Supplier'),
      email:cleanText(supplier.order_email), phone:cleanText(supplier.phone), address:cleanText(supplier.address), contact_kind:'org',
      tags:[], projects:[], projectIds:new Set(), projectCount:0, latestDateMs:0, latestDateLabel:'—', types:['supplier'], _supplier:supplier
    }));
    return [...listed, ...supplierRows];
  }

  function typeCatalog(){ return ContactTypes()?.catalog(state.tagCatalog) || []; }
  function typeCounts(){
    const contacts = state.contacts.filter((contact) => !sharingView() || sharingView().matches(contact, contact.id));
    return ContactTypes()?.counts(contacts, (contact) => contact.types || []) || new Map();
  }
  function typeShown(contact){
    // Shared contacts from a partner have no type here: they follow the sharing filters only.
    return contact._shared || !ContactTypes() || ContactTypes().shown(contact.types || [], state.typeHidden);
  }

  let contactSharing;
  const sharingView = () => contactSharing ||= window.FirstMateSharedList?.create('contact', orgId);
  function sortedContacts(){
    const filtered = state.contacts.filter(c => typeShown(c) && (!sharingView() || sharingView().matches(c,c.id)));
    const by = {
      name:(a, b) => a.name.localeCompare(b.name),
      recent:(a, b) => (a.latestDateMs || 0) - (b.latestDateMs || 0),
      projects:(a, b) => (a.projectCount || 0) - (b.projectCount || 0)
    }[state.sort] || ((a, b) => a.name.localeCompare(b.name));
    const sign = state.sortDir === 'desc' ? -1 : 1;
    filtered.sort((a, b) => sign * by(a, b) || a.name.localeCompare(b.name) || (b.latestDateMs || 0) - (a.latestDateMs || 0));
    return filtered;
  }

  function contactAvatar(contact = {}){
    const letter = cleanText(contact.name, contact.email, contact.phone).charAt(0).toUpperCase() || '?';
    if(contact.profile_media_id)return `<img class="ct-avatar ct-avatar-photo" alt="Contact profile photo" loading="lazy" src="${escapeHtml(window.PlatformAPI.media.thumbnailUrl(orgId(),contact.profile_media_id,160))}">`;
    return `<span class="ct-avatar">${escapeHtml(letter)}</span>`;
  }

  // GP-497: one project as a small tile: a tile's project list and a list row's opened projects.
  function projectButton(project){
    return `
      <button type="button" class="ct-project-row" data-ct-project="${escapeHtml(project.id)}" data-fm-tooltip="Open project">
        <i class="fas fa-folder" aria-hidden="true"></i>
        <span class="ct-project-main">
          <span>${escapeHtml(project.title)}</span>
          <small>${escapeHtml(project.address || project.stage)}</small>
        </span>
        <span class="ct-project-meta">${escapeHtml(project.dateLabel)}</span>
      </button>
    `;
  }

  function projectRows(contact, limit = TILE_PROJECT_LIMIT){
    if (!contact.projects.length) return '';
    const visible = contact.projects.length > limit ? contact.projects.slice(0, limit - 1) : contact.projects;
    const more = contact.projects.length - visible.length;
    return `
      <div class="ct-project-list">
        ${visible.map(projectButton).join('')}
        ${more ? `<button type="button" class="ct-more" data-ct-open-contact="${escapeHtml(contact.key)}">
          <strong>${((v0) => globalThis.PlatformLanguage?.htmlText("contacts","m_bdd2018a2c9640",`... ${v0} more`,{v0}) ?? `... ${v0} more`)(escapeHtml(String(more)))}</strong>
          <small>${((v1) => globalThis.PlatformLanguage?.htmlText("contacts","m_1ef3679187884e",`${v1} total projects`,{v1}) ?? `${v1} total projects`)(escapeHtml(String(contact.projectCount)))}</small>
        </button>` : ''}
      </div>
    `;
  }

  // GP-257: the `vendor` tag is the Materials supplier; unless the organization renamed the tag, it says the supplier term.
  function tagLabel(tag){const row=state.tagCatalog.find(row=>row.id===tag);return tag==='org'?(window.PlatformTerminology?.get?.('contacts.org','Org') || 'Org'):tag==='vendor'&&['Supplier','Vendor',''].includes(String(row?.label||'').trim())?(window.PlatformTerminology?.get?.('materials.supplier','Supplier') || 'Supplier'):row?.label || tag;}
  function tagChips(contact = {}, limit = 4){
    const tags = Array.isArray(contact.tags) ? contact.tags : [];
    if (contact._supplier) return `<div class="ct-tags"><span class="ct-tag ct-tag-supplier"><i class="fas fa-store" aria-hidden="true"></i>${escapeHtml(typeCatalog().find((type) => type.id === 'supplier')?.label || 'Supplier')}</span></div>`;
    if (!tags.length) return '';
    const visible = tags.slice(0, limit);
    const more = tags.length - visible.length;
    return `
      <div class="ct-tags">
        ${visible.map((tag) => `<span class="ct-tag">${escapeHtml(tagLabel(tag))}</span>`).join('')}
        ${more > 0 ? `<span class="ct-tag ct-tag-more">+${escapeHtml(String(more))}</span>` : ''}
      </div>
    `;
  }

  // FM-546: calling a contact opens the FirstMate phone (calling-runtime.js); tel: is only the fallback.
  function callAttributes(contact = {}){
    const id = contact._shared ? '' : cleanText(contact.id);
    return ` data-fm-customer-call="${escapeHtml(cleanText(contact.phone))}" data-customer-name="${escapeHtml(contact.name)}"${id ? ` data-contact-id="${escapeHtml(id)}"` : ''}`;
  }

  function contactLine(contact = {}){
    const items = [
      contact.email ? `<a href="mailto:${escapeHtml(contact.email)}">${escapeHtml(contact.email)}</a>` : '',
      contact.phone ? `<a href="tel:${escapeHtml(phoneDigits(contact.phone))}"${callAttributes(contact)}>${escapeHtml(contact.phone)}</a>` : ''
    ].filter(Boolean);
    return items.length ? items.join('<span class="ct-dot"></span>') : `<span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_c0b046415d9560","No email or phone") ?? "No email or phone")}</span>`;
  }

  // Phone-only: one-tap call and email on a list row, and the count and date as one line.
  function mobileQuickActions(contact = {}){
    const name = escapeHtml(contact.name);
    const callLabel = globalThis.PlatformLanguage?.htmlText("contacts","m_8d4eaa0da004be","Call") ?? "Call";
    const emailLabel = globalThis.PlatformLanguage?.htmlText("contacts","m_5d2b9327181e33","Email") ?? "Email";
    const call = contact.phone ? `<a class="ct-quick" href="tel:${escapeHtml(phoneDigits(contact.phone))}"${callAttributes(contact)} aria-label="${callLabel} ${name}" data-fm-tooltip="${callLabel}"><i class="fas fa-phone" aria-hidden="true"></i></a>` : '';
    const email = contact.email ? `<a class="ct-quick" href="mailto:${escapeHtml(contact.email)}" aria-label="${emailLabel} ${name}" data-fm-tooltip="${emailLabel}"><i class="fas fa-envelope" aria-hidden="true"></i></a>` : '';
    return `<div class="ct-row-quick">${call}${email}<i class="fas fa-chevron-right ct-row-chevron" aria-hidden="true"></i></div>`;
  }

  function mobileRowMeta(contact = {}){
    if (contact._shared) return '';
    const count = Number(contact.projectCount || 0);
    const projects = count
      ? ((v5,v6) => globalThis.PlatformLanguage?.htmlText("contacts","m_b51be3af96e69d",`${v5} project${v6}`,{v5,v6}) ?? `${v5} project${v6}`)(escapeHtml(String(count)), count === 1 ? '' : 's')
      : (globalThis.PlatformLanguage?.htmlText("contacts","contacts_filter_no_projects","No projects") ?? "No projects");
    return `<small class="ct-row-meta"><i class="fas fa-folder-open" aria-hidden="true"></i><span>${projects}</span>${count ? `<span class="ct-dot"></span><span>${escapeHtml(contact.latestDateLabel)}</span>` : ''}</small>`;
  }

  // GP-571: a tile's phone and email, one line each. The phone never shortens; a long email does.
  function tileContactLines(contact = {}){
    const phone = contact.phone ? `<a class="ct-card-phone" href="tel:${escapeHtml(phoneDigits(contact.phone))}"${callAttributes(contact)}><i class="fas fa-phone" aria-hidden="true"></i><span>${escapeHtml(contact.phone)}</span></a>` : '';
    const email = contact.email ? `<a class="ct-card-email" href="mailto:${escapeHtml(contact.email)}"><i class="fas fa-envelope" aria-hidden="true"></i><span>${escapeHtml(contact.email)}</span></a>` : '';
    return phone || email ? phone + email : `<span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_c0b046415d9560","No email or phone") ?? "No email or phone")}</span>`;
  }

  // GP-571: one avatar (the profile photo when there is one), name, phone and email; under a rule the project count
  // and the projects themselves. The latest date shows only where the projects are hidden (phones).
  function renderTile(contact){
    if (contact._shared) return `<article class="ct-card" data-ct-contact="${escapeHtml(contact.key)}"><div class="ct-card-head">${contactAvatar(contact)}<div class="ct-contact-title"><h3>${escapeHtml(contact.name)}</h3><div class="ct-contact-line ct-card-lines">${tileContactLines(contact)}</div>${sharingView().badge(contact)}</div><button type="button" class="ct-open-contact" data-ct-open-contact="${escapeHtml(contact.key)}" aria-label="Open ${escapeHtml(contact.name)}"><i class="fas fa-address-card"></i></button></div></article>`;
    const count = Number(contact.projectCount || 0);
    const projects = count
      ? ((v5,v6) => globalThis.PlatformLanguage?.htmlText("contacts","m_b51be3af96e69d",`${v5} project${v6}`,{v5,v6}) ?? `${v5} project${v6}`)(escapeHtml(String(count)), count === 1 ? '' : 's')
      : (globalThis.PlatformLanguage?.htmlText("contacts","contacts_filter_no_projects","No projects") ?? "No projects");
    return `
      <article class="ct-card" data-ct-contact="${String(escapeHtml(contact.key))}">
        <div class="ct-card-head">
          ${String(contactAvatar(contact))}
          <div class="ct-contact-title">
            <h3>${String(escapeHtml(contact.name))}</h3>
            <div class="ct-contact-line ct-card-lines">${tileContactLines(contact)}</div>
          </div>
          <button type="button" class="ct-open-contact" data-ct-open-contact="${String(escapeHtml(contact.key))}" data-fm-tooltip="Open contact">
            <i class="fas fa-address-card"></i>
          </button>
        </div>
        ${String(tagChips(contact))}
        ${sharingView()?.badge(contact,contact.id) || ''}
        <div class="ct-card-projects">
          <div class="ct-card-meta">
            <span class="ct-card-count">${projects}</span>
            ${count ? `<span class="ct-card-latest">${String(escapeHtml(contact.latestDateLabel))}</span>` : ''}
          </div>
          ${String(projectRows(contact))}
        </div>
      </article>
    `;
  }

  // GP-256: the list's own Phone column; a phone opens the FirstMate phone like everywhere else.
  function listPhone(contact = {}){
    if (!contact.phone) return '<span class="ct-list-none">—</span>';
    return `<a href="tel:${escapeHtml(phoneDigits(contact.phone))}"${callAttributes(contact)}>${escapeHtml(contact.phone)}</a>`;
  }

  // GP-497: on desktop a row never runs off sideways. With room it shows two project chips; short of room the
  // Projects column is a count. "+N more" or the count opens every project as tiles under the row.
  function renderListRow(contact){
    const projects = contact.projects.slice(0, 2);
    const more = Math.max(0, contact.projects.length - projects.length);
    const open = contact.projects.length > 0 && state.expanded.has(contact.key);
    const count = contact.projects.length;
    const countText = ((v5,v6) => globalThis.PlatformLanguage?.htmlText("contacts","m_b51be3af96e69d",`${v5} project${v6}`,{v5,v6}) ?? `${v5} project${v6}`)(escapeHtml(String(count)), count === 1 ? '' : 's');
    return `
      <div class="ct-table-row${open ? ' ct-open' : ''}" data-ct-contact="${escapeHtml(contact.key)}">
        <button type="button" class="ct-list-contact" data-ct-open-contact="${escapeHtml(contact.key)}">
          ${contactAvatar(contact)}
          <span>
            <strong>${escapeHtml(contact.name)}</strong>
            <small class="ct-list-line">${contactLine(contact)}</small>
            ${tagChips(contact, 3)}${sharingView()?.badge(contact,contact.id) || ''}
            ${mobileRowMeta(contact)}
          </span>
        </button>
        ${mobileQuickActions(contact)}
        <div class="ct-list-phone">${listPhone(contact)}</div>
        <div class="ct-list-email">${contact.email ? `<a href="mailto:${escapeHtml(contact.email)}" title="${escapeHtml(contact.email)}">${escapeHtml(contact.email)}</a>` : '<span class="ct-list-none">—</span>'}</div>
        <div class="ct-list-projects">
          ${projects.map((project) => `
            <button type="button" class="ct-chip" data-ct-project="${escapeHtml(project.id)}">
              <span><i class="fas fa-folder" aria-hidden="true"></i>${escapeHtml(project.title)}</span>
              <small>${escapeHtml(project.address || project.stage)}</small>
            </button>
          `).join('')}
          ${more ? `<button type="button" class="ct-chip-more" data-ct-expand aria-expanded="${open}">${((v0) => globalThis.PlatformLanguage?.htmlText("contacts","m_1d44c767357f4a",`+${v0} more`,{v0}) ?? `+${v0} more`)(escapeHtml(String(more)))}</button>` : ''}
        </div>
        <div class="ct-list-count">${count
          ? `<button type="button" data-ct-expand aria-expanded="${open}"><i class="fas fa-folder" aria-hidden="true"></i><span>${countText}</span><i class="fas fa-chevron-down ct-list-caret" aria-hidden="true"></i></button>`
          : '<span class="ct-list-none">—</span>'}</div>
        ${open ? `<div class="ct-list-drawer">${contact.projects.map(projectButton).join('')}</div>` : ''}
      </div>
    `;
  }

  function toggleRowProjects(key, from){
    const contact = state.contacts.find((item) => item.key === key);
    const row = state.root?.querySelector(`.ct-table-row[data-ct-contact="${CSS.escape(key)}"]`);
    if (!contact || !row) return;
    if (state.expanded.has(key)) state.expanded.delete(key); else state.expanded.add(key);
    const holder = document.createElement('div');
    holder.innerHTML = renderListRow(contact).trim();
    const next = holder.firstElementChild;
    row.replaceWith(next);
    bindResultActions(bindingRoot(next));
    const again = [...next.querySelectorAll('[data-ct-expand]')].find((button) => button.getClientRects().length && (!from || button.className === from.className));
    again?.focus({ preventScroll:true });
  }

  function renderResults(){
    const root = state.root?.querySelector('[data-ct-results]');
    if (!root) return;
    root.innerHTML = resultsHtml();
    state.drawnKey = drawnKey();
    bindResultActions(root);
  }

  // GP-404: a background reload (fm:projects:refresh on every project window close, fm:contact-tags:updated) shows
  // no loading state and compares what it read with what is drawn; it patches only the contact rows and cards that
  // changed and the counts in the header, never the app (docs/architecture/incremental-refresh.md).
  const drawnKey = () => JSON.stringify([state.contacts, state.tagCatalog, state.projects.length],
    (key, value) => typeof value === 'string' && /^https?:\/\//.test(value) ? value.split('?')[0] : value);
  const bindingRoot = (node) => ({ querySelectorAll:(selector) => [...(node.matches?.(selector) ? [node] : []), ...node.querySelectorAll(selector)], querySelector:(selector) => node.matches?.(selector) ? node : node.querySelector(selector) });
  function patchResults(){
    const root = state.root?.querySelector('[data-ct-results]');
    if (!root) return;
    if (drawnKey() === state.drawnKey) return;
    const patch = window.PlatformUI?.patchChildren;
    if (!patch) { renderResults(); return; }
    patch(root, resultsHtml(), { key:(node) => node.dataset?.ctContact || null, added:(node) => { if (node.nodeType === 1) bindResultActions(bindingRoot(node)); } });
    state.drawnKey = drawnKey();
    const visibleCount = sortedContacts().length;
    const caption = state.root.querySelector('.ct-title span');
    const captionText = sharingView()?.incoming.length ? `${visibleCount} contact${visibleCount===1?'':'s'}`
      : (globalThis.PlatformLanguage?.text("contacts","m_afe03e23d17afb",`${visibleCount} contact${visibleCount === 1 ? '' : 's'} from ${state.projects.length} project${state.projects.length === 1 ? '' : 's'}`,{v0:String(visibleCount),v1:visibleCount === 1 ? '' : 's',v2:String(state.projects.length),v3:state.projects.length === 1 ? '' : 's'}) ?? `${visibleCount} contact${visibleCount === 1 ? '' : 's'} from ${state.projects.length} project${state.projects.length === 1 ? '' : 's'}`);
    if (caption && caption.textContent !== captionText) caption.textContent = captionText;
    const mobileCount = state.root.querySelector('.ct-mobile-count');
    const mobileText = globalThis.PlatformLanguage?.text("contacts","contacts_mobile_count",`${visibleCount} contact${visibleCount === 1 ? '' : 's'}`,{v0:String(visibleCount),v1:visibleCount === 1 ? '' : 's'}) ?? `${visibleCount} contact${visibleCount === 1 ? '' : 's'}`;
    if (mobileCount && mobileCount.textContent !== mobileText) mobileCount.textContent = mobileText;
  }

  function resultsHtml(){
    if (state.loading) {
      return `<div class="ct-state"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_88be2693eb38c7","Loading contacts...") ?? "Loading contacts...")}</span></div>`;
    }
    if (state.error) {
      return `<div class="ct-state error"><i class="fas fa-triangle-exclamation"></i><span>${escapeHtml(state.error)}</span></div>`;
    }
    const contacts = sortedContacts();
    if (!contacts.length) {
      return `<div class="ct-state"><i class="fas fa-address-book"></i><span>${sharingView()?.filtered?'No contacts match these sharing filters.':'No contacts found yet.'}</span></div>`;
    }
    return state.view === 'list'
      ? `
        <div class="ct-table">
          <div class="ct-table-head">
            <span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_46c8aea84388c3","Contact") ?? "Contact")}</span><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_ed04c65845180f","Phone") ?? "Phone")}</span><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_5d2b9327181e33","Email") ?? "Email")}</span><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_19156e80fc8a6e","Projects") ?? "Projects")}</span>
          </div>
          ${String(contacts.map(renderListRow).join(''))}
        </div>
      `
      : `<div class="ct-grid">${contacts.map(renderTile).join('')}</div>`;
  }

  // GP-568: one icon opens Sort by and Order side by side; a choice applies at once and the menu stays open.
  const lt = (key, fallback, values) => globalThis.PlatformLanguage?.text("contacts", key, fallback, values) ?? fallback;
  function sortKeyLabel(key){
    return { name:lt("m_8cf345002184e5","Name"), recent:lt("contacts_sort_recent","Recent activity"), projects:lt("m_6e3f0973d60412","Project count") }[key] || key;
  }
  function sortDirLabel(key, dir){
    const labels = {
      name:{ asc:lt("contacts_sort_a_z","A to Z"), desc:lt("contacts_sort_z_a","Z to A") },
      recent:{ desc:lt("contacts_sort_newest","Newest first"), asc:lt("contacts_sort_oldest","Oldest first") },
      projects:{ desc:lt("contacts_sort_most","Most first"), asc:lt("contacts_sort_fewest","Fewest first") }
    };
    return labels[key]?.[dir] || dir;
  }
  function sortSummaryLabel(){
    return lt("contacts_sort_summary", `Sort: ${sortKeyLabel(state.sort)}, ${sortDirLabel(state.sort, state.sortDir)}`, { v0:sortKeyLabel(state.sort), v1:sortDirLabel(state.sort, state.sortDir) });
  }
  function sortChoicesHtml(){
    const choice = (attr, value, label, on) => `<button type="button" class="ct-sort-option" role="menuitemradio" aria-checked="${on}" ${attr}="${value}"><i class="fas fa-check" aria-hidden="true"></i><span>${escapeHtml(label)}</span></button>`;
    const dirs = NATURAL_DIR[state.sort] === 'asc' ? ['asc','desc'] : ['desc','asc'];
    return `<div class="ct-sort-col" role="group" aria-label="${escapeHtml(lt("contacts_sort_by","Sort by"))}"><span class="ct-sort-heading">${escapeHtml(lt("contacts_sort_by","Sort by"))}</span>${SORT_KEYS.map((key) => choice('data-ct-sort', key, sortKeyLabel(key), state.sort === key)).join('')}</div>`
      + `<div class="ct-sort-col" role="group" aria-label="${escapeHtml(lt("contacts_sort_order","Order"))}"><span class="ct-sort-heading">${escapeHtml(lt("contacts_sort_order","Order"))}</span>${dirs.map((dir) => choice('data-ct-sort-dir', dir, sortDirLabel(state.sort, dir), state.sortDir === dir)).join('')}</div>`;
  }
  function sortMenuHtml(){
    const summary = escapeHtml(sortSummaryLabel());
    return `<details class="fm-sharing-menu ct-sort-menu" data-ct-manage><summary class="ct-select ct-sort-toggle" aria-label="${summary}" data-fm-tooltip="${summary}"><i class="fas fa-arrow-down-wide-short" aria-hidden="true"></i></summary><div class="fm-sharing-popover ct-sort-popover"><div class="ct-sheet-head"><strong>${escapeHtml(lt("contacts_sort_title","Sort contacts"))}</strong><button type="button" class="ct-sheet-done" data-ct-manage-done>${(globalThis.PlatformLanguage?.htmlText("contacts","contacts_manage_view_done","Done") ?? "Done")}</button></div><div class="ct-sort-cols" role="menu" aria-label="${escapeHtml(lt("contacts_sort_title","Sort contacts"))}">${sortChoicesHtml()}</div>${sharingView()?.fields() || ''}</div></details>`;
  }
  function setSort(key, dir){
    if (!SORT_KEYS.includes(key)) return;
    const nextDir = dir || (key === state.sort ? state.sortDir : NATURAL_DIR[key]);
    if (key === state.sort && nextDir === state.sortDir) return;
    state.sort = key;
    state.sortDir = nextDir === 'desc' ? 'desc' : 'asc';
    try { localStorage.setItem(LS_SORT_KEY, state.sort); localStorage.setItem(LS_SORT_DIR_KEY, state.sortDir); } catch (_) {}
    // The menu is patched in place so it stays open with focus where it was; only the results are drawn again.
    const menu = state.root?.querySelector('[data-ct-manage]');
    const cols = menu?.querySelector('.ct-sort-cols');
    if (cols) {
      const focused = document.activeElement?.closest?.('.ct-sort-option');
      const focusKey = focused ? (focused.hasAttribute('data-ct-sort') ? `[data-ct-sort="${state.sort}"]` : `[data-ct-sort-dir="${state.sortDir}"]`) : '';
      cols.innerHTML = sortChoicesHtml();
      if (focusKey) cols.querySelector(focusKey)?.focus({ preventScroll:true });
      const summary = menu.querySelector('summary');
      const label = sortSummaryLabel();
      summary.setAttribute('aria-label', label);
      summary.setAttribute('data-fm-tooltip', label);
    }
    renderResults();
  }

  function render(){
    if (!state.root) return;
    if (state.settingsHandle?.destroy) state.settingsHandle.destroy();
    state.settingsHandle = null;
    const inSheet = state.workspace !== 'list' && usesSheet();
    if (inSheet) openSheet(); else closeSheet();
    if (state.workspace !== 'list' && !inSheet) {
      // GP-568: one compact header, the way back and the Import / History / Settings tabs in one row; no blurb.
      const back = globalThis.PlatformLanguage?.htmlText("contacts","m_41f0654d7535f1","Back to contacts") ?? "Back to contacts";
      state.root.innerHTML = `
        <div class="ct-shell ct-workspace">
          <header class="ct-workspace-head">
            <button class="ct-back" type="button" data-ct-workspace-back aria-label="${back}" data-fm-tooltip="${back}"><i class="fas fa-arrow-left" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_2bf043c3cce511","My Contacts") ?? "My Contacts")}</span></button>
            <nav class="ct-workspace-tabs" data-ct-workspace-tabs></nav>
          </header>
          <main class="ct-body ct-workspace-body"><div data-ct-settings-host></div></main>
        </div>`;
      state.root.querySelector('[data-ct-workspace-back]')?.addEventListener('click', closeWorkspace);
      state.settingsHandle = mountSettings(state.root.querySelector('[data-ct-settings-host]'), state.root.querySelector('[data-ct-workspace-tabs]'), 'header');
      syncWorkspaceClass();
      return;
    }
    const visibleCount = sortedContacts().length;
    queueMicrotask(() => syncWorkspaceClass());
    state.root.innerHTML = `
      <div class="ct-shell">
        <header class="ct-top" data-app-header>
          <div class="ct-title">
            <i class="fas fa-address-book" aria-hidden="true"></i><div>
            <h2>${(globalThis.PlatformLanguage?.htmlText("contacts","m_2bf043c3cce511","My Contacts") ?? "My Contacts")}</h2>
            <span>${((v0,v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("contacts","m_afe03e23d17afb",`${v0} contact${v1} from ${v2} project${v3}`,{v0,v1,v2,v3}) ?? `${v0} contact${v1} from ${v2} project${v3}`)(escapeHtml(String(visibleCount)),visibleCount === 1 ? '' : 's',escapeHtml(String(state.projects.length)),state.projects.length === 1 ? '' : 's')}</span>
            </div>
          </div>
          <div class="ct-tools">
            <span class="ct-mobile-count">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("contacts","contacts_mobile_count",`${v0} contact${v1}`,{v0,v1}) ?? `${v0} contact${v1}`)(escapeHtml(String(visibleCount)),visibleCount === 1 ? '' : 's')}</span>
            <div class="ct-segment" aria-label="${(globalThis.PlatformLanguage?.htmlText("contacts","m_0a1d4f60d2434b","View mode") ?? "View mode")}">
              <button id="ctViewTiles" type="button" aria-label="Tiles" class="${String(state.view === 'tiles' ? 'active' : '')}" data-fm-tooltip="Tile view"><i class="fas fa-grip"></i><span>Tiles</span></button>
              <button id="ctViewList" type="button" aria-label="List" class="${String(state.view === 'list' ? 'active' : '')}" data-fm-tooltip="List view"><i class="fas fa-list"></i><span>List</span></button>
            </div>
            ${ContactTypes() ? ContactTypes().buttonHtml({ list:TYPE_LIST, types:typeCatalog(), counts:typeCounts(), hidden:state.typeHidden, title:(globalThis.PlatformLanguage?.text("contacts","contacts_type_filter_title","Show contacts") ?? "Show contacts"), className:'ct-type-filter' }) : ''}
            <button type="button" class="ct-action" data-ct-open-import aria-label="${(globalThis.PlatformLanguage?.htmlText("contacts","contacts_import_tooltip","Import contacts") ?? "Import contacts")}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("contacts","contacts_import_tooltip","Import contacts") ?? "Import contacts")}"><i class="fas fa-file-import"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_f1f14ba348face","Import") ?? "Import")}</span></button>
            ${sortMenuHtml()}
            <button type="button" class="ct-action ct-new" data-ct-new-contact aria-label="${(globalThis.PlatformLanguage?.htmlText("contacts","m_9ed0a85dcdfd8e","New contact") ?? "New contact")}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("contacts","m_9ed0a85dcdfd8e","New contact") ?? "New contact")}"><i class="fas fa-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_9ed0a85dcdfd8e","New contact") ?? "New contact")}</span></button>
          </div>
        </header>
        <main class="ct-body" data-ct-results></main>
      </div>
    `;
    if (sharingView()?.incoming.length) {
      const caption=state.root.querySelector('.ct-title span');
      if(caption)caption.textContent=`${visibleCount} contact${visibleCount===1?'':'s'}`;
    }
    mountContactsSlot();
    bindChrome();
    renderResults();
  }

  // ---- My Contacts' list header as a slot (docs/architecture/slots.md; the apps inventory's contacts.list.header) ----
  // `contacts.header.end` holds the header's tools, adopted from the template as they are: the phone's count, the
  // Tiles / List switch, the contact type filter and the Manage view panel stay the app's (adopted controls it keeps
  // binding; they become segmented and popover items when their look is converged), Import and New contact are slot
  // buttons. An organization's items go at the end of the actions (after New contact, unless it moves them); it may
  // hide, move or relabel Import and New contact. Same markup and pixels as before.
  const CONTACTS_SLOT = 'contacts.header.end';
  const CONTACTS_PARTS = [['.ct-mobile-count', 'count'], ['.ct-segment', 'views'], ['[data-contact-type-filter]', 'type_filter'], ['.ct-type-filter', 'type_filter'],
    ['[data-ct-open-import]', 'import'], ['[data-ct-manage]', 'manage_view'], ['[data-ct-new-contact]', 'new_contact']];
  // The portal tab's phone rules for the settings and import workspace: a class on the tab, not
  // `#tab_contacts:has(.ct-workspace-body)`, which slows every style recalculation in the portal (GP-440).
  function syncWorkspaceClass(){
    const tab = document.getElementById('tab_contacts');
    if (tab) tab.classList.toggle('ct-workspace-open', !!tab.querySelector('.ct-workspace-body'));
  }
  function mountContactsSlot(){
    const slots = window.AppSlots;
    const row = state.root?.querySelector?.('.ct-top > .ct-tools');
    if (!row || !slots?.has?.(CONTACTS_SLOT)) return;
    if (!mountContactsSlot.registered) {
      mountContactsSlot.registered = true;
      slots.handler('contacts.import', { ...slots.legacy(CONTACTS_SLOT, 'import'), run: () => setWorkspace('import') });
      slots.handler('contacts.new', { ...slots.legacy(CONTACTS_SLOT, 'new_contact'), run: () => newContact() });
    }
    slots.adopt(row, CONTACTS_SLOT, { part: (element) => CONTACTS_PARTS.find(([selector]) => element.matches(selector))?.[1] || '' });
  }

  function workspaceTitle(view){
    if (view === 'history') return lt("contacts_import_history_title","Import history");
    if (view === 'settings') return lt("contacts_settings_title","Contact settings");
    return lt("contacts_import_tooltip","Import contacts");
  }

  function mountSettings(host, tabsHost, tabsStyle = 'bottom', onView){
    if (!window.FirstMateContactsSettings?.mount) {
      host.innerHTML = `<div class="ct-state error"><i class="fas fa-triangle-exclamation"></i><span>${(globalThis.PlatformLanguage?.htmlText("contacts","m_015c3ba3975f3f","Contact tools could not be loaded.") ?? "Contact tools could not be loaded.")}</span></div>`;
      return null;
    }
    return window.FirstMateContactsSettings.mount(host, {
      orgId:orgId(),
      showToast,
      routeScope:'contacts',
      workspace:state.workspace,
      initialSubtab:state.workspace === 'import' ? 'import' : 'settings',
      instanceId:'contacts-tab',
      tabsHost,
      tabsStyle,
      onView
    }) || null;
  }

  // The phone sheet stays mounted across list re-renders (data loads) so an import in progress keeps its file and preview.
  function openSheet(){
    if (!state.sheet) {
      const element = document.createElement('aside');
      element.className = 'ct-import-sheet';
      element.hidden = true;
      element.innerHTML = '<header class="ct-import-sheet-head"><h2 class="ct-import-sheet-title"></h2></header><div class="ct-import-sheet-main"><div class="ct-import-sheet-scroll"><div data-ct-settings-host></div></div><nav class="ct-import-sheet-tabs"></nav></div>';
      document.body.append(element);
      const sheet = { element, workspace:'', handle:null };
      const scroll = element.querySelector('.ct-import-sheet-scroll');
      element.querySelector('.ct-import-sheet-tabs').addEventListener('click', (event) => { if (event.target.closest('[data-cti-subtab]')) scroll.scrollTop = 0; });
      sheet.win = window.FirstMateWindows.attach({
        element,
        header:element.querySelector('.ct-import-sheet-head'),
        title:element.querySelector('.ct-import-sheet-title'),
        body:element.querySelector('.ct-import-sheet-main'),
        host:document.body,
        name:'contacts-import',
        label:(globalThis.PlatformLanguage?.text("contacts","contacts_import_tooltip","Import contacts") ?? "Import contacts"),
        mode:'fullscreen',
        mobileSheet:true,
        titleMenu:false,
        // Dragged down, the backdrop tapped or Close: put the sheet away now, then leave the route.
        onClose:() => { sheet.win.setVisible(false); closeWorkspace(); }
      });
      state.sheet = sheet;
      sheet.win.setVisible(true);
    }
    const sheet = state.sheet;
    if (sheet.workspace === state.workspace) return;
    sheet.handle?.destroy?.();
    sheet.workspace = state.workspace;
    const title = sheet.element.querySelector('.ct-import-sheet-title');
    title.textContent = workspaceTitle(state.workspace === 'import' ? 'import' : 'settings');
    sheet.handle = mountSettings(sheet.element.querySelector('[data-ct-settings-host]'), sheet.element.querySelector('.ct-import-sheet-tabs'), 'bottom', (view) => { title.textContent = workspaceTitle(view); });
  }

  function closeSheet(){
    const sheet = state.sheet;
    if (!sheet) return;
    state.sheet = null;
    sheet.handle?.destroy?.();
    sheet.win.destroy();
  }

  function bindChrome(){
    const menu=state.root?.querySelector('[data-ct-manage]');
    menu?.addEventListener('change',event=>{if(sharingView()?.change(event)){render();const next=state.root?.querySelector('[data-ct-manage]');if(next){next.setAttribute('data-ct-kept','');next.open=true;const selector=event.target.matches('[data-sharing-kind]')?`[data-sharing-kind="${event.target.dataset.sharingKind}"]`:'[data-sharing-owner]';next.querySelector(selector)?.focus();}}});
    menu?.addEventListener('keydown',event=>{if(event.key==='Escape'){menu.open=false;menu.querySelector('summary').focus();}});
    menu?.querySelector('[data-ct-manage-done]')?.addEventListener('click',()=>{menu.open=false;menu.querySelector('summary').focus({preventScroll:true});});
    menu?.addEventListener('click',event=>{
      const option=event.target.closest('.ct-sort-option');
      if(!option)return;
      if(option.hasAttribute('data-ct-sort'))setSort(option.dataset.ctSort);
      else setSort(state.sort,option.dataset.ctSortDir);
    });
    state.root?.querySelector('[data-contact-type-filter]')?.addEventListener('click', (event) => {
      ContactTypes()?.open(event.currentTarget, {
        types:typeCatalog(), counts:typeCounts(), hidden:state.typeHidden,
        title:(globalThis.PlatformLanguage?.text("contacts","contacts_type_filter_title","Show contacts") ?? "Show contacts"),
        empty:(globalThis.PlatformLanguage?.text("contacts","contacts_type_filter_none_yet","No contacts yet.") ?? "No contacts yet."),
        onChange:(hidden) => {
          ContactTypes().saveHidden(TYPE_LIST, hidden);
          render();
          ContactTypes().refresh(state.root, { counts:typeCounts() });
        }
      });
    });
    state.root?.querySelector('#ctViewTiles')?.addEventListener('click', () => setView('tiles'));
    state.root?.querySelector('#ctViewList')?.addEventListener('click', () => setView('list'));
    // In the slot, Import and New contact are the slot's (contacts.import, contacts.new); these bind the fallback.
    state.root?.querySelector('[data-ct-open-import]:not(app-slot *)')?.addEventListener('click', () => setWorkspace('import'));
    state.root?.querySelector('[data-ct-new-contact]:not(app-slot *)')?.addEventListener('click', newContact);
  }

  // A blank contact: the modal creates it on its first save, and fm:projects:refresh reloads this list.
  function newContact(){
    if (Portal.modules?.contacts?.open) {
      Portal.modules.contacts.open({ contact_kind:'human', tags:[] }, { projects:[], projectsComplete:true });
      return;
    }
    showToast((globalThis.PlatformLanguage?.text("contacts","m_13f30a7658f842","Contact unavailable") ?? "Contact unavailable"), (globalThis.PlatformLanguage?.text("contacts","m_718ab1c0aa9b50","Contact details are still loading.") ?? "Contact details are still loading."), false);
  }

  function setWorkspace(workspace, options = {}){
    const next = ['import','settings'].includes(workspace) ? workspace : 'list';
    if (next === state.workspace) return;
    state.workspace = next;
    render();
    if (options.updateRoute !== false && !window.Portal?.navigation?.applying) {
      window.Portal?.navigation?.push?.({
        tab:'contacts',
        contactsWorkspace:next === 'list' ? null : next,
        contactsSettingsView:next === 'import' ? 'import' : next === 'settings' ? 'settings' : null
      }, { source:'contacts-workspace', ownedKeys:['contactsWorkspace','contactsSettingsView'] });
    }
  }

  function closeWorkspace(){
    if (window.Portal?.navigation?.backOrClose) {
      window.Portal.navigation.backOrClose(
        ['contactsWorkspace'],
        { contactsWorkspace:null, contactsSettingsView:null },
        { source:'contacts-workspace-close' }
      );
      return;
    }
    setWorkspace('list', { updateRoute:false });
  }

  function bindResultActions(root){
    root.querySelectorAll('[data-ct-open-contact]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openContact(button.dataset.ctOpenContact || '');
      });
    });
    root.querySelectorAll('[data-ct-expand]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleRowProjects(button.closest('[data-ct-contact]')?.dataset.ctContact || '', button);
      });
    });
    root.querySelectorAll('[data-ct-project]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openProjectById(button.dataset.ctProject || '');
      });
    });
    // On a phone the whole row or card is the target; its links and buttons keep their own action.
    root.querySelectorAll('[data-ct-contact]').forEach((row) => {
      row.addEventListener('click', (event) => {
        if (!isMobile() || event.target.closest('a,button,summary,select,input,label')) return;
        openContact(row.dataset.ctContact || '');
      });
    });
  }

  // A click outside the sort menu closes it. A phone shows it as a bottom sheet; there a tap outside closes it
  // without reaching the row underneath.
  let swallowNextClick = false;
  document.addEventListener('pointerdown', (event) => {
    const menu = state.root?.querySelector('[data-ct-manage][open]');
    if (!menu || menu.contains(event.target) || event.target.closest?.('[data-fm-select-menu]')) return;
    menu.open = false;
    if (!isMobile()) return;
    swallowNextClick = true;
    window.setTimeout(() => { swallowNextClick = false; }, 400);
  }, true);
  document.addEventListener('click', (event) => {
    if (!swallowNextClick) return;
    swallowNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function setView(view){
    state.view = view === 'list' ? 'list' : 'tiles';
    try { localStorage.setItem(LS_VIEW_KEY, state.view); } catch (_) {}
    if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.replace?.({ contactView:state.view }, { source:'contacts-view', ownedKeys:['contactView'] });
    render();
  }

  function contactByKey(key){
    return state.contacts.find((contact) => contact.key === key) || null;
  }

  function projectById(id){
    const key = cleanText(id);
    if (!key) return null;
    return state.projects.find((project) => projectId(project) === key) || null;
  }

  function openContact(key, options = {}){
    const contact = contactByKey(key) || state.contacts.find((entry) => cleanText(entry.id) === cleanText(key));
    if (!contact) return;
    if (contact._shared) return window.FirstMateSharedList.open(contact._shared);
    // A supplier with no contact of its own opens as a new contact with its details; saved, it is that supplier's contact.
    if (contact._supplier && Portal.modules?.contacts?.open) {
      const vendor = state.tagCatalog.some((tag) => tag?.id === 'vendor' && tag.enabled !== false);
      Portal.modules.contacts.open({ name:contact.name, email:contact.email, phone:contact.phone, address:contact.address, contact_kind:'org', tags:vendor ? ['vendor'] : [] }, { projects:[], projectsComplete:true, ...options });
      return;
    }
    const modalContact = {
      id: contact.id,
      contact_id: contact.id,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      address: contact.address,
      tags: Array.isArray(contact.tags) ? [...contact.tags] : [],
      contact_kind:contact.contact_kind || "human",
      profile_media_id:contact.profile_media_id || "",
      custom_field_values:contact.custom_field_values || {},
      imported_at: contact.imported_at || '',
      import_source: contact.import_source || ''
    };
    const projects = contact.projects.map((entry) => entry.project).filter(Boolean);
    if (Portal.modules?.contacts?.open) {
      Portal.modules.contacts.open(modalContact, { projects, projectsComplete: true, ...options });
      return;
    }
    showToast((globalThis.PlatformLanguage?.text("contacts","m_13f30a7658f842","Contact unavailable") ?? "Contact unavailable"), (globalThis.PlatformLanguage?.text("contacts","m_718ab1c0aa9b50","Contact details are still loading.") ?? "Contact details are still loading."), false);
  }

  function openProjectById(id){
    const project = projectById(id);
    if (!project) return;
    if (Portal.modules?.request?.openProject) {
      Portal.modules.request.openProject(project);
      return;
    }
    if (Portal.modules?.viewer?.openProject) {
      Portal.modules.viewer.openProject(project);
      return;
    }
    window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project } }));
  }

  async function loadData(options = {}){
    const force = options.force === true;
    if (state.loading) return;
    // A background reload of a list already drawn shows no loading state and patches what changed (GP-404).
    const background = options.background === true && state.drawnKey != null && !state.error;
    if (!force && state.loadedAt && Date.now() - state.loadedAt < 30000) {
      render();
      return;
    }
    const oid = orgId();
    if (!oid || !window.PlatformAPI?.projects?.list) {
      state.projects = [];
      state.contacts = [];
      state.error = 'Project data is not available yet.';
      render();
      return;
    }
    state.loading = true;
    state.error = '';
    if (!background) render();
    try {
      const [result, stored, kinds] = await Promise.all([window.PlatformAPI.projects.list(oid), window.PlatformAPI.contacts.listAll(oid), ContactTypes()?.load(oid, { fresh:force }) || null]);
      if (kinds) { state.tagCatalog = kinds.tags; state.suppliers = kinds.suppliers; }
      else if(window.PlatformAPI.contacts?.settings)state.tagCatalog=(await window.PlatformAPI.contacts.settings(oid)).settings?.tags || [];
      const docs = Array.isArray(result?.documents) ? result.documents : [];
      state.projects = docs.map(projectFromDocument).filter(Boolean);
      await sharingView()?.load();
      if (oid !== orgId()) return;
      state.contacts = [...buildContacts(state.projects, stored, state.suppliers), ...(sharingView()?.incoming || []).map(item=>({
        key:sharingView().id(item),id:sharingView().id(item),name:item.data?.name || 'Shared contact',email:item.data?.email || '',phone:item.data?.phone || '',address:item.data?.address || '',projects:[],tags:[],latestDateLabel:'—',_shared:item
      }))];
      state.loadedAt = Date.now();
    } catch (error) {
      console.warn('My Contacts load failed', error);
      // A background reload that fails keeps the list that is drawn.
      if (!background) {
        state.error = error?.message || 'Could not load contacts.';
        state.projects = [];
        state.contacts = [];
      }
    } finally {
      state.loading = false;
      if (background) patchResults(); else render();
      restoreContactRoute();
    }
  }

  let restoringContact = '';
  function restoreContactRoute(){
    const route = window.Portal?.navigation?.read?.() || window.Portal?.routeState?.get?.() || {};
    const routedView = route.contactView === 'tiles' ? 'tiles' : route.contactView === 'list' ? 'list' : '';
    if (routedView && routedView !== state.view) { state.view = routedView; try { localStorage.setItem(LS_VIEW_KEY, state.view); } catch (_) {} render(); }
    const contactId = cleanText(route.contact);
    if (!contactId) {
      if (window.Portal?.modules?.contacts && document.getElementById('fmContactOverlay')?.classList.contains('active')) {
        window.Portal.modules.contacts.close({ fromRoute:true });
      }
      return;
    }
    if (document.getElementById('fmContactOverlay')?.classList.contains('active') || restoringContact === contactId) return;
    const match = state.contacts.find((entry) => entry.key === contactId || cleanText(entry.id) === contactId);
    if (match) { openContact(match.key, { fromRoute:true }); return; }
    // A contact the list does not show (another tab's list, a contact opened from search) still reopens after a refresh:
    // the contact window reads it by id, and an id that is no contact opens nothing (GP-557).
    if (!Portal.modules?.contacts?.open) return;
    restoringContact = contactId;
    Portal.modules.contacts.open({ id:contactId }, { fromRoute:true }).catch(() => null).finally(() => { restoringContact = ''; });
  }

  function injectCss(){
    const css = `
      .ct-shell,.ct-shell *{box-sizing:border-box}
      .ct-shell{font-family:inherit;height:100%;min-height:0;display:flex;flex-direction:column;background:transparent;color:#101828;max-width:1500px;margin:0 auto;width:100%}
      .ct-top{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 0 14px;border:0;background:transparent}
      .ct-title{min-width:0;display:flex;align-items:center;gap:11px}
      .ct-title>i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;flex:0 0 auto}
      .ct-title>div{display:grid;gap:1px}
      .ct-title h2{margin:0;color:#101828;font-size:26px;font-weight:1000;letter-spacing:-.3px;line-height:1.2}
      .ct-title span{font-size:12px;font-weight:400;color:#667085;white-space:nowrap}
      .ct-tools{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:10px;min-width:0}
      .ct-select{height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:900;padding:0 10px}
      .ct-segment{height:38px;display:flex;border:1px solid #d0d5dd;border-radius:10px;background:#fff;overflow:hidden;flex:0 0 auto}
      .ct-segment button,.ct-icon,.ct-open-contact{appearance:none;border:0;background:#fff;color:#475467;display:grid;place-items:center;cursor:pointer}
      .ct-segment button{padding:0 12px;border-right:1px solid #eaecf0;display:flex;align-items:center;gap:8px;color:#667085;font:inherit;font-size:12px;font-weight:900}
      .ct-segment button:last-child{border-right:0}
      .ct-segment button.active{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .ct-action{height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;padding:0 12px;display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:12px;font-weight:900;cursor:pointer}.ct-action:hover{background:#f8fafc;border-color:rgba(var(--primary-rgb,217,48,37),.3);color:var(--primary-readable,var(--primary,#d93025))}
      .ct-shell .ct-new,.ct-shell .ct-new:hover{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.ct-shell .ct-new:hover{filter:brightness(.94)}
      .ct-icon{width:38px;height:38px;border:1px solid #d0d5dd;border-radius:10px;flex:0 0 auto}
      /* GP-568: the sort menu, an icon that opens Sort by and Order side by side. */
      .ct-shell summary.ct-sort-toggle{width:38px;padding:0;justify-content:center;font-size:14px;color:#475467}
      .ct-shell summary.ct-sort-toggle:hover,.ct-shell .ct-sort-menu[open]>summary{border-color:rgba(var(--primary-rgb,217,48,37),.35);color:var(--primary-readable,var(--primary,#d93025))}
      .ct-shell .ct-sort-menu[open]>summary{background:rgba(var(--primary-rgb,217,48,37),.08)}
      .ct-shell .ct-sort-popover{width:340px;padding:8px}
      .ct-sort-cols{display:grid;grid-template-columns:1fr 1fr;gap:4px}
      .ct-sort-col{display:grid;align-content:start;gap:2px;min-width:0}
      .ct-sort-col+.ct-sort-col{border-left:1px solid #f2f4f7;padding-left:4px}
      .ct-sort-heading{padding:6px 8px 4px;font-size:11px;font-weight:700;color:#98a2b3}
      .ct-sort-option{appearance:none;border:0;border-radius:7px;background:transparent;color:#344054;min-height:34px;padding:0 8px;display:flex;align-items:center;gap:8px;font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer;white-space:nowrap}
      .ct-sort-option i{width:12px;font-size:11px;visibility:hidden;color:var(--primary-readable,var(--primary,#d93025))}
      .ct-sort-option:hover,.ct-sort-option:focus-visible{background:#f2f4f7;outline:none}
      .ct-sort-option[aria-checked=true]{color:var(--primary-readable,var(--primary,#d93025))}
      .ct-sort-option[aria-checked=true] i{visibility:visible}
      .ct-sort-popover .fm-sharing-fields{margin:8px 4px 4px;padding-top:10px}
      .ct-icon:hover,.ct-open-contact:hover,.ct-project-row:hover,.ct-chip:hover{border-color:rgba(var(--primary-rgb,217,48,37),.28);color:var(--primary-readable,var(--primary,#d93025))}
      /* GP-497: the results never scroll sideways (a sideways scroll here used to drag the docked assistant with it); rows and tiles fit the width they get. */
      .ct-body{flex:1 1 auto;min-height:0;overflow:hidden auto;overscroll-behavior-x:contain;padding:2px 2px 16px;container:ct-results/inline-size}
      /* GP-699: the same header and tile measures as My Projects (projects/viewer.js .v-title h1, .v-grid). */
      .ct-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr));gap:16px;align-items:start}
      .ct-card{border:1px solid #eaecf0;border-radius:13px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04);padding:16px;display:flex;flex-direction:column;gap:14px;min-width:0}
      .ct-avatar-photo{object-fit:cover}
      .ct-card:hover{border-color:#d0d5dd;box-shadow:0 12px 28px rgba(15,23,42,.07)}
      .ct-card-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
      .ct-avatar{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;flex:0 0 auto;background:#eef2f7;color:#182230;font-size:14px;font-weight:1000}
      .ct-contact-title{min-width:0;display:grid;gap:3px;flex:1}
      .ct-contact-title h3{margin:0;color:#101828;font-size:16px;font-weight:1000;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-contact-line{font-size:13px;font-weight:800;color:#667085;display:flex;align-items:center;gap:7px;min-width:0;overflow:hidden}
      .ct-contact-line a{color:#475467;text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-contact-line a:hover{text-decoration:underline}
      .ct-dot{width:3px;height:3px;border-radius:50%;background:#cbd5e1;flex:0 0 auto}
      .ct-open-contact{width:32px;height:32px;border:1px solid #e5e7eb;border-radius:8px;flex:0 0 auto}
      .ct-card-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;color:#667085;font-size:12px;font-weight:900}
      .ct-card-meta span{display:inline-flex;align-items:center;gap:6px;min-width:0}
      .ct-card .ct-card-head{gap:12px}
      .ct-card .ct-avatar{width:46px;height:46px;border-radius:12px;font-size:17px}
      .ct-card-lines{flex-direction:column;align-items:flex-start;gap:3px;font-weight:700}
      .ct-card-lines a{display:inline-flex;align-items:center;gap:7px;max-width:100%;min-width:0}
      .ct-card-lines a i{width:12px;flex:none;text-align:center;font-size:11px;color:#98a2b3}
      .ct-card-lines a span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-contact-line a.ct-card-phone{flex:none;overflow:visible;color:#344054}.ct-card-phone span{overflow:visible}
      .ct-card-projects{display:grid;gap:8px;min-width:0;padding-top:12px;border-top:1px solid #f2f4f7}
      .ct-card-count{color:#98a2b3;font-size:11px;font-weight:900;letter-spacing:.05em;text-transform:uppercase}
      .ct-card-meta .ct-card-latest{display:none}
      .ct-card .ct-project-row{grid-template-columns:minmax(0,1fr) auto;border-radius:9px}
      .ct-card .ct-project-row>i{display:none}
      .ct-project-list{display:grid;gap:6px;min-width:0}
      .ct-project-row{appearance:none;width:100%;min-width:0;border:1px solid #eef2f7;border-radius:10px;background:#f8fafc;padding:8px 10px;color:#344054;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;text-align:left;font:inherit;cursor:pointer}
      .ct-project-row>i{width:28px;height:28px;border-radius:8px;border:1px solid #eef2f7;background:#fff;display:grid;place-items:center;color:#98a2b3;font-size:11px}
      .ct-project-row:hover{background:#fff}.ct-project-row:hover>i{color:var(--primary-readable,var(--primary,#d93025))}
      .ct-project-main{min-width:0;display:grid;gap:1px}
      .ct-project-main span,.ct-chip span{font-size:13px;font-weight:1000;color:#182230;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-project-main small,.ct-chip small{font-size:12px;font-weight:800;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-project-meta{font-size:11px;font-weight:900;color:#98a2b3;white-space:nowrap}
      .ct-more{appearance:none;width:100%;border:1px dashed #e4e7ec;border-radius:10px;background:#fff;padding:7px 10px;display:flex;align-items:baseline;justify-content:space-between;gap:8px;font:inherit;color:#667085;cursor:pointer;text-align:left}
      .ct-more:hover{border-color:rgba(var(--primary-rgb,217,48,37),.28);color:var(--primary-readable,var(--primary,#d93025))}
      .ct-more strong{font-size:12px;font-weight:1000;color:inherit}
      .ct-more small{font-size:11px;font-weight:850;color:#98a2b3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-chip-more{appearance:none;border:0;border-radius:8px;background:transparent;font:inherit;font-size:12px;font-weight:900;color:#667085;padding:6px 8px;cursor:pointer}.ct-chip-more:hover,.ct-chip-more[aria-expanded=true]{background:#eef2f6;color:var(--primary-readable,var(--primary,#d93025))}
      .ct-tags{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
      .ct-tag{display:inline-flex;align-items:center;gap:4px;border:1px solid #e4e7ec;border-radius:999px;background:#f8fafc;color:#475467;font-size:10px;font-weight:900;padding:2px 8px;line-height:1.4;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-tag i{font-size:9px;flex:0 0 auto}
      .ct-tag-supplier{border-color:#f2ca72;background:#fff7e0;color:#7a4b00}
      .ct-tools .ct-type-filter{height:38px;border-radius:10px;padding:0 12px;font-size:12px;font-weight:900;max-width:220px}
      .ct-tag-more{color:#98a2b3}
      .ct-table{border:1px solid #eaecf0;border-radius:13px;background:#fff;padding:6px;display:grid;gap:2px;min-width:0}
      .ct-table-head,.ct-table-row{display:grid;grid-template-columns:minmax(0,1.3fr) 124px minmax(0,1.2fr) minmax(0,1.5fr);column-gap:16px;align-items:center}
      .ct-table-head{position:sticky;top:0;z-index:1;background:#f9fafb;border-radius:8px;padding:10px 12px;margin-bottom:2px;color:#667085;font-size:12px;font-weight:900}
      .ct-table-row{padding:10px 12px;border-radius:8px;background:#fff;row-gap:10px}
      .ct-table-row:hover,.ct-table-row.ct-open{background:#f8fafc}
      .ct-table-row+.ct-table-row{box-shadow:0 -1px 0 #f2f4f7}
      .ct-list-count{display:none;min-width:0}
      .ct-list-count button{appearance:none;max-width:100%;height:32px;border:1px solid #e4e7ec;border-radius:8px;background:#fff;color:#344054;padding:0 9px;display:inline-flex;align-items:center;gap:7px;font:inherit;font-size:12px;font-weight:900;white-space:nowrap;cursor:pointer}
      .ct-list-count button>i:first-child{font-size:11px;color:#98a2b3}
      .ct-list-count button span{overflow:hidden;text-overflow:ellipsis}
      .ct-list-caret{font-size:9px;color:#98a2b3;transition:transform .18s ease}
      .ct-list-count button:hover,.ct-list-count button[aria-expanded=true]{border-color:rgba(var(--primary-rgb,217,48,37),.3);color:var(--primary-readable,var(--primary,#d93025))}
      .ct-list-count button[aria-expanded=true] .ct-list-caret{transform:rotate(180deg)}
      .ct-list-drawer{grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr));gap:8px;padding-left:46px;min-width:0}
      .ct-list-contact{appearance:none;border:0;background:transparent;padding:0;display:flex;align-items:center;gap:10px;text-align:left;min-width:0;cursor:pointer}
      .ct-list-contact>span:not(.ct-avatar){display:grid;justify-items:start;gap:3px;min-width:0}
      .ct-list-contact>span>:is(strong,small){max-width:100%}
      .ct-list-contact strong{font-size:16px;font-weight:1000;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-list-contact small a{color:#475467;text-decoration:none}.ct-list-contact small a:hover{text-decoration:underline}
      .ct-list-contact small{font-size:13px;font-weight:800;color:#667085;display:flex;gap:7px;min-width:0;overflow:hidden}
      .ct-list-projects{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}
      .ct-chip{appearance:none;border:1px solid #eef2f7;border-radius:8px;background:#f8fafc;padding:6px 8px;display:grid;gap:1px;min-width:0;max-width:190px;text-align:left;cursor:pointer}
      .ct-chip span i{margin-right:6px;font-size:10px;color:#98a2b3}
      .ct-list-projects .ct-chip{flex:0 1 auto;min-width:64px;background:#fff}.ct-list-projects .ct-chip-more{flex:0 0 auto;white-space:nowrap}
      .ct-list-phone,.ct-list-email{min-width:0;font-size:13px;font-weight:800;color:#475467;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ct-list-phone a,.ct-list-email a{color:#344054;text-decoration:none}.ct-list-phone a:hover,.ct-list-email a:hover{text-decoration:underline}
      .ct-list-none{color:#98a2b3}
      @media(min-width:821px){
        .ct-list-contact .ct-list-line{display:none}
        @container ct-results (max-width:999px){
          .ct-table-head,.ct-table-row{grid-template-columns:minmax(0,1.3fr) 124px minmax(0,1.2fr) 124px}
          .ct-list-projects{display:none}
          .ct-list-count{display:block}
        }
        @container ct-results (max-width:579px){
          .ct-table-head,.ct-table-row{grid-template-columns:minmax(0,1fr) 124px}
          .ct-table-head>:is(:nth-child(2),:nth-child(3)),.ct-list-phone,.ct-list-email{display:none}
          .ct-list-contact .ct-list-line{display:flex}
        }
      }
      .ct-state{height:100%;min-height:280px;display:grid;place-items:center;align-content:center;gap:10px;color:#667085;font-size:13px;font-weight:900;text-align:center}
      .ct-state i{font-size:22px;color:#98a2b3}
      .ct-state.error{color:#b42318}
      .ct-import-sheet{background:#fff;color:#17212b}.ct-import-sheet .ct-import-sheet-head{border-bottom:1px solid #eaecf0}
      .ct-import-sheet .ct-import-sheet-title{margin:0;font-size:16px;font-weight:700;line-height:1.3}
      .ct-import-sheet .ct-import-sheet-main{display:flex;flex-direction:column;overflow:hidden}
      .ct-import-sheet-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-top:14px}
      .ct-import-sheet-tabs{flex:none;background:#fff}.ct-import-sheet-tabs:empty{display:none}
      /* GP-568: the import and settings workspace is one white card: a single header row (back, then the tabs) and the page under it. */
      .ct-shell.ct-workspace{background:#fff;border:1px solid #eaecf0;border-radius:12px;overflow:hidden}
      .ct-workspace-head{flex:0 0 auto;display:flex;align-items:stretch;gap:12px;min-height:56px;padding:0 16px;border-bottom:1px solid #eaecf0;background:#fff}
      .ct-workspace-head>.ct-back{align-self:center}
      .ct-workspace-tabs{display:flex;align-items:stretch;min-width:0;padding-left:12px;border-left:1px solid #eaecf0;margin:12px 0}
      .ct-workspace-tabs>.cti-subtabs{margin:-12px 0;border:0}
      .ct-back{height:36px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;padding:0 11px;display:inline-flex;align-items:center;gap:7px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;flex:0 0 auto}.ct-back:hover{color:var(--primary-readable,var(--primary,#d93025));border-color:rgba(var(--primary-rgb,217,48,37),.3)}
      .ct-workspace-body{background:#fff;padding:20px 24px 28px}.ct-workspace-body>[data-ct-settings-host]{max-width:1040px}
      @media(max-width:360px){.ct-tools.ct-tools{grid-template-columns:minmax(0,1fr) auto}.ct-select{grid-column:1/-1}}
      @media(max-width:760px){.ct-tools{display:grid;grid-template-columns:minmax(0,1fr) auto auto}.ct-select{width:100%;min-width:0}}
      @media(max-width:960px){
        .ct-top{align-items:stretch;flex-direction:column;padding:0 0 14px}
        .ct-tools{flex-wrap:wrap;justify-content:flex-start}
        .ct-body{padding:2px 2px 16px}
      }
      @media(max-width:820px){
        .ct-grid{grid-template-columns:1fr}
        .ct-table-head{display:none}
        .ct-table-row{grid-template-columns:1fr auto;gap:12px}
        .ct-list-contact,.ct-list-projects{grid-column:1/-1}
        .ct-list-phone,.ct-list-email,.ct-list-drawer{display:none}
        .ct-list-projects{flex-wrap:wrap}
        .ct-list-projects .ct-chip{background:#f8fafc}
        .ct-list-projects .ct-chip-more{pointer-events:none;padding:2px 4px;background:transparent;color:#667085}
      }
      .ct-shell :is(.ct-mobile-count,.ct-row-quick,.ct-row-meta,.ct-sheet-head){display:none}
      /* Phone: the portal's mobile top bar carries the title, so the content starts with one compact control row, right
         aligned. The count (.ct-mobile-count, the slot's adopted count item) stays hidden here too: it only repeated the
         top bar's "My Contacts" (GP-665). */
      @media(max-width:820px){
        .main-panels:has(>#tab_contacts.active.ct-workspace-open){padding:0;background:#fff}
        #tab_contacts.ct-workspace-open{background:#fff}
        .ct-shell .ct-top{flex-direction:row;align-items:center;gap:8px;padding:2px 0 12px}
        .ct-shell .ct-title{display:none}
        .ct-shell .ct-tools{display:flex;flex-wrap:nowrap;justify-content:flex-end;align-items:center;gap:8px;width:100%}
        .ct-shell .ct-segment{height:40px;border-radius:12px}
        .ct-shell .ct-segment button{width:42px;padding:0;justify-content:center;transition:background-color .18s ease,color .18s ease}
        .ct-shell .ct-segment button span,.ct-shell .ct-action span,.ct-shell summary.ct-select>span{display:none}
        .ct-shell .ct-action{width:40px;height:40px;padding:0;justify-content:center;border-radius:12px;flex:0 0 auto}
        .ct-shell .ct-tools .ct-type-filter{height:40px;border-radius:12px;flex:0 1 auto;min-width:0;max-width:150px}
        .ct-shell summary.ct-select{width:40px;height:40px;padding:0;justify-content:center;border-radius:12px;font-size:14px}
        .ct-shell [data-ct-manage][open]>summary{border-color:rgba(var(--primary-rgb,217,48,37),.35);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.08)}
        .ct-shell [data-ct-manage] .fm-sharing-popover{position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;max-width:none;max-height:80vh;overflow:auto;z-index:2147483000;display:grid;gap:14px;padding:8px 18px calc(20px + env(safe-area-inset-bottom,0px));border:0;border-radius:20px 20px 0 0;box-shadow:0 0 0 100vmax rgba(15,23,42,.34),0 -14px 40px rgba(16,24,40,.22);animation:ctSheetUp .26s cubic-bezier(.2,.8,.2,1)}
        .ct-shell [data-ct-manage] .fm-sharing-popover::before{content:'';justify-self:center;width:38px;height:4px;margin:2px 0 4px;border-radius:2px;background:#d0d5dd}
        .ct-shell [data-ct-manage] .fm-sharing-popover>label{font-size:13px;font-weight:800;color:#344054}
        .ct-shell [data-ct-manage] .ct-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:-4px 0 -2px}
        .ct-shell [data-ct-manage] .ct-sheet-head strong{font-size:17px;font-weight:900;color:#101828}
        .ct-shell [data-ct-manage] .ct-sheet-done{min-height:40px;padding:0 16px;border:0;border-radius:12px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:15px;font-weight:800;cursor:pointer}
        .ct-shell [data-ct-manage][data-ct-kept] .fm-sharing-popover{animation:none}
        .ct-shell [data-ct-manage] .ct-sort-option{min-height:44px;font-size:15px;border-radius:10px}
        .ct-shell [data-ct-manage] .ct-sort-heading{font-size:12px}
        .ct-shell .ct-body{padding:0 0 calc(24px + env(safe-area-inset-bottom,0px))}
        .ct-shell .ct-table{min-width:0;padding:0;border:0;background:transparent;gap:8px}
        .ct-shell .ct-table-row{grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 10px;padding:12px;border:1px solid #eaecf0;border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .14s ease,background-color .14s ease;animation:ctRiseIn .32s cubic-bezier(.2,.8,.2,1) both}
        .ct-shell .ct-table-row:hover{background:#fff}
        .ct-shell .ct-table-row:active{transform:scale(.985);background:#f8fafc}
        .ct-shell .ct-list-contact{grid-column:1;gap:12px}
        .ct-shell .ct-list-contact .ct-avatar{width:42px;height:42px;border-radius:50%;font-size:15px}
        .ct-shell .ct-list-contact strong{font-size:15px}
        .ct-shell .ct-list-contact small{font-size:12px;font-weight:700}
        .ct-shell .ct-list-contact small{white-space:nowrap;align-items:center}
        .ct-shell .ct-list-contact small a{pointer-events:none;color:#667085;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .ct-shell .ct-row-meta{display:flex;align-items:center;gap:6px;color:#98a2b3;font-size:11px;font-weight:800}
        .ct-shell .ct-row-meta i{font-size:10px}
        .ct-shell .ct-row-quick{grid-column:2;grid-row:1;display:flex;align-items:center;gap:6px}
        .ct-shell .ct-quick{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));text-decoration:none;font-size:14px;transition:transform .14s ease}
        .ct-shell .ct-quick:active{transform:scale(.9)}
        .ct-shell .ct-row-chevron{color:#c0c7d2;font-size:12px;margin-left:2px}
        .ct-shell .ct-list-projects{grid-column:1/-1;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;scroll-snap-type:x proximity;margin:0 -12px;padding:0 12px}
        .ct-shell .ct-list-projects:empty{display:none}
        .ct-shell .ct-list-projects::-webkit-scrollbar{display:none}
        .ct-shell .ct-chip{flex:0 0 auto;max-width:72%;scroll-snap-align:start;padding:7px 10px;border-radius:10px}
        .ct-shell .ct-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:stretch}
        .ct-shell .ct-card{position:relative;min-height:224px;padding:16px 10px 12px;gap:10px;border-radius:16px;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .14s ease;animation:ctRiseIn .32s cubic-bezier(.2,.8,.2,1) both}
        .ct-shell .ct-card-head{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%;text-align:center}
        .ct-shell .ct-card .ct-avatar{width:56px;height:56px;border-radius:50%;font-size:21px}
        .ct-shell .ct-card .ct-contact-title{width:100%;flex:none;gap:6px}
        .ct-shell .ct-card .ct-contact-title h3{font-size:14px;font-weight:700;line-height:1.35;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
        .ct-shell .ct-card .ct-contact-line{flex-direction:column;align-items:center;gap:4px;font-size:11px;font-weight:400;line-height:1.4}
        .ct-shell .ct-card .ct-contact-line a{max-width:100%}
        .ct-shell .ct-card .ct-dot{display:none}
        .ct-shell .ct-card .ct-open-contact{position:absolute;right:2px;top:2px;width:36px;height:36px;padding:0;border:0;background:transparent;color:#98a2b3;font-size:12px}
        .ct-shell .ct-card .ct-card-projects{margin-top:auto;padding-top:0;border-top:0}
        .ct-shell .ct-card .ct-card-count{color:inherit;letter-spacing:0;text-transform:none;font-size:inherit;font-weight:inherit}
        .ct-shell .ct-card .ct-card-meta .ct-card-latest{display:inline-flex}
        .ct-shell .ct-card .ct-card-lines a i{display:none}
        .ct-shell .ct-card .ct-card-meta{flex-direction:column;align-items:center;gap:4px;font-size:11px;font-weight:500;text-align:center}
        .ct-shell .ct-card .ct-card-meta span:empty{display:none}
        .ct-shell .ct-card .ct-tags{justify-content:center;max-height:46px;overflow:hidden}
        .ct-shell .ct-card .ct-tag{max-width:100%;font-size:10px;font-weight:500}
        .ct-shell .ct-card .ct-project-list{display:none}
        .ct-shell .ct-card:active{transform:scale(.985)}
        .ct-shell .ct-open-contact{width:40px;height:40px;border-radius:12px}
        .ct-shell.ct-workspace{border:0;border-radius:0}
        .ct-shell .ct-workspace-head{min-height:0;padding:8px 12px;gap:8px;background:#fff;border-bottom:1px solid #eaecf0}
        .ct-shell .ct-workspace-tabs{flex:1;margin:0;padding:0;border:0}
        .ct-shell .ct-workspace-tabs>.cti-subtabs{margin:-8px 0;flex:1}
        .ct-shell .ct-workspace-body{background:#fff;padding:14px 0 env(safe-area-inset-bottom,0px)}
        .ct-shell .ct-workspace-body>[data-ct-settings-host]{padding:0;border:0;border-radius:0;background:transparent}
        .ct-shell .ct-back{height:40px;width:40px;padding:0;justify-content:center;border-radius:12px}
        .ct-shell .ct-back span{display:none}
      }
      @media(max-width:820px){.ct-shell .ct-table-row:nth-child(2){animation-delay:.02s}.ct-shell .ct-table-row:nth-child(3),.ct-shell .ct-card:nth-child(2){animation-delay:.05s}.ct-shell .ct-table-row:nth-child(4),.ct-shell .ct-card:nth-child(3){animation-delay:.08s}.ct-shell .ct-table-row:nth-child(n+5),.ct-shell .ct-card:nth-child(n+4){animation-delay:.1s}}
      @keyframes ctRiseIn{from{opacity:0;transform:translateY(8px)}}
      @keyframes ctSheetUp{from{opacity:0;transform:translateY(32px)}}
      @media(prefers-reduced-motion:reduce){.ct-shell .ct-table-row,.ct-shell .ct-card,.ct-shell [data-ct-manage] .fm-sharing-popover{animation:none;transition:none}}
    `;
    if (util.injectCSS) util.injectCSS('contacts_tab', css);
    else {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
    }
  }

  /**
   * GP-256: a tour step that points at the type filter's menu shows it open, so "Untick to hide" is about what is on
   * screen. The menu opened here goes away on the next step or when the tour ends; one the person opened is left alone.
   */
  function onGuideStep(event){
    const wants = (event.detail?.targets || []).some((selector) => String(selector).includes('data-contact-type-menu'));
    if (!wants) {
      if (state.typeMenuForGuide) { state.typeMenuForGuide = false; ContactTypes()?.close(); }
      return;
    }
    const button = state.root?.querySelector('[data-contact-type-filter]');
    if (!button?.isConnected || !button.getClientRects().length || document.querySelector('[data-contact-type-menu]')) return;
    button.click();
    const menu = document.querySelector('[data-contact-type-menu]');
    if (!menu) return;
    state.typeMenuForGuide = true;
    // Under the tour's card (z 2147483400) and over its scrim, so the card is never covered by the menu.
    menu.style.zIndex = '2147483350';
    // GP-283: on a phone the menu is a sheet along the bottom; the step points at it, so the card goes to the top.
    // The sheet stops short of the card, comes up in place for the tour to measure, and the tour's scrim is the only dim.
    if (window.matchMedia?.('(max-width:760px)').matches) Object.assign(menu.style, { animation:'none', maxHeight:'min(78vh, calc(100vh - 240px))', boxShadow:'0 -14px 40px rgba(16,24,40,.22)' });
  }

  function mount(root){
    state.root = root;
    injectCss();
    render();
    loadData().catch(() => null);
    window.addEventListener('fm:guides:step', onGuideStep);
    return {
      destroy(){
        window.removeEventListener('fm:guides:step', onGuideStep);
        if (state.typeMenuForGuide) { state.typeMenuForGuide = false; ContactTypes()?.close(); }
        if (state.settingsHandle?.destroy) state.settingsHandle.destroy();
        state.settingsHandle = null;
        closeSheet();
        state.root = null;
      }
    };
  }

  let tabRegistered = false;
  let syncTimer = null;

  function appsReady(){
    return !!window.Portal?.apps?.registerPortalApp && !!window.Portal?.tabs?.renderTabs && !!document.getElementById('mainPanels');
  }

  function queueSync(delay = 0){
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncContactsTab().catch(() => null);
    }, delay);
  }

  function featureEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return false;
    if (flags.has?.('platform', 'contacts')) return true;
    const value = flags.value?.('platform', 'contacts', undefined);
    return typeof value === 'boolean' ? value : false;
  }

  function registerContactsTab(){
    if (tabRegistered) return;
    if (!appsReady()) {
      queueSync(100);
      return;
    }
    tabRegistered = true;
    window.Portal.apps.registerPortalApp({
      id: 'portal.contacts',
      tabId: 'contacts',
      title: (globalThis.PlatformLanguage?.text("contacts","m_2bf043c3cce511","My Contacts") ?? "My Contacts"),
      icon: 'fa-address-book',
      order: 11,
      mount,
      onShow: () => loadData().catch(() => null)
    });
    window.Portal.tabs.renderTabs?.();
    const requestedTab = cleanText(window.__FM_INITIAL_PORTAL_TAB, window.Portal?.routeState?.get?.().tab);
    if (requestedTab === 'contacts') {
      window.setTimeout(() => window.Portal.tabs.activateTab?.('contacts'), 0);
    }
  }

  try { window.matchMedia?.(SHEET_QUERY).addEventListener?.('change', () => { if (state.root && state.workspace !== 'list') render(); }); } catch (error) {}
  window.Portal?.navigation?.registerSchema?.('contact', { history:'push' });
  // The photo open in a contact's window, wherever that window is open.
  window.Portal?.navigation?.registerSchema?.('photo', { history:'push', scope:{ contact:true } });
  window.Portal?.navigation?.registerSchema?.('photoScope', { history:'replace', scope:{ contact:true } });
  window.Portal?.navigation?.registerHandler?.('contacts-workspace', {
    priority:250,
    apply:(route) => {
      if (route.tab !== 'contacts') {
        if (state.sheet) { state.workspace = 'list'; closeSheet(); }
        return;
      }
      const next = ['import','settings'].includes(route.contactsWorkspace) ? route.contactsWorkspace : 'list';
      if (next === state.workspace) return;
      state.workspace = next;
      if (state.root) render();
    }
  });
  window.Portal?.navigation?.registerHandler?.('contact-modal', {
    priority:300,
    immediate:true,
    apply: async (route) => {
      if (!route.contact) {
        restoreContactRoute();
        return;
      }
      if (!state.loadedAt && !state.loading) await loadData();
      restoreContactRoute();
    }
  });

  function unregisterContactsTab(){
    if (!tabRegistered || !window.Portal?.apps?.unregisterPortalApp) return;
    tabRegistered = false;
    state.root = null;
    window.Portal.apps.unregisterPortalApp('contacts');
  }

  async function syncContactsTab(){
    if (!orgId()) {
      queueSync(150);
      return;
    }
    if (window.Portal?.appFlags?.load) await window.Portal.appFlags.load().catch(() => null);
    if (featureEnabled()) registerContactsTab();
    else unregisterContactsTab();
  }

  window.addEventListener('fm:platform-session:updated', () => queueSync());
  window.addEventListener('fm:app-flags:updated', () => queueSync());
  window.addEventListener('fm:projects:refresh', () => {
    state.loadedAt = 0;
    if (state.root) loadData({ force: true, background: true }).catch(() => null);
  });
  window.addEventListener('fm:contact-tags:updated',()=>{if(state.root)loadData({force:true,background:true}).catch(()=>null);});
  document.addEventListener('DOMContentLoaded', () => queueSync());
  queueSync();
})();
