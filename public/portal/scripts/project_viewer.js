/* scripts/project_viewer.js
 * Shared project modal tab controller for request and viewer flows.
 */
(function(){
  if (!window.Portal) return;

  function escapeHtml(value){
    return String(value ?? '').replace(/[&<>"']/g, (match) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[match]));
  }

  class ProjectViewer {
    constructor({ root, tabsEl, panelSelector, tabClass = 'pv-tab', activeClass = 'active', pendingClass = 'pending', iconOnly = false, onTabChange, onRender } = {}){
      this.root = root || null;
      this.tabsEl = tabsEl || null;
      this.panelSelector = panelSelector || '';
      this.tabClass = tabClass;
      this.activeClass = activeClass;
      this.pendingClass = pendingClass;
      this.onTabChange = onTabChange;
      // Called after the tabs are drawn again (the window view editor puts its "+" and pins back, GP-336).
      this.onRender = onRender;
      this.iconOnly = iconOnly === true;
      this.tabs = [];
      this.activeTab = 'map';
    }

    setTabs(tabs){
      this.tabs = (tabs || []).filter(Boolean);
      if (!this.tabs.some((tab) => tab.id === this.activeTab)) {
        this.activeTab = this.tabs[0]?.id || 'map';
      }
      this.render();
    }

    setActiveTab(tabId){
      const tab = this.tabs.find((entry) => entry.id === tabId && !entry.disabled);
      if (!tab) return;
      this.activeTab = tab.id;
      this.render();
      this.onTabChange?.(tab.id, tab);
    }

    setPresentation(options = {}){
      const nextIconOnly = options.iconOnly === true || options.tabs === 'icons' || options.tabMode === 'icons';
      if (this.iconOnly === nextIconOnly) return;
      this.iconOnly = nextIconOnly;
      this.render();
    }

    render(){
      const renderKey=JSON.stringify([this.tabs.map(tab=>[tab.id,tab.label,tab.shortLabel,tab.icon,tab.iconBadge,tab.className,tab.buttonId,tab.domId,tab.idAttr,tab.badge,tab.badgeKind,tab.pending,tab.disabled]),this.activeTab,this.iconOnly,this.tabClass,this.activeClass,this.pendingClass]);
      // Repeated shell/hydration updates with identical tabs must retain focus
      // and any entrance animation rather than replacing all the buttons.
      if(this.tabRenderKey!==renderKey){
      const knownTabs=[...this.tabsEl?.querySelectorAll('[data-tab]') || []].map(button=>button.dataset.tab);
      this.tabRenderKey=renderKey;
      ProjectViewer.renderTabs(this.tabsEl, this.tabs.map((tab) => ({
        ...tab,
        active: tab.id === this.activeTab
      })), {
        tabClass: this.tabClass,
        activeClass: this.activeClass,
        pendingClass: this.pendingClass,
        iconOnly: this.iconOnly,
        onTabClick: (tab) => this.setActiveTab(tab.id)
      });
      if(this.tabsEl?.id==='rProjectViewerTabs' && this.tabsEl.closest('.r-overlay.active'))window.FirstMateWindowShell?.revealTabs?.(this.tabsEl,knownTabs);
      try { this.onRender?.(this.tabsEl); } catch (error) { console.warn('Project tabs render hook failed', error); }
      }
      if (!this.root || !this.panelSelector) return;
      this.root.querySelectorAll?.(this.panelSelector).forEach((panel) => {
        panel.classList.toggle(this.activeClass, panel.dataset.panel === this.activeTab);
      });
    }

    static reportHeaderTabs(projectTabs, reportTabs, ordered){
      const ids=projectTabs.map(tab=>tab.id);
      if(!ordered || !ids.includes('map') || !ids.includes('measurements') || ids.some(id=>!['map','measurements','photos'].includes(id)))return null;
      if(reportTabs.some(tab=>!['customer','standard','summary','model','xml'].includes(tab.id)) || !['customer','standard','summary'].every(id=>reportTabs.some(tab=>tab.id===id)))return null;
      return [
        {...projectTabs.find(tab=>tab.id==='map'),id:'project:map',label:'Map',icon:'fa-map-location-dot'},
        // The report model leads when the report has one.
        ...reportTabs.filter(tab=>tab.id==='model').map(tab=>({...tab,icon:'fa-cube'})),
        ...['summary','standard','customer'].map(id=>({...reportTabs.find(tab=>tab.id===id),icon:id==='summary'?'fa-list-ul':'fa-file-pdf',iconBadge:id==='customer'?'fa-user':''})),
        // The XML model downloads from its own tab; the flat header must not drop it (1M8-232).
        ...reportTabs.filter(tab=>tab.id==='xml').map(tab=>({...tab,icon:'fa-code'})),
        ...projectTabs.filter(tab=>tab.id==='photos').map(tab=>({...tab,id:'project:photos'}))
      ];
    }

    static renderTabs(tabsEl, tabs, options = {}){
      if (!tabsEl) return;
      const tabClass = options.tabClass || 'pv-tab';
      const activeClass = options.activeClass || 'active';
      const pendingClass = options.pendingClass || 'pending';
      const disabledClass = options.disabledClass || '';
      const iconOnly = options.iconOnly === true;
      const items = (tabs || []).filter(Boolean);
      tabsEl.classList.toggle('single-tab', items.length <= 1);
      tabsEl.classList.toggle('icon-only', iconOnly);
      tabsEl.innerHTML = items.map((tab) => {
        const classes = [
          tabClass,
          tab.className || '',
          tab.active ? activeClass : '',
          tab.pending ? pendingClass : '',
          tab.disabled && disabledClass ? disabledClass : ''
        ].filter(Boolean).join(' ');
        const buttonId = tab.buttonId || tab.domId || tab.idAttr || '';
        const idAttr = buttonId ? ` id="${escapeHtml(buttonId)}"` : '';
        const disabledAttr = tab.disabled ? ' disabled' : '';
        const iconHtml = tab.icon ? `<span class="pv-tab-icon" style="position:relative;display:inline-flex" aria-hidden="true"><i class="fas ${escapeHtml(tab.icon)}"></i>${tab.iconBadge ? `<i class="fas ${escapeHtml(tab.iconBadge)} pv-tab-icon-badge" style="position:absolute;top:-6px;right:-7px;font-size:9px;line-height:12px;width:12px;height:12px;text-align:center;background:#fff;border-radius:50%"></i>` : ''}</span> ` : '';
        const label = tab.label || tab.id;
        // A tab pill (docs/architecture/project-tab-guides.md): "New" or "Coming soon".
        const badgeKind = String(tab.badgeKind || '').replace(/[^a-z_]/g, '');
        const badgeHtml = tab.badge ? `<span class="pv-tab-badge${badgeKind ? ` pv-tab-badge--${badgeKind}` : ''}">${escapeHtml(tab.badge)}</span>` : '';
        // Icon-only tabs keep a "New" pill beside the icon without spelling out the label.
        const hideLabel = iconOnly && tab.icon && (!tab.badge || badgeKind === 'new');
        // A tab with a shorter name (FM-371) carries both; the short one stays hidden until its strip (r-header-short) runs out of room.
        const shortLabel = String(tab.shortLabel || '').trim();
        const labelText = shortLabel && shortLabel !== label ? `<span class="pv-tab-long">${escapeHtml(label)}</span><span class="pv-tab-short" hidden>${escapeHtml(shortLabel)}</span>` : escapeHtml(label);
        const labelHtml = (hideLabel ? '' : `<span class="pv-tab-label">${labelText}</span>`) + badgeHtml;
        return `<button type="button" class="${escapeHtml(classes)}"${idAttr} data-tab="${escapeHtml(tab.id)}" aria-label="${escapeHtml(tab.badge ? label + ", " + tab.badge : label)}" title="${escapeHtml(tab.badge ? label + ", " + tab.badge : label)}"${disabledAttr}>${iconHtml}${labelHtml}</button>`;
      }).join('');
      if (options.hideWhenEmpty) {
        tabsEl.style.display = items.length ? (options.display || 'flex') : 'none';
      }
      if (typeof options.onTabClick === 'function') {
        tabsEl.querySelectorAll('[data-tab]').forEach((button) => {
          button.addEventListener('click', () => {
            const tab = items.find((entry) => String(entry.id) === String(button.dataset.tab));
            if (!tab || tab.disabled) return;
            options.onTabClick(tab, button);
          });
        });
      }
    }
  }

  window.Portal.ProjectViewer = ProjectViewer;

  /* One cache per organization and person: one browser may be signed in to several accounts in turn, and
   * one account's projects (and their contacts) must never be offered to another. The cache records whose it
   * is and is ignored on any mismatch; with no known organization and person nothing is read or written.
   * The old browser-wide cache is dropped unread. */
  const STORE_KEY = 'fm_platform_project_store_v1';
  try { localStorage.removeItem(STORE_KEY); } catch (e) {}
  const storeOwner = () => {
    const app = window.__APP || {};
    const orgId = String(app.userOrgId || app.orgId || '').trim();
    const userId = String(app.userId || '').trim() || String(app.userEmail || '').trim().toLowerCase();
    return orgId && userId ? { orgId, userId, key: `${STORE_KEY}:${orgId}:${userId}` } : null;
  };

  /* The browser's storage is about 5 MB for the whole site, and a full one breaks every other save on it (GP-526:
   * switching a Stats view failed). Where projects are on the server (expanded access) this store is only a cache:
   * the page keeps all of it in memory, but the browser keeps the most recently used projects up to
   * PERSISTED_CACHE_CHARS, marked `cache_only`. Caching a whole organization's project list used to keep every
   * project, 3.7 M characters for 238, once per organization. Without expanded access the store holds the only copy
   * of drafts, and is kept whole. */
  const PERSISTED_CACHE_CHARS = 400000;
  // Before GP-526 a cache was not marked; only the whole-list caching of an organization with expanded access ever made
  // one this large (drafts kept in the browser are a handful of projects).
  const UNMARKED_LIST_CACHE_CHARS = 1000000;
  const CACHE_ONLY_PREFIX = '{"cache_only":true';
  // Other accounts' caches are dropped: they are only copies of projects on the server, and a browser signed in to
  // many organizations in turn (signup sandboxes) would otherwise fill up with them.
  const dropOtherCaches = (ownKey) => {
    try {
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index);
        if (!key || !key.startsWith(`${STORE_KEY}:`)) continue;
        const raw = localStorage.getItem(key) || '';
        if (raw.length > UNMARKED_LIST_CACHE_CHARS || (key !== ownKey && raw.startsWith(CACHE_ONLY_PREFIX))) localStorage.removeItem(key);
      }
    } catch (e) {}
  };
  dropOtherCaches(storeOwner()?.key || '');

  // The store as this page last read or wrote it, whole (the browser may hold less of it). Kept as text so every read
  // hands out its own copy, as reading the browser's storage did.
  let memoryStore = null;
  window.addEventListener?.('storage', (event) => {
    if (memoryStore && (event.key === null || event.key === memoryStore.key)) memoryStore = null;
  });

  const readStore = () => {
    const empty = { projects: {}, measurementIndex: {} };
    const owner = storeOwner();
    if (!owner) return empty;
    try {
      const raw = memoryStore?.key === owner.key ? memoryStore.raw : localStorage.getItem(owner.key);
      if (raw && memoryStore?.key !== owner.key) memoryStore = { key: owner.key, raw };
      const parsed = JSON.parse(raw || '{}');
      if (!parsed || parsed.org_id !== owner.orgId || parsed.user_id !== owner.userId) return empty;
      return {
        projects: parsed && typeof parsed.projects === 'object' ? parsed.projects : {},
        measurementIndex: parsed && typeof parsed.measurementIndex === 'object' ? parsed.measurementIndex : {}
      };
    } catch (e) {
      return empty;
    }
  };

  // The most recently cached projects that fit the browser's share; the page still has the rest in memory.
  const persistedCache = (record, raw) => {
    if (raw.length <= PERSISTED_CACHE_CHARS) return raw;
    const touched = (project) => Date.parse(project?.updated_at || project?.created_at || '') || 0;
    const kept = {};
    let size = 0;
    Object.entries(record.projects)
      .sort((a, b) => touched(b[1]) - touched(a[1]))
      .some(([id, project]) => {
        const length = JSON.stringify(project).length + id.length + 4;
        if (size && size + length > PERSISTED_CACHE_CHARS) return true;
        kept[id] = project;
        size += length;
        return false;
      });
    const measurementIndex = Object.fromEntries(Object.entries(record.measurementIndex).filter(([, id]) => Object.prototype.hasOwnProperty.call(kept, id)));
    return JSON.stringify({ ...record, projects: kept, measurementIndex });
  };

  const writeStore = (store) => {
    const owner = storeOwner();
    if (!owner) return;
    const cacheOnly = platformProjectsWritable();
    const record = {
      ...(cacheOnly ? { cache_only: true } : {}),
      version: 1,
      org_id: owner.orgId,
      user_id: owner.userId,
      projects: store.projects || {},
      measurementIndex: store.measurementIndex || {}
    };
    const raw = JSON.stringify(record);
    memoryStore = { key: owner.key, raw };
    const persisted = cacheOnly ? persistedCache(record, raw) : raw;
    try {
      localStorage.setItem(owner.key, persisted);
    } catch (e) {
      // Full: make room by dropping other accounts' caches and try once more. A cache that cannot be kept current is
      // removed rather than left behind out of date; drafts stay as they were and this page keeps them in memory.
      dropOtherCaches(owner.key);
      try { localStorage.setItem(owner.key, persisted); } catch (again) {
        if (cacheOnly) { try { localStorage.removeItem(owner.key); } catch (ignored) {} }
      }
    }
  };

  const discardedProjectIds = new Set();

  const firstText = (...values) => {
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  };

  const isPlatformProjectId = (value) => /^(project|base)_/i.test(String(value || '').trim());

  const isGeneratedProjectTitle = (value) => {
    const text = firstText(value).toLowerCase();
    return !text || text === 'project' || text === 'new project' || /^\d+$/.test(text) || /^(project|base|platform_project)_[a-z0-9_-]+$/i.test(text);
  };

  const firstProjectDisplayText = (...values) => {
    for (const value of values) {
      const text = firstText(value);
      if (text && !isGeneratedProjectTitle(text)) return text;
    }
    return '';
  };

  const contactIdentityKey = (contact = {}) => {
    const email = firstText(contact.email).toLowerCase();
    if (email) return `email:${email}`;
    const phone = firstText(contact.phone).replace(/\D+/g, '');
    if (phone.length >= 7) return `phone:${phone}`;
    const id = firstText(contact.id, contact.contact_id);
    if (id) return `id:${id}`;
    const name = firstText(contact.name).toLowerCase();
    return name ? `name:${name}` : '';
  };

  const dedupeProjectContacts = (contacts = []) => {
    const byKey = new Map();
    const order = [];
    (Array.isArray(contacts) ? contacts : []).forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const contact = {
        id: firstText(entry.id, entry.contact_id),
        contact_id: firstText(entry.contact_id, entry.id),
        name: firstText(entry.name, entry.full_name, entry.display_name),
        email: firstText(entry.email, entry.email_address),
        phone: firstText(entry.phone, entry.phone_number, entry.mobile),
        address: firstText(entry.address, entry.default_address),
        default_address: firstText(entry.default_address, entry.address),
        role: firstText(entry.role),
        primary: entry.primary === true
      };
      if (!firstText(contact.name, contact.email, contact.phone, contact.id, contact.contact_id)) return;
      const key = contactIdentityKey(contact);
      if (!key) return;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, contact);
        order.push(key);
        return;
      }
      byKey.set(key, {
        id: firstText(existing.id, contact.id),
        contact_id: firstText(existing.contact_id, existing.id, contact.contact_id, contact.id),
        name: firstText(existing.name, contact.name),
        email: firstText(existing.email, contact.email),
        phone: firstText(existing.phone, contact.phone),
        address: firstText(existing.address, contact.address),
        default_address: firstText(existing.default_address, contact.default_address, existing.address, contact.address),
        role: firstText(existing.role, contact.role),
        primary: existing.primary === true || contact.primary === true
      });
    });
    return order.map((key) => byKey.get(key)).filter(Boolean);
  };

  const firstMeasurementText = (...values) => {
    for (const value of values) {
      const text = firstText(value);
      if (text && !isPlatformProjectId(text)) return text;
    }
    return '';
  };

  const measurementIdFromAssetUrl = (...values) => {
    for (const value of values) {
      const text = firstText(value);
      if (!text) continue;
      const match = text.match(/\/projects\/([^/?#]+)/i);
      const id = match ? firstMeasurementText(decodeURIComponent(match[1] || '')) : '';
      if (id) return id;
    }
    return '';
  };

  const parseJson = (value, fallback) => {
    try { return JSON.parse(String(value || '')); } catch (e) { return fallback; }
  };

  const hashId = (value) => {
    const input = String(value || '');
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
  };

  const generatedId = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  const contactSemanticKey = (contact = {}) => {
    const email = firstText(contact.email).toLowerCase();
    if (email) return `email:${email}`;
    const phone = firstText(contact.phone).replace(/\D+/g, '');
    if (phone.length >= 7) return `phone:${phone}`;
    const name = firstText(contact.name).toLowerCase().replace(/\s+/g, ' ');
    return name ? `name:${name}` : '';
  };

  const mergeProjectContact = (current = {}, incoming = {}) => {
    const id = firstText(incoming.id, incoming.contact_id, current.id, current.contact_id);
    return {
      id,
      contact_id: id,
      name: firstText(incoming.name, current.name),
      email: firstText(incoming.email, current.email),
      phone: firstText(incoming.phone, current.phone),
      address: firstText(incoming.address, incoming.default_address, current.address, current.default_address),
      default_address: firstText(incoming.default_address, incoming.address, current.default_address, current.address),
      role: firstText(incoming.role, current.role),
      primary: current.primary === true || incoming.primary === true
    };
  };

  const measurementKeys = (measurement = {}) => {
    return [
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      measurement.raw?.id,
      measurement.raw?.project_id,
      measurement.raw?.project?.id,
      measurement.raw?.folder,
      measurementIdFromAssetUrl(
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        measurement.instant_url,
        measurement.instant_pdf_url,
        measurement.raw?.report_url,
        measurement.raw?.pdf_url,
        measurement.raw?.summary_url,
        measurement.raw?.xml_url,
        measurement.raw?.instant_url,
        measurement.raw?.instant_pdf_url
      )
    ].map((value) => String(value || '').trim()).filter((value) => value && !isPlatformProjectId(value));
  };

  const isProjectLike = (project = {}) => {
    if (!project || typeof project !== 'object') return false;
    if (firstText(project.address, project.id, project.project_id, project.folder)) return true;
    return measurementKeys(project.measurement || project.measurement_project || project).length > 0;
  };

  const projectPrimaryContactAlias = (project = {}) => {
    const contacts = dedupeProjectContacts(project.contacts);
    const contact = contacts.find((entry) => firstText(entry?.name, entry?.email, entry?.phone)) || {};
    const resident = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    const customer = project.customer && typeof project.customer === 'object' && !Array.isArray(project.customer) ? project.customer : {};
    const id = firstText(contact.id, contact.contact_id, project.contact_id, project.primary_contact_id, customer.id, customer.contact_id, resident.id, resident.contact_id);
    return {
      id,
      contact_id: id,
      name: firstText(contact.name, project.customer_name, project.customerName, project.primary_contact_name, project.resident_name, project.residentName, typeof project.resident === 'string' ? project.resident : '', customer.name, resident.name),
      email: firstText(contact.email, project.customer_email, project.primary_contact_email, project.resident_email, project.residentEmail, customer.email, resident.email),
      phone: firstText(contact.phone, project.customer_phone, project.primary_contact_phone, project.resident_phone, project.residentPhone, customer.phone, resident.phone),
      address: firstText(contact.address, contact.default_address, project.contact_address, project.customer_address, project.primary_contact_address, customer.address, resident.address),
      primary: true
    };
  };

  const normalizeProjectContacts = (project = {}) => {
    const contacts = dedupeProjectContacts(project.contacts);
    const alias = projectPrimaryContactAlias(project);
    if (firstText(alias.id, alias.name, alias.email, alias.phone, alias.address)) {
      const aliasId = firstText(alias.id, alias.contact_id);
      const aliasSemantic = contactSemanticKey(alias);
      let index = contacts.findIndex((contact) => aliasId && firstText(contact.id, contact.contact_id) === aliasId);
      if (index < 0 && aliasSemantic) {
        index = contacts.findIndex((contact) => contactSemanticKey(contact) === aliasSemantic && (!firstText(contact.id, contact.contact_id) || !aliasId));
      }
      if (index < 0 && aliasId) index = contacts.findIndex((contact) => !firstText(contact.id, contact.contact_id) && contact.primary === true);
      if (index < 0 && aliasId) index = contacts.findIndex((contact) => !firstText(contact.id, contact.contact_id));
      if (index >= 0) contacts[index] = mergeProjectContact(alias, contacts[index]);
      else contacts.unshift(alias);
    }
    const merged = [];
    contacts.forEach((contact) => {
      const id = firstText(contact.id, contact.contact_id);
      const semantic = contactSemanticKey(contact);
      const index = merged.findIndex((candidate) => {
        const candidateId = firstText(candidate.id, candidate.contact_id);
        return !!(id && candidateId && id === candidateId)
          || !!(semantic && semantic === contactSemanticKey(candidate) && (!id || !candidateId));
      });
      if (index >= 0) merged[index] = mergeProjectContact(merged[index], contact);
      else merged.push(contact);
    });
    const withIds = merged.map((contact) => {
      const id = firstText(contact.id, contact.contact_id) || generatedId('contact');
      return { ...contact, id, contact_id: id };
    });
    const topLevelId = firstText(project.contact_id, project.primary_contact_id);
    let primaryIndex = withIds.findIndex((contact) => topLevelId && contact.id === topLevelId);
    if (primaryIndex < 0) primaryIndex = withIds.findIndex((contact) => contact.primary === true);
    if (primaryIndex < 0 && withIds.length) primaryIndex = 0;
    withIds.forEach((contact, index) => { contact.primary = index === primaryIndex; });
    return withIds;
  };

  const withProjectDisplayAliases = (project = {}) => {
    const contacts = normalizeProjectContacts(project);
    const contact = contacts.find((entry) => entry.primary === true) || contacts[0] || {};
    const contactId = firstText(contact.id, contact.contact_id);
    const projectTitle = firstProjectDisplayText(project.title, project.project_title, project.project_name, project.projectName, project.name, project.address, project.customer_name, project.customerName, project.primary_contact_name, contact.name);
    return {
      ...project,
      contacts,
      contact_id: contactId,
      primary_contact_id: contactId,
      contact_ids: contacts.map((entry) => firstText(entry.id, entry.contact_id)).filter(Boolean),
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project',
      customer_name: firstText(contact.name, project.customer_name, project.customerName),
      primary_contact_name: firstText(contact.name, project.primary_contact_name),
      customer_email: firstText(contact.email, project.customer_email),
      primary_contact_email: firstText(contact.email, project.primary_contact_email),
      customer_phone: firstText(contact.phone, project.customer_phone),
      primary_contact_phone: firstText(contact.phone, project.primary_contact_phone)
    };
  };

  const projectIdFromMeasurement = (measurement = {}) => {
    const key = firstMeasurementText(
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      measurement.raw?.id,
      measurement.raw?.project?.id,
      measurement.raw?.folder
    );
    if (key) return `project_${hashId(`firstmeasure:${key}`)}`;
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const fallback = [
      firstText(raw.address, raw.project_address, manifest.address, manifest.project_address, measurement.address, measurement.project_address),
      firstText(raw.created_at, raw.queued_at, raw.submitted_at, raw.updated_at, measurement.submitted_at),
      firstText(raw.status, measurement.status)
    ].join('|').toLowerCase();
    return fallback.replace(/\|/g, '') ? `project_${hashId(`firstmeasure-fallback:${fallback}`)}` : generatedId('project');
  };

  const canonicalProjectId = (project = {}) => {
    const platformId = firstText(project?.platform_project_id, project?.base_project_id);
    if (platformId.startsWith('project_')) return platformId;
    const existing = firstText(project?.id);
    if (existing.startsWith('project_')) return existing;
    const measurement = project?.measurement_project || project?.measurement || project;
    const keys = measurementKeys(measurement);
    if (existing.startsWith('base_') || /^[a-f0-9]{24,64}$/i.test(existing) || keys.length) {
      return projectIdFromMeasurement(measurement);
    }
    return existing || generatedId('project');
  };

  const APP = window.__APP || {};

  // Platform projects exist only with expanded platform access. Without it the projects API
  // refuses every write ("This session does not have permission…", 1M8-231), so the project
  // stays in this page's cache and FirstMeasure orders are listed directly.
  const platformProjectsWritable = () => (typeof window.Portal?.platformExpandedAccess === 'function'
    ? window.Portal.platformExpandedAccess()
    : APP.platformExpandedAssets === true);

  async function authenticatedOrgId(){
    const configured = firstText(APP.userOrgId, APP.orgId);
    if (configured) return configured.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const session = window.PlatformAPI?.auth?.me ? await window.PlatformAPI.auth.me().catch(() => null) : null;
    const resolved = firstText(
      session?.membership?.organization_id,
      session?.membership?.org_id,
      session?.session?.organization_id,
      session?.user?.organization_id
    );
    if (resolved) {
      APP.userOrgId = resolved;
      APP.orgId = resolved;
      window.__APP = APP;
      return resolved.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    }
    throw new Error('Missing authenticated organization.');
  }

  let ensureOrgPromise = null;
  async function ensureRemoteOrganization(){
    if (ensureOrgPromise) return ensureOrgPromise;
    ensureOrgPromise = (async () => {
      const orgId = await authenticatedOrgId();
      await window.PlatformAPI.orgs.get(orgId).catch((error) => {
        // No answer at all and nothing saved for this read: the page was served to a member of this organization,
        // so the save goes on and is queued until the connection returns (docs/architecture/offline.md).
        if (!Number(error?.status || 0) && window.PlatformOffline?.state?.().controlled) return null;
        throw error;
      });
      return orgId;
    })().finally(() => { ensureOrgPromise = null; });
    return ensureOrgPromise;
  }

  const cacheProject = (project) => {
    const store = readStore();
    const id = canonicalProjectId(project);
    if (discardedProjectIds.has(id)) return { ...(project || {}), id };
    const measurementProject = project?.measurement_project || project?.measurement || {};
    const next = withProjectDisplayAliases({
      ...(project || {}),
      id,
      platform_project_id: firstText(project?.platform_project_id, project?.base_project_id, id),
      base_project_id: firstText(project?.base_project_id, project?.platform_project_id, id),
      measurement: project?.measurement || measurementProject,
      measurement_project: project?.measurement_project || measurementProject,
      updated_at: new Date().toISOString()
    });
    store.projects[id] = next;
    Object.keys(store.measurementIndex).forEach((key) => {
      if (store.measurementIndex[key] === id) delete store.measurementIndex[key];
    });
    measurementKeys(next.measurement_project || next.measurement || {}).forEach((key) => { store.measurementIndex[key] = id; });
    writeStore(store);
    return next;
  };

  const removeCachedProject = (projectOrId) => {
    const store = readStore();
    const id = typeof projectOrId === 'string' ? projectOrId : canonicalProjectId(projectOrId || {});
    if (!id) return false;
    discardedProjectIds.add(id);
    delete store.projects[id];
    Object.keys(store.measurementIndex || {}).forEach((key) => {
      if (store.measurementIndex[key] === id) delete store.measurementIndex[key];
    });
    writeStore(store);
    return true;
  };

  const remoteProjectFromDocument = (document) => {
    const data = document?.data && typeof document.data === 'object' ? document.data : null;
    if (!data) return null;
    const documentId = firstText(document?.id);
    const platformId = firstText(data.platform_project_id, data.base_project_id, documentId);
    const projectTitle = firstProjectDisplayText(data.title, data.project_title, data.project_name, data.projectName, data.name, data.address, data.customer_name, data.customerName, data.primary_contact_name);
    return withProjectDisplayAliases({
      ...data,
      id: platformId || firstText(data.id, documentId),
      platform_project_id: firstText(data.platform_project_id, platformId),
      base_project_id: firstText(data.base_project_id, platformId),
      title: projectTitle || 'New Project',
      project_title: projectTitle || 'New Project'
    });
  };

  const projectFromMeasurement = (project = {}) => {
    const manifest = project.manifest && typeof project.manifest === 'object' ? project.manifest : {};
    const projectMeasurement = project.measurement_project && typeof project.measurement_project === 'object'
      ? project.measurement_project
      : ((project.measurement && typeof project.measurement === 'object') ? project.measurement : {});
    const projectMeasurementRaw = projectMeasurement.raw && typeof projectMeasurement.raw === 'object' ? projectMeasurement.raw : {};
    const residentObj = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    const contact = {
      name: firstText(typeof project.resident === 'string' ? project.resident : '', project.resident_name, project.residentName, residentObj.name),
      phone: firstText(project.resident_phone, project.residentPhone, residentObj.phone),
      email: firstText(project.resident_email, project.residentEmail, residentObj.email)
    };
    const assetMeasurementId = measurementIdFromAssetUrl(
      project.report_url,
      project.pdf_url,
      project.summary_url,
      project.xml_url,
      project.instant_url,
      project.instant_pdf_url,
      projectMeasurement.report_url,
      projectMeasurement.pdf_url,
      projectMeasurement.summary_url,
      projectMeasurement.xml_url,
      projectMeasurementRaw.report_url,
      projectMeasurementRaw.pdf_url,
      projectMeasurementRaw.summary_url,
      projectMeasurementRaw.xml_url,
      manifest.report_url,
      manifest.pdf_url,
      manifest.summary_url,
      manifest.xml_url,
      project.artifacts?.report_url,
      project.artifacts?.pdf_url,
      project.artifacts?.summary_url,
      project.artifacts?.xml_url,
      project.assets?.report_url,
      project.assets?.pdf_url,
      project.assets?.summary_url,
      project.assets?.xml_url
    );
    const measurementId = firstMeasurementText(
      project.id,
      project.project_id,
      project.folder,
      projectMeasurement.id,
      projectMeasurement.project_id,
      projectMeasurement.folder,
      projectMeasurementRaw.id,
      projectMeasurementRaw.project_id,
      projectMeasurementRaw.folder,
      assetMeasurementId
    );
    const measurement = {
      id: measurementId,
      project_id: measurementId,
      folder: firstText(project.folder, measurementId),
      status: firstText(project.status, 'queued'),
      report_mode: firstText(project.report_mode, project.instant_enabled ? 'both' : 'full'),
      measurement_system: project.measurement_system || "imperial",
      report_language: project.report_language || "en-US",
      include_gutters: project.include_gutter_measurements === true || project.include_gutter_measurements === 1 || project.include_gutter_measurements === '1',
      include_instant: !!project.instant_enabled || String(project.report_mode || '').trim().toLowerCase() === 'both',
      report_expedite_option: firstText(project.report_expedite_option),
      report_due_window_label: firstText(project.report_due_window_label),
      submitted_at: firstText(project.created_at, project.queued_at, project.submitted_at),
      raw: project
    };
      return {
        id: projectIdFromMeasurement(measurement),
        address: firstText(project.address, project.project_address, manifest.address, manifest.project_address, projectMeasurementRaw.address, projectMeasurementRaw.project_address),
        project_type: firstText(project.project_type, 'residential'),
        lat: firstText(project.lat, project.latitude),
        lng: firstText(project.lng, project.longitude),
        pins: Array.isArray(project.pins) ? project.pins : parseJson(project.pins, []),
        contacts: (contact.name || contact.phone || contact.email) ? [contact] : [{ name: '', phone: '', email: '' }],
        project_notes: firstText(project.project_notes),
      photos: [],
      events: [],
      stage: firstText(project.stage, project.stage_id, 'contacting'),
      stage_id: firstText(project.stage, project.stage_id, 'contacting'),
      workflow_state: 'measurement_ordered',
      measurement,
      measurement_project: measurement,
      updated_at: new Date().toISOString()
    };
  };

  /* R2-EQ-5: an edit save must not revert what another session changed while
   * this window was open. Once this page has read the project from the
   * server (PlatformAPI keeps that first copy as the baseline), saves send
   * only the top-level fields that differ from it, as a PATCH the server
   * merges; saves run one at a time per project (a save requested while one
   * is in flight is coalesced into the latest copy, which carries every
   * edit) and advance the baseline only for fields that reached the server,
   * so a failed save is resent. Server-owned fields (schedule items, work
   * projection) are never written from here. Without a baseline (a
   * brand-new project) the full save stays. A project's contacts are
   * written through the contacts API, never with the project
   * (docs/architecture/contacts.md); the project write leaves out the keys
   * the contact service projects onto it. */
  const PROJECT_CONTACT_KEYS = ['contacts', 'contact_id', 'primary_contact_id', 'contact_ids', 'customer_name', 'primary_contact_name', 'customer_email', 'primary_contact_email', 'customer_phone', 'primary_contact_phone'];
  const SERVER_OWNED_PROJECT_KEYS = new Set(['events', 'work_projection', 'lifecycle', 'claims', ...PROJECT_CONTACT_KEYS]);
  const withoutProjectContacts = (project) => {
    const rest = { ...project };
    PROJECT_CONTACT_KEYS.forEach((key) => { delete rest[key]; });
    return rest;
  };
  const stableJson = (value) => JSON.stringify(value, (key, entry) => (
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.keys(entry).sort().reduce((sorted, name) => { sorted[name] = entry[name]; return sorted; }, {})
      : entry
  ));
  // Representation-only differences (missing vs empty, 47.6 vs "47.6") are
  // not edits and must not be written over another session's value.
  // R4-EQ-14: values the window derives on every save (the generated
  // satellite thumbnail, a pin that is just the address point, the default
  // workflow intent, empty measurement defaults) are not edits either.
  const compactValue = (value) => {
    if (Array.isArray(value)) {
      const items = value.map(compactValue).filter((item) => item !== undefined);
      return items.length ? items : undefined;
    }
    if (value && typeof value === 'object') {
      const entries = Object.keys(value).map((key) => [key, compactValue(value[key])]).filter(([, entry]) => entry !== undefined);
      return entries.length ? Object.fromEntries(entries) : undefined;
    }
    if (value === undefined || value === null || value === '' || value === false || value === 0) return undefined;
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : value;
  };
  const generatedPhoto = (photo) => !!photo && typeof photo === 'object' && (
    photo.is_top_down_thumbnail === true || photo.id === 'top_down_thumbnail' || photo.designator === 'top_down_thumbnail' || photo.source === 'google_static_map'
  );
  const coordinate = (value) => {
    const number = Number(value);
    return value === '' || value === null || value === undefined || !Number.isFinite(number) ? '' : number.toFixed(6);
  };
  const comparableProjectField = (key, value, project = {}) => {
    if (key === 'lat' || key === 'lng') return coordinate(value);
    if (key === 'workflow_intent') return value === 'project' ? '' : comparableField(value);
    if (key === 'project_type') return value === 'residential' ? '' : comparableField(value);
    // Stored photos and the window's serialized copies differ only in empty
    // or duplicated keys (mime_type "", markup {}, photo_id = id).
    const photoShape = (photo) => compactValue({ ...(photo || {}), photo_id: photo?.photo_id === photo?.id ? '' : photo?.photo_id });
    if (key === 'photos') {
      const compact = compactValue((Array.isArray(value) ? value : []).filter((photo) => !generatedPhoto(photo)).map(photoShape));
      return compact ? stableJson(compact) : '';
    }
    if (key === 'thumbnail_photo_id') return value === 'top_down_thumbnail' ? '' : comparableField(value);
    if (key === 'thumbnail_photo') {
      const compact = generatedPhoto(value) ? undefined : photoShape(value);
      return compact ? stableJson(compact) : '';
    }
    if (key === 'pins') {
      const pins = (Array.isArray(value) ? value : []).map((pin) => `${coordinate(pin?.lat)},${coordinate(pin?.lng)}`);
      const addressPoint = `${coordinate(project.lat)},${coordinate(project.lng)}`;
      return pins.length === 1 && pins[0] === addressPoint ? '' : pins.join(';');
    }
    if (key === 'measurement' || key === 'measurement_project') {
      const compact = compactValue({ ...(value && typeof value === 'object' ? value : {}), weather_report_tier: value?.weather_report_tier === 'history' ? '' : value?.weather_report_tier });
      return compact ? stableJson(compact) : '';
    }
    if (key === 'contacts') {
      const compact = compactValue((Array.isArray(value) ? value : []).map((contact) => ({ ...(contact || {}), contact_id: contact?.contact_id === contact?.id ? '' : contact?.contact_id })));
      return compact ? stableJson(compact) : '';
    }
    return comparableField(value);
  };
  const comparableField = (value) => {
    if (value === undefined || value === null || value === '') return '';
    if (Array.isArray(value) && !value.length) return '';
    if (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) return '';
    // Primitives compare by their text: 47.6 and "47.6", true and "true".
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return String(value);
    return stableJson(value);
  };
  /* R4-EQ-2: two people may edit different contacts (or different fields of
   * one contact) of a project. Apply only this window's per-contact,
   * per-field changes (against its baseline) to the server's current list
   * instead of replacing the list wholesale. */
  const contactKey = (contact, index) => String(contact?.id || contact?.contact_id || `index:${index}`);
  const mergeContactChanges = (baseList, mineList, theirsList) => {
    const base = new Map((Array.isArray(baseList) ? baseList : []).map((contact, index) => [contactKey(contact, index), contact || {}]));
    const mine = new Map((Array.isArray(mineList) ? mineList : []).map((contact, index) => [contactKey(contact, index), contact || {}]));
    const theirs = Array.isArray(theirsList) ? theirsList : [];
    const same = (a, b) => comparableField(a) === comparableField(b);
    const merged = [];
    const seen = new Set();
    theirs.forEach((contact, index) => {
      const key = contactKey(contact, index);
      seen.add(key);
      const before = base.get(key);
      const after = mine.get(key);
      if (!before) { merged.push(contact); return; }
      // Removed here: keep it removed.
      if (!after) return;
      const next = { ...(contact || {}) };
      new Set([...Object.keys(before), ...Object.keys(after)]).forEach((field) => {
        if (!same(after[field], before[field])) next[field] = after[field];
      });
      merged.push(next);
    });
    (Array.isArray(mineList) ? mineList : []).forEach((contact, index) => {
      const key = contactKey(contact, index);
      if (seen.has(key)) return;
      const before = base.get(key);
      // Added here, or deleted elsewhere after this window changed it.
      if (!before || stableJson(compactValue(before) || {}) !== stableJson(compactValue(contact) || {})) merged.push(contact);
    });
    return merged;
  };
  const projectDeletedError = (id, cause) => {
    const error = new Error(globalThis.PlatformLanguage?.text?.('project-viewer', 'project_deleted', 'This project was deleted, so your change was not saved.') ?? 'This project was deleted, so your change was not saved.');
    error.code = 'project_deleted';
    error.deleted = true;
    error.projectId = id;
    if (cause) error.cause = cause;
    return error;
  };
  const deletedProjectIds = new Set();
  // Last "This project was deleted" toast per project: every rejected save
  // says so again, at most once every few seconds while someone types.
  const deletedProjectToasts = new Map();
  const DELETED_PROJECT_TOAST_GAP_MS = 3000;
  // The project the window shows; opening another one drops the notice.
  let shownProjectId = '';
  window.addEventListener('fm:project-modal:hydrated', (event) => {
    shownProjectId = String(event?.detail?.projectId || '').trim();
    document.querySelectorAll('.r-project-deleted-notice').forEach((notice) => {
      if (notice.dataset.projectId !== shownProjectId) notice.remove();
    });
  });
  // A lasting notice in the project window showing the deleted project, so
  // edits there are not mistaken for saved ones. Display only: nothing is
  // written or recreated.
  const showDeletedProjectNotice = (id) => {
    const overlay = document.getElementById('rOverlay');
    const pane = overlay?.querySelector('.r-right');
    if (!pane || !overlay.getClientRects().length) return;
    const shown = shownProjectId || String(window.Portal?.routeState?.get?.()?.project || '').trim();
    if (shown && id && shown !== id) return;
    if (pane.querySelector('.r-project-deleted-notice')) return;
    const notice = document.createElement('div');
    notice.className = 'r-project-deleted-notice';
    notice.setAttribute('role', 'alert');
    notice.dataset.projectId = String(id || '');
    notice.style.cssText = 'display:flex;align-items:center;gap:8px;margin:8px 12px 0;padding:9px 12px;border:1px solid #fecdca;border-radius:10px;background:#fef3f2;color:#b42318;font-size:12px;font-weight:800;line-height:1.35';
    notice.innerHTML = `<i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(globalThis.PlatformLanguage?.text?.('project-viewer', 'project_deleted_notice', 'This project was deleted by someone else. Changes made here are not saved.') ?? 'This project was deleted by someone else. Changes made here are not saved.')}</span>`;
    const header = pane.querySelector('.r-modal-header');
    if (header?.parentNode === pane) header.after(notice);
    else pane.prepend(notice);
  };
  // A schedule write (project Schedule tab, calendars) found the project gone.
  window.addEventListener('fm:project:deleted', (event) => {
    const id = String(event?.detail?.projectId || '').trim();
    if (!id) return;
    deletedProjectIds.add(id);
    showDeletedProjectNotice(id);
  });
  const retryableSaveError = (error) => {
    const status = Number(error?.status || 0);
    if (error?.code === 'project_deleted') return false;
    return status === 0 || status === 409 || status >= 500;
  };
  const sendProjectPatch = async (orgId, next, metadata, baseline) => {
    const id = next.id;
    const projects = window.PlatformAPI.projects;
    const changed = {};
    Object.keys(next).forEach((key) => {
      if (SERVER_OWNED_PROJECT_KEYS.has(key)) return;
      if (comparableProjectField(key, next[key], next) !== comparableProjectField(key, baseline.data[key], baseline.data)) changed[key] = next[key];
    });
    // A moved address point moves its pin too.
    if ((changed.lat !== undefined || changed.lng !== undefined) && Array.isArray(next.pins) && next.pins.length) changed.pins = next.pins;
    // Nothing but the save stamp differs: no write (it would only bump the
    // revision other windows' saves are checked against).
    const contactsChanged = Array.isArray(next.contacts) && comparableProjectField('contacts', next.contacts, next) !== comparableProjectField('contacts', baseline.data.contacts, baseline.data);
    if (contactsChanged) {
      const latest = await projects.get(orgId, id);
      if (latest?.missing || !latest?.document) throw projectDeletedError(id);
      await window.PlatformAPI.contacts.setProjectContacts(orgId, id, mergeContactChanges(baseline.data.contacts, next.contacts, latest.document.data?.contacts));
      projects.advanceBaseline?.(id, { contacts: next.contacts });
    }
    if (!Object.keys(changed).some((key) => key !== 'updated_at')) return { ok: true, document: null, unchanged: !contactsChanged };
    const sent = { ...changed };
    const result = await projects.patch(orgId, id, changed, metadata);
    // A project this window read from the server is gone: never recreate it.
    if (result?.missing) throw projectDeletedError(id);
    projects.advanceBaseline?.(id, sent);
    return result;
  };
  const sendProjectChanges = async (orgId, next, metadata) => {
    const id = next.id;
    const projects = window.PlatformAPI.projects;
    if (deletedProjectIds.has(id)) throw projectDeletedError(id);
    const baseline = typeof projects.baseline === 'function' ? projects.baseline(id) : null;
    if (!baseline || typeof projects.patch !== 'function') {
      // This page never read the project, so the save can only create it: the
      // server refuses it (project_exists) rather than replace a stored project
      // with whatever this page holds. Once created, the saved copy is the
      // baseline and later saves are PATCHes of the fields that changed.
      const saved = await projects.save(orgId, id, withoutProjectContacts(next), metadata, { createOnly: true });
      if (saved?.document && !saved.missing) projects.rebaseline?.(id, saved.document.data, saved.document.revision);
      if (!Array.isArray(next.contacts) || !next.contacts.length || saved?.missing) return saved;
      // The project exists now; link its contacts, then return it with the contact service's projection.
      await window.PlatformAPI.contacts.setProjectContacts(orgId, id, next.contacts);
      const linked = typeof projects.get === 'function' ? await projects.get(orgId, id) : null;
      if (linked?.document) projects.rebaseline?.(id, linked.document.data, linked.document.revision);
      return linked?.document ? linked : saved;
    }
    try {
      try {
        return await sendProjectPatch(orgId, next, metadata, baseline);
      } catch (error) {
        // R4-EQ-4: one retry for a busy project (409) or a dropped request.
        if (!retryableSaveError(error)) throw error;
        return await sendProjectPatch(orgId, next, metadata, projects.baseline(id) || baseline);
      }
    } catch (error) {
      if (error?.code === 'project_deleted' || error?.deleted) {
        deletedProjectIds.add(id);
        throw error.code === 'project_deleted' && error.projectId ? error : projectDeletedError(id, error);
      }
      throw error;
    }
  };
  const notifyProjectSaveFailed = (error) => {
    const toast = window.Portal?.ui?.showToast || window.PlatformUI?.showToast;
    if (typeof toast !== 'function') return;
    if (error?.code === 'project_deleted') {
      try { showDeletedProjectNotice(error.projectId); } catch (_) {}
      const now = Date.now();
      if (now - (deletedProjectToasts.get(error.projectId) || 0) < DELETED_PROJECT_TOAST_GAP_MS) return;
      deletedProjectToasts.set(error.projectId, now);
      toast(globalThis.PlatformLanguage?.text?.('project-viewer', 'project_deleted_title', 'This project was deleted') ?? 'This project was deleted', globalThis.PlatformLanguage?.text?.('project-viewer', 'project_deleted_body', 'Someone else deleted it, so your change was not saved.') ?? 'Someone else deleted it, so your change was not saved.', false);
      return;
    }
    const offline = !Number(error?.status || 0) && /fetch|network/i.test(String(error?.message || ''));
    toast(globalThis.PlatformLanguage?.text?.('project-viewer', 'project_save_failed', 'Project changes not saved') ?? 'Project changes not saved', offline || !error?.message
      ? (globalThis.PlatformLanguage?.text?.('project-viewer', 'project_save_retry', 'Check your connection and try again.') ?? 'Check your connection and try again.')
      : error.message, false);
  };
  const projectSaveQueues = new Map();
  const pumpProjectSaves = (id, state) => {
    if (state.running) return;
    if (!state.pending) { projectSaveQueues.delete(id); return; }
    const job = state.pending;
    state.pending = null;
    state.running = sendProjectChanges(job.orgId, job.next, job.metadata)
      .then((result) => job.waiters.forEach((waiter) => waiter.resolve(result)),
        (error) => job.waiters.forEach((waiter) => waiter.reject(error)))
      .finally(() => { state.running = null; pumpProjectSaves(id, state); });
  };
  const saveProjectChanges = (orgId, next, metadata) => new Promise((resolve, reject) => {
    const id = next.id;
    const state = projectSaveQueues.get(id) || { running: null, pending: null };
    projectSaveQueues.set(id, state);
    const waiters = state.pending ? state.pending.waiters : [];
    waiters.push({ resolve, reject });
    state.pending = { orgId, next, metadata, waiters };
    pumpProjectSaves(id, state);
  });

  // FM-638: without expanded access a project is only this browser's copy, but its FirstMeasure order is stored on
  // the server, and the order's contact (its resident) is what the board, report emails and every device show; the
  // window reopens with it. So a contact edit on an ordered project is saved to the order, as its customer may.
  const orderContactSaved = new Map();
  // The project's primary contact as the window edits it (its contact list; the customer_* aliases can be stale).
  const orderContact = (project = {}) => {
    const contacts = dedupeProjectContacts(project.contacts);
    const contact = contacts.find((entry) => entry?.primary && firstText(entry?.name, entry?.email, entry?.phone))
      || contacts.find((entry) => firstText(entry?.name, entry?.email, entry?.phone)) || {};
    return { name: firstText(contact.name) || null, email: firstText(contact.email) || null, phone: firstText(contact.phone) || null };
  };
  const orderContactKey = (contact) => JSON.stringify([contact.name, contact.email, contact.phone]);
  // One write per order at a time; edits made while one is in flight (typing) collapse into the latest.
  const orderContactQueues = new Map();
  const pumpOrderContact = (orderId, state) => {
    if (state.running || !state.pending) return;
    const job = state.pending;
    state.pending = null;
    state.running = Promise.resolve(window.Portal.util.fmJson(`projects/${encodeURIComponent(orderId)}`, { method: 'PATCH', body: { resident: job.contact } }))
      .then((result) => { orderContactSaved.set(orderId, job.key); job.waiters.forEach((waiter) => waiter.resolve(result)); },
        (error) => job.waiters.forEach((waiter) => waiter.reject(error)))
      .finally(() => {
        state.running = null;
        if (state.pending) pumpOrderContact(orderId, state);
        else orderContactQueues.delete(orderId);
      });
  };
  // The order a project window shows: its measurement's id, or (a window opened by the order's own id) the record's.
  const orderIdForProject = (project = {}) => {
    const measured = measurementKeys(project.measurement_project || project.measurement || {})[0];
    if (measured) return measured;
    if (!/^measurement_(ordered|cancelled)$/.test(firstText(project.workflow_state))) return '';
    return [project.measurement_project_id, project.project_id, project.folder, project.id]
      .map((value) => firstText(value)).find((value) => value && !isPlatformProjectId(value)) || '';
  };
  const saveOrderContact = (project, previous, contacts) => new Promise((resolve, reject) => {
    const orderId = orderIdForProject(project);
    if (!orderId || typeof window.Portal?.util?.fmJson !== 'function') return resolve(null);
    const contact = orderContact({ contacts });
    // A record saved without its contacts never clears the order's.
    if (!firstText(contact.name, contact.email, contact.phone)) return resolve(null);
    const key = orderContactKey(contact);
    const state = orderContactQueues.get(orderId) || { running: null, pending: null, last: '' };
    const baseline = state.pending?.key || state.last
      || (orderContactSaved.has(orderId) ? orderContactSaved.get(orderId) : (previous ? orderContactKey(orderContact(previous)) : key));
    if (key === baseline) return resolve(null);
    state.last = key;
    orderContactQueues.set(orderId, state);
    const waiters = state.pending ? state.pending.waiters : [];
    waiters.push({ resolve, reject });
    state.pending = { contact, key, waiters };
    pumpOrderContact(orderId, state);
  });

  window.Portal.ProjectStore = {
    cache(project){
      if (!isProjectLike(project)) return project || null;
      return cacheProject(project);
    },
    save(project){
      if (!isProjectLike(project)) return project || null;
      const previous = readStore().projects?.[canonicalProjectId(project)] || null;
      const next = cacheProject(project);
      void this.saveRemote(next, { previous, contacts: project.contacts }).catch((error) => {
        console.warn('Platform project save failed', error);
        notifyProjectSaveFailed(error);
      });
      return next;
    },
    // True while this page still has an edit of the project queued or in
    // flight (its cached copy is then ahead of the server's).
    hasPendingSave(projectOrId){
      const id = typeof projectOrId === 'string' ? projectOrId : canonicalProjectId(projectOrId || {});
      return !!id && projectSaveQueues.has(id);
    },
    async saveRemote(project, options = {}){
      if (!isProjectLike(project)) return null;
      if (!platformProjectsWritable()) {
        const previous = options.previous !== undefined ? options.previous : (readStore().projects?.[canonicalProjectId(project)] || null);
        const cached = cacheProject(project);
        // The project itself is saved (in this browser) either way; a refused contact write is said, not thrown.
        // The contacts as the caller saved them: caching fills a missing list in from the customer_* aliases.
        await saveOrderContact(cached, previous, options.contacts !== undefined ? options.contacts : project.contacts).catch((error) => {
          console.warn('FirstMeasure order contact save failed', error);
          // No such order (a sample): there is nothing on the server to save to.
          if (Number(error?.status || 0) !== 404) notifyProjectSaveFailed(error);
        });
        return cached;
      }
      const orgId = await ensureRemoteOrganization();
      const measurementProject = project?.measurement_project || project?.measurement || {};
      const nextId = canonicalProjectId(project);
      if (discardedProjectIds.has(nextId)) return null;
      const {
        platform_project_id,
        base_project_id,
        base_project,
        platform_project,
        ...persistableProject
      } = project || {};
      const next = {
        ...persistableProject,
        id: nextId,
        platform_project_id: firstText(project?.platform_project_id, project?.base_project_id, nextId),
        base_project_id: firstText(project?.base_project_id, project?.platform_project_id, nextId),
        // The pipeline stage lives in the work projection; only echo a legacy
        // stage the record already has, never invent one on an edit save.
        ...(firstText(project?.stage, project?.stage_id) ? {
          stage: firstText(project?.stage, project?.stage_id),
          stage_id: firstText(project?.stage_id, project?.stage)
        } : {}),
        measurement: project?.measurement || measurementProject,
        measurement_project: project?.measurement_project || measurementProject,
        updated_at: new Date().toISOString()
      };
      const metadata = {
        workflow_state: next.workflow_state || '',
        measurement_keys: measurementKeys(next.measurement_project || next.measurement || {})
      };
      const result = await saveProjectChanges(orgId, next, metadata);
      if (discardedProjectIds.has(next.id)) {
        await window.PlatformAPI.projects.remove(orgId, next.id).catch(() => null);
        return null;
      }
      return cacheProject(remoteProjectFromDocument(result.document) || next);
    },
    remove(projectOrId){
      return removeCachedProject(projectOrId);
    },
    cachedIds(){
      return Object.keys(readStore().projects || {});
    },
    // Without expanded access projects live only in this browser's cache. A draft left there at the address of
    // a real order (an order form started over it, or one minted while the order's window was open) could stand
    // in for the order when it is reopened (1M8-234), so the board's order listing removes it. Only empty drafts
    // go: no report order, proposal, photo, document or note of their own, and untouched for ten minutes.
    discardDraftsShadowingOrders(orders = [], now = Date.now()){
      if (platformProjectsWritable()) return [];
      const addressKey = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const ordered = new Set((Array.isArray(orders) ? orders : []).map((order) => addressKey(order?.address)).filter(Boolean));
      if (!ordered.size) return [];
      const projects = readStore().projects || {};
      const listed = (value) => Array.isArray(value) && value.length > 0;
      const removed = Object.values(projects).filter((project) => {
        if (!project || !ordered.has(addressKey(project.address))) return false;
        if (!['', 'draft'].includes(String(project.workflow_state || '').trim().toLowerCase())) return false;
        if (measurementKeys(project.measurement_project || project.measurement || {}).length) return false;
        if (listed(project.proposals) || listed(project.photos) || listed(project.documents) || listed(project.document_ids)) return false;
        if (firstText(project.project_notes, project.tech_notes)) return false;
        const touched = Date.parse(project.updated_at || project.created_at || '');
        return Number.isFinite(touched) && now - touched > 10 * 60 * 1000;
      }).map((project) => String(project.id));
      removed.forEach((id) => removeCachedProject(id));
      return removed;
    },
    async removeRemote(projectOrId){
      const id = typeof projectOrId === 'string' ? projectOrId : canonicalProjectId(projectOrId || {});
      if (!id) return false;
      removeCachedProject(id);
      if (!platformProjectsWritable()) return true;
      const orgId = await ensureRemoteOrganization();
      await window.PlatformAPI.projects.remove(orgId, id);
      return true;
    },
    fromQueue(payload = {}, data = {}, options = {}){
      const contacts = parseJson(payload.contacts, []);
      const project = data.project || data.manifest || {};
      const measurementId = firstMeasurementText(data.folder, project.id, project.project_id, project.folder);
      const existingProjectId = firstText(payload.platform_project_id, payload.base_project_id);
      const existingProject = existingProjectId ? this.get(existingProjectId) : null;
      const measurement = {
        id: measurementId,
        folder: firstMeasurementText(data.folder, project.folder, measurementId),
        status: firstText(project.status, 'queued'),
        report_mode: firstText(data.report_mode, payload.report_mode, project.report_mode, 'full'),
        include_gutters: payload.include_gutter_measurements === '1' || payload.include_gutter_measurements === true,
        include_weather_report: payload.include_weather_report === '1' || payload.include_weather_report === true || project.include_weather_report === true,
        weather_report_tier: firstText(project.weather_report_tier, payload.weather_report_tier, 'history'),
        weather_report_id: firstText(project.weather_report_id),
        weather_report_pdf_url: firstText(project.weather_report_pdf_url),
        include_instant: String(payload.report_mode || data.report_mode || '').trim().toLowerCase() === 'both',
        is_expedited: payload.is_expedited === '1' || payload.is_expedited === true || project.is_expedited === true,
        report_expedite_option: firstText(payload.report_expedite_option, project.report_expedite_option),
        report_expedite_label: firstText(payload.report_expedite_label, project.report_expedite_label),
        report_due_window_start: firstText(payload.report_due_window_start, project.report_due_window_start),
        report_due_window_end: firstText(payload.report_due_window_end, project.report_due_window_end),
        report_due_window_label: firstText(payload.report_due_window_label, project.report_due_window_label),
        amount_charged: Number(project.amount_charged ?? payload.report_expedite_net_total_price ?? payload.report_expedite_total_price ?? 0) || 0,
        submitted_at: firstText(project.created_at, new Date().toISOString()),
        raw: data
      };
      const ordered = {
        ...(existingProject || {}),
        id: existingProject?.id || existingProjectId || projectIdFromMeasurement(measurement),
        measurement_project_id: measurementId,
        project_id: measurementId,
        folder: measurementId,
        previous_measurement_ids: [...new Set([
          ...(existingProject?.previous_measurement_ids || []),
          ...measurementKeys(existingProject?.measurement_project || existingProject?.measurement || {})
        ])].filter((id) => id !== measurementId),
        title: firstProjectDisplayText(payload.project_title, existingProject?.title, payload.residentName),
        address: firstText(payload.address, project.address),
        project_type: firstText(payload.project_type, project.project_type, 'residential'),
        lat: firstText(payload.lat, project.lat, project.latitude),
        lng: firstText(payload.lng, project.lng, project.longitude),
        pins: parseJson(payload.pins, []),
        contacts: Array.isArray(contacts) && contacts.length ? contacts : [{
          name: firstText(payload.residentName),
          phone: firstText(payload.residentPhone),
          email: firstText(payload.residentEmail)
        }],
        project_notes: firstText(payload.project_notes),
        photos: Array.isArray(existingProject?.photos) ? existingProject.photos : [],
        events: Array.isArray(existingProject?.events) ? existingProject.events : [],
        proposals: Array.isArray(existingProject?.proposals) ? existingProject.proposals : [],
        stage: firstText(existingProject?.stage, existingProject?.stage_id, 'contacting'),
        stage_id: firstText(existingProject?.stage_id, existingProject?.stage, 'contacting'),
        workflow_state: 'measurement_ordered',
        status: measurement.status,
        refund_issued: false,
        refund_amount: 0,
        refund_reason: '',
        rejection_reason: '',
        rejection_message: '',
        customer_rejection_message: '',
        has_report: false,
        report_url: '',
        pdf_url: '',
        summary_url: '',
        xml_url: '',
        created_at: firstText(existingProject?.created_at, project.created_at, project.queued_at, measurement.submitted_at, new Date().toISOString()),
        submitted_at: firstText(existingProject?.submitted_at, project.created_at, project.queued_at, measurement.submitted_at, new Date().toISOString()),
        measurement,
        measurement_project: measurement
      };
      return options.persist === false ? this.cache(ordered) : this.save(ordered);
    },
    findByMeasurement(project){
      const normalized = project || {};
      const store = readStore();
      for (const key of measurementKeys(normalized)) {
        const baseId = store.measurementIndex[key];
        if (baseId && store.projects[baseId]) return store.projects[baseId];
      }
      return null;
    },
    async findByMeasurementRemote(project){
      const keys = new Set(measurementKeys(project || {}));
      if (!keys.size) return null;
      const orgId = await ensureRemoteOrganization();
      const result = await window.PlatformAPI.projects.list(orgId);
      const docs = Array.isArray(result.documents) ? result.documents : [];
      for (const doc of docs) {
        const base = remoteProjectFromDocument(doc);
        if (!base) continue;
        const baseKeys = new Set(measurementKeys(base.measurement || base.measurement_project || {}));
        for (const key of keys) {
          if (baseKeys.has(key)) return cacheProject(base);
        }
      }
      return null;
    },
    ensureFromMeasurement(project){
      if (!isProjectLike(project)) return null;
      return this.findByMeasurement(project) || this.save(projectFromMeasurement(project || {}));
    },
    async ensureFromMeasurementAsync(project){
      if (!isProjectLike(project)) return null;
      const cached = this.findByMeasurement(project);
      if (cached) return cached;
      const remote = await this.findByMeasurementRemote(project).catch(() => null);
      if (remote) return remote;
      return this.save(projectFromMeasurement(project || {}));
    },
    get(id){
      const store = readStore();
      return store.projects[String(id || '')] || null;
    }
  };
})();
