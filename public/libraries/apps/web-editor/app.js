/* public/libraries/apps/web-editor/app.js
 * Websites and the customer portal: Templates › Websites (docs/architecture/visual-editors.md).
 *
 *   - The list: every website and the customer portal as cards beside each other; the open one's pages are beneath it.
 *   - The editor: a website page or a portal page in the shared editor frame (libraries/editor-frame), as a document is:
 *     one row (name, state, Pages, Publish), the shared assistant beside it, the page in the shared visual editor, and one
 *     tray with the page's settings and the portal's style, live on the page. A built-in portal page is the portal itself.
 *
 * It is no tab of its own: Templates (apps/documents/studio.js) mounts the service "templates.websites" with
 * context.embed = { section: 'websites' | 'portal' (the same view, the portal open), sites?, portal?, onNewPage?, onView? }.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime || !runtime.registerApp) return;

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
  function numberValue(...values){
    for (const value of values) {
      const num = Number(value);
      if (Number.isFinite(num)) return num;
    }
    return null;
  }
  function showToast(title, message, ok = true){
    (window.Portal?.ui?.showToast || (() => {}))(title, message, ok);
  }
  function errorMessage(error, fallback){
    return firstText(error?.data?.message, error?.data?.error, error?.message, fallback, 'Something went wrong.');
  }
  function formatDate(value){
    const time = new Date(value || 0).getTime();
    if (!time) return '';
    return new Date(time).toLocaleDateString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function slugify(value){
    return cleanText(value).toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }
  function isViewDefinition(definition){
    const def = objectValue(definition);
    return cleanText(def.kind) === 'view' || !!def.root || arrayValue(def.pages).length > 0;
  }

  const PT_TO_PX = 96 / 72;

  function ensureStyles(){
    if (document.getElementById('fmwe-web-editor-css')) return;
    const link = document.createElement('link');
    link.id = 'fmwe-web-editor-css';
    link.rel = 'stylesheet';
    try {
      const href = new URL('web-editor.css', SCRIPT_URL || window.location.href);
      if (SCRIPT_URL.includes('?')) href.search = SCRIPT_URL.slice(SCRIPT_URL.indexOf('?'));
      link.href = href.toString();
    } catch (e) {
      link.href = '/libraries/apps/web-editor/web-editor.css';
    }
    document.head.appendChild(link);
  }

  // -------------------------------------------------- color / branding kit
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
  function orgBranding(){
    return objectValue(window.Portal?.cfg?.branding || window.__APP?.orgBranding);
  }
  function brandPrimary(){
    const branding = orgBranding();
    const colors = objectValue(branding.colors);
    return firstText(colors.primary, branding.primary, colors.brand, branding.brand, colors.accent, branding.accent, '#2563eb');
  }
  function syncOnPrimaryVar(el){
    if (!el) return;
    try {
      const styles = getComputedStyle(el);
      const primary = firstText(styles.getPropertyValue('--primary'), brandPrimary(), '#d93025');
      el.style.setProperty('--fmwe-on-primary', readableOnColor(primary));
    } catch (e) { /* CSS #fff fallback */ }
  }

  // --------------------------------------------------------------- modals
  /** Takes a window or drawer off the page the way it came. */
  function leaveScreen(back){
    if (back.classList.contains('is-leaving')) return;
    back.classList.add('is-leaving');
    setTimeout(() => back.remove(), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 200);
  }
  function openModal(contentHtml, options = {}){
    const back = document.createElement('div'), closeLabel = esc(globalThis.PlatformLanguage?.text("web-editor","site_close","Close") ?? "Close");
    back.className = 'fmwe-modal-back';
    back.innerHTML = `<div class="fmwe-modal ${esc(options.className || '')}" role="dialog" aria-modal="true">${String(contentHtml)}<button type="button" class="fmwe-modal-close" aria-label="${closeLabel}" title="${closeLabel}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>`;
    let closed = false;
    const key = (event) => { if (event.key === 'Escape' && back === [...document.querySelectorAll('.fmwe-modal-back:not(.is-leaving)')].pop()) { event.stopPropagation(); close(); } };
    const close = () => { if (closed) return; closed = true; document.removeEventListener('keydown', key, true); leaveScreen(back); options.onClose?.(); };
    document.addEventListener('keydown', key, true);
    back.querySelector('.fmwe-modal-close').addEventListener('click', close);
    back.addEventListener('mousedown', (event) => { if (event.target === back) close(); });
    document.body.appendChild(back);
    syncOnPrimaryVar(back);
    return { el: back, body: back.querySelector('.fmwe-modal'), close };
  }

  function confirmDialog(message, options = {}){
    return new Promise((resolve) => {
      const modal = openModal(`
        <h2>${esc(options.title || (globalThis.PlatformLanguage?.text("web-editor","m_63c86c5bf4a1b7","Are you sure?") ?? "Are you sure?"))}</h2>
        <p class="hint" style="margin-top:0">${esc(message)}</p>
        <div class="fmwe-modal-foot">
          <button type="button" class="fmwe-btn" data-cd-cancel>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          <button type="button" class="fmwe-btn ${options.danger ? 'danger' : 'primary'}" data-cd-ok>${esc(options.confirmLabel || 'Confirm')}</button>
        </div>`, { onClose: () => resolve(false) });
      modal.body.querySelector('[data-cd-cancel]').addEventListener('click', () => modal.close());
      // The first answer is the one that counts: closing after it changes nothing.
      modal.body.querySelector('[data-cd-ok]').addEventListener('click', () => { resolve(true); modal.close(); });
    });
  }

  async function copyText(text){
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const holder = document.createElement('textarea');
        holder.value = text;
        holder.style.position = 'fixed';
        holder.style.opacity = '0';
        document.body.appendChild(holder);
        holder.select();
        document.execCommand('copy');
        holder.remove();
        return true;
      } catch (err) { return false; }
    }
  }

  // Roots showing the fullscreen page editor. body.fmwe-editor-open lifts the assistant drawer above the editor
  // (a class instead of a body rule that searches the page for the editor, GP-447).
  const editorOpenRoots = new Set();
  function markEditorOpen(root, open){
    if (open) editorOpenRoots.add(root); else editorOpenRoots.delete(root);
    document.body?.classList.toggle('fmwe-editor-open', editorOpenRoots.size > 0);
  }

  // =========================================================================
  function mountWebEditor(context = {}){
    ensureStyles();
    const root = context.roots?.main || context.panelRoot || context.root;
    if (!root) return { destroy(){} };

    const host = context.host || {};
    // Inside Templates: which section shows it, and its route keys (prefixed, beside the studio's own).
    const embed = objectValue(context.embed);
    const section = ['websites', 'portal'].includes(cleanText(embed.section)) ? cleanText(embed.section) : '';
    const portalSection = section === 'portal';
    const ROUTE_KEYS = { site: 'webSite', page: 'webPage', view: 'webView', domainSettings: 'webDomains' };
    const routeKey = (key) => (section ? ROUTE_KEYS[key] || key : key);
    const wt = (key, fallback, vars) => globalThis.PlatformLanguage?.text("web-editor", key, fallback, vars) ?? fallback.replace(/\{(\w+)\}/g, (all, name) => vars?.[name] ?? all);
    const state = {
      destroyed: false,
      active: true,
      sidebarCompactRelease: null,
      view: 'sites',                 // 'sites' | 'site' (a card's pages open) | 'editor' | 'domains'
      sites: null, sitesLoading: false, sitesError: null,
      siteId: '', site: null, pages: [], systemPages: [], portalBrand: {}, siteLoading: false, siteError: null,
      siteDetails: {},               // site id -> { site, pages, … } for the cards' pictures
      sitePanel: null,               // the open site's pages, under its card
      domainsHandle: null,
      thumbHandles: [],
      // the open page
      pageId: '', portalTab: '',     // portalTab: a built-in portal page (schedule, photos…); pageId is then the Summary's
      ed: null,
      carryThread: '',
      resolveInfo: null, catalog: null, catalogSiteId: '',
      device: 'desktop',             // 'desktop' | 'tablet' | 'mobile' (GP-726: tablet)
      siteChromePreview: { header: { visible: true, pageId: '' }, footer: { visible: true, pageId: '' } },
      siteChromeHandles: [], siteChromeRenderToken: 0, siteChromeResizeObserver: null, siteChromeCanvasWidth: 0,
      // What the shared visual editor keeps between pages (chrome.state): the open panel and what was searched in it.
      chromeTab: '', chromeSearch: {}, elementGroupsCollapsed: null,
      uploadsSubtab: 'images', uploadsList: null, uploadsLoading: false, uploadsError: null,
      mediaProjects: null, mediaProjectsLoading: false, mediaProject: null, mediaProjectPhotos: null, mediaProjectPhotosLoading: false,
      brandKit: null, brandKitLoading: false,
      sectionChromeId: '', sectionPopover: '', dragGhost: null,
      pagesStripOpen: localStorage.getItem('fm_webeditor_pages_strip') !== 'closed',
      notesOpen: false, notesTimer: 0,
      markupSession: null, markupColor: '#d93025',
      chromeThumbHandles: [], zoomTimer: 0
    };

    const orgId = () => firstText(context.orgId, window.Portal?.cfg?.userOrgId, window.__APP?.userOrgId, window.__APP?.orgId);
    const api = () => window.WebsitesAPI;
    const orgName = () => firstText(window.__APP?.orgName, window.__APP?.userCompany, window.Portal?.cfg?.orgName, window.Portal?.cfg?.userCompany, 'Your Company');

    function requestEditorSidebar(){
      if (state.active === false || state.sidebarCompactRelease) return;
      const release = window.Portal?.sidebarMode?.requestCompact?.('web-editor.page-editor');
      if (typeof release === 'function') state.sidebarCompactRelease = release;
    }

    function releaseEditorSidebar(){
      const release = state.sidebarCompactRelease;
      state.sidebarCompactRelease = null;
      try {
        if (release) release();
        else window.Portal?.sidebarMode?.releaseCompact?.('web-editor.page-editor');
      } catch (error) { console.warn('Could not restore the portal sidebar', error); }
    }

    // Route values come from the navigation router, not context.params — the
    // mount context carries the param definitions, not resolved values.
    const routeValue = (name) => {
      const key = routeKey(name);
      const fromNav = cleanText(objectValue(window.Portal?.navigation?.read?.())[key]);
      if (fromNav) return fromNav;
      const fromContext = objectValue(context.params)[key];
      return typeof fromContext === 'string' ? cleanText(fromContext) : '';
    };
    function syncRoute(params){
      const mapped = {};
      Object.keys(objectValue(params)).forEach((key) => { mapped[routeKey(key)] = params[key]; });
      try { host.setRoute && host.setRoute(mapped); } catch (e) {}
    }

    const isPortalSite = (site) => cleanText(objectValue(site || state.site).site_kind) === 'customer_portal';
    const liveSiteUrl = (site) => {
      const key = cleanText(objectValue(site).site_key);
      return key ? `${location.origin}/sites/${key}/` : '';
    };
    function designWidthPx(){
      const pt = numberValue(objectValue(objectValue(state.site).settings).design_width_pt) || 720;
      return pt * PT_TO_PX;
    }
    function themeVarOverrides(){
      return objectValue(objectValue(state.resolveInfo).theme_vars);
    }

    // ------------------------------------------------------------- loading
    async function loadSites(options = {}){
      if (!api()) { state.sitesError = { missing: true }; render(); return; }
      state.sitesLoading = true;
      if (!options.silent) render();
      try {
        let res;
        try {
          res = await api().sites.list(orgId());
        } catch (firstError) {
          // One quiet retry — a single dropped request (server watcher restart,
          // atomic-write read race) shouldn't strand the user on an error panel.
          await new Promise((resolve) => setTimeout(resolve, 1200));
          res = await api().sites.list(orgId());
        }
        state.sites = arrayValue(res.sites || res.items).map(objectValue);
        state.sitesError = null;
      } catch (error) {
        state.sitesError = error;
        state.sites = state.sites || [];
      } finally {
        state.sitesLoading = false;
        if (!state.destroyed && state.view === 'sites') render();
      }
    }

    async function loadSite(siteId, options = {}){
      state.siteLoading = true;
      state.siteError = null;
      if (!options.silent) render();
      try {
        const res = await api().sites.get(orgId(), siteId);
        const site = objectValue(res.site || res);
        state.site = site;
        state.pages = arrayValue(res.pages || site.pages).map(objectValue);
        state.systemPages = arrayValue(res.system_pages || site.system_pages).map(objectValue);
        state.portalBrand = objectValue(res.portal_brand);
        state.siteError = null;
      } catch (error) {
        state.siteError = error;
      } finally {
        state.siteLoading = false;
        if (!state.destroyed && state.view === 'site') render();
      }
    }

    async function loadCatalog(siteId){
      if (state.catalog && state.catalogSiteId === siteId) return state.catalog;
      try {
        const res = await api().sites.catalog(orgId(), siteId);
        const data = objectValue(res.catalog) && Object.keys(objectValue(res.catalog)).length ? res.catalog : res;
        state.catalog = {
          widgets: arrayValue(data.widgets),
          capabilities: objectValue(data.capabilities),
          fonts: arrayValue(data.fonts),
          lead_forms: arrayValue(data.lead_forms),
          themes: arrayValue(data.themes)
        };
        state.catalogSiteId = siteId;
      } catch (error) {
        console.warn('Websites catalog unavailable', error);
        state.catalog = { widgets: [], fonts: [], lead_forms: [], themes: [], capabilities: {} };
        state.catalogSiteId = siteId;
      }
      return state.catalog;
    }

    function pageById(pageId){
      return state.pages.find((p) => cleanText(p.id) === cleanText(pageId)) || null;
    }
    function mergePage(updated){
      const page = objectValue(updated);
      if (!page.id) return;
      const index = state.pages.findIndex((p) => cleanText(p.id) === cleanText(page.id));
      if (index >= 0) state.pages[index] = { ...state.pages[index], ...page };
    }
    function pageRevision(page){
      return numberValue(objectValue(page).revision, objectValue(page).expected_revision);
    }
    function withRevision(body, revision){
      const rev = numberValue(revision);
      return rev === null ? body : { ...body, expected_revision: rev };
    }

    function siteChromePages(role){
      const candidates = state.pages.filter((page) => cleanText(page.role) === role);
      const selectedId = cleanText(objectValue(state.site)[`${role}_page_id`]);
      const selected = pageById(selectedId);
      if (selected && !candidates.some((page) => cleanText(page.id) === selectedId)) candidates.unshift(selected);
      return candidates;
    }
    function isSiteChromePage(page = state.ed?.page){
      const role = cleanText(objectValue(page).role);
      return role === 'header' || role === 'footer';
    }
    function syncSiteChromePreview(){
      ['header', 'footer'].forEach((role) => {
        const candidates = siteChromePages(role);
        const key = `${role}_page_id`;
        const preview = objectValue(state.siteChromePreview[role]);
        const previewId = cleanText(preview.pageId);
        const siteId = cleanText(objectValue(state.site)[key]);
        const selected = candidates.some((page) => cleanText(page.id) === previewId)
          ? previewId
          : candidates.some((page) => cleanText(page.id) === siteId)
            ? siteId
            : cleanText(objectValue(candidates[0]).id);
        state.siteChromePreview[role] = { visible: preview.visible !== false, pageId: selected };
      });
    }
    function siteChromePreviewSnapshot(){
      // Header/footer definitions are the chrome being authored. Nesting the
      // site's chrome around either file is misleading and can recursively
      // preview the current definition, so these files expose no chrome state.
      if (isPortalSite() || isSiteChromePage()) return {};
      syncSiteChromePreview();
      const snapshot = {};
      ['header', 'footer'].forEach((role) => {
        const preview = objectValue(state.siteChromePreview[role]);
        snapshot[role] = {
          visible: preview.visible !== false,
          pageId: cleanText(preview.pageId),
          options: siteChromePages(role).map((page) => ({ id: cleanText(page.id), title: firstText(page.title, role === 'header' ? 'Header' : 'Footer') }))
        };
      });
      return snapshot;
    }

    function destroySiteChromePreview(){
      state.siteChromeRenderToken += 1;
      try { state.siteChromeResizeObserver?.disconnect?.(); } catch (e) {}
      state.siteChromeResizeObserver = null;
      state.siteChromeCanvasWidth = 0;
      arrayValue(state.siteChromeHandles).forEach((handle) => { try { handle?.destroy?.(); } catch (e) {} });
      state.siteChromeHandles = [];
      root.querySelectorAll('[data-site-chrome-shell]').forEach((node) => node.remove());
      root.querySelectorAll('[data-site-chrome-preview]').forEach((node) => node.remove());
      root.querySelector('.fmde-canvas')?.classList.remove('fmwe-site-chrome-previewing');
      portalTop?.destroy();
      portalTop = null;
    }

    async function ensureSiteChromePage(pageId){
      let page = pageById(pageId);
      if (objectValue(objectValue(page).draft).definition) return page;
      const response = await api().pages.get(orgId(), state.siteId, pageId);
      page = objectValue(response.page || response);
      mergePage(page);
      return page;
    }

    async function renderSiteChromePreview(){
      const token = ++state.siteChromeRenderToken;
      if (isPortalSite()) { renderPortalTop(); return; }
      arrayValue(state.siteChromeHandles).forEach((handle) => { try { handle?.destroy?.(); } catch (e) {} });
      state.siteChromeHandles = [];
      root.querySelectorAll('[data-site-chrome-shell]').forEach((node) => node.remove());
      root.querySelectorAll('[data-site-chrome-preview]').forEach((node) => node.remove());
      const canvas = root.querySelector('.fmde-canvas');
      const stage = canvas?.querySelector(':scope > .fmde-stage');
      const mainPage = stage?.querySelector('.fmdoc-page');
      const snapshot = siteChromePreviewSnapshot();
      if (!canvas || !stage || !mainPage || isSiteChromePage() || !window.FMDocRenderer?.render) {
        canvas?.classList.remove('fmwe-site-chrome-previewing');
        return;
      }
      canvas.classList.add('fmwe-site-chrome-previewing');
      // Header, footer, and body share one responsive surface. Visual editing
      // keeps breathing room for handles; Preview is the real site viewport
      // and therefore has no synthetic horizontal gutter.
      const deviceViewport = state.device === 'mobile' || state.device === 'tablet';
      const previewMode = state.ed?.handle?.getMode?.() === 'preview';
      const fullBleedViewport = deviceViewport || previewMode;
      const pageWidth = Math.max(120, canvas.clientWidth - (fullBleedViewport ? 0 : 96));
      // In a device the header and footer are laid out at its width like the page between them (GP-731).
      const scale = deviceViewport ? 1 : Math.min(1, pageWidth / designWidthPx());
      state.siteChromeCanvasWidth = canvas.clientWidth;
      if (!state.siteChromeResizeObserver && typeof ResizeObserver === 'function') {
        state.siteChromeResizeObserver = new ResizeObserver((entries) => {
          const width = entries?.[0]?.contentRect?.width || canvas.clientWidth;
          if (state.destroyed || Math.abs(width - state.siteChromeCanvasWidth) < 1) return;
          state.siteChromeCanvasWidth = width;
          scheduleSiteChromePreview();
        });
        state.siteChromeResizeObserver.observe(canvas);
      }
      for (const role of ['header', 'footer']) {
        const preview = objectValue(snapshot[role]);
        if (preview.visible === false || !preview.pageId) continue;
        try {
          const page = await ensureSiteChromePage(preview.pageId);
          if (token !== state.siteChromeRenderToken || !stage.isConnected) return;
          const definition = clone(objectValue(objectValue(page).draft).definition);
          if (!Object.keys(definition).length) continue;
          const shell = document.createElement('div');
          shell.className = `fmwe-site-chrome-shell fmwe-site-${role}-shell`;
          shell.setAttribute('data-site-chrome-shell', role);
          shell.setAttribute('tabindex', '0');
          shell.setAttribute('role', 'group');
          shell.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("web-editor","m_39fb206115d0c7",`Select ${v0} preview`,{v0}) ?? `Select ${v0} preview`)(role));
          shell.style.width = fullBleedViewport ? '100%' : 'calc(100% - 96px)';
          const hostEl = document.createElement('div');
          hostEl.className = `fmwe-site-chrome-preview fmwe-site-${role}-preview`;
          hostEl.setAttribute('data-site-chrome-preview', role);
          hostEl.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("web-editor","m_52f99f1fee9f56",`${v0} preview (read only)`,{v0}) ?? `${v0} preview (read only)`)(role === 'header' ? 'Header' : 'Footer'));
          hostEl.inert = true;
          hostEl.style.width = '100%';
          shell.appendChild(hostEl);
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'fmwe-site-chrome-edit';
          edit.dataset.siteChromeEdit = role;
          edit.innerHTML = `<i class="fas fa-pen" aria-hidden="true"></i><span>${esc(role === 'header' ? wt('edit_header', 'Edit header') : wt('edit_footer', 'Edit footer'))}</span>`;
          edit.addEventListener('click', () => { if (state.ed) void openPage(state.ed, preview.pageId); });
          shell.appendChild(edit);
          shell.addEventListener('click', (event) => { if (!event.target.closest?.('.fmwe-site-chrome-edit')) shell.focus({ preventScroll: true }); });
          if (role === 'header') canvas.insertBefore(shell, stage);
          else stage.insertAdjacentElement('afterend', shell);
          const handle = window.FMDocRenderer.render(hostEl, {
            document: definition,
            mode: 'static',
            widgetData: {},
            themeContext: { branding: orgBranding(), overrides: themeVarOverrides() },
            mediaUrl: mediaUrlResolver(),
            widgetContext: { resolvePageHref: () => '#', preview: true },
            scale
          });
          handle.setViewSurfaceWidth?.(pageWidth);
          state.siteChromeHandles.push(handle);
        } catch (error) {
          console.warn(`Could not render the ${role} preview`, error);
        }
      }
    }

    function scheduleSiteChromePreview(){
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!state.destroyed && state.ed?.handle) renderSiteChromePreview();
      }));
    }

    async function updateSiteChromePreview(input = {}){
      const role = input.role === 'footer' ? 'footer' : 'header';
      syncSiteChromePreview();
      const previous = { ...objectValue(state.siteChromePreview[role]) };
      const candidateId = cleanText(input.pageId);
      const validId = siteChromePages(role).some((page) => cleanText(page.id) === candidateId) ? candidateId : previous.pageId;
      state.siteChromePreview[role] = { pageId: validId, visible: input.visible !== false };
      scheduleSiteChromePreview();
      if (!validId || validId === previous.pageId) return objectValue(siteChromePreviewSnapshot()[role]);
      try {
        const response = await api().sites.patch(orgId(), state.siteId, withRevision({ [`${role}_page_id`]: validId }, numberValue(objectValue(state.site).revision)));
        state.site = { ...objectValue(state.site), ...objectValue(response.site || response) };
      } catch (error) {
        state.siteChromePreview[role] = previous;
        scheduleSiteChromePreview();
        showToast(webTitle(), errorMessage(error, `Could not change the ${role}.`), false);
      }
      return objectValue(siteChromePreviewSnapshot()[role]);
    }

    // On a portal page: what the customer's portal draws above it (the whole Summary, or the bar and the tabs), alive with
    // the style being set. It is a picture; pressing it opens the portal's settings.
    let portalTop = null;
    function renderPortalTop(){
      const ed = state.ed, canvas = ed?.el?.querySelector('.fmde-canvas'), stage = canvas?.querySelector(':scope > .fmde-stage');
      if (!stage) return;
      const tab = isSummary(ed) ? 'summary' : portalTabOf(ed.page);
      if (portalTop && (!portalTop.shell.isConnected || portalTop.iframe.dataset.tab !== tab)) { portalTop.destroy(); portalTop = null; }
      if (portalTop) { portalTop.fit(); return; }
      canvas.classList.add('fmwe-site-chrome-previewing');
      const shell = document.createElement('div'), view = document.createElement('div'), iframe = portalSampleFrame(tab), edit = document.createElement('button');
      shell.className = 'fmwe-site-chrome-shell fmwe-site-header-shell fmwe-portal-top';
      shell.setAttribute('data-site-chrome-shell', 'portal');
      view.className = 'fmwe-portal-top-view';
      view.inert = true;
      edit.type = 'button';
      edit.className = 'fmwe-site-chrome-edit';
      edit.innerHTML = `<i class="fas fa-sliders" aria-hidden="true"></i><span>${esc(wt('portal_look', 'Portal style'))}</span>`;
      const openLook = () => { if (ed.handle && ed.handle.getChromeTab?.() !== 'page') ed.handle.setChromeTab('page'); };
      shell.addEventListener('click', openLook);
      view.append(iframe);
      shell.append(view, edit);
      canvas.insertBefore(shell, stage);
      let height = 0;
      const fit = () => {
        const device = deviceViewportWidth(), bleed = !!device || ed.handle?.getMode?.() === 'preview';
        const wide = Math.max(120, canvas.clientWidth - (bleed ? 0 : 96)), shown = device || Math.max(wide, 1000), scale = Math.min(1, wide / shown);
        shell.style.width = device ? `${Math.min(device, wide)}px` : bleed ? '100%' : 'calc(100% - 96px)';
        iframe.style.width = `${shown}px`;
        iframe.style.transform = `scale(${scale})`;
        iframe.style.height = `${Math.max(200, height)}px`;
        view.style.height = `${Math.ceil(height * scale)}px`;
      };
      const measure = () => {
        const doc = iframe.contentDocument, end = doc?.querySelector(tab === 'summary' ? '.cp-tab-panel' : '.cp-wrap');
        if (!end) return;
        const box = end.getBoundingClientRect(), next = Math.ceil((tab === 'summary' ? box.bottom : box.top) + (doc.defaultView?.scrollY || 0)) + (tab === 'summary' ? 18 : 0);
        if (Math.abs(next - height) < 1) return;
        height = next;
        shell.classList.add('is-drawn');
        fit();
      };
      let inside = null;
      iframe.addEventListener('load', () => {
        const Watch = iframe.contentWindow?.ResizeObserver, shellEl = iframe.contentDocument?.querySelector('.cp-shell, [data-portal-root], main') || iframe.contentDocument?.body;
        if (!Watch || !shellEl) return;
        inside = new Watch(measure);
        inside.observe(shellEl);
      });
      const outside = new ResizeObserver(fit);
      outside.observe(canvas);
      fit();
      portalTop = { shell, iframe, fit, destroy(){ inside?.disconnect(); outside.disconnect(); portalSamples.delete(iframe); shell.remove(); canvas.classList.remove('fmwe-site-chrome-previewing'); } };
    }
    /** A page in the portal lies on the portal's own ground; a website's on white. */
    function portalPaper(ed){
      const ground = !isPortalSite() ? '#fff' : { white: '#fff', tinted: `color-mix(in srgb, var(--primary, ${brandPrimary()}) 7%, #f7f8fa)` }[cleanText(portalStyle().background)] || '#f2f4f7';
      ed.el?.style.setProperty('--fmwe-paper', ground);
    }

    // ---------------------------------------------------------- navigation
    function gotoSites(){
      releaseEditorSidebar();
      destroyEditor();
      destroyThumbs();
      if (state.siteId) delete state.siteDetails[state.siteId];   // its picture may have changed
      state.view = 'sites';
      state.siteId = '';
      state.site = null;
      syncRoute({ site: '', page: '', view: '', domainSettings: '' });
      render();
      loadSites({ silent: true });
    }
    function gotoDomains(){
      releaseEditorSidebar();
      destroyEditor();
      destroyThumbs();
      state.view = 'domains';
      state.siteId = '';
      state.pageId = '';
      syncRoute({ site: '', page: '', view: '', domainSettings: 'domains' });
      render();
    }
    /** The list with this site's pages open under its card. */
    function gotoSite(siteId, options = {}){
      releaseEditorSidebar();
      destroyEditor();
      state.view = 'site';
      state.siteId = cleanText(siteId);
      state.pageId = '';
      state.portalTab = '';
      delete state.siteDetails[state.siteId];
      syncRoute({ site: state.siteId, page: '', view: '', domainSettings: '' });
      if (cleanText(objectValue(state.site).id) !== state.siteId) { state.site = null; state.pages = []; state.systemPages = []; }
      else if (!options.keepData) state.pages = [];
      if (state.sites === null && !state.sitesLoading) void loadSites({ silent: true }).then(() => { if (state.view === 'site') render(); });
      render();
      void loadSite(state.siteId, { silent: true });
    }
    /** `tab`: a built-in portal page, which is the Summary's record. */
    function gotoEditor(pageId, tab = ''){
      state.view = 'editor';
      state.pageId = cleanText(pageId);
      state.portalTab = cleanText(tab);
      syncRoute({ site: state.siteId, page: state.pageId, view: state.portalTab, domainSettings: '' });
      openEditor();
    }
    /** A link to the portal: the list with the portal open. */
    async function openPortalSite(){
      state.view = 'sites';
      render();
      if (state.sites === null) await loadSites({ silent: true });
      if (state.destroyed || state.view !== 'sites') return;
      const portal = listedSites().find((site) => isPortalSite(site));
      if (portal) gotoSite(portal.id); else render();
    }

    // Tells Templates which view is drawn: the page editor takes the whole tab, the others sit under its header.
    function announceView(view){
      try { embed.onView?.(view); } catch (_) {}
    }

    // ------------------------------------------------------ render dispatch
    function render(){
      if (state.destroyed) return;
      if (state.view === 'editor') { openEditor(); return; }
      if (state.view === 'site' && state.sitePanel?.isConnected && state.sitePanel.dataset.sitePanel === state.siteId) { fillSitePanel(); return; }
      destroyThumbs();
      if (state.view === 'domains') { renderDomains(); return; }
      renderSiteList();
    }
    function destroyThumbs(){
      state.thumbHandles.forEach((handle) => { try { handle?.destroy?.(); } catch (e) {} });
      state.thumbHandles = [];
    }

    function stateHtml(options = {}){
      return `
        <div class="fmwe-state ${options.hero ? 'hero' : ''}">
          ${options.spinner ? '<div class="fmwe-spinner"></div>' : `<i class="fas ${esc(options.icon || 'fa-globe')}"></i>`}
          <strong>${esc(options.title || '')}</strong>
          ${options.message ? `<span>${esc(options.message)}</span>` : ''}
          ${options.retry ? `<button type="button" class="fmwe-btn" data-we-retry><i class="fas fa-rotate-right"></i>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button>` : ''}
          ${options.actionLabel ? `<button type="button" class="fmwe-btn primary" data-we-state-action><i class="fas ${esc(options.actionIcon || 'fa-plus')}"></i> ${esc(options.actionLabel)}</button>` : ''}
        </div>`;
    }

    // ============================================================ THE LIST
    // Templates › Websites: the company's websites and its customer portal, as cards beside each other; the open card's
    // pages are right beneath it. Which of the two there is comes from Templates (embed.sites / embed.portal) or, when it
    // does not say, from the company's switches.
    const switchedOn = (key) => {
      const known = objectValue(context.capabilities?.current?.() || window.Portal?.capabilities?.current?.()).effective_by_key;
      return !known || !Object.prototype.hasOwnProperty.call(known, key) || known[key] === true;
    };
    const showsSites = () => typeof embed.sites === 'boolean' ? embed.sites : switchedOn('web_editor.public_sites');
    const showsPortal = () => typeof embed.portal === 'boolean' ? embed.portal : switchedOn('web_editor.portal_pages') && switchedOn('platform.customer_portal');
    const listedSites = () => arrayValue(state.sites).filter((site) => cleanText(site.status) !== 'archived' && (isPortalSite(site) ? showsPortal() : showsSites()))
      .sort((a, b) => Number(isPortalSite(a)) - Number(isPortalSite(b)));
    const siteName = (site) => isPortalSite(site) ? wt('portal_card', 'Customer portal') : firstText(objectValue(site).name, wt('untitled_site', 'Untitled site'));

    function renderSiteList(){
      announceView('sites');
      root.innerHTML = '<div class="fmwe-shell fmwe-embedded"><div class="fmwe-body" data-we-body></div></div>';
      markEditorOpen(root, false);
      syncOnPrimaryVar(root.querySelector('.fmwe-shell'));
      const body = root.querySelector('[data-we-body]');
      if (state.sitesError?.missing || !api()) { body.innerHTML = stateHtml({ icon: 'fa-plug', title: wt('m_c31143117e5825', 'Websites service unavailable') }); return; }
      if (state.sites === null && !state.sitesError) {
        body.innerHTML = `<div class="fmdx-tile-grid fmwe-tiles">${'<div class="fmdx-tile fmwe-tile fmwe-tile-wait"><span class="fmdx-thumb fmwe-web-thumb"></span></div>'.repeat(3)}</div>`;
        return;
      }
      if (state.sitesError) {
        body.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_075226cfb9e130', 'Couldn’t load your sites'), message: errorMessage(state.sitesError, ''), retry: true });
        body.querySelector('[data-we-retry]')?.addEventListener('click', () => { state.sites = null; state.sitesError = null; loadSites(); });
        return;
      }
      const sites = listedSites();
      if (sites.length) { renderSiteTiles(body, sites); return; }
      body.innerHTML = stateHtml({ hero: true, icon: 'fa-globe', title: wt('m_9e989cfc22bd6f', 'Build your first website'), ...(showsSites() ? { actionLabel: wt('list_new_website', 'New website') } : {}) });
      body.querySelector('[data-we-state-action]')?.addEventListener('click', () => openNewSiteModal());
    }

    function renderDomains(){
      announceView('domains');
      root.innerHTML = `
        <div class="fmwe-shell">
          <header class="fmwe-top" data-app-header>
            <button type="button" class="fmwe-plain-back" data-we-back title="${esc(wt('m_8615f62f7a7921', 'Back to websites'))}" aria-label="${esc(wt('m_8615f62f7a7921', 'Back to websites'))}"><i class="fas fa-arrow-left"></i></button>
            <div class="fmwe-top-title"><strong><i class="fas fa-globe"></i>${esc(wt('m_eae8d33522f723', ' Domains & Hosting'))}</strong></div>
          </header>
          <div class="fmwe-body" data-we-domains></div>
        </div>`;
      markEditorOpen(root, false);
      syncOnPrimaryVar(root.querySelector('.fmwe-shell'));
      root.querySelector('[data-we-back]')?.addEventListener('click', gotoSites);
      const pane = root.querySelector('[data-we-domains]');
      if (!window.FirstMateDomainsSettings?.mount || !window.DomainsAPI) {
        pane.innerHTML = stateHtml({ icon: 'fa-plug', title: wt('m_3bf6302639f497', 'Domains service unavailable') });
        return;
      }
      Promise.resolve(window.FirstMateDomainsSettings.mount({ pane, orgId: orgId(), embedded: true, onOpenWebsite: (websiteId) => gotoSite(websiteId) }))
        .then((handle) => { state.domainsHandle = handle || null; })
        .catch((error) => { pane.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_fb0500a556703e', 'Could not load Domains & Hosting'), message: errorMessage(error, '') }); });
    }

    /** A new website with its starter page, then its site open (New, and Templates' New picker, GP-707). */
    async function createSite(name, { openHome = false } = {}){
      const res = await api().sites.create(orgId(), { name });
      const site = objectValue(res.site || res);
      showToast((globalThis.PlatformLanguage?.text("web-editor","m_e4dceacd1d07d0","Web Editor") ?? "Web Editor"), ((v0) => globalThis.PlatformLanguage?.text("web-editor","m_41233ac28bf7ec",`"${v0}" created.`,{v0}) ?? `"${v0}" created.`)(name), true);
      state.sites = null;
      // From the New picker: its starter home page opens in the page workspace, where the conversation goes on.
      if (openHome && cleanText(site.home_page_id)) {
        state.siteId = cleanText(site.id);
        state.site = null;
        gotoEditor(cleanText(site.home_page_id));
        return;
      }
      gotoSite(firstText(site.id));
    }

    function openNewSiteModal(){
      const modal = openModal(`
        <h2>${esc(wt('list_new_website', 'New website'))}</h2>
        <label class="fmwe-field"><span>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_75c8b2cbb01055","Website name") ?? "Website name")}</span><input type="text" data-ns-name placeholder="${(globalThis.PlatformLanguage?.htmlText("web-editor","m_5374f7febd0f4e","e.g. Main Website") ?? "e.g. Main Website")}" maxlength="80"></label>
        <div class="fmwe-modal-foot">
          <button type="button" class="fmwe-btn primary" data-ns-create><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_9ef9734b18ef66"," Create website") ?? " Create website")}</button>
        </div>`);
      const input = modal.body.querySelector('[data-ns-name]');
      input?.focus();
      const create = async () => {
        const name = firstText(input?.value, 'New Website');
        const button = modal.body.querySelector('[data-ns-create]');
        if (button) { button.disabled = true; button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Creating…'; }
        try {
          await createSite(name);
          modal.close();
        } catch (error) {
          if (button) { button.disabled = false; button.innerHTML = '<i class="fas fa-plus"></i> Create website'; }
          showToast((globalThis.PlatformLanguage?.text("web-editor","m_e4dceacd1d07d0","Web Editor") ?? "Web Editor"), errorMessage(error, 'Could not create the website.'), false);
        }
      };
      modal.body.querySelector('[data-ns-create]')?.addEventListener('click', create);
      input?.addEventListener('keydown', (event) => { if (event.key === 'Enter') create(); });
    }

    // ============================================== INSIDE TEMPLATES: TILES (web-editor.css is cached by this file's contents)
    // The studio's own tiles (documents.css .fmdx-tile, the same as Documents and Workflows): a picture of the page
    // drawn by the document renderer, the name, and one line of what matters (address, status). Templates' New makes
    // what the section holds, so nothing here repeats it.
    function webTileHtml({ attrs = '', frame = '', icon = '', name, meta = '', actions = '', classes = '' }){
      const picture = icon
        ? `<span class="fmwe-web-frame fmwe-web-icon"><i class="fas ${esc(icon)}" aria-hidden="true"></i></span>`
        : `<span class="fmwe-web-frame" ${frame}></span>`;
      return `<div class="fmdx-tile fmwe-tile ${classes}" ${attrs}>
          <button type="button" class="fmdx-tile-open" data-tile-open>
            <span class="fmdx-thumb fmwe-web-thumb">${picture}</span>
            <span class="fmdx-tile-info"><strong>${esc(name)}</strong><small><span>${esc(meta)}</span></small></span>
          </button>${actions}
        </div>`;
    }
    /** Draws page definitions, one under the other (a website's header, then the page), into a tile's frame. */
    /** The colours the server gives this site's pages (websites/service.ts websiteThemeVars): the company's, then the site's own. */
    function siteThemeVars(site){
      const own = Object.entries(objectValue(objectValue(objectValue(site).settings).theme_vars)).map(([name, value]) => [name.startsWith('--') ? name : `--${name}`, value]);
      const primary = cleanText(getComputedStyle(document.documentElement).getPropertyValue('--primary'));
      return { ...(primary ? { '--fm-primary': primary } : {}), ...Object.fromEntries(own) };
    }
    function paintWebFrame(frame, definitions, site, handles = state.thumbHandles){
      if (!frame || !window.FMDocRenderer?.render) return;
      const views = definitions.map(objectValue).filter(isViewDefinition);
      if (!views.length) return;
      const width = frame.clientWidth || 240;
      const scale = Math.max(0.05, Math.min(1, width / siteDesignPx(site)));
      frame.innerHTML = '';
      views.forEach((definition) => {
        const stage = document.createElement('div');
        stage.className = 'fmwe-web-layer';
        frame.appendChild(stage);
        try {
          handles.push(window.FMDocRenderer.render(stage, {
            document: clone(definition), mode: 'static', widgetData: {}, widgetContext: { preview: true },
            themeContext: { branding: orgBranding(), overrides: siteThemeVars(site) }, mediaUrl: mediaUrlResolver(), scale
          }));
        } catch (_) { stage.remove(); }
      });
      frame.classList.add('painted');
    }
    // A listing leaves out each page's content: fetch the draft once per page revision for its picture.
    const pageDrafts = new Map();
    function draftOf(siteId, page){
      page = objectValue(page);
      const own = objectValue(objectValue(page.draft).definition);
      if (isViewDefinition(own)) return Promise.resolve(own);
      if (!cleanText(page.id)) return Promise.resolve({});
      const key = `${cleanText(page.id)}:${cleanText(page.revision)}:${cleanText(page.updated_at)}`;
      if (!pageDrafts.has(key)) pageDrafts.set(key, Promise.resolve(api().pages.get(orgId(), siteId, page.id))
        .then((res) => objectValue(objectValue(objectValue(res.page || res).draft).definition))
        .catch(() => { pageDrafts.delete(key); return {}; }));
      return pageDrafts.get(key);
    }
    const siteDesignPx = (site) => (numberValue(objectValue(objectValue(site).settings).design_width_pt) || 720) * PT_TO_PX;
    const addressOf = (site) => liveSiteUrl(site).replace(/^https?:\/\//, '').replace(/\/$/, '');

    const listShown = () => state.view === 'sites' || state.view === 'site';
    function renderSiteTiles(body, sites){
      destroyThumbs();
      closeSitePanel(false);
      body.innerHTML = `<div class="fmdx-tile-grid fmwe-tiles fmwe-site-tiles">${sites.map((site) => {
        const portal = isPortalSite(site), count = numberValue(site.page_count) || 0, url = portal ? '' : liveSiteUrl(site);
        return webTileHtml({
          attrs: `data-site-tile="${esc(site.id)}"${portal ? ' data-portal-tile' : ''}`,
          frame: portal ? 'data-portal-sample="summary"' : `data-site-frame="${esc(site.id)}"`,
          name: siteName(site),
          meta: portal ? wt('portal_card_meta', 'What your customers see') : [addressOf(site), count === 1 ? wt('one_page', '1 page') : wt('n_pages', '{count} pages', { count })].filter(Boolean).join(' · '),
          actions: url ? `<button type="button" class="fmdx-icon-btn fmwe-tile-copy" data-site-copy aria-label="${esc(wt('tile_copy_link', 'Copy live link'))}" data-fm-tooltip="${esc(wt('tile_copy_link', 'Copy live link'))}"><i class="fas fa-link" aria-hidden="true"></i></button>
            <a class="fmdx-icon-btn fmwe-tile-live" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(wt('tile_open_live', 'Open live site'))}" data-fm-tooltip="${esc(wt('tile_open_live', 'Open live site'))}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>` : ''
        });
      }).join('')}</div>`;
      body.querySelectorAll('[data-site-tile]').forEach((tile) => {
        const site = sites.find((s) => cleanText(s.id) === tile.dataset.siteTile);
        const open = tile.querySelector('[data-tile-open]');
        open?.setAttribute('aria-expanded', 'false');
        open?.addEventListener('click', () => toggleSite(site.id));
        tile.querySelector('[data-site-copy]')?.addEventListener('click', async () => {
          const ok = await copyText(liveSiteUrl(site));
          showToast(wt('websites_title', 'Websites'), ok ? wt('link_copied', 'Live site link copied.') : wt('link_copy_failed', 'Could not copy the link.'), ok);
        });
      });
      // Each site's pages, for its picture: its header over its home page; the portal is the portal itself, with a made-up project.
      sites.forEach(async (site) => {
        const id = cleanText(site.id), portal = isPortalSite(site);
        let detail = state.siteDetails[id];
        if (!detail) {
          try {
            const res = await api().sites.get(orgId(), id);
            detail = state.siteDetails[id] = { site: objectValue(res.site || res), pages: arrayValue(res.pages).map(objectValue), systemPages: arrayValue(res.system_pages).map(objectValue), brand: objectValue(res.portal_brand) };
          } catch (_) { return; }
        }
        if (state.destroyed || !listShown() || !body.isConnected) return;
        if (portal) { portalDetail = detail; mountPortalSample(body.querySelector('[data-portal-tile] [data-portal-sample]'), 'summary'); return; }
        const pages = detail.pages;
        const home = pages.find((p) => cleanText(p.id) === cleanText(detail.site.home_page_id)) || pages.find((p) => (cleanText(p.role) || 'page') === 'page');
        const header = pages.find((p) => cleanText(p.id) === cleanText(detail.site.header_page_id)) || pages.find((p) => cleanText(p.role) === 'header');
        if (!home) return;
        const layers = await Promise.all([header, home].filter(Boolean).map((p) => draftOf(id, p)));
        if (state.destroyed || !listShown()) return;
        paintWebFrame(body.querySelector(`[data-site-frame="${CSS.escape(id)}"]`), layers, detail.site);
      });
      if (state.view === 'site' && state.siteId) openSitePanel(state.siteId, { animate: false });
    }

    // ---------------------------------------- a website's pages, under its tile
    // Like a document's earlier versions: a full-width panel opens beneath the tile's row (the grid packs the other
    // tiles around it), with a notch pointing at the tile. Its pages sit in one row that scrolls sideways.
    const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    function toggleSite(siteId){
      siteId = cleanText(siteId);
      if (state.view === 'site' && state.siteId === siteId) { collapseSite(); return; }
      state.view = 'site';
      state.siteId = siteId;
      state.pageId = '';
      const cached = state.siteDetails[siteId];
      if (cleanText(objectValue(state.site).id) !== siteId) {
        state.site = cached ? cached.site : null;
        state.pages = cached ? cached.pages : [];
        state.systemPages = cached ? arrayValue(cached.systemPages) : [];
        state.portalBrand = cached ? objectValue(cached.brand) : {};
      }
      syncRoute({ site: siteId, page: '', view: '', domainSettings: '' });
      openSitePanel(siteId, { animate: true });
      loadSite(siteId, { silent: true });
    }
    function collapseSite(){
      state.view = 'sites';
      state.siteId = '';
      state.site = null;
      syncRoute({ site: '', page: '', view: '', domainSettings: '' });
      closeSitePanel(true);
    }
    function closeSitePanel(animate){
      const panel = state.sitePanel;
      if (!panel) return;
      state.sitePanel = null;
      (panel._handles || []).forEach((h) => { try { h?.destroy?.(); } catch (_) {} });
      const tile = panel.previousElementSibling;
      tile?.classList.remove('fmwe-site-open');
      tile?.querySelector('[data-tile-open]')?.setAttribute('aria-expanded', 'false');
      if (!animate || calm()) { panel.remove(); return; }
      panel.classList.remove('open');
      setTimeout(() => panel.remove(), 260);
    }
    function openSitePanel(siteId, { animate }){
      const tile = root.querySelector(`[data-site-tile="${CSS.escape(siteId)}"]`);
      if (!tile) return;
      closeSitePanel(animate);
      const panel = document.createElement('div');
      panel.className = 'fmwe-site-panel';
      panel.dataset.sitePanel = siteId;
      panel._handles = [];
      panel.innerHTML = `<div class="fmwe-site-panel-clip"><section class="fmwe-site-panel-box" aria-label="${esc(wt('site_pages', 'Pages'))}">
          <header class="fmwe-site-panel-head" data-panel-head></header>
          <div class="fmwe-site-panel-row" data-panel-pages></div>
        </section></div>`;
      tile.after(panel);
      tile.classList.add('fmwe-site-open');
      tile.querySelector('[data-tile-open]')?.setAttribute('aria-expanded', 'true');
      state.sitePanel = panel;
      placeNotch(panel, tile);
      fillSitePanel(panel);
      if (!animate || calm()) { panel.classList.add('open', 'still'); return; }
      void panel.offsetHeight;
      panel.classList.add('open');
      setTimeout(() => { if (state.sitePanel === panel) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 260);
    }
    function placeNotch(panel, tile){
      const grid = tile.parentElement.getBoundingClientRect(), box = tile.getBoundingClientRect();
      panel.style.setProperty('--fmwe-notch', `${Math.round(box.left - grid.left + box.width / 2)}px`);
    }
    /** The open site's pages as they are now: a loading row until its pages are here. Run again when they change. */
    function fillSitePanel(panel = state.sitePanel){
      if (!panel?.isConnected) return;
      const siteId = panel.dataset.sitePanel;
      const site = objectValue(state.site);
      const ready = cleanText(site.id) === siteId;
      const listed = objectValue(arrayValue(state.sites).find((s) => cleanText(s.id) === siteId));
      const shown = ready ? site : listed;
      const url = liveSiteUrl(shown);
      const portal = isPortalSite(shown);
      panel.querySelector('[data-panel-head]').innerHTML = `
        <strong>${esc(siteName(shown))}</strong>
        ${url && !portal ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(addressOf(shown))} <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>` : ''}
        <span class="fmwe-site-panel-tools">
          ${portal ? '' : `<button type="button" class="fmdx-icon-btn" data-panel-settings ${ready ? '' : 'disabled'} aria-label="${esc(wt('tile_site_settings', 'Site settings'))}" data-fm-tooltip="${esc(wt('tile_site_settings', 'Site settings'))}"><i class="fas fa-gear" aria-hidden="true"></i></button>`}
          <button type="button" class="fmdx-icon-btn" data-panel-close aria-label="${esc(wt('site_close', 'Close'))}" data-fm-tooltip="${esc(wt('site_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        </span>`;
      panel.querySelector('[data-panel-settings]')?.addEventListener('click', () => openSiteSettings());
      panel.querySelector('[data-panel-close]')?.addEventListener('click', () => { const tile = panel.previousElementSibling; collapseSite(); tile?.querySelector('[data-tile-open]')?.focus({ preventScroll: true }); });
      const row = panel.querySelector('[data-panel-pages]');
      (panel._handles || []).forEach((h) => { try { h?.destroy?.(); } catch (_) {} });
      panel._handles = [];
      if (state.siteError && !ready) { row.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('tile_site_failed', 'Couldn’t load this site'), message: errorMessage(state.siteError, ''), retry: true }); row.querySelector('[data-we-retry]')?.addEventListener('click', () => void loadSite(siteId, { silent: true })); return; }
      if (!ready || (!state.pages.length && !state.systemPages.length)) {
        row.innerHTML = '<div class="fmdx-tile fmwe-tile fmwe-tile-wait"><span class="fmdx-thumb fmwe-web-thumb"></span></div>'.repeat(3);
        return;
      }
      row.innerHTML = `${pageTilesHtml(site, portal)}
        <button type="button" class="fmwe-add-page" data-panel-new><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(wt('site_new_page', 'New page'))}</span></button>`;
      row.querySelector('[data-panel-new]')?.addEventListener('click', () => newPage());
      wirePageTiles(row, site, portal, panel._handles);
    }

    function pageStatusText(page){
      if (!(Number(page.published_version || 0) > 0)) return wt('tile_draft', 'Draft');
      if ((cleanText(page.role) || 'page') === 'page' && page.enabled === false) return wt('tile_hidden', 'Hidden');
      return page.has_unpublished_changes ? wt('tile_live_edited', 'Live · edited') : wt('tile_live', 'Live');
    }

    function pageTilesHtml(site, portal){
      const summary = summaryPage();
      const isChrome = (p) => ['header', 'footer'].includes(cleanText(p.role));
      const homeId = cleanText(site.home_page_id);
      const regular = state.pages.filter((p) => !isChrome(p) && cleanText(p.id) !== cleanText(summary?.id))
        .sort((a, b) => Number(cleanText(b.id) === homeId) - Number(cleanText(a.id) === homeId));
      const tiles = [];
      if (portal) {
        state.systemPages.forEach((sys) => {
          tiles.push(webTileHtml({
            attrs: `data-system-tile="${esc(sys.id)}"`,
            frame: `data-portal-sample="${esc(sys.id)}"`,
            name: firstText(sys.title, 'Portal page'),
            meta: wt('portal_builtin_meta', 'Built in')
          }));
        });
      }
      regular.forEach((page) => tiles.push(webTileHtml({
        attrs: `data-page-tile="${esc(page.id)}"`,
        frame: `data-page-frame="${esc(page.id)}"`,
        name: firstText(page.title, wt('tile_untitled_page', 'Untitled page')),
        meta: [cleanText(page.id) === homeId && !portal ? wt('tile_home_page', 'Home page') : '', pageStatusText(page), cleanText(page.slug) && !portal ? `/${cleanText(page.slug)}` : ''].filter(Boolean).join(' · ')
      })));
      state.pages.filter(isChrome).forEach((page) => tiles.push(webTileHtml({
        attrs: `data-page-tile="${esc(page.id)}"`,
        frame: `data-page-frame="${esc(page.id)}"`,
        classes: 'fmwe-tile-chrome',
        name: firstText(page.title, cleanText(page.role) === 'header' ? wt('site_header', 'Header') : wt('site_footer', 'Footer')),
        meta: [cleanText(page.role) === 'header' ? wt('site_header', 'Header') : wt('site_footer', 'Footer'), pageStatusText(page)].join(' · ')
      })));
      return tiles.join('');
    }
    function wirePageTiles(container, site, portal, handles = state.thumbHandles){
      container.querySelectorAll('[data-page-tile]').forEach((tile) => tile.querySelector('[data-tile-open]')?.addEventListener('click', () => {
        gotoEditor(tile.dataset.pageTile);
      }));
      const header = state.pages.find((p) => cleanText(p.role) === 'header');
      container.querySelectorAll('[data-system-tile]').forEach((tile) => tile.querySelector('[data-tile-open]')?.addEventListener('click', () => gotoEditor(summaryPage()?.id, tile.dataset.systemTile === 'summary' ? '' : tile.dataset.systemTile)));
      requestAnimationFrame(() => {
        if (state.destroyed || state.view !== 'site') return;
        container.querySelectorAll('[data-portal-sample]').forEach((frame) => mountPortalSample(frame, frame.dataset.portalSample));
        const siteId = cleanText(site.id);
        container.querySelectorAll('[data-page-frame]').forEach(async (frame) => {
          const page = pageById(frame.dataset.pageFrame);
          if (!page) return;
          const pages = (cleanText(page.role) || 'page') === 'page' && !portal && header ? [header, page] : [page];
          const layers = await Promise.all(pages.map((p) => draftOf(siteId, p)));
          if (state.destroyed || state.view !== 'site' || !frame.isConnected) return;
          paintWebFrame(frame, layers, site, handles);
        });
      });
    }

    // ============================================== THE CUSTOMER PORTAL, DRAWN BY ITSELF
    // A portal page is pictured by the customer portal itself (customer_portal/preview.php?sample=1, a made-up project
    // from customer_portal/sample.js) in this company's branding, style and settings: on the cards, above a page being
    // edited, and as the whole canvas of a built-in page. Style and page settings live on the customer_portal site record
    // (settings.portal_style, settings.portal_defaults), which the live portal reads (websites/service.ts portalSiteConfig).
    const PORTAL_SAMPLE_WIDTH = 1180;
    const PORTAL_STYLE_CHOICES = [
      { key: 'corners', label: () => wt('pv_style_corners', 'Corners'), options: [['soft', () => wt('pv_corners_soft', 'Soft')], ['square', () => wt('pv_corners_square', 'Square')], ['round', () => wt('pv_corners_round', 'Round')]] },
      { key: 'background', label: () => wt('pv_style_background', 'Background'), options: [['grey', () => wt('pv_bg_grey', 'Gray')], ['white', () => wt('pv_bg_white', 'White')], ['tinted', () => wt('pv_bg_tinted', 'Tinted')]] },
      { key: 'bar', label: () => wt('pv_style_bar', 'Top bar'), options: [['line', () => wt('pv_bar_line', 'Color line')], ['none', () => wt('pv_bar_none', 'Plain')], ['brand', () => wt('pv_bar_brand', 'Full color')]] },
      { key: 'tabs', label: () => wt('pv_style_tabs', 'Tabs'), options: [['underline', () => wt('pv_tabs_underline', 'Underline')], ['pills', () => wt('pv_tabs_pills', 'Pills')]] }
    ];
    // The settings each built-in page really has: switches over portal_defaults (platform/portal_settings.ts).
    const PORTAL_PAGE_SETTINGS = {
      schedule: [{ path: ['scheduling', 'reschedule'], also: ['scheduling', 'enabled'], label: () => wt('pv_set_reschedule', 'Customers can reschedule visits') }],
      photos: [
        { path: ['uploads', 'photos'], label: () => wt('pv_set_upload_photos', 'Customers can add photos') },
        { path: ['comments', 'photos'], label: () => wt('pv_set_comment_photos', 'Customers can comment on photos') }
      ],
      documents: [
        { path: ['uploads', 'documents'], label: () => wt('pv_set_upload_docs', 'Customers can add files') },
        { path: ['comments', 'documents'], label: () => wt('pv_set_comment_docs', 'Customers can comment on documents') }
      ]
    };
    /** The portal as it is now: the open site, else what its card was drawn from. */
    let portalDetail = null;
    const portalNow = () => isPortalSite() ? { site: state.site, pages: state.pages, systemPages: state.systemPages, brand: state.portalBrand } : objectValue(portalDetail);
    const portalSiteSettings = () => objectValue(objectValue(portalNow().site).settings);
    const portalStyle = () => objectValue(portalSiteSettings().portal_style);
    const portalDefaults = () => objectValue(portalSiteSettings().portal_defaults);
    const readPath = (source, path) => path.reduce((value, key) => objectValue(value)[key], source);
    const portalTabOf = (page) => `page:${firstText(page.slug, page.id)}`;
    /** The company's own pages with a tab in the portal, in the portal's order. */
    const portalTabPages = () => arrayValue(portalNow().pages).filter((page) => page.enabled !== false && objectValue(page.nav).header === true && cleanText(page.system_key) !== 'summary' && cleanText(page.id) !== cleanText(objectValue(portalNow().site).home_page_id))
      .sort((a, b) => (Number(objectValue(a.nav).order) || 0) - (Number(objectValue(b.nav).order) || 0));
    function portalSampleOptions(tab){
      const defaults = portalDefaults(), brand = objectValue(portalNow().brand), open = objectValue(state.ed?.page);
      const own = portalTabPages();
      if (tab.startsWith('page:') && !own.some((page) => portalTabOf(page) === tab) && portalTabOf(open) === tab) own.push(open);
      return {
        tab,
        // The brand the live portal shows (GET site portal_brand), else what the app knows.
        organization: { name: firstText(brand.name, orgName()), branding: Object.keys(objectValue(brand.branding)).length ? brand.branding : orgBranding() },
        style: portalStyle(),
        // Only what the sample can show: the customer-write switches, as the portal's settings projection names them.
        settings: {
          uploads: { photos: readPath(defaults, ['uploads', 'photos']) === true, documents: readPath(defaults, ['uploads', 'documents']) === true },
          comments: { photos: readPath(defaults, ['comments', 'photos']) === true, documents: readPath(defaults, ['comments', 'documents']) === true },
          scheduling: { enabled: readPath(defaults, ['scheduling', 'enabled']) === true, reschedule: readPath(defaults, ['scheduling', 'reschedule']) === true }
        },
        tabs: [...arrayValue(portalNow().systemPages).map((sys) => ({ id: cleanText(sys.id), label: firstText(sys.title, sys.id), icon: cleanText(sys.icon) })),
          ...own.map((page) => ({ id: portalTabOf(page), kind: 'page', label: firstText(page.title, wt('tile_untitled_page', 'Untitled page')) }))]
      };
    }
    const portalSamples = new Set();
    function sendPortalSample(iframe){
      try { iframe.contentWindow?.postMessage({ type: 'fm-portal-sample', options: portalSampleOptions(iframe.dataset.tab) }, location.origin); } catch (_) {}
    }
    function portalSampleFrame(tab, interactive = false){
      const iframe = document.createElement('iframe');
      iframe.className = 'fmwe-portal-sample';
      iframe.dataset.tab = cleanText(tab);
      iframe.title = wt('pv_sample_title', 'Customer portal sample');
      if (!interactive) { iframe.tabIndex = -1; iframe.setAttribute('aria-hidden', 'true'); }
      iframe.src = `/customer_portal/preview.php?sample=1&tab=${encodeURIComponent(cleanText(tab))}`;
      iframe.addEventListener('load', () => sendPortalSample(iframe));
      portalSamples.add(iframe);
      return iframe;
    }
    /** The portal with the sample project, drawn at a desktop width (or `width()`) and scaled to fit `frame`. */
    function mountPortalSample(frame, tab, { interactive = false, width = () => PORTAL_SAMPLE_WIDTH } = {}){
      if (!frame) return null;
      const iframe = portalSampleFrame(tab, interactive);
      if (!interactive) iframe.loading = 'lazy';
      const fit = () => {
        const shown = width() || PORTAL_SAMPLE_WIDTH, scale = Math.min(1, (frame.clientWidth || 240) / shown);
        iframe.style.width = `${shown}px`;
        iframe.style.height = `${Math.ceil((frame.clientHeight || 150) / scale)}px`;
        iframe.style.transform = `scale(${scale})`;
      };
      frame.innerHTML = '';
      frame.appendChild(iframe);
      frame.classList.add('painted', 'fmwe-portal-frame');
      fit();
      const observer = new ResizeObserver(fit);
      observer.observe(frame);
      return { iframe, fit, destroy(){ observer.disconnect(); portalSamples.delete(iframe); iframe.remove(); } };
    }
    const onPortalSample = (event) => {
      if (event.origin !== location.origin || event.data?.type !== 'fm-portal-sample-ready') return;
      portalSamples.forEach((iframe) => { if (!iframe.isConnected) portalSamples.delete(iframe); else if (iframe.contentWindow === event.source) sendPortalSample(iframe); });
    };
    window.addEventListener('message', onPortalSample);
    function refreshPortalSamples(){
      portalSamples.forEach((iframe) => { if (!iframe.isConnected) portalSamples.delete(iframe); else sendPortalSample(iframe); });
    }

    // ------------------------------------------------------- site settings
    /** The website's own settings: each saves by itself, like the page's tray. */
    function openSiteSettings(){
      const siteId = state.siteId, url = liveSiteUrl(objectValue(state.site));
      const site = () => objectValue(state.site), part = (key) => objectValue(objectValue(site().settings)[key]);
      const pages = state.pages.filter((p) => (cleanText(p.role) || 'page') === 'page');
      const { back, body } = openDrawer(wt('tile_site_settings', 'Site settings'), 'fa-gear', { onClose: () => {
        const changed = saver.state !== 'saved' || touched;
        void saver.destroy().then(() => {
          if (saver.error) showToast(webTitle(), errorMessage(saver.error, wt('pv_save_failed', 'Could not save the change.')), false);
          if (changed && state.siteId === siteId) loadSite(siteId);
        });
      } });
      const status = document.createElement('span');
      status.className = 'fmwe-drawer-state';
      status.setAttribute('role', 'status');
      back.querySelector('.fmwe-drawer-head strong').after(status);
      let patch = {}, touched = false;
      const saver = EF().saver({
        after: 500,
        onState: (id, error) => { const word = EF().words({ id, text: error ? errorMessage(error, '') : '' }); status.textContent = word.short; status.title = word.long; status.dataset.state = id; },
        save: async () => {
          const mine = patch;
          patch = {};
          const send = (now) => api().sites.patch(orgId(), siteId, withRevision({ ...mine.site, ...(mine.settings ? { settings: { ...objectValue(now.settings),
            ...Object.fromEntries(Object.entries(mine.settings).map(([key, value]) => [key, { ...objectValue(objectValue(now.settings)[key]), ...value }])) } } : {}) }, numberValue(now.revision)));
          try {
            const res = await send(site()).catch(async (error) => {
              if (Number(error?.status) !== 409) throw error;
              const now = objectValue(await api().sites.get(orgId(), siteId));
              return send(objectValue(now.site || now));
            });
            const saved = objectValue(res.site || res);
            if (saved.id && cleanText(site().id) === siteId) state.site = { ...state.site, ...saved };
          } catch (error) {
            patch = { site: { ...mine.site, ...patch.site }, ...(mine.settings || patch.settings ? { settings: { ...mine.settings, ...patch.settings } } : {}) };
            throw error;
          }
        }
      });
      const change = (next) => { touched = true; patch.site = { ...patch.site, ...next }; saver.touch(); };
      const changePart = (key, next) => { touched = true; patch.settings = { ...patch.settings, [key]: { ...objectValue(objectValue(patch.settings)[key]), ...next } }; saver.touch(); };
      const chat = part('chat'), seo = part('seo');
      body.innerHTML = `<div class="fmwe-tray"><section>
        ${trayInput('name', wt('m_ba8118f379dfa8', 'Site name'), firstText(site().name), { max: 80 })}
        ${pages.length ? `<label class="fmwe-tray-field"><span>${esc(wt('m_8d59e4a1a00432', 'Home page'))}</span><select data-ss-home>${pages.map((p) => `<option value="${esc(p.id)}"${cleanText(site().home_page_id) === cleanText(p.id) ? ' selected' : ''}>${esc(firstText(p.title, wt('m_93c31077edd8ac', 'Untitled page')))}</option>`).join('')}</select></label>` : ''}
        ${url ? `<div class="fmwe-tray-field"><span>${esc(wt('tray_address', 'Address'))}</span><div class="fmwe-site-url"><code>${esc(url.replace(/^https?:\/\//, ''))}</code>
          <button type="button" class="fmwe-icon-btn" data-ss-copy aria-label="${esc(wt('m_cd28b8aa65a947', 'Copy live link'))}" title="${esc(wt('m_cd28b8aa65a947', 'Copy live link'))}"><i class="fas fa-copy" aria-hidden="true"></i></button>
          <a class="fmwe-icon-btn" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(wt('m_2ac59adf8711de', 'Open live site'))}" title="${esc(wt('m_2ac59adf8711de', 'Open live site'))}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a></div></div>` : ''}
        ${trayRow('chat', wt('site_live_chat', 'Live chat'), chat.enabled === true)}
        <div class="fmwe-site-chat" ${chat.enabled ? '' : 'hidden'} title="${esc(wt('m_f6e3be5d9f4ed5', 'Find this under Settings → Live Chat → Widget.'))}">${trayInput('chat_key', wt('m_3dac2af4770318', 'Chat widget key'), firstText(chat.widget_key), { max: 200 })}</div>
        </section><section><h3>${esc(wt('tray_search', 'In search results'))}</h3>
        ${trayInput('seo_title', wt('tray_seo_title', 'Title'), firstText(seo.title))}
        ${trayInput('seo_description', wt('m_aa136ecb65672f', 'Description'), firstText(seo.description), { area: true, max: 300 })}</section></div>`;
      body.addEventListener('input', (event) => {
        const id = event.target.dataset.trayInput, value = cleanText(event.target.value);
        if (id === 'name') { if (value) change({ name: value }); }
        else if (id === 'chat_key') changePart('chat', { widget_key: value });
        else if (id) changePart('seo', { [id.slice(4)]: value });
      });
      body.querySelector('[data-ss-home]')?.addEventListener('change', (event) => change({ home_page_id: event.target.value }));
      body.querySelector('[data-tray-switch="chat"]').addEventListener('click', (event) => {
        const on = event.currentTarget.classList.toggle('on');
        event.currentTarget.setAttribute('aria-checked', String(on));
        body.querySelector('.fmwe-site-chat').hidden = !on;
        changePart('chat', { enabled: on });
      });
      body.querySelector('[data-ss-copy]')?.addEventListener('click', async () => {
        const ok = await copyText(url);
        showToast(webTitle(), ok ? wt('link_copied', 'Live site link copied.') : wt('link_copy_failed', 'Could not copy the link.'), ok);
      });
    }

    // ------------------------------------------------------------ new page
    /** New page: inside Templates, its New workspace (the agent with the page templates beside it, GP-707); else the dialog. */
    function newPage(){
      if (typeof embed.onNewPage === 'function' && embed.onNewPage() !== false) return;
      openNewPageModal();
    }

    /** A new page of the open site, from a page template (`entry`) or blank, then open in the editor (New, and Templates' New picker, GP-707). */
    async function createPage({ title, slug = '', entry = null, definition = null }){
      const body = { title };
      if (slug) body.slug = slug;
      const res = await api().pages.create(orgId(), state.siteId, body);
      let page = objectValue(res.page || res);
      if (entry || definition) {
        try {
          const saved = await api().pages.saveDraft(orgId(), state.siteId, page.id, withRevision({ definition: definition || templatePreviewDoc(entry.build()) }, numberValue(page.revision)));
          page = objectValue(saved.page || saved);
        } catch (templateError) {
          showToast((globalThis.PlatformLanguage?.text("web-editor","m_e4dceacd1d07d0","Web Editor") ?? "Web Editor"), (globalThis.PlatformLanguage?.text("web-editor","m_554db703cf3ec9","The page was created, but its template could not be applied. You can apply it from Templates in the editor.") ?? "The page was created, but its template could not be applied. You can apply it from Templates in the editor."), false);
        }
      }
      state.pages.push(page);
      delete state.siteDetails[state.siteId];
      gotoEditor(firstText(page.id));
    }

    async function openNewPageModal(){
      const portal = isPortalSite();
      await loadCatalog(state.siteId);
      const pageTemplates = templateRegistry().filter((entry) => entry.kind === 'page');
      const portalTemplates = pageTemplates.filter((entry) => entry.group === 'portal');
      const generalTemplates = pageTemplates.filter((entry) => entry.group !== 'portal');
      const templateCard = (entry) => `
        <button type="button" class="fmwe-new-template" data-np-template="${esc(entry.id)}" aria-pressed="false">
          <span class="fmwe-new-template-thumb" data-np-template-thumb="${esc(entry.id)}"></span>
          <span><strong>${esc(entry.name)}</strong></span>
          <i class="fas fa-circle-check"></i>
        </button>`;
      const modalThumbHandles = [];
      const modal = openModal(`
        <h2>${esc(wt('site_new_page', 'New page'))}</h2>
        <label class="fmwe-field"><span>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_9d6a9a8ec4fce8","Page title") ?? "Page title")}</span><input type="text" data-np-title placeholder="${(globalThis.PlatformLanguage?.htmlText("web-editor","m_181254e7f4931c","e.g. About Us") ?? "e.g. About Us")}" maxlength="80"></label>
        <label class="fmwe-field"><span>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_6778c9c2d9a698","Slug") ?? "Slug")}</span>
          <input type="text" data-np-slug placeholder="${(globalThis.PlatformLanguage?.htmlText("web-editor","m_d0a0e77f36b9c0","about-us") ?? "about-us")}" maxlength="60" spellcheck="false">
        </label>
        <div class="fmwe-new-template-grid">
          ${String(portalTemplates.length ? `<p class="fmwe-new-template-label">${(globalThis.PlatformLanguage?.htmlText("web-editor","m_1b9b45cf9e351d","Customer portal templates") ?? "Customer portal templates")}</p>${portalTemplates.map(templateCard).join('')}` : '')}
          ${String(generalTemplates.length ? `<p class="fmwe-new-template-label">${portal ? 'General page templates' : 'Page templates'}</p>${generalTemplates.map(templateCard).join('')}` : '')}
          <p class="fmwe-new-template-label">${(globalThis.PlatformLanguage?.htmlText("web-editor","m_72d3d4a30fd8b6","Start without a template") ?? "Start without a template")}</p>
          <button type="button" class="fmwe-new-template blank selected" data-np-template="" aria-pressed="true">
            <span class="fmwe-new-template-thumb"><i class="fas fa-file"></i></span>
            <span><strong>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_98697fdffbff97","Blank page") ?? "Blank page")}</strong></span>
            <i class="fas fa-circle-check"></i>
          </button>
        </div>
        <div class="fmwe-modal-foot">
          <button type="button" class="fmwe-btn primary" data-np-create><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("web-editor","m_6167c02a139b47"," Create &amp; design") ?? " Create &amp; design")}</button>
        </div>`, { className: 'wide fmwe-new-page-modal', onClose: () => modalThumbHandles.splice(0).forEach((handle) => { try { handle?.destroy?.(); } catch (e) {} }) });
      const titleInput = modal.body.querySelector('[data-np-title]');
      const slugInput = modal.body.querySelector('[data-np-slug]');
      let slugEdited = false;
      let titleEdited = false;
      let selectedTemplateId = '';
      titleInput?.focus();
      titleInput?.addEventListener('input', () => {
        titleEdited = true;
        if (!slugEdited && slugInput) slugInput.value = slugify(titleInput.value);
      });
      slugInput?.addEventListener('input', () => { slugEdited = cleanText(slugInput.value).length > 0; });
      modal.body.querySelectorAll('[data-np-template]').forEach((card) => card.addEventListener('click', () => {
        selectedTemplateId = cleanText(card.dataset.npTemplate);
        modal.body.querySelectorAll('[data-np-template]').forEach((item) => {
          const selected = item === card;
          item.classList.toggle('selected', selected);
          item.setAttribute('aria-pressed', selected ? 'true' : 'false');
        });
        const entry = pageTemplates.find((item) => item.id === selectedTemplateId);
        if (!entry) return;
        if (!cleanText(titleInput?.value) || !titleEdited) {
          titleInput.value = firstText(entry.defaultTitle, entry.name, 'New page');
          if (!slugEdited && slugInput) slugInput.value = slugify(titleInput.value);
        }
      }));
      if (window.FMDocRenderer?.render && M()) {
        requestAnimationFrame(() => modal.body.querySelectorAll('[data-np-template-thumb]').forEach((stage) => {
          const entry = pageTemplates.find((item) => item.id === stage.dataset.npTemplateThumb);
          if (!entry || !stage.isConnected) return;
          try {
            const doc = templatePreviewDoc(entry.build());
            const scale = Math.max(0.035, Math.min(1, (stage.clientWidth || 132) / (designWidthPt() * PT_TO_PX)));
            modalThumbHandles.push(window.FMDocRenderer.render(stage, { document: doc, mode: 'static', widgetData: {}, widgetContext: { preview: true }, themeContext: { branding: orgBranding(), overrides: themeVarOverrides() }, mediaUrl: mediaUrlResolver(), scale }));
          } catch (e) { /* neutral preview remains */ }
        }));
      }
      const create = async () => {
        const title = firstText(titleInput?.value);
        if (!title) { showToast((globalThis.PlatformLanguage?.text("web-editor","m_e4dceacd1d07d0","Web Editor") ?? "Web Editor"), (globalThis.PlatformLanguage?.text("web-editor","m_2e442cc1b7843f","Give the page a title first.") ?? "Give the page a title first."), false); titleInput?.focus(); return; }
        const button = modal.body.querySelector('[data-np-create]');
        if (button) { button.disabled = true; button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Creating…'; }
        try {
          await createPage({ title, slug: slugify(slugInput?.value), entry: pageTemplates.find((item) => item.id === selectedTemplateId) });
          modal.close();
        } catch (error) {
          if (button) { button.disabled = false; button.innerHTML = '<i class="fas fa-plus"></i> Create &amp; design'; }
          showToast((globalThis.PlatformLanguage?.text("web-editor","m_e4dceacd1d07d0","Web Editor") ?? "Web Editor"), errorMessage(error, 'Could not create the page.'), false);
        }
      };
      modal.body.querySelector('[data-np-create]')?.addEventListener('click', create);
      [titleInput, slugInput].forEach((input) => input?.addEventListener('keydown', (event) => { if (event.key === 'Enter') create(); }));
    }

    // ============================================================== THE EDITOR
    // A website page or a portal page, open: the shared editor frame (libraries/editor-frame, docs/architecture/
    // visual-editors.md) with the assistant beside it, the page in the shared visual editor, its row (name, state, Pages,
    // Publish) and one saver. `state.ed` is the open page and holds everything about it, so a save that finishes late
    // still goes to the page it came from. A built-in portal page (`ed.tab`: schedule, photos…) has no content of its own:
    // it is the portal itself, with the same settings beside it, and belongs to the Summary's page record.
    const EF = () => window.FirstMateEditorFrame;
    const WEB_PAGE_FLOW = 'web_page_edit';
    const kindOf = () => isPortalSite() ? 'portal_page' : 'website_page';
    const webTitle = () => wt('websites_title', 'Websites');
    const M = () => window.FMDocModel;
    const VE = () => window.FMVisualEditor;
    const designWidthPt = () => numberValue(objectValue(objectValue(state.site).settings).design_width_pt) || 720;
    const systemPage = (id) => state.systemPages.find((sys) => cleanText(sys.id) === cleanText(id)) || null;
    const openIs = (ed) => !state.destroyed && state.ed === ed;

    function summaryPage(){
      if (!isPortalSite()) return null;
      const summaryId = cleanText(objectValue(state.site).home_page_id);
      return state.pages.find((page) => cleanText(page.id) === summaryId || cleanText(page.system_key) === 'summary') || null;
    }
    const isSummary = (ed) => isPortalSite() && !ed.tab && (cleanText(ed.pageId) === cleanText(objectValue(state.site).home_page_id) || cleanText(objectValue(ed.page).system_key) === 'summary');

    /** Every write of a page goes one after the other, each with the revision the one before it left. */
    /** The page's widgets that show something of the company's (a form, its menu) and what each is set to. */
    function widgetsOf(definition){
      const found = [];
      (function walk(value){
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (value.type === 'widget' && value.id) found.push([value.id, value.props]);
        Object.values(value).forEach(walk);
      })(objectValue(definition));
      return JSON.stringify(found);
    }
    /** One was added or set differently: it shows its form at once, not the next time the page is opened. */
    async function readWidgets(ed){
      const now = widgetsOf(ed.definition);
      if (now === ed.widgets) return;
      ed.widgets = now;
      const res = await api().pages.resolve(orgId(), ed.siteId, ed.pageId, { source: 'draft' }).catch(() => null);
      if (!res || !openIs(ed) || !ed.handle || !ed.widgetData) return;
      const data = objectValue(objectValue(res).widget_data);
      if (JSON.stringify(data) === JSON.stringify(ed.widgetData)) return;
      Object.keys(ed.widgetData).forEach((id) => { delete ed.widgetData[id]; });
      Object.assign(ed.widgetData, data);
      state.resolveInfo = ed.resolveInfo = { ...objectValue(ed.resolveInfo), widget_data: data };
      ed.handle.editor?.setResolveScope?.(editorResolveScope());
    }
    const inTurn = (ed, run) => (ed.turn = (ed.turn || Promise.resolve()).catch(() => {}).then(run));
    /** What the server answered about the page: its new revision and what it says of itself. */
    function absorb(ed, res){
      const data = objectValue(res), page = objectValue(data.page || data);
      const revision = Number(data.revision ?? page.revision);
      if (Number.isFinite(revision)) ed.revision = revision;
      if (page.id) { ed.page = { ...objectValue(ed.page), ...page, ...ed.pagePatch }; mergePage(ed.page); }
      return page;
    }
    const tell = (ed) => { ed.listeners.forEach((fn) => fn()); drawNote(ed); drawTrays(ed); };

    function newEd(siteId, pageId, tab){
      const ed = { siteId, pageId, tab, page: null, definition: null, revision: null, resolveInfo: null, loading: true, error: null, gone: false,
        el: null, frame: {}, ws: null, head: null, handle: null, publishing: false, pagePatch: {}, sitePatch: {}, listeners: new Set(), trays: new Set(), cleanups: [] };
      const onState = () => tell(ed);
      ed.saver = EF().saver({ after: 800, onState, save: () => inTurn(ed, async () => {
        absorb(ed, await api().pages.saveDraft(orgId(), siteId, pageId, withRevision({ definition: clone(ed.definition) }, ed.revision)));
        if (ed.page) { ed.page.has_unpublished_changes = true; ed.page.draft = { ...objectValue(ed.page.draft), definition: clone(ed.definition) }; mergePage(ed.page); }
        ed.versions = null;
        void readWidgets(ed);
      }) });
      ed.settings = EF().saver({ after: 500, onState, save: () => inTurn(ed, () => saveSettings(ed)) });
      ed.source = {
        get name() { return ed.tab ? firstText(systemPage(ed.tab)?.title, ed.tab) : isSummary(ed) ? wt('page_summary', 'Summary') : cleanText(objectValue(ed.page).title); },
        // The Summary and the built-in pages are named by the portal.
        get rename() { return ed.tab || isSummary(ed) || !ed.page ? undefined : async (title) => { changePage(ed, { title }); await ed.settings.flush(); }; },
        state: () => {
          if (ed.loading) return { id: 'loading' };
          for (const saver of [ed.saver, ed.settings]) if (saver.state !== 'saved') return { id: saver.state, text: saver.error ? errorMessage(saver.error, '') : '' };
          if (ed.tab) return { id: 'saved' };
          return { id: unpublished(ed) ? 'draft' : 'published', version: Number(objectValue(ed.page).published_version || 0) };
        },
        subscribe(fn) { ed.listeners.add(fn); return () => ed.listeners.delete(fn); },
        retry: () => { [ed.saver, ed.settings].forEach((saver) => { if (saver.state !== 'saved') void saver.retry(); }); },
        /** Changed elsewhere: theirs is read again, or this is saved over it. */
        async settle(mine) {
          const res = await api().pages.get(orgId(), siteId, pageId);
          if (mine) { ed.revision = numberValue(res.revision, objectValue(res.page || res).revision); return ed.saver.settle(true); }
          await ed.saver.settle(false);
          return takeDraft(ed, res);
        }
      };
      return ed;
    }
    const unpublished = (ed) => objectValue(ed.page).has_unpublished_changes === true || Number(objectValue(ed.page).published_version || 0) === 0;
    const flush = async (ed) => { await Promise.all([ed.saver.flush(), ed.settings.flush()]); };

    /** The settings changed since the last save: the page's own and the site's. Refused by the server: as they were again. */
    async function saveSettings(ed){
      const page = ed.pagePatch, site = ed.sitePatch;
      ed.pagePatch = {}; ed.sitePatch = {};
      const again = async (read, write) => {
        try { return await write(); }
        catch (error) { if (Number(error?.status) !== 409) throw error; return write(await read()); }
      };
      try {
        if (Object.keys(page).length) {
          let moved = null;
          const res = await again(async () => (moved = await api().pages.get(orgId(), ed.siteId, ed.pageId), numberValue(moved.revision, objectValue(moved.page || moved).revision)),
            (revision = ed.revision) => api().pages.patch(orgId(), ed.siteId, ed.pageId, withRevision(page, revision)));
          const stale = ed.revision;
          absorb(ed, res);
          // Someone changed the page meanwhile: words typed here still meet theirs (the saver asks which to keep).
          if (moved && ed.saver.dirty) ed.revision = stale; else if (moved) setTimeout(() => void takeDraft(ed), 0);
        }
        if (Object.keys(site).length) {
          const res = await again(async () => { const now = objectValue(await api().sites.get(orgId(), ed.siteId)); return numberValue(objectValue(now.site || now).revision); },
            (revision = numberValue(objectValue(state.site).revision)) => api().sites.patch(orgId(), ed.siteId, withRevision(site, revision)));
          const saved = objectValue(res.site || res);
          if (saved.id && cleanText(objectValue(state.site).id) === ed.siteId) state.site = { ...state.site, ...saved, ...(ed.sitePatch.settings ? { settings: { ...objectValue(saved.settings), ...ed.sitePatch.settings } } : {}) };
        }
      } catch (error) {
        const status = Number(error?.status) || 0;
        if (!status || status === 408 || status === 429 || status >= 500) { ed.pagePatch = { ...page, ...ed.pagePatch }; ed.sitePatch = { ...site, ...ed.sitePatch }; throw error; }
        showToast(webTitle(), errorMessage(error, wt('pv_save_failed', 'Could not save the change.')), false);
        await refreshSite(ed);
        const res = await api().pages.get(orgId(), ed.siteId, ed.pageId).catch(() => null);
        if (res) absorb(ed, res);
        refreshPortalSamples();
        ed.trays.forEach((tray) => { tray.shown = ''; });
      }
    }
    function changePage(ed, patch){
      ed.pagePatch = { ...ed.pagePatch, ...patch };
      ed.page = { ...ed.page, ...patch };
      mergePage(ed.page);
      ed.settings.touch();
      if (isPortalSite()) refreshPortalSamples();
    }
    /** The portal's look, on the page at once and saved a moment later. */
    function changeSite(ed, patch){
      const settings = patch.settings ? { ...objectValue(ed.sitePatch.settings), ...patch.settings } : null;
      ed.sitePatch = { ...ed.sitePatch, ...patch, ...(settings ? { settings } : {}) };
      state.site = { ...state.site, ...patch, ...(settings ? { settings: { ...portalSiteSettings(), ...settings } } : {}) };
      ed.settings.touch();
      if (settings) { refreshPortalSamples(); portalPaper(ed); }
    }

    /** The site and its list of pages as they are now (the assistant can add a page, rename one, change the portal). */
    async function refreshSite(ed){
      const res = await api().sites.get(orgId(), ed.siteId).catch(() => null);
      if (!res || !openIs(ed) || ed.settings.dirty) return;
      state.site = objectValue(res.site || res);
      state.pages = arrayValue(res.pages || state.site.pages).map(objectValue);
      state.systemPages = arrayValue(res.system_pages || state.site.system_pages).map(objectValue);
      state.portalBrand = objectValue(res.portal_brand);
      refreshPortalSamples();
      portalPaper(ed);
      tell(ed);
    }

    /** The page's draft as someone else left it (the assistant's tools, another person): one change to undo, shown where it is. */
    async function takeDraft(ed, given = null){
      if (!openIs(ed) || !ed.page) return;
      if (!given) await flush(ed);
      if (ed.saver.state !== 'saved') return;
      let res;
      try { res = given || await api().pages.get(orgId(), ed.siteId, ed.pageId); }
      catch (error) { console.warn('[web-editor] could not read the page again', error); return; }
      if (!openIs(ed) || ed.saver.dirty) return;
      const page = objectValue(res.page || res), before = JSON.stringify(ed.definition);
      if (!given && numberValue(res.revision, page.revision) === ed.revision) return;
      absorb(ed, res);
      const next = ready(objectValue(objectValue(page.draft).definition));
      if (JSON.stringify(next) !== before) {
        ed.definition = next;
        ed.versions = null;
        // The editor answers a new document with onChange: it is the server's, so it is not saved again.
        ed.taking = true;
        try { ed.handle?.setDocument?.(clone(next), { source: 'agent' }); if (ed.handle) ed.definition = ed.handle.getDocument(); } finally { ed.taking = false; }
        scheduleSiteChromePreview();
      }
      tell(ed);
    }
    const ready = (definition) => {
      const doc = clone(objectValue(definition));
      M()?.normalizeViewHorizontalPositions?.(doc, { parent_width_pt: designWidthPt() });
      return doc;
    };

    async function loadEd(ed){
      ed.loading = true; ed.error = null;
      try {
        // The site comes first: its design width, and whether it is the portal.
        if (cleanText(objectValue(state.site).id) !== ed.siteId || !state.pages.length || (isPortalSite() && !state.systemPages.length)) {
          const res = await api().sites.get(orgId(), ed.siteId);
          if (!openIs(ed)) return;
          state.site = objectValue(res.site || res);
          state.pages = arrayValue(res.pages || state.site.pages).map(objectValue);
          state.systemPages = arrayValue(res.system_pages || state.site.system_pages).map(objectValue);
          state.portalBrand = objectValue(res.portal_brand);
        }
        const [pageRes, , resolved] = await Promise.all([
          api().pages.get(orgId(), ed.siteId, ed.pageId),
          loadCatalog(ed.siteId),
          api().pages.resolve(orgId(), ed.siteId, ed.pageId, { source: 'draft' }).catch(() => null)
        ]);
        if (!openIs(ed)) return;
        absorb(ed, pageRes);
        ed.definition = ready(objectValue(objectValue(ed.page.draft).definition));
        state.resolveInfo = ed.resolveInfo = resolved ? objectValue(resolved) : null;
        ed.widgets = widgetsOf(ed.definition);
      } catch (error) { ed.error = error; }
      ed.loading = false;
      if (!openIs(ed)) return;
      if (ed.el) drawEd(ed);
    }

    /** Opens `state.pageId` (and `state.portalTab`) in the workspace. */
    function openEditor(){
      const was = state.ed, pageId = cleanText(state.pageId), tab = cleanText(state.portalTab);
      // Another built-in page of the portal, or its Summary: the same record and conversation, only the canvas changes.
      if (was && was.pageId === pageId && was.el && !was.loading && !was.error) {
        if (was.tab !== tab) { void was.saver.flush(); was.tab = tab; drawEd(was); }
        return;
      }
      if (!EF()?.workspace) { root.innerHTML = `<div class="fmwe-shell">${stateHtml({ icon: 'fa-pen-ruler', title: wt('m_d08399aef41777', 'Editor unavailable') })}</div>`; return; }
      destroyEditor();
      requestEditorSidebar();
      announceView('editor');
      const ed = state.ed = newEd(state.siteId, pageId, tab);
      // The tools' state (the open panel, searches) stays on `state` while pages change; scripts read it there too.
      window.__fmweState = state;
      state.device = 'desktop';
      root.innerHTML = '<div class="fmwe-shell fmwe-work"><div class="fmwe-work-host" data-ed-host><div class="fmwe-spinner" role="status"></div></div></div>';
      markEditorOpen(root, true);
      syncOnPrimaryVar(root.querySelector('.fmwe-shell'));
      const loaded = loadEd(ed);
      // Made with the assistant (Templates' New): the conversation that asked what to make goes on here.
      const thread = cleanText(state.carryThread);
      state.carryThread = '';
      void loaded.then(() => openIs(ed) ? openWorkspace(ed, thread, loaded) : null);
    }
    async function openWorkspace(ed, thread, loaded){
      const ws = await EF().workspace(root.querySelector('[data-ed-host]'), {
        orgId: orgId(), tab: 'documents_studio', kind: kindOf(), flowId: WEB_PAGE_FLOW, subject: { page_id: ed.pageId }, ready: loaded, thread,
        back: { label: webTitle(), run: () => void leaveEditor(ed) },
        widget: {
          id: 'page', label: () => wt('page_workspace_tab', 'Page'), layout: 'expanded',
          mount(el, frame){
            ed.el = el; ed.frame = frame;
            drawEd(ed);
            return {
              // A tool saved this page (its new revision), or something else of the site.
              refresh(){ void takeDraft(ed).then(() => refreshSite(ed)); },
              destroy(){ if (ed.el === el) { clearEd(ed); ed.el = null; } }
            };
          }
        },
        context: () => ({ page_id: ed.pageId, device: state.device, ...(ed.tab ? { portal_tab: ed.tab } : {}), ...selected(ed) }),
        // The assistant reads the draft: what is on screen is saved before it answers, and read again after.
        onTurn: (phase) => { if (phase === 'sent') void flush(ed); },
        onReply: () => { if (openIs(ed)) void takeDraft(ed).then(() => refreshSite(ed)); },
        redraw: () => { if (openIs(ed) && ed.el) void flush(ed).then(() => { if (openIs(ed)) openAgain(ed); }); }
      });
      if (!openIs(ed)) { ws.close(); return; }
      ed.ws = ws;
    }
    /** The window became a phone's, or no longer is one: the workspace is drawn again around the same page. */
    function openAgain(ed){ state.pageId = ed.pageId; state.portalTab = ed.tab; destroyEditor(); openEditor(); }

    /** What is selected on the page, for the assistant ("make this bigger"). */
    function selected(ed){
      const id = ed.tab ? '' : cleanText(arrayValue(ed.handle?.selection?.())[0]);
      const node = id ? objectValue(M()?.findNode?.(ed.handle.getDocument(), id)?.node) : {};
      if (!node.id) return {};
      const words = arrayValue(objectValue(node.props).blocks).flatMap((block) => arrayValue(objectValue(block).runs)).map((run) => String(objectValue(run).text || '')).join(' ').replace(/\s+/g, ' ').trim();
      return { selected_id: id, selected_kind: cleanText(node.type), selected_name: firstText(words, node.name, node.type).slice(0, 80) };
    }

    /** Takes the drawn editor away and leaves the page as it is known. */
    function clearEd(ed){
      const canvas = ed.el?.querySelector('.fmde-canvas');
      if (canvas && ed.handle) ed.viewport = { tab: ed.tab, left: canvas.scrollLeft, top: canvas.scrollTop };
      ed.cleanups.splice(0).forEach((fn) => { try { fn(); } catch (_) {} });
      destroySiteChromePreview();
      ed.head?.destroy(); ed.head = null; ed.note = null;
      ed.trays.clear();
      try { ed.handle?.destroy?.(); } catch (_) {}
      ed.handle = null;
    }
    function destroyEditor(){
      const ed = state.ed;
      if (!ed) return;
      // The last words are saved after the page is gone from the screen.
      const last = [ed.saver.destroy(), ed.settings.destroy()];
      clearEd(ed);
      ed.gone = true;
      state.ed = null;
      try { ed.ws?.close(); } catch (_) {}
      markEditorOpen(root, false);
      return Promise.all(last).catch(() => {});
    }
    /** Back to the list, with this page's site open: everything is saved first. */
    async function leaveEditor(ed){
      if (ed.leaving || !openIs(ed)) return;
      ed.leaving = true;
      try {
        await flush(ed);
        if (!openIs(ed)) return;
        if ((ed.saver.dirty || ed.settings.dirty) && !(await confirmDialog(wt('leave_unsaved', 'Your last changes are not saved yet.'), { title: wt('m_e550775d195182', 'Leave the editor?'), confirmLabel: wt('leave_anyway', 'Leave anyway'), icon: 'fa-triangle-exclamation', danger: true }))) return;
        const work = root.querySelector('.fmwe-work');
        if (work && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          work.classList.add('is-leaving');
          await new Promise((resolve) => setTimeout(resolve, 150));
          if (!openIs(ed)) return;
        }
        gotoSite(ed.siteId, { keepData: true });
      } finally { ed.leaving = false; }
    }

    // ------------------------------------------------------------------ its row
    function makeHead(ed){
      ed.head?.destroy();
      const head = ed.head = EF().head({
        source: ed.source, start: ed.frame.start, title: ed.frame.title, onHead: ed.frame.onHead, kind: kindOf(), icon: isPortalSite() ? 'fa-address-card' : 'fa-globe',
        nameLabel: wt('m_9d6a9a8ec4fce8', 'Page title'), untitled: wt('tile_untitled_page', 'Untitled page'),
        note: { label: wt('tile_hidden', 'Hidden'), icon: 'fa-eye-slash', tip: wt('hidden_tip', 'Visitors do not see this page') },
        actions: () => [
          { id: 'pages', label: wt('pages_menu', 'Pages'), icon: 'fa-clone', run: (button) => pagesMenu(ed, button) },
          { id: 'publish', label: wt('agentic_publish', 'Publish'), icon: 'fa-rocket', primary: true, hidden: !!ed.tab, busy: ed.publishing, disabled: ed.publishing || ed.loading || !unpublished(ed),
            tip: unpublished(ed) ? (isPortalSite() ? wt('publish_portal_tip', 'Your customers see it at once') : wt('publish_site_tip', 'It goes live at once')) : wt('publish_none_tip', 'Nothing new to publish'), run: () => void publishPage(ed) }
        ],
        menu: () => [
          liveUrl(ed) && { label: wt('tile_open_live', 'Open live site'), icon: 'fa-arrow-up-right-from-square', run: () => window.open(liveUrl(ed), '_blank', 'noopener') },
          !ed.tab && ed.page && { label: wt('history_title', 'Version history'), icon: 'fa-clock-rotate-left', run: () => openHistoryDrawer(ed) },
          ownPage(ed) && { label: wt('page_copy', 'Make a copy'), icon: 'fa-copy', run: () => void copyPage(ed) },
          ownPage(ed) && cleanText(objectValue(state.site).home_page_id) !== ed.pageId && { label: wt('page_delete', 'Delete page'), icon: 'fa-trash', run: () => void deletePage(ed) }
        ].filter(Boolean)
      });
      ed.note = head.element.querySelector('.efr-note');
      drawNote(ed);
      return head;
    }
    function drawNote(ed){
      if (!ed.note) return;
      const page = objectValue(ed.page);
      ed.note.style.display = !ed.tab && !isSummary(ed) && (cleanText(page.role) || 'page') === 'page' && Number(page.published_version || 0) > 0 && page.enabled === false ? '' : 'none';
    }
    function liveUrl(ed){
      const page = objectValue(ed.page), base = isPortalSite() ? '' : liveSiteUrl(state.site);
      if (!base || (cleanText(page.role) || 'page') !== 'page' || page.enabled === false || !Number(page.published_version || 0)) return '';
      return cleanText(objectValue(state.site).home_page_id) === ed.pageId ? base : `${base}${cleanText(page.slug)}`;
    }
    /** The site's pages, and a new one: a menu in the row, never a column. */
    /** A page someone made: not the header, the footer, the Summary or a page the portal builds itself. */
    const ownPage = (ed) => !ed.tab && !!ed.page && !isSummary(ed) && !isSiteChromePage(ed.page);
    async function copyPage(ed){
      await flush(ed);
      if (!openIs(ed)) return;
      try { await createPage({ title: wt('page_copy_name', '{name} copy', { name: firstText(ed.page.title, wt('tile_untitled_page', 'Untitled page')) }), definition: clone(ed.definition) }); }
      catch (error) { showToast(webTitle(), errorMessage(error, wt('pv_save_failed', 'Could not save the change.')), false); }
    }
    async function deletePage(ed){
      if (!(await confirmDialog(wt('page_delete_note', 'The page and its versions are gone for good.'), { title: wt('page_delete_title', 'Delete {name}?', { name: firstText(ed.page.title, wt('tile_untitled_page', 'Untitled page')) }), confirmLabel: wt('page_delete', 'Delete page'), danger: true })) || !openIs(ed)) return;
      try {
        await flush(ed);
        await api().pages.remove(orgId(), ed.siteId, ed.pageId);
      } catch (error) { showToast(webTitle(), errorMessage(error, wt('page_delete_failed', 'Could not delete the page.')), false); return; }
      state.pages = state.pages.filter((page) => cleanText(page.id) !== ed.pageId);
      delete state.siteDetails[ed.siteId];
      if (openIs(ed)) gotoSite(ed.siteId, { keepData: true });
    }
    function pagesMenu(ed, button){
      const portal = isPortalSite(), summary = summaryPage(), homeId = cleanText(objectValue(state.site).home_page_id);
      const go = (pageId, tab = '') => () => void openPage(ed, pageId, tab);
      const here = (pageId, tab = '') => ed.pageId === cleanText(pageId) && ed.tab === tab;
      const item = (label, icon, pageId, tab = '') => ({ label, icon: here(pageId, tab) ? 'fa-check' : icon, run: go(pageId, tab) });
      const own = state.pages.filter((page) => (cleanText(page.role) || 'page') === 'page' && cleanText(page.id) !== cleanText(summary?.id)).sort((a, b) => Number(cleanText(b.id) === homeId) - Number(cleanText(a.id) === homeId));
      const built = portal && summary ? state.systemPages.map((sys) => item(firstText(sys.title, sys.id), firstText(sys.icon, 'fa-file'), summary.id, cleanText(sys.id) === 'summary' ? '' : cleanText(sys.id))) : [];
      const around = portal ? [] : state.pages.filter((page) => ['header', 'footer'].includes(cleanText(page.role))).map((page) => item(firstText(page.title, cleanText(page.role) === 'header' ? wt('site_header', 'Header') : wt('site_footer', 'Footer')), 'fa-window-maximize', page.id));
      const pages = own.map((page) => item(firstText(page.title, wt('tile_untitled_page', 'Untitled page')), cleanText(page.id) === homeId ? 'fa-house' : 'fa-file', page.id));
      const items = [built, pages, around, [{ label: wt('site_new_page', 'New page'), icon: 'fa-plus', run: () => void flush(ed).then(() => newPage()) }]].filter((list) => list.length).flatMap((list, at) => at ? ['-', ...list] : list);
      const anchor = [button, ed.el?.querySelector('[data-editor-action="pages"]'), ed.head?.element].find((el) => el?.offsetWidth);
      const pop = anchor && EF().menu(anchor, items);
      if (!pop) return;
      const top = pop.element.getBoundingClientRect().top;
      Object.assign(pop.element.style, { maxHeight: `${Math.max(160, window.innerHeight - Math.max(12, top) - 12)}px`, overflowY: 'auto', overscrollBehavior: 'contain', ...(top < 12 ? { top: '12px' } : {}) });
    }
    /** Another page of this site, in the same place: what was typed is saved first. */
    async function openPage(ed, pageId, tab = ''){
      if (!openIs(ed) || (ed.pageId === cleanText(pageId) && ed.tab === tab)) return;
      await flush(ed);
      if (!openIs(ed)) return;
      if (ed.saver.dirty) { showToast(webTitle(), wt('leave_unsaved', 'Your last changes are not saved yet.'), false); return; }
      gotoEditor(pageId, tab);
    }

    // --------------------------------------------------------------- the canvas
    function drawEd(ed){
      if (!ed.el) return;
      clearEd(ed);
      ed.el.classList.toggle('fmwe-page-portal', isPortalSite());
      if (ed.loading) { ed.el.innerHTML = '<div class="efr-wait" role="status"></div>'; return; }
      if (ed.error || !ed.page) {
        ed.el.innerHTML = `<div class="fmwe-ed-failed efr-under">${stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_9d086cd5a7a42c', 'Couldn’t open this page'), message: errorMessage(ed.error, ''), retry: true })}</div>`;
        if (ed.frame.start) ed.el.prepend(ed.frame.start);
        ed.el.querySelector('[data-we-retry]')?.addEventListener('click', () => { void loadEd(ed); drawEd(ed); });
        return;
      }
      const drawn = document.createElement('div');
      drawn.className = 'fmwe-editor efr-enter';
      drawn.innerHTML = '<div class="fmwe-editor-body" data-ed-body></div>';
      ed.el.replaceChildren(drawn);
      drawn.addEventListener('animationend', (event) => { if (event.target === drawn) drawn.classList.remove('efr-enter'); });
      const body = drawn.firstElementChild;
      if (ed.tab) mountBuiltIn(ed, body); else mountPage(ed, body);
    }

    function mountPage(ed, body){
      // On a phone a page is what a visitor's phone shows, until another size is chosen.
      // Where the page itself would be too small to read, it is seen at the width that fits.
      const room = EF().isPhone() ? window.innerWidth : body.clientWidth;
      if (room && (EF().isPhone() || room < 760) && !ed.phoneShown) { ed.phoneShown = true; state.device = room >= 600 ? 'tablet' : 'mobile'; }
      if (!VE()?.mount) { body.innerHTML = stateHtml({ icon: 'fa-pen-ruler', title: wt('m_d08399aef41777', 'Editor unavailable') }); return; }
      const head = makeHead(ed), chromePage = isSiteChromePage(ed.page);
      const upload = { ownerType: 'website_page', ownerId: ed.pageId, collection: 'websites' };
      try {
        ed.handle = VE().mount(body, {
          document: clone(ed.definition),
          profile: 'website',
          mode: 'visual',
          shell: head.shell({ panel: 'selection' }),
          siteDesignWidthPt: designWidthPt,
          linkPages: () => (isPortalSite() ? [] : state.pages.filter((p) => !isSiteChromePage(p) && cleanText(p.slug)).map((p) => ({ value: cleanText(p.slug), label: firstText(p.title, p.slug) }))),
          agentEnabled: false,
          catalog: state.catalog,
          capabilities: objectValue(state.catalog?.capabilities),
          widgetData: ed.widgetData = { ...objectValue(objectValue(ed.resolveInfo).widget_data) },
          themeContext: { branding: orgBranding(), overrides: themeVarOverrides() },
          viewportWidth: deviceViewportWidth(),
          resolveScope: editorResolveScope(),
          media: { pick: (options) => pickMedia(upload, options), url: mediaUrlResolver() },
          onChange: (doc) => { ed.definition = doc; if (!ed.taking) ed.saver.touch(); },
          documentActions: {
            getDevice: () => state.device,
            device: ({ device }) => {
              const next = ['desktop', 'tablet', 'mobile'].includes(device) ? device : 'desktop';
              if (next === state.device) return;
              state.device = next;
              ed.handle?.setDevicePreview?.({ device: next });
              scheduleSiteChromePreview();
            },
            deviceViewport: (preview) => { state.devicePreview = { ...objectValue(state.devicePreview), ...objectValue(preview) }; scheduleSiteChromePreview(); },
            ...(isPortalSite() || chromePage ? {} : { getSiteChromePreview: () => siteChromePreviewSnapshot(), siteChromePreview: (input) => updateSiteChromePreview(input) })
          },
          chrome: {
            contentKind: 'web',
            state,
            palette: EF().palette(kindOf()),
            orgId: orgId(),
            orgName: orgName(),
            designWidthPt,
            device: true,
            addSection: 'choose',
            toast: (message, ok) => showToast(webTitle(), message, ok),
            confirm: (message, options) => confirmDialog(message, options),
            templates: { groups: chromeTemplateGroups },
            elements: { widgets: websiteElementWidgets },
            // The page's own settings and, on a portal page, the portal's look: one more of the editor's panels.
            customTabs: chromePage ? [] : [{ id: 'page', label: isPortalSite() ? wt('portal_title', 'Portal') : wt('page_workspace_tab', 'Page'), icon: 'fa-sliders', order: 80,
              render: (host) => mountTray(host, ed, 'fmwe-ch-head') }],
            markup: {},
            brand: { branding: orgBranding() },
            qr: {},
            notes: { get: () => cleanText(objectValue(ed.page).notes), save: async (text, setStatus = () => {}) => {
              changePage(ed, { notes: String(text ?? '') });
              await ed.settings.flush();
              setStatus(ed.settings.state === 'saved' ? `<i class="fas fa-check"></i> ${esc(wt('notes_saved', 'Saved'))}` : `<i class="fas fa-triangle-exclamation"></i> ${esc(wt('notes_waiting', 'Not saved yet'))}`);
            } },
            upload,
            fullscreenEl: () => root.querySelector('.fmwe-editor')
          }
        });
        // For scripts/web-editor-*.mjs: the inner editor, a section's box, and every template built off the page.
        window.__fmweEditor = ed.handle.editor;
        window.__fmweSectionRect = (id) => ed.handle?.sectionRect?.(id) || null;
        window.__fmweTemplates = {
          list: () => templateRegistry().map((t) => ({ id: t.id, kind: t.kind, name: t.name })),
          buildDoc(id){ const built = templateRegistry().find((t) => t.id === id)?.build(); return built ? templatePreviewDoc(Array.isArray(built) ? built : [built]) : null; }
        };
        if (state.device !== 'desktop') ed.handle.setDevicePreview?.({ device: state.device });
        // Made narrow later (the window, or the assistant's panel): the same, once.
        if (!ed.phoneShown && window.ResizeObserver) {
          const watch = new ResizeObserver(() => {
            if (!body.isConnected || ed.phoneShown || state.device !== 'desktop') { watch.disconnect(); return; }
            if (!body.clientWidth || body.clientWidth >= 760) return;
            ed.phoneShown = true; watch.disconnect();
            state.device = body.clientWidth >= 600 ? 'tablet' : 'mobile';
            ed.handle?.setDevicePreview?.({ device: state.device });
            scheduleSiteChromePreview();
          });
          watch.observe(body);
        }
        restoreViewport(ed);
        portalPaper(ed);
        scheduleSiteChromePreview();
      } catch (error) {
        console.warn('FMVisualEditor mount failed', error);
        body.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_61445ee660b4e6', 'Editor failed to start'), message: errorMessage(error, '') });
      }
    }
    function restoreViewport(ed){
      const saved = ed.viewport;
      if (!saved || saved.tab !== ed.tab) return;
      const apply = () => { const canvas = openIs(ed) && ed.el?.querySelector('.fmde-canvas'); if (canvas) { canvas.scrollLeft = saved.left; canvas.scrollTop = saved.top; } };
      requestAnimationFrame(() => { apply(); requestAnimationFrame(apply); });
    }
    function pickMedia(upload, options = {}){
      return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = firstText(objectValue(options).accept, 'image/*');
        input.onchange = async () => {
          const file = input.files?.[0];
          if (!file) { reject(new Error('No file selected.')); return; }
          try {
            const result = await window.PlatformAPI.media.upload(orgId(), file, upload);
            const item = objectValue(result.media || result);
            resolve({ media_id: firstText(item.id, item.media_id), variant: 'original' });
          } catch (error) { reject(error); }
        };
        input.click();
      });
    }
    /** Media refs ({media_id}) → displayable URLs for client-side renders (editor canvas, thumbnails, previews). */
    function mediaUrlResolver(){
      return (mediaRef, variant) => {
        const ref = typeof mediaRef === 'string' ? { media_id: mediaRef } : objectValue(mediaRef);
        if (ref.url) return ref.url;
        const id = firstText(ref.media_id, ref.id);
        return id && window.PlatformAPI?.media?.fileUrl ? window.PlatformAPI.media.fileUrl(orgId(), id, variant || ref.variant || 'original') : '';
      };
    }
    /** What the page's values are filled in with: the same the server uses, so both draw alike. */
    function editorResolveScope(){
      const siteContext = objectValue(objectValue(state.resolveInfo).site_context);
      return { ...siteContext, org: { id: orgId(), name: orgName(), ...objectValue(siteContext.org) }, site: { ...objectValue(state.site), ...objectValue(siteContext.site) } };
    }
    /** The previews a page can be seen at (GP-726: tablet between phone and desktop) and the width each lays out at. */
    function deviceViewportWidth(){ return state.device === 'mobile' ? 390 : state.device === 'tablet' ? 820 : null; }

    // ------------------------------------------------- a built-in portal page
    /** The portal itself, alive: its own tabs open that page here, and its settings are beside it (over it on a phone). */
    function mountBuiltIn(ed, body){
      const narrow = EF().isPhone();
      // On a phone the portal is what a customer's phone shows.
      if (narrow && ed.tab !== ed.builtShown) { ed.builtShown = ed.tab; state.device = 'mobile'; }
      const head = makeHead(ed);
      body.innerHTML = `<div class="fmwe-built efr-under${narrow ? '' : ' is-open'}"><div class="fmwe-built-stage" data-built-stage><div class="fmwe-built-sheet"></div></div>
        <aside class="fmwe-built-tray" aria-label="${esc(wt('portal_title', 'Portal'))}"><div data-built-tray></div></aside></div>`;
      const built = body.firstElementChild, stage = built.firstElementChild, sheet = stage.firstElementChild;
      let sample = null, toggle = null;
      const width = () => deviceViewportWidth() || Math.max(PORTAL_SAMPLE_WIDTH, stage.clientWidth);
      const place = () => {
        const wide = deviceViewportWidth();
        sheet.style.width = wide ? `${Math.min(wide, stage.clientWidth)}px` : '100%';
        stage.dataset.device = state.device;
        sample?.fit();
      };
      const open = (on) => { built.classList.toggle('is-open', on); toggle?.setAttribute('aria-pressed', String(on)); };
      head.row(body, {
        modes: [{ id: 'mobile', label: wt('device_phone', 'Phone'), icon: 'fa-mobile-alt' }, { id: 'tablet', label: wt('device_tablet', 'Tablet'), icon: 'fa-tablet-alt' }, { id: 'desktop', label: wt('device_desktop', 'Desktop'), icon: 'fa-desktop' }],
        mode: () => state.device,
        onMode: (id) => { state.device = id; place(); },
        tools: (host) => {
          toggle = document.createElement('button');
          toggle.type = 'button'; toggle.className = 'efr-mode'; toggle.dataset.builtToggle = '';
          toggle.title = wt('portal_look', 'Portal style'); toggle.setAttribute('aria-label', toggle.title);
          toggle.innerHTML = `<i class="fas fa-sliders" aria-hidden="true"></i>`;
          toggle.addEventListener('click', () => open(!built.classList.contains('is-open')));
          host.append(toggle);
        }
      });
      open(!narrow);
      sample = mountPortalSample(sheet, ed.tab, { interactive: true, width });
      place();
      const watch = new ResizeObserver(place);
      watch.observe(stage);
      sample.iframe.addEventListener('load', () => sample.iframe.contentDocument?.addEventListener('click', (event) => {
        const tab = event.target.closest?.('.cp-tabs [data-tab]')?.dataset.tab;
        if (!tab) return;
        event.preventDefault(); event.stopPropagation();
        const page = tab.startsWith('page:') ? state.pages.find((entry) => portalTabOf(entry) === tab) : null;
        if (page) void openPage(ed, page.id); else void openPage(ed, summaryPage()?.id, tab === 'summary' ? '' : tab);
      }, true));
      mountTray(built.querySelector('[data-built-tray]'), ed, 'fmwe-tray-head', () => open(false));
      ed.cleanups.push(() => { watch.disconnect(); sample.destroy(); });
    }

    // --------------------------------------------------------------- its settings
    // One tray: what this page has of its own, then (portal) the look of every portal page. Nothing to save: each change
    // is on the page at once and saved a moment later.
    const trayRow = (id, label, on, { disabled = false } = {}) => `<label class="fmwe-tray-row"><span>${esc(label)}</span><button type="button" class="fmwe-switch${on ? ' on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(label)}" data-tray-switch="${esc(id)}"${disabled ? ' disabled' : ''}></button></label>`;
    const trayInput = (id, label, value, { area = false, max = 120, before = '' } = {}) => `<label class="fmwe-tray-field"><span>${esc(label)}</span>${area
      ? `<textarea data-tray-input="${id}" maxlength="${max}" rows="3">${esc(value)}</textarea>`
      : `<span class="fmwe-tray-input">${before ? `<i>${esc(before)}</i>` : ''}<input type="text" data-tray-input="${id}" maxlength="${max}" spellcheck="${id === 'slug' ? 'false' : 'true'}" value="${esc(value)}"></span>`}</label>`;
    function trayHtml(ed){
      const page = objectValue(ed.page), nav = objectValue(page.nav), seo = objectValue(page.seo), portal = isPortalSite();
      const home = cleanText(objectValue(state.site).home_page_id) === ed.pageId;
      // Publishing a page the first time makes it visible: until then there is nothing to hide.
      const live = Number(page.published_version || 0) > 0;
      if (portal) {
        const built = PORTAL_PAGE_SETTINGS[ed.tab === 'proposals' ? 'documents' : ed.tab] || [];
        const own = ed.tab ? built.map((setting, index) => trayRow(`portal:${index}`, setting.label(), readPath(portalDefaults(), setting.path) === true)).join('')
          : isSummary(ed) ? '' : trayRow('portal_visible', wt('tray_portal_visible', 'Show in the portal'), (page.enabled !== false || !live) && nav.header === true);
        return `${own ? `<section><h3>${esc(wt('pv_this_page', 'This page'))}</h3>${own}</section>` : ''}
          <section><h3>${esc(wt('pv_every_page', 'Every page'))}</h3>${PORTAL_STYLE_CHOICES.map((choice) => {
            const now = cleanText(portalStyle()[choice.key]) || choice.options[0][0];
            return `<div class="fmwe-tray-choice"><span>${esc(choice.label())}</span><div class="fmwe-tray-seg" role="radiogroup" aria-label="${esc(choice.label())}" style="--n:${choice.options.length};--at:${Math.max(0, choice.options.findIndex(([value]) => value === now))}">${choice.options.map(([value, name]) => `<button type="button" role="radio" data-tray-style="${esc(choice.key)}" data-value="${esc(value)}" aria-checked="${now === value}">${esc(name())}</button>`).join('')}</div></div>`;
          }).join('')}</section>`;
      }
      return `<section>
          ${live ? trayRow('enabled', wt('tray_visible', 'Visible'), page.enabled !== false) : ''}
          ${trayRow('nav_header', wt('tray_in_header', 'In the header menu'), nav.header === true)}
          ${trayRow('nav_footer', wt('tray_in_footer', 'In the footer menu'), nav.footer === true)}
          ${trayRow('home', wt('tile_home_page', 'Home page'), home, { disabled: home })}
          ${trayInput('slug', wt('tray_address', 'Address'), cleanText(page.slug), { max: 60, before: '/' })}
        </section>
        <section><h3>${esc(wt('tray_search', 'In search results'))}</h3>
          ${trayInput('seo_title', wt('tray_seo_title', 'Title'), cleanText(seo.title))}
          ${trayInput('seo_description', wt('m_aa136ecb65672f', 'Description'), cleanText(seo.description), { area: true, max: 300 })}
        </section>`;
    }
    function mountTray(host, ed, headClass, onClose = null){
      const title = isPortalSite() ? wt('portal_look', 'Portal style') : wt('page_workspace_tab', 'Page');
      host.innerHTML = `<div class="${headClass}"><strong>${esc(title)}</strong>${onClose ? `<button type="button" class="fmwe-icon-btn" data-tray-close aria-label="${esc(wt('site_close', 'Close'))}" title="${esc(wt('site_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</div><div class="fmwe-tray" data-page-tray></div>`;
      host.querySelector('[data-tray-close]')?.addEventListener('click', onClose);
      const tray = { el: host.querySelector('[data-page-tray]'), shown: '' };
      [...ed.trays].forEach((other) => { if (!other.el.isConnected) ed.trays.delete(other); });
      ed.trays.add(tray);
      wireTray(tray, ed);
      drawTray(tray, ed);
    }
    /** Drawn again only when something in it changed elsewhere, and never under someone's typing. */
    function drawTray(tray, ed){
      const html = trayHtml(ed);
      if (html === tray.shown || (tray.shown && tray.el.contains(document.activeElement) && document.activeElement.matches('input,textarea'))) return;
      tray.shown = html;
      tray.el.innerHTML = html;
    }
    function drawTrays(ed){ if (ed.page) ed.trays.forEach((tray) => { if (tray.el.isConnected) drawTray(tray, ed); }); }
    function wireTray(tray, ed){
      // What a tap changes moves by itself (the switch slides, the choice glides), so the tray is not drawn again for it.
      const kept = (change) => { tray.shown = ''; change(); tray.shown = trayHtml(ed); };
      tray.el.addEventListener('click', (event) => {
        const flip = event.target.closest('[data-tray-switch]'), pick = event.target.closest('[data-tray-style]');
        if (flip) {
          event.preventDefault();
          if (flip.disabled) return;
          const on = flip.getAttribute('aria-checked') !== 'true', id = flip.dataset.traySwitch, nav = objectValue(objectValue(ed.page).nav);
          flip.classList.toggle('on', on);
          flip.setAttribute('aria-checked', String(on));
          hold(ed, tray, () => {
            if (id === 'enabled') changePage(ed, { enabled: on });
            else if (id === 'nav_header' || id === 'nav_footer') changePage(ed, { nav: { ...nav, [id.slice(4)]: on } });
            else if (id === 'portal_visible') changePage(ed, { ...(Number(ed.page.published_version || 0) > 0 ? { enabled: on } : {}), nav: { ...nav, header: on } });
            else if (id === 'home') { flip.disabled = true; changeSite(ed, { home_page_id: ed.pageId }); }
            else if (id.startsWith('portal:')) {
              const setting = PORTAL_PAGE_SETTINGS[ed.tab === 'proposals' ? 'documents' : ed.tab][Number(id.slice(7))], defaults = clone(portalDefaults());
              const write = ([group, key], value) => { defaults[group] = { ...objectValue(defaults[group]), [key]: value }; };
              write(setting.path, on);
              if (setting.also && on) write(setting.also, true);
              changeSite(ed, { settings: { portal_defaults: defaults } });
            }
          }, kept);
        } else if (pick && pick.getAttribute('aria-checked') !== 'true') {
          const group = pick.parentElement, buttons = [...group.children];
          buttons.forEach((button) => button.setAttribute('aria-checked', String(button === pick)));
          group.style.setProperty('--at', buttons.indexOf(pick));
          hold(ed, tray, () => changeSite(ed, { settings: { portal_style: { ...portalStyle(), [pick.dataset.trayStyle]: pick.dataset.value } } }), kept);
        }
      });
      tray.el.addEventListener('keydown', (event) => {
        const pick = event.target.closest('[data-tray-style]');
        if (event.key === 'Enter' && event.target.matches('input')) event.target.blur();
        if (!pick || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        const next = event.key === 'ArrowRight' ? pick.nextElementSibling : pick.previousElementSibling;
        if (next) { event.preventDefault(); next.focus(); next.click(); }
      });
      tray.el.addEventListener('input', (event) => {
        const id = event.target.dataset?.trayInput, seo = objectValue(objectValue(ed.page).seo);
        if (!id || id === 'slug') return;
        if (id === 'seo_title') changePage(ed, { seo: { ...seo, title: event.target.value } });
        if (id === 'seo_description') changePage(ed, { seo: { ...seo, description: event.target.value } });
        tray.shown = trayHtml(ed);
      });
      // An address is only one when it is whole.
      tray.el.addEventListener('change', (event) => {
        if (event.target.dataset?.trayInput !== 'slug') return;
        const slug = slugify(event.target.value) || cleanText(objectValue(ed.page).slug);
        event.target.value = slug;
        if (slug !== cleanText(objectValue(ed.page).slug)) hold(ed, tray, () => changePage(ed, { slug }), kept);
      });
      tray.el.addEventListener('focusout', () => setTimeout(() => { if (tray.el.isConnected) drawTray(tray, ed); }, 0));
    }
    /** Makes a change the tray already shows: the words told to everyone else do not draw this one again. */
    function hold(ed, tray, change, kept){ ed.trays.delete(tray); try { kept(change); } finally { ed.trays.add(tray); } }

    // ------------------------------------------------------------------ publish
    async function publishPage(ed){
      if (ed.publishing || !openIs(ed) || ed.tab || ed.loading) return;
      ed.publishing = true;
      tell(ed);
      try {
        await flush(ed);
        if (ed.saver.state !== 'saved' || ed.settings.state !== 'saved') return;
        await inTurn(ed, async () => {
          const res = await api().pages.publish(orgId(), ed.siteId, ed.pageId, withRevision({}, ed.revision));
          const page = absorb(ed, res);
          if (!page.id) ed.page = { ...ed.page, published_version: Number(ed.page.published_version || 0) + 1 };
          ed.page.has_unpublished_changes = page.has_unpublished_changes === true;
          ed.versions = null;
        });
        showToast(webTitle(), wt('published_toast', 'Published'), true);
        void refreshSite(ed);
      } catch (error) {
        if (Number(error?.status) === 409) { showToast(webTitle(), wt('publish_changed', 'This page changed meanwhile. Look it over, then publish.'), false); ed.publishing = false; void takeDraft(ed); }
        else showToast(webTitle(), errorMessage(error, wt('publish_failed', 'Could not publish the page.')), false);
      } finally { ed.publishing = false; if (openIs(ed)) tell(ed); }
    }

    // ------------------------------------------------------------------ history
    function openDrawer(title, icon, { onClose } = {}){
      const back = document.createElement('div');
      back.className = 'fmwe-drawer-back';
      back.innerHTML = `<div class="fmwe-drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="fmwe-drawer-head"><strong><i class="fas ${esc(icon)}" aria-hidden="true"></i>${esc(title)}</strong>
          <button type="button" class="fmwe-icon-btn" data-drawer-close aria-label="${esc(wt('site_close', 'Close'))}" title="${esc(wt('site_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
        <div class="fmwe-drawer-body" data-drawer-body><div class="efr-wait" role="status"></div></div></div>`;
      document.body.appendChild(back);
      syncOnPrimaryVar(back);
      const key = (event) => { if (event.key === 'Escape' && !document.querySelector('.fmwe-modal-back')) { event.stopPropagation(); close(); } };
      const close = () => { document.removeEventListener('keydown', key, true); leaveScreen(back); onClose?.(); };
      document.addEventListener('keydown', key, true);
      back.addEventListener('mousedown', (event) => { if (event.target === back) close(); });
      back.querySelector('[data-drawer-close]').addEventListener('click', close);
      return { back, body: back.querySelector('[data-drawer-body]'), close };
    }
    async function openHistoryDrawer(ed){
      const { body, close } = openDrawer(wt('history_title', 'Version history'), 'fa-clock-rotate-left');
      try {
        ed.versions ||= arrayValue(((res) => res.versions || res.items)(await api().pages.versions(orgId(), ed.siteId, ed.pageId))).map(objectValue).sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
      } catch (error) { body.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_8459bc266435f5', 'Couldn’t load the history'), message: errorMessage(error, '') }); return; }
      if (!body.isConnected) return;
      if (!ed.versions.length) { body.innerHTML = stateHtml({ icon: 'fa-clock-rotate-left', title: wt('m_228d7f432a9708', 'No versions yet') }); return; }
      const live = Number(objectValue(ed.page).published_version || 0);
      body.innerHTML = ed.versions.map((v) => `
        <div class="fmwe-version-row" data-version-row="${esc(v.version)}">
          <div class="info"><strong>${esc(wt('version_n', 'Version {n}', { n: v.version }))}${Number(v.version) === live ? ` <span class="fmwe-chip live">${esc(wt('m_430a0cf632da94', 'Live'))}</span>` : ''}</strong>
            <small>${esc([formatDate(v.published_at), firstText(v.published_by_name)].filter(Boolean).join(' · '))}</small></div>
          <button type="button" class="fmwe-icon-btn" data-vh-view aria-label="${esc(wt('m_dc9e45a6bb3a6b', 'View this version'))}" title="${esc(wt('m_dc9e45a6bb3a6b', 'View this version'))}"><i class="fas fa-eye" aria-hidden="true"></i></button>
          <button type="button" class="fmwe-icon-btn" data-vh-restore aria-label="${esc(wt('m_08616cb653b89e', 'Restore to draft'))}" title="${esc(wt('restore_tip', 'Copy it into the draft; what is live stays until you publish'))}"><i class="fas fa-rotate-left" aria-hidden="true"></i></button>
        </div>`).join('');
      body.querySelectorAll('[data-version-row]').forEach((row) => {
        const version = Number(row.dataset.versionRow);
        row.querySelector('[data-vh-view]').addEventListener('click', () => viewVersion(ed, version));
        // No question first: it is one change on the page, and Undo takes it back.
        row.querySelector('[data-vh-restore]').addEventListener('click', async (event) => {
          event.currentTarget.disabled = true;
          try {
            await flush(ed);
            await inTurn(ed, () => api().pages.restore(orgId(), ed.siteId, ed.pageId, withRevision({ version }, ed.revision)));
            close();
            await takeDraft(ed);
            showToast(webTitle(), wt('restored_toast', 'Version {n} is in your draft.', { n: version }), true);
          } catch (error) { event.target.disabled = false; showToast(webTitle(), errorMessage(error, wt('restore_failed', 'Could not restore this version.')), false); }
        });
      });
    }
    async function viewVersion(ed, version){
      const modal = openModal(`<h2>${esc(wt('version_n', 'Version {n}', { n: version }))}</h2><div class="fmwe-version-preview" data-vv-stage><div class="efr-wait" role="status"></div></div>`, { className: 'wide' });
      const stage = modal.body.querySelector('[data-vv-stage]');
      try {
        const res = await api().pages.version(orgId(), ed.siteId, ed.pageId, version);
        const definition = objectValue(objectValue(res.version || res.page_version || res).definition);
        if (!isViewDefinition(definition)) throw new Error('This version has no stored definition.');
        stage.innerHTML = '';
        window.FMDocRenderer.render(stage, { document: clone(definition), mode: 'static', widgetData: {}, widgetContext: { preview: true }, themeContext: { branding: orgBranding(), overrides: themeVarOverrides() },
          mediaUrl: mediaUrlResolver(), scale: Math.min(1, Math.max(220, stage.clientWidth - 30) / designWidthPx()) });
      } catch (error) { stage.innerHTML = stateHtml({ icon: 'fa-triangle-exclamation', title: wt('m_05ae2c72e46837', 'Couldn’t load this version'), message: errorMessage(error, '') }); }
    }

    // ================================================= WHAT ONLY A WEB PAGE HAS IN THE SHARED EDITOR
    // The page templates (and the customer portal's), the widgets a website or the portal can hold. The palette, the
    // section strip and everything else are the shared visual editor's (libraries/visual-editor).

    /** Wrap sections in a throwaway view doc for card previews. */
    function templatePreviewDoc(sections){
      return VE().templatePreviewDoc(sections, designWidthPt());
    }

    // ---------------------------------------------------- template registry
    // WEB-ONLY: portal page templates. Built from the shared library's
    // generic node builders (tplSection/tplText/tplWidget).
    function portalTitleSection(title, subtitle, options = {}){
      const { tplSection, tplText } = VE().builders;
      const PRIMARY_VAR = VE().PRIMARY_VAR;
      const section = tplSection(firstText(options.name, title), numberValue(options.height) || 150, [
        tplText(title, { x: 48, y: 34, w: 620, h: 38, z: 1 }, { size_pt: 26, weight: 900, color: options.dark ? '#ffffff' : '#101828' }, { blockType: 'heading' }),
        tplText(subtitle, { x: 48, y: 82, w: 610, h: 42, z: 2 }, { size_pt: 12.5, color: options.dark ? 'rgba(255,255,255,.82)' : '#667085' })
      ], options.dark ? { fill: { type: 'solid', color: PRIMARY_VAR } } : { fill: { type: 'solid', color: '#ffffff' } });
      return section;
    }

    function tplWidgetWithCatalog(widgetId, frame, options = {}){
      return VE().builders.tplWidget(widgetId, frame, options, state.catalog);
    }

    function portalWidgetSection(name, height, widgetId, frame, config = {}, options = {}){
      const { tplSection } = VE().builders;
      const widgetNode = tplWidgetWithCatalog(widgetId, { x: frame.x ?? 48, y: frame.y ?? 28, w: frame.w ?? 624, h: frame.h ?? Math.max(100, height - 56), z: 1 }, { name, config });
      if (options.required) widgetNode.locks = { ...(widgetNode.locks || {}), delete: true };
      const section = tplSection(name, height, [widgetNode], options.style || { fill: { type: 'solid', color: '#ffffff' } });
      if (options.required) section.locks = { ...(section.locks || {}), delete: true };
      return section;
    }

    function portalWelcomeTemplate(){
      return [
        portalTitleSection('Welcome to your project portal', 'A personal message from our team, plus everything you need for the project ahead.', { dark: true, height: 170 }),
        portalWidgetSection('Welcome video', 430, 'doc.video', { x: 80, y: 34, w: 560, h: 360 }, { caption: (globalThis.PlatformLanguage?.text("web-editor","m_8c8aaa0bbf3560","We are glad you are here. Check back anytime for project updates.") ?? "We are glad you are here. Check back anytime for project updates.") }),
        portalTitleSection('We will keep you in the loop', 'Use the tabs above to follow appointments, photos, documents, proposals, and payments. Your project team will update this portal as work progresses.', { name: 'What to expect', height: 170 })
      ];
    }

    function portalTeamTemplate(){
      return [
        portalTitleSection('Meet your project team', 'The people responsible for keeping your work moving and your questions answered.', { dark: true, height: 160 }),
        portalWidgetSection('Meet the team', 470, 'portal.team', { h: 414 }, { title: '', source_mode: 'automatic', layout: 'cards', columns: 3, show_role: true, show_bio: true })
      ];
    }

    function portalPortfolioTemplate(){
      return [
        portalTitleSection('See the transformation', 'Compare progress and finished work with configurable before-and-after galleries.', { dark: true, height: 160 }),
        portalWidgetSection('Before and after', 500, 'portal.portfolio', { h: 444 }, { title: '', source_mode: 'automatic', layout: 'slider', limit: 6, show_labels: true, show_captions: true })
      ];
    }

    function portalActivityTemplate(){
      return [
        portalTitleSection('Project updates', 'A clear, customer-safe timeline of important work and milestones.', { dark: true, height: 160 }),
        portalWidgetSection('Project activity', 520, 'portal.activity_feed', { x: 100, w: 520, h: 464 }, { title: '', source_mode: 'automatic', layout: 'timeline', limit: 20, show_dates: true, show_details: true, newest_first: true })
      ];
    }

    function portalNearbyTemplate(){
      return [
        portalTitleSection('Work near you', 'Explore privacy-safe showcase projects completed in your area.', { dark: true, height: 160 }),
        portalWidgetSection('Nearby projects', 540, 'portal.nearby_jobs', { h: 484 }, { title: '', radius_miles: 10, limit: 8, layout: 'map_list', show_thumbnails: true })
      ];
    }

    /** Full registry: WEB page templates (+ portal page templates on the
     *  portal site) followed by the shared library's generic section
     *  templates. Used by the new-page modal, the chrome's Templates panel
     *  (via chromeTemplateGroups) and the __fmweTemplates test hook. */
    function templateRegistry(){
      if (!M() || !VE()) return [];
      const s = VE().sections(state.catalog);
      return [
        ...(isPortalSite() ? [
          { id: 'tpl_portal_welcome', kind: 'page', group: 'portal', name: 'Welcome video page', defaultTitle: 'Welcome', keywords: 'portal welcome video introduction message', build: portalWelcomeTemplate },
          { id: 'tpl_portal_team', kind: 'page', group: 'portal', name: 'Meet the team page', defaultTitle: 'Meet the Team', keywords: 'portal people users staff crew team', build: portalTeamTemplate },
          { id: 'tpl_portal_portfolio', kind: 'page', group: 'portal', name: 'Before & after portfolio', defaultTitle: 'Portfolio', keywords: 'portal portfolio gallery before after comparison', build: portalPortfolioTemplate },
          { id: 'tpl_portal_activity', kind: 'page', group: 'portal', name: 'Project updates page', defaultTitle: 'Project Updates', keywords: 'portal activity updates log timeline milestones', build: portalActivityTemplate },
          { id: 'tpl_portal_nearby', kind: 'page', group: 'portal', name: 'Nearby projects map', defaultTitle: 'Nearby Projects', keywords: 'portal map nearby jobs showcase locations', build: portalNearbyTemplate }
        ] : []),
        { id: 'tpl_page_landing', kind: 'page', group: 'pages', name: 'Landing page', defaultTitle: 'Landing Page', keywords: 'home marketing full', build: () => [s.hero(), s.services(), s.testimonial(), s.cta()] },
        { id: 'tpl_page_about', kind: 'page', group: 'pages', name: 'About page', defaultTitle: 'About', keywords: 'company story full', build: () => [s.about(), s.gallery(), s.cta()] },
        { id: 'tpl_page_contact', kind: 'page', group: 'pages', name: 'Contact page', defaultTitle: 'Contact', keywords: 'form questions full', build: () => [s.contact(), s.faq(), s.cta()] },
        ...VE().sectionTemplates(state.catalog)
      ];
    }

    /** Template groups for the shared chrome's Templates panel (adapter for
     *  chrome.templates.groups). Group ids/labels are unchanged so the
     *  persisted collapse state keeps working. */
    function chromeTemplateGroups(){
      const entries = templateRegistry();
      return [
        ...(isPortalSite() ? [{ id: 'portal', label: (globalThis.PlatformLanguage?.text("web-editor","m_c4fce6af9221db","Customer portal pages") ?? "Customer portal pages"), description: (globalThis.PlatformLanguage?.text("web-editor","m_5448860a146f64","Purpose-built portal layouts") ?? "Purpose-built portal layouts") }] : []),
        { id: 'pages', label: isPortalSite() ? 'General page layouts' : 'Page layouts', description: (globalThis.PlatformLanguage?.text("web-editor","m_6f9153b504fefe","Complete marketing-style pages") ?? "Complete marketing-style pages") },
        { id: 'sections', label: (globalThis.PlatformLanguage?.text("web-editor","m_6c6dbe9fc5a8cd","Reusable sections") ?? "Reusable sections"), description: (globalThis.PlatformLanguage?.text("web-editor","m_0e629ae9d4413d","Hero, CTA, gallery, contact and more") ?? "Hero, CTA, gallery, contact and more") }
      ].map((group) => ({ ...group, entries: entries.filter((entry) => entry.group === group.id) }));
    }

    /** Host-specific functional blocks for the shared visual-editor Widgets
     * tab. Public websites and customer portals deliberately expose different
     * catalogs while retaining identical insertion and drag behavior. */
    function websiteElementWidgets(){
      if (!VE()) return [];
      const EL = VE().previews;
      const W = tplWidgetWithCatalog;
      if (!isPortalSite()) {
        const forms = arrayValue(objectValue(state.catalog).lead_forms).map(objectValue).filter((form) => form.enabled !== false && cleanText(form.id));
        const formItems = forms.map((form) => {
          const kind = cleanText(form.kind).toLowerCase();
          const scheduling = kind === 'appointment';
          const estimate = kind === 'estimate';
          const name = firstText(form.name, scheduling ? 'Customer scheduling form' : (estimate ? 'Instant estimate' : 'Contact form'));
          return {
            id: `el_web_form_${cleanText(form.id).replace(/[^a-z0-9]+/gi, '_')}`,
            name,
            icon: scheduling ? 'fa-calendar-check' : (estimate ? 'fa-calculator' : 'fa-address-card'),
            preview: EL.leadForm,
            span: 2,
            build: () => W('web.lead_form', { w: 520, h: scheduling ? 400 : 320 }, { name, config: { form_id: cleanText(form.id) } })
          };
        });
        const otherPages = regularPages().filter((page) => cleanText(page.id) !== cleanText(state.pageId));
        const embedDef = arrayValue(objectValue(state.catalog).widgets).find((widget) => cleanText(objectValue(widget).id) === 'web.page_embed');
        if (embedDef) {
          const options = otherPages.map((page) => [cleanText(page.id), firstText(page.title, 'Untitled page')]);
          const field = arrayValue(embedDef.configPanel).find((entry) => cleanText(objectValue(entry).key) === 'page_id');
          if (field) field.options = options;
          embedDef.defaults = { ...objectValue(embedDef.defaults), config: { ...objectValue(objectValue(embedDef.defaults).config), page_id: options[0]?.[0] || '' } };
        }
        const embedItem = otherPages.length ? [{
          id: 'el_web_page_embed',
          name: 'Embedded page section',
          icon: 'fa-window-restore',
          preview: EL.secTall,
          span: 2,
          section: true,
          build: () => {
            const target = otherPages[0];
            const title = firstText(target.title, 'Embedded page');
            return VE().builders.tplSection(`Embedded: ${title}`, 360, [
              W('web.page_embed', { x: 0, y: 0, w: designWidthPt(), h: 360, z: 1 }, {
                name: `Embedded: ${title}`,
                config: { page_id: cleanText(target.id) }
              })
            ]);
          }
        }] : [];
        return formItems.concat(embedItem);
      }
      return [
        { id: 'el_portal_header', name: 'Project header', icon: 'fa-house-chimney', preview: EL.secShort, build: () => W('portal.project_header', { w: 560, h: 120 }, { name: 'Project header' }) },
        { id: 'el_portal_steps', name: 'Next steps', icon: 'fa-list-check', preview: EL.leadForm, build: () => W('portal.next_steps', { w: 360, h: 260 }, { name: 'Next steps' }) },
        { id: 'el_portal_visit', name: 'Next visit', icon: 'fa-calendar-day', preview: EL.secTall, build: () => W('portal.next_appointment', { w: 360, h: 220 }, { name: 'Next visit' }) },
        { id: 'el_portal_photos', name: 'Recent photos', icon: 'fa-images', preview: EL.photoGrid, build: () => W('portal.photo_strip', { w: 560, h: 180 }, { name: 'Recent photos' }) },
        { id: 'el_portal_activity', name: 'Project updates', icon: 'fa-timeline', preview: EL.leadForm, build: () => W('portal.activity_feed', { w: 520, h: 360 }, { name: 'Project updates' }) },
        { id: 'el_portal_team', name: 'Meet the team', icon: 'fa-users', preview: EL.photoGrid, build: () => W('portal.team', { w: 560, h: 320 }, { name: 'Meet the team' }) },
        { id: 'el_portal_portfolio', name: 'Before & after', icon: 'fa-images', preview: EL.photoGrid, build: () => W('portal.portfolio', { w: 560, h: 380 }, { name: 'Before & after' }) },
        { id: 'el_portal_video', name: 'Welcome video', icon: 'fa-circle-play', preview: EL.video, build: () => W('portal.welcome_video', { w: 560, h: 340 }, { name: 'Welcome video' }) },
        { id: 'el_portal_nearby', name: 'Nearby projects', icon: 'fa-map-location-dot', preview: EL.secTall, build: () => W('portal.nearby_jobs', { w: 560, h: 440 }, { name: 'Nearby projects' }) }
      ];
    }

    function regularPages(){
      return state.pages.filter((p) => (cleanText(p.role) || 'page') === 'page');
    }

    // ---------------------------------------------------------------- boot
    const initialSite = routeValue('site'), initialPage = routeValue('page');
    if (routeValue('domainSettings') === 'domains') { state.view = 'domains'; renderDomains(); }
    else if (initialSite && initialPage) {
      state.siteId = initialSite;
      const tab = routeValue('view');
      gotoEditor(initialPage, ['list', 'grid'].includes(tab) ? '' : tab);
    }
    else if (initialSite) gotoSite(initialSite);
    else if (portalSection || cleanText(embed.start) === 'portal') void openPortalSite();
    else void loadSites();

    return {
      // Templates' New is always a new website; an open site has its own New page.
      create(){ if (showsSites()) openNewSiteModal(); },
      /** The open site's New page dialog (Templates' New workspace could not open). */
      newPageDialog(){ if (['site', 'editor'].includes(state.view) && cleanText(state.siteId)) openNewPageModal(); },
      // Templates' New picker beside the assistant (studio.js openMaker, GP-707): what New would make here, as
      // [{ id, label, note, icon }] (none: New opens its dialog), and making one by its id, named `name` or its default.
      // `{ kind: 'page' }`: a page of the open site (its New page button), wherever Templates' New would make a website.
      async makeOptions({ kind = '' } = {}){
        if (kind === 'page' && ['site', 'editor'].includes(state.view) && cleanText(state.siteId)) {
          await loadCatalog(state.siteId);
          return [
            ...templateRegistry().filter((entry) => entry.kind === 'page').map((entry) => ({ id: entry.id, label: entry.name, icon: entry.group === 'portal' ? 'fa-address-card' : 'fa-file-lines' })),
            { id: 'blank', label: wt('make_blank_page', 'Blank page'), icon: 'fa-file' }
          ];
        }
        return showsSites() ? [{ id: 'website', label: wt('make_website', 'Website'), icon: 'fa-globe' }] : [];
      },
      // `thread`: the picker's conversation, which the new page's workspace goes on in.
      async make(id, name, { thread = '' } = {}){
        state.carryThread = cleanText(thread);
        try {
          if (cleanText(id) === 'website') { await createSite(firstText(name, wt('list_new_website', 'New website')), { openHome: true }); return; }
          const entry = templateRegistry().find((item) => item.kind === 'page' && item.id === cleanText(id)) || null;
          const title = firstText(name, entry?.defaultTitle, entry?.name, wt('site_new_page', 'New page'));
          await createPage({ title, slug: slugify(title), entry });
        } catch (error) { state.carryThread = ''; throw error; }
      },
      /** One page of a site in its editor; `thread` goes on there (the assistant made it in Templates' New). */
      async openPage({ siteId, pageId, thread = '' }){
        state.siteId = cleanText(siteId);
        await loadSite(state.siteId, { silent: true });
        if (state.destroyed) return;
        state.carryThread = cleanText(thread);
        gotoEditor(pageId);
      },
      setActive(active){
        state.active = active !== false;
        if (!state.active) { releaseEditorSidebar(); if (state.ed) void flush(state.ed); return; }
        if (state.destroyed) return;
        if (state.view === 'editor') requestEditorSidebar();
        else if (state.view === 'sites' && state.sites !== null) loadSites({ silent: true });
        else if (state.view === 'site' && state.site) loadSite(state.siteId, { silent: true });
        else if (state.view === 'domains') renderDomains();
      },
      update(){},
      destroy(){
        releaseEditorSidebar();
        destroyEditor();
        state.destroyed = true;
        window.removeEventListener('message', onPortalSample);
        destroyThumbs();
        root.innerHTML = '';
        markEditorOpen(root, false);
      }
    };
  }

  // Not a tab: Templates loads these files through this service when Websites first opens.
  runtime.registerApp({
    id: 'templates.websites',
    kind: 'service',
    surfaces: ['service'],
    title: (globalThis.PlatformLanguage?.text("web-editor","websites_title","Websites") ?? "Websites"),
    mount: (context = {}) => mountWebEditor(context)
  });
})();
