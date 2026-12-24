/* public/libraries/apps/documents/studio.js
 * Template Studio — the portal tab where org admins design the templates the
 * platform issues from: documents, workflows, themes and marketing folders.
 * Its header is the shared app header (AppChrome.header): icon and title top
 * left, the sections as the shared tab strip, tools on the right.
 *
 * Sections include:
 *   - Templates: versioned DocModel templates grouped by document type,
 *     edited full-page in FMDocEditor's "designer" profile, with a simple
 *     param/output schema editor. Draft saves via templates.patch; Publish
 *     via templates.publish { definition, expected_version }.
 *   - Themes: cards with each theme's own page (documents/thumbnails.ts);
 *     token editors (colors/fonts/spacing) with a live sample-render
 *     preview via FMDocRenderer; saved/published through the themes API.
 *
 * Registered as runtime app id "documents.studio" (portalTabId
 * "documents_studio" — manifest-declared). See docs/document-engine-contracts.md.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
  function documentModuleUrl(file){
    const source = new URL(SCRIPT_URL || '/libraries/apps/documents/studio.js', window.location.href);
    const url = new URL(file, source);
    url.search = source.search;
    return url.href;
  }
  /** Marketing's own file has no version of its own in the address: studio.js's would name an older copy of it. */
  // The sections the studio's route names (folders are 'folder' plus studioFolder).
  const STUDIO_SECTIONS = ['templates', 'workflows', 'themes', 'websites', 'forms', 'portal', 'brand-kit', 'settings'];
  // The web editor's own route keys (apps/web-editor/app.js ROUTE_KEYS), cleared on a change of section.
  const WEB_ROUTE_CLEAR = { webSite: null, webPage: null, webView: null, webDomains: null };
  const marketingModule = () => import(new URL('./marketing.js', new URL(SCRIPT_URL || '/libraries/apps/documents/studio.js', window.location.href)).href);

  // ------------------------------------------------------------- utilities
  // The template being edited, and what the studio's other editors share with it (template-editor.js).
  const TE = window.FirstMateTemplateEditor;
  const { blankDefinition, openModal, pickDocumentMedia, transcribeDocumentDictation, editorActor } = TE;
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
  function timeAgo(value){
    const time = new Date(value || 0).getTime();
    if (!time) return '';
    const diff = Date.now() - time;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
    return new Date(time).toLocaleDateString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function ensureStyles(){
    const existing = document.getElementById('fmdx-documents-css');
    const link = existing || document.createElement('link');
    link.id = 'fmdx-documents-css';
    link.rel = 'stylesheet';
    try {
      const href = new URL('documents.css', SCRIPT_URL || window.location.href);
      // documents.css takes this script's ?v (portalAssetVersion hashes studio.js alone), so a release that changes
      // only the stylesheet reaches browsers when studio.js changes too.
      if (SCRIPT_URL.includes('?')) href.search = SCRIPT_URL.slice(SCRIPT_URL.indexOf('?'));
      link.href = href.toString();
    } catch (e) {
      link.href = '/libraries/apps/documents/documents.css';
    }
    if (!existing) document.head.appendChild(link);
  }

  // ------------------------------------------------ readable on-primary text
  // Same approach as apps/documents/project.js (ported from
  // customer_portal.js): publish --fmdx-on-primary so primary-button text
  // stays readable when the org primary is a light color.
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
        styles.getPropertyValue('--primary'),
        styles.getPropertyValue('--fm-primary'),
        branding?.colors?.primary,
        branding?.primary,
        '#d93025'
      );
      document.documentElement.style.setProperty('--fmdx-on-primary', readableOnColor(primary));
    } catch (e) { /* keep the CSS #fff fallback */ }
  }

  // ------------------------------------------------ theme preview cards (§5)
  // Same card visuals as the project editor's theme picker; the shared CSS
  // lives in documents.css (.fmdx-theme-card / .fmdx-theme-thumb).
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
      const fill = firstText(objectValue(objectValue(node.style).fill).color, 'var(--fm-primary,var(--primary,#d93025))');
      let clip = '';
      if (cleanText(objectValue(node.props).shape) === 'polygon') {
        const pts = arrayValue(objectValue(node.props).points)
          .map((p) => `${((Number(objectValue(p).x) || 0) * 100).toFixed(1)}% ${((Number(objectValue(p).y) || 0) * 100).toFixed(1)}%`)
          .join(',');
        if (pts) clip = `clip-path:polygon(${pts});`;
      }
      return `<i style="left:${left.toFixed(1)}%;top:${top.toFixed(1)}%;width:${w.toFixed(1)}%;height:${h.toFixed(1)}%;background:${esc(fill)};${clip}"></i>`;
    }).join('');
    // The design's real margins (widened to clear its artwork), as documents are laid out.
    const inset = window.FMDocModel?.themePageLayout
      ? window.FMDocModel.themePageLayout(def, { role: cleanText(objectValue(master?.match).role) === 'cover' ? 'cover' : 'body' }, null).margins
      : objectValue(master?.content_inset);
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
            <i style="background:var(--fm-primary,var(--primary,#d93025))" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_2436076ece8629","Primary") ?? "Primary")}"></i>
            <i style="background:var(--fm-accent,var(--secondary,#202124))" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_12ab6737efe605","Accent") ?? "Accent")}"></i>
            <i style="background:var(--fm-text,#111827)" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_124287f184b88b","Text") ?? "Text")}"></i>
          </span>
        </span>
      </button>`;
  }

  const TYPE_ICONS = {
    proposal: 'fa-file-signature', invoice: 'fa-file-invoice-dollar', change_order: 'fa-file-contract',
    contract: 'fa-file-pen', work_order: 'fa-clipboard-list', receipt: 'fa-receipt', generic: 'fa-file-lines'
  };

  // Folder item kinds (Marketing + custom folder tabs).
  const ITEM_TYPE_META = {
    media: { icon: 'fa-image', label: (globalThis.PlatformLanguage?.text("documents","m_49e775f365e4e6","Media") ?? "Media") },
    file: { icon: 'fa-file-arrow-up', label: (globalThis.PlatformLanguage?.text("documents","m_fa09b3f3085cdc","File") ?? "File") },
    document: { icon: 'fa-file-lines', label: (globalThis.PlatformLanguage?.text("documents","m_9c9b98b1f4e8c9","Document") ?? "Document") },
    visual_document: { icon: 'fa-object-group', label: (globalThis.PlatformLanguage?.text("documents","m_61a718221ec5f8","Visual document") ?? "Visual document") }
  };
  function typeLabel(id, catalogTypes){
    const key = cleanText(id).toLowerCase();
    const catalogType = arrayValue(catalogTypes).find((t) => cleanText(t.id || t.type) === key);
    return firstText(catalogType?.label, key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), 'Document');
  }
  function typeIcon(id, catalogTypes){
    const key = cleanText(id).toLowerCase();
    const catalogType = arrayValue(catalogTypes).find((t) => cleanText(t.id || t.type) === key);
    return firstText(catalogType?.icon, TYPE_ICONS[key], TYPE_ICONS.generic);
  }
  function statusChip(status){
    const key = cleanText(status).toLowerCase() || 'draft';
    const labels = { draft: 'Draft', active: 'Active', archived: 'Archived' };
    return `<span class="fmdx-chip ${esc(key)}">${esc(labels[key] || key)}</span>`;
  }

  function defaultThemeDefinition(){
    const primary = studioBrandColor('primary');
    const secondary = studioBrandColor('secondary');
    return {
      tokens: {
        colors: {
          primary: { from: 'org.branding.colors.primary', fallback: primary },
          secondary: { from: 'org.branding.colors.secondary', fallback: secondary },
          accent: { from: 'org.branding.colors.secondary', fallback: secondary },
          text: '#111827'
        },
        fonts: { display: 'Montserrat', body: 'Inter' },
        spacing: { gap_pt: 12 }
      },
      type_styles: {},
      // One default page design; its margins are the theme's page layout (FMDocModel.themePageLayout).
      page_masters: [{ id: 'm_default', name: 'Default page', match: { role: '*' }, chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 } }],
      widget_skins: {}
    };
  }
  function tokenColor(token, fallback){
    if (typeof token === 'string') return token || fallback;
    return firstText(objectValue(token).fallback, fallback);
  }
  function studioBrandColor(kind = 'primary'){
    try {
      const theme = window.Portal?.currentTheme || {};
      const css = getComputedStyle(document.documentElement);
      return firstText(css.getPropertyValue(`--${kind}`), theme[kind], kind === 'primary' ? '#d93025' : '#202124');
    } catch (e) { return kind === 'primary' ? '#d93025' : '#202124'; }
  }

  // =========================================================================
  function mountStudio(context = {}){
    ensureStyles();
    const root = context.roots?.main || context.panelRoot || context.root;
    if (!root) return { destroy(){} };

    // Readable text on primary buttons (see documents.css --fmdx-on-primary).
    syncOnPrimaryVar(root);

    // Embedded (FM-614, the document setup's Advanced): params.embed = { templateId, onClose } opens that one template
    // in the editor, with no list, route or portal sidebar of its own. Its back arrow returns to the host, publishing
    // what was changed first, and onClose({ template, published }) says whether a version was published there.
    const embed = objectValue(objectValue(context.params).embed);
    const embedded = !!cleanText(embed.templateId);
    // Communications › Call scripts (params.embed = { collection: 'call_script' }): this same workflows list and editor,
    // with only call scripts in it (comms/calls/script-workflows.ts). The host draws the page's header; there is no
    // route, no other section and no Documents switch to check: whoever may edit flows edits call scripts. An open
    // script has the host's whole space, as a workspace has Templates' (GP-708): embed.onEditing(open) says when the
    // host's header goes and comes back.
    const scriptsOnly = cleanText(embed.collection) === 'call_script';
    const purpose = scriptsOnly ? { purpose: 'call_script' } : {};
    const st = (key, fallback) => globalThis.PlatformLanguage?.text('documents', key, fallback) ?? fallback;
    const toastTitle = () => scriptsOnly ? st('call_scripts_title', 'Call scripts') : (globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates");
    let embedVersion = 0;

    const state = {
      destroyed: false,
      active: true,
      sidebarCompactRelease: null,
      tab: scriptsOnly ? 'workflows' : 'templates', // 'templates' | 'workflows' | 'themes' | 'websites' | 'forms' | 'portal' | 'brand-kit' | 'folder:<id>'
      brandKit: null,
      web: null,                     // the web editor shown in Websites or Portal: { section, body, host, handle }
      forms: null,                   // the Forms library shown in Forms (GP-728): { body, host, handle }
      formsOpen: '',                 // a form the route asked for (studioDocument form:<id>), opened when Forms mounts
      view: 'list',                  // 'list' | 'make' | 'template' | 'workflow' | 'theme' | 'folder_item' | 'form'
      workflows: null,
      // folders (Marketing + custom tabs) and their items
      folders: null,
      folderItems: {},               // folderId -> items array (definition omitted)
      folderItem: null,              // item open in the folder-item editor
      folderItemDef: null,
      folderItemDirty: false,
      folderItemSaving: false,
      folderItemQueued: false,
      folderItemSaveTimer: 0,
      folderItemOpenToken: 0,
      folderItemHeader: null,
      itemEditorHandle: null,
      folderItemAgent: null,
      pendingFolderItemAgentTask: null,
      // workflow editor
      workflow: null,
      workflowDef: null,
      workflowDirty: false,
      workflowEditorHandle: null,    // FMWorkflowEditor (thin FMVisualEditor wrapper)
      workflowAgent: null,           // FMDocAgentPanel handle
      workflowDraftPending: false,   // a workflow's or call script's draft changed since it was last saved (GP-706, GP-709)
      scriptWorkspace: null,         // the workflow or call script workspace: null not opened yet, false unavailable, else its token
      scriptWidgetEl: null,          // where the workspace draws the workflow's editor
      catalog: null,
      templates: null,
      themes: null,
      loading: false,
      loadError: null,
      listLoadToken: 0,
      listRetryTimer: 0,
      listRetryAttempt: 0,
      filters: {},                   // what each list shows (filterOf): search, types, tags, archived; everything at first
      filed: null,                   // the organization's document types, in their order, and which template is under which
      docSettings: null,             // the document settings: the organization's pinned templates
      tagNames: null,                // the tags' names, read when something in a list has a tag
      listTools: null,               // the mounted slot: search and Shown
      versions: null,                // the open version history (version-history.js)
      // template editor
      template: null,
      pendingAgentBrief: null,       // "Describe it" kickoff from the New modals
      maker: null,                   // New's workspace (openMaker, GP-707): what to make, beside the agent
      carryThread: '',               // the conversation New's workspace hands to the editor it opens (GP-707)
      templateEditor: null,          // the open template workspace (renderTemplateEditor): its flow, store and editor
      // theme editor
      theme: null,
      themeEditor: null              // the open theme workspace (renderThemeEditor): its flow, store and widgets
    };

    const orgId = () => firstText(context.orgId, window.Portal?.cfg?.userOrgId, window.__APP?.userOrgId, window.__APP?.orgId);
    const api = () => window.DocumentsAPI;
    const folderItemTopbarOwner = `documents.studio.folder-item.${context.instanceId || 'main'}`;

    /** Workflows are offered: Documents' workflow authoring, or always among call scripts (the server checks who edits). */
    function canWorkflows(){ return scriptsOnly || capabilityEnabled('documents.workflow_authoring'); }

    function capabilityEnabled(key){
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null;
      if (caps?.effective_by_key && Object.prototype.hasOwnProperty.call(caps.effective_by_key, key)) return caps.effective_by_key[key] === true;
      const catalogCaps = objectValue(state.catalog?.capabilities);
      return catalogCaps[key] === true;
    }

    function studioRouteForTab(tab, extra = {}){
      const value = cleanText(tab);
      const folderId = value.startsWith('folder:') ? value.slice('folder:'.length) : '';
      return {
        studioSection: folderId ? 'folder' : (STUDIO_SECTIONS.includes(value) ? value : 'templates'),
        studioFolder: folderId || null,
        studioDocument: null,
        ...WEB_ROUTE_CLEAR,
        ...extra
      };
    }

    function writeStudioRoute(tab, extra = {}, options = {}){
      const navigation = window.Portal?.navigation;
      if (!navigation || navigation.applying) return;
      const patch = studioRouteForTab(tab, extra);
      const method = options.replace ? 'replace' : 'push';
      navigation[method]?.(patch, {
        source: options.source || 'documents-studio',
        ownedKeys: ['studioSection', 'studioFolder', 'studioDocument', ...Object.keys(WEB_ROUTE_CLEAR)]
      });
    }

    // Websites and Portal: the web editor (apps/web-editor/app.js), loaded when one of them first opens. Websites are
    // their own switch (apps.web_editor) under Templates; Portal is the customer-portal site's pages.
    // Desktop only, as the Web Editor tab was: the page editor needs a desktop.
    const webSectionOn = (section) => runtime.device?.()?.type !== 'mobile' && capabilityEnabled('apps.web_editor') && (section === 'websites'
      ? capabilityEnabled('web_editor.public_sites')
      : capabilityEnabled('web_editor.portal_pages') && capabilityEnabled('platform.customer_portal'));

    function destroyWebSection(){
      const web = state.web;
      state.web = null;
      if (!web) return;
      try { web.handle?.destroy?.(); } catch (error) { console.warn('Could not close the web editor', error); }
      web.body?.classList.remove('fmdx-body-web');
      root.querySelector(':scope > [data-studio-lists]')?.removeAttribute('data-web-editing');
    }

    function renderWebSection(body, section){
      const open = state.web;
      if (open && open.section === section && open.body === body && body.contains(open.host)) return;
      destroyWebSection();
      body.classList.add('fmdx-body-web');
      body.innerHTML = `<div class="fmdx-web-host"><div class="fmdx-state"><div class="fmdx-spinner"></div></div></div>`;
      const web = state.web = { section, body, host: body.firstElementChild, handle: null };
      const shell = root.querySelector(':scope > [data-studio-lists]');
      // Through the runtime, by the service's id: it loads the editor's files (manifest templates.websites) once.
      // While a page is open the studio's header hides (documents.css [data-web-editing]).
      Promise.resolve(runtime.prepare?.('templates.websites')).then((app) => {
        if (state.web !== web || state.destroyed) return;
        if (typeof app?.mount !== 'function') throw new Error('The website editor did not load.');
        web.host.innerHTML = '';
        web.handle = app.mount({
          ...context,
          root: web.host,
          panelRoot: web.host,
          roots: { main: web.host },
          // A page opens as the page workspace, with the same agentic player as a template or a theme.
          // A site's New page asks in New's workspace too (GP-707): false when it cannot open, so the dialog opens instead.
          embed: { section, agentic: agenticPlayer, onNewPage: () => { if (state.maker) return true; void openMaker(section, { kind: 'page' }); return true; }, onView: (view) => shell?.toggleAttribute('data-web-editing', view === 'editor') }
        });
      }).catch((error) => {
        if (state.web !== web) return;
        web.host.innerHTML = `<div class="fmdx-state"><strong>${esc(errorMessage(error, 'Could not load.'))}</strong><button type="button" class="fmdx-btn" data-web-retry><i class="fas fa-rotate-right"></i></button></div>`;
        web.host.querySelector('[data-web-retry]')?.addEventListener('click', () => { destroyWebSection(); renderWebSection(body, section); });
      });
    }

    // Forms (GP-728): the organization's website forms, call scripts and staff workflows, the one Forms and Workflows
    // library (libraries/apps/settings/forms.js, which was Settings › Forms and Workflows) drawn as Templates' tiles
    // (`look: 'templates'`). New here asks in New's workspace like every section (its makeOptions); a form's builder opens
    // in Templates' editor space (`workspace`), as a template does. Who sees it is who saw it in Settings: company
    // settings and the website form switches; the server checks every read and write. Null while the switches or the
    // session are not read yet (a link straight to Forms waits for them, fm:capabilities:updated, rather than leaving).
    const formsSectionOn = () => {
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null;
      const mayUse = window.Portal?.util?.mayUse;
      const allowed = typeof mayUse === 'function' ? mayUse('manage_company_settings') : true;
      if (!caps?.effective_by_key || allowed === null) return null;
      return allowed === true
        && capabilityEnabled('platform.website_embed_import')
        && ['contact_form', 'appointment_form', 'instant_estimate'].some((key) => capabilityEnabled(`lead_forms.${key}`));
    };

    function destroyFormsSection(){
      const forms = state.forms;
      state.forms = null;
      if (!forms) return;
      try { forms.handle?.destroy?.(); } catch (error) { console.warn('Could not close forms', error); }
    }

    /** Templates' editor space for a form's builder: over the lists, the portal's sidebar compact, as a template's. */
    function formWorkspace(){
      const lists = root.querySelector(':scope > [data-studio-lists]');
      lists?.style.setProperty('display', 'none');
      const host = document.createElement('div');
      host.className = 'fmdx-shell';
      host.dataset.studioForm = '';
      host.innerHTML = '<div class="fmdx-studio-editor fmdx-form-workspace"><div class="fmdx-form-workspace-body"></div></div>';
      root.append(host);
      state.view = 'form';
      requestEditorSidebar();
      return {
        body: host.querySelector('.fmdx-form-workspace-body'),
        close(){
          host.remove();
          if (state.view !== 'form') return;
          state.view = 'list';
          lists?.style.removeProperty('display');
          releaseEditorSidebar();
        }
      };
    }

    function renderFormsSection(body){
      const open = state.forms;
      if (open && open.body === body && body.contains(open.host)) return;
      destroyFormsSection();
      body.innerHTML = `<div class="fmdx-forms-host"><div class="fmdx-state"><div class="fmdx-spinner"></div></div></div>`;
      const forms = state.forms = { body, host: body.firstElementChild, handle: null };
      Promise.resolve(window.FirstMateFormsSettings?.mount ? window.FirstMateFormsSettings : window.FirstMateEmbeddableApps?.need?.('FirstMateFormsSettings')).then((library) => {
        if (state.forms !== forms || state.destroyed) return;
        if (typeof library?.mount !== 'function') throw new Error('Forms could not be loaded.');
        const css = getComputedStyle(document.documentElement);
        const primary = cleanText(css.getPropertyValue('--primary-readable')) || cleanText(css.getPropertyValue('--primary'));
        const initialFormId = state.formsOpen;
        state.formsOpen = '';
        forms.handle = library.mount(forms.host, {
          orgId: orgId(),
          branchId: cleanText(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId) || 'default',
          look: 'templates',
          initialFormId,
          branding: { primary: /^#[0-9a-f]{6}$/i.test(primary) ? primary : '' },
          showToast: (title, message, ok = true) => showToast(title, message, ok),
          confirm: (message, options) => window.PlatformUI?.confirm ? window.PlatformUI.confirm(message, options) : Promise.resolve(window.confirm(message)),
          menu: (trigger, items) => openFloatingMenu(trigger, items),
          workspace: () => formWorkspace(),
          openProject: window.FirstMateProjectWindows?.open ? (projectId) => window.FirstMateProjectWindows.open(projectId) : null,
          onNavigate: (formId) => { if (state.tab === 'forms') writeStudioRoute('forms', formId ? { studioDocument: `form:${formId}` } : {}, { source: 'documents-studio-forms' }); }
        });
      }).catch((error) => {
        if (state.forms !== forms) return;
        forms.host.innerHTML = `<div class="fmdx-state"><strong>${esc(errorMessage(error, 'Could not load.'))}</strong><button type="button" class="fmdx-btn" data-forms-retry><i class="fas fa-rotate-right"></i></button></div>`;
        forms.host.querySelector('[data-forms-retry]')?.addEventListener('click', () => { destroyFormsSection(); renderFormsSection(body); });
      });
    }

    function requestEditorSidebar(){
      if (embedded || state.active === false || state.sidebarCompactRelease) return;
      const release = window.Portal?.sidebarMode?.requestCompact?.('documents.studio.editor');
      if (typeof release === 'function') state.sidebarCompactRelease = release;
    }

    function releaseEditorSidebar(){
      const release = state.sidebarCompactRelease;
      state.sidebarCompactRelease = null;
      try {
        if (release) release();
        else window.Portal?.sidebarMode?.releaseCompact?.('documents.studio.editor');
      } catch (error) { console.warn('Could not restore the portal sidebar', error); }
    }

    // ------------------------------------------------------------- loading
    async function loadCatalog(){
      if (state.catalog) return state.catalog;
      try {
        const res = await api().catalog.get(orgId(), purpose);
        const data = objectValue(res.catalog) && Object.keys(objectValue(res.catalog)).length ? res.catalog : res;
        state.catalog = {
          widgets: arrayValue(data.widgets),
          types: arrayValue(data.types),
          themes: arrayValue(data.themes),
          fonts: arrayValue(data.fonts),
          itemKinds: arrayValue(data.item_kinds),
          sources: arrayValue(data.sources),
          capabilities: objectValue(data.capabilities)
        };
      } catch (error) {
        state.catalog = { widgets: [], types: [], themes: arrayValue(state.themes), fonts: [], itemKinds: [], sources: [], capabilities: {} };
        console.warn('Documents catalog unavailable', error);
      }
      return state.catalog;
    }

    const MARKETING_FOLDER_ID = 'docfld_marketing';

    function completeFolderResponse(response){
      const payload = objectValue(response);
      const folders = arrayValue(payload.folders || payload.items).map(objectValue);
      const declaredCount = Number(payload.count);
      if (Number.isFinite(declaredCount) && declaredCount !== folders.length) {
        throw new Error(`Incomplete folder response (${folders.length} of ${declaredCount})`);
      }
      const hasMarketing = folders.some((folder) => (
        cleanText(folder.id) === MARKETING_FOLDER_ID
        || cleanText(folder.key).toLowerCase() === 'marketing'
      ));
      if (!hasMarketing) throw new Error('Incomplete folder response (Marketing is missing)');
      return folders;
    }

    async function loadCompleteFolderList(){
      if (!api()?.folders?.list) throw new Error('The document folder service is unavailable.');
      let lastError = null;
      // The API seeds Marketing before listing. A response without it is an
      // incomplete startup response, never an authoritative empty folder list.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return completeFolderResponse(await api().folders.list(orgId()));
        } catch (error) {
          lastError = error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 100 * Math.pow(2, attempt)));
        }
      }
      throw lastError || new Error('Could not load document folders.');
    }

    function scheduleListRetry(){
      if (state.destroyed || state.listRetryTimer) return;
      const delay = Math.min(5000, 250 * Math.pow(2, Math.min(state.listRetryAttempt, 5)));
      state.listRetryAttempt += 1;
      state.listRetryTimer = window.setTimeout(() => {
        state.listRetryTimer = 0;
        if (!state.destroyed && state.active && state.view === 'list') loadLists();
      }, delay);
    }

    async function loadLists(){
      if (!api()) { state.loadError = { missing: true }; render(); return; }
      const loadToken = ++state.listLoadToken;
      if (state.listRetryTimer) {
        clearTimeout(state.listRetryTimer);
        state.listRetryTimer = 0;
      }
      state.loading = true;
      render();
      if (scriptsOnly) { await loadCallScripts(loadToken); return; }
      try {
        let themeLoadError = null;
        const [tplRes, themeRes, workflowRes, folders, filed, docSettings] = await Promise.all([
          api().templates.list(orgId()),
          api().themes.list(orgId()).catch((error) => { themeLoadError = error; return null; }),
          api().workflows.list(orgId()).catch(() => ({ workflows: [] })),
          loadCompleteFolderList(),
          Promise.resolve(api().documents?.types?.(orgId())).catch(() => null),
          Promise.resolve(api().documents?.settings?.(orgId())).catch(() => null),
          // An archived list that is on screen is read again with the rest.
          ...Object.keys(FILTERED).filter((kind) => filterOf(kind).archived).map(loadArchived)
        ]);
        // Mount and activation can legitimately overlap. Only the newest
        // request may publish its snapshot; an older response must never erase
        // folders returned by a newer one.
        if (loadToken !== state.listLoadToken || state.destroyed) return;
        state.departmentContext = objectValue(tplRes.department_context);
        state.templates = arrayValue(tplRes.templates || tplRes.items).map(objectValue);
        if (filed) state.filed = filed;
        if (docSettings) state.docSettings = docSettings;
        if (themeRes) state.themes = arrayValue(themeRes.themes || themeRes.items).map(objectValue);
        else {
          const catalog = await loadCatalog();
          state.themes = arrayValue(catalog?.themes).map(objectValue);
          console.warn('Theme list unavailable; using the document catalog fallback', themeLoadError);
        }
        state.workflows = arrayValue(workflowRes.workflows || workflowRes.items).map(objectValue);
        if (Array.isArray(workflowRes.icon_choices)) state.workflowIconChoices = workflowRes.icon_choices;
        state.folders = folders;
        state.loadError = null;
        state.listRetryAttempt = 0;
      } catch (error) {
        if (loadToken !== state.listLoadToken || state.destroyed) return;
        state.loadError = error;
        state.templates = state.templates || [];
        state.themes = state.themes || [];
        scheduleListRetry();
      } finally {
        if (loadToken !== state.listLoadToken || state.destroyed) return;
        state.loading = false;
        render();
        refreshVersions();
      }
    }

    /** Call scripts only: the organization's call scripts, and whether this person may edit them. */
    async function loadCallScripts(loadToken){
      try {
        const res = objectValue(await api().workflows.list(orgId(), purpose));
        if (loadToken !== state.listLoadToken || state.destroyed) return;
        state.templates = []; state.themes = []; state.folders = [];
        state.workflows = arrayValue(res.workflows || res.items).map(objectValue);
        if (Array.isArray(res.icon_choices)) state.workflowIconChoices = res.icon_choices;
        state.canEditScripts = res.can_edit !== false;
        state.loadError = null;
        state.listRetryAttempt = 0;
      } catch (error) {
        if (loadToken !== state.listLoadToken || state.destroyed) return;
        state.loadError = error;
        state.templates = state.templates || [];
        scheduleListRetry();
      } finally {
        if (loadToken === state.listLoadToken && !state.destroyed) {
          state.loading = false;
          render();
          refreshVersions();
        }
      }
    }

    async function templateDefinition(template){
      if (objectValue(template?.definition).pages || objectValue(template?.definition).root) return clone(template.definition);
      try {
        const detail = await api().templates.get(orgId(), template.id);
        const record = objectValue(detail.template || detail);
        if (objectValue(record.definition).pages || objectValue(record.definition).root) return clone(record.definition);
        const version = Number(record.current_version || template.current_version || 0);
        if (version > 0) {
          const res = await api().templates.version(orgId(), template.id, version);
          const versionRecord = objectValue(res.version || res.template_version || res);
          if (objectValue(versionRecord.definition).pages || objectValue(versionRecord.definition).root) return clone(versionRecord.definition);
        }
      } catch (error) { console.warn('Template definition unavailable', error); }
      return null;
    }

    async function themeDefinition(theme){
      if (Object.keys(objectValue(theme?.definition)).length) return clone(theme.definition);
      try {
        const detail = await api().themes.get(orgId(), theme.id);
        const record = objectValue(detail.theme || detail);
        if (Object.keys(objectValue(record.definition)).length) return clone(record.definition);
      } catch (error) { console.warn('Theme definition unavailable', error); }
      return null;
    }

    // -------------------------------------------------------------- render
    function render(){
      if (state.destroyed) return;
      if (state.view === 'workflow' && !canWorkflows()) { state.view = 'list'; state.tab = 'templates'; }
      if (state.view === 'theme' && !capabilityEnabled('documents.theme_authoring')) { state.view = 'list'; state.tab = 'templates'; }
      if (state.view === 'make' || state.view === 'form') return;
      if (state.view === 'template') { renderTemplateEditor(); return; }
      if (state.view === 'workflow') { renderWorkflowEditor(); return; }
      if (state.view === 'theme') { renderThemeEditor(); return; }
      if (state.view === 'folder_item') { renderFolderItemEditor(); return; }
      renderLists();
    }

    function isFolderTab(){ return cleanText(state.tab).startsWith('folder:'); }
    function currentFolder(){
      if (!isFolderTab()) return null;
      const id = cleanText(state.tab).slice('folder:'.length);
      return arrayValue(state.folders).find((f) => cleanText(f.id) === id) || null;
    }
    // The "+" (create custom folders) is the only flag-gated surface; only an
    // explicit false denies — capability definitions may not be loaded yet.
    function canCreateFolders(){
      return capabilityEnabled('documents.custom_folders');
    }

    const BRAND_FONTS = ['Montserrat', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Poppins', 'Source Sans 3', 'Arial'];
    const brandBranchId = () => firstText(context.branchId, window.Portal?.cfg?.userBranchId, window.__APP?.userBranchId, 'default');
    const brandHex = (value, fallback) => /^#[0-9a-f]{6}$/i.test(cleanText(value)) ? cleanText(value).toUpperCase() : fallback;
    async function loadBrandKit(){
      const platform = window.PlatformAPI;
      if (!platform?.branches?.get || !platform?.branchModules?.get) throw new Error('Company branding service is unavailable.');
      const [portal, branchRes, styleRes] = await Promise.all([
        platform.orgs.portalState(orgId()),
        platform.branches.get(orgId(), brandBranchId()),
        platform.branchModules.get(orgId(), brandBranchId(), 'presentation_style')
      ]);
      const globalBrand = objectValue(objectValue(objectValue(portal.global).data).branding);
      const orgBrand = objectValue(objectValue(objectValue(portal.organization).data).branding);
      const branchResponse = objectValue(branchRes);
      const branch = objectValue(objectValue(branchResponse.document).data || branchResponse.data);
      const style = objectValue(objectValue(styleRes).data);
      const brand = { ...globalBrand, ...orgBrand, ...objectValue(branch.branding), ...objectValue(style.branding) };
      const colors = { ...objectValue(globalBrand.colors), ...objectValue(orgBrand.colors), ...objectValue(objectValue(branch.branding).colors), ...objectValue(objectValue(style.branding).colors) };
      const typography = { ...objectValue(globalBrand.typography), ...objectValue(orgBrand.typography), ...objectValue(objectValue(branch.branding).typography), ...objectValue(objectValue(style.branding).typography) };
      const primary = brandHex(colors.primary || colors.accent, '#D93025');
      const secondary = brandHex(colors.secondary, '#202124');
      const palette = arrayValue(colors.palette).slice(0, 6).map((color, index) => brandHex(color, index ? secondary : primary));
      while (palette.length < 6) palette.push([primary, secondary, '#E8E8E8', '#A0A0A0', '#666666', '#202124'][palette.length]);
      palette[0] = primary; palette[1] = secondary;
      state.brandKit = { primary, secondary, palette, font: firstText(typography.document_font_family, objectValue(style.proposal_defaults).font_family, style.proposal_font_family, 'Montserrat'), title_font:firstText(typography.display_font_family, typography.heading_font_family), logo_display:window.PlatformBrandKit.displayValue(brand.logo_display), logo:window.PlatformBrandKit.resolveLogo(orgId(), globalBrand, orgBrand, branch.branding, style.branding), branch, style, global: objectValue(objectValue(portal.global).data) };
      if (!state.destroyed && state.tab === 'brand-kit') render();
    }
    function renderBrandKit(body){
      const kit = state.brandKit;
      if (!kit) {
        body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","branding_loading","Loading branding") ?? "Loading branding")}</strong></div>`;
        loadBrandKit().catch((error) => { body.innerHTML = `<div class="fmdx-state"><strong>${(globalThis.PlatformLanguage?.htmlText("documents","branding_load_failed","Could not load branding") ?? "Could not load branding")}</strong><span>${esc(errorMessage(error))}</span><button class="fmdx-btn" data-brand-retry>${(globalThis.PlatformLanguage?.htmlText("documents","m_48a9cdd2af44f4","Retry") ?? "Retry")}</button></div>`; body.querySelector('[data-brand-retry]')?.addEventListener('click', () => renderBrandKit(body)); });
        return;
      }
      const shared=window.PlatformBrandKit;
      body.innerHTML = `<div class="fmdx-brand-kit"><header class="fmdx-brand-head"><h2>${globalThis.PlatformLanguage?.htmlText("documents","branding_title","Branding") ?? "Branding"}</h2></header>${shared.markup({prefix:'ds',advancedLogos:true,extendedPalette:true})}</div>`;
      const brandingTitle=globalThis.PlatformLanguage?.text("documents","branding_title","Branding") ?? "Branding";
      const fail=(error)=>showToast(brandingTitle,errorMessage(error,globalThis.PlatformLanguage?.text("documents","branding_save_failed","Could not save branding.") ?? "Could not save branding."),false);
      const scheduleSave=()=>{
        clearTimeout(kit.saveTimer);
        kit.saveTimer=window.setTimeout(()=>{
          const snapshot={palette:[...kit.palette],font:kit.font,title_font:kit.title_font || '',logo_display:{...kit.logo_display}};
          kit.saveQueue=(kit.saveQueue || Promise.resolve()).catch(()=>{}).then(async()=>{
            // Read at save time to preserve unrelated company edits and logo changes.
            const branchResult=await window.PlatformAPI.branches.get(orgId(),brandBranchId());
            const branch=objectValue(branchResult?.document?.data || branchResult?.data);
            const styleResult=await window.PlatformAPI.branchModules.get(orgId(),brandBranchId(),'presentation_style');
            const style=objectValue(styleResult?.data);
            const colors={primary:snapshot.palette[0],secondary:snapshot.palette[1],accent:snapshot.palette[0],palette:snapshot.palette};
            const typography={document_font_family:snapshot.font,body_font_family:snapshot.font,display_font_family:snapshot.title_font,heading_font_family:snapshot.title_font};
            const merge=(data)=>({...data,branding:{...objectValue(data.branding),colors:{...objectValue(data.branding?.colors),...colors},typography:{...objectValue(data.branding?.typography),...typography},logo_display:snapshot.logo_display}});
            kit.branch=merge(branch);kit.style=merge(style);
            await window.PlatformAPI.branches.save(orgId(),brandBranchId(),kit.branch,{source:'doc_studio_brand_kit'});
            await window.PlatformAPI.branchModules.save(orgId(),brandBranchId(),'presentation_style',kit.style,{kind:'branch_presentation_style',source:'doc_studio_brand_kit'});
            showToast(brandingTitle,'Changes saved automatically.');
          }).catch(fail);
        },400);
      };
      let editor;
      let logos=[];
      const renderLogos=()=>shared.renderAlternates(body,'ds',logos,{orgId:orgId(),primary:kit.logo,onSelect:selectLogo,onError:fail});
      async function selectLogo(logo){
        kit.saveQueue=(kit.saveQueue || Promise.resolve()).catch(()=>{}).then(()=>shared.saveLogo(orgId(),brandBranchId(),logo.src,logo.media_id));
        await kit.saveQueue;
        kit.logo=logo.src;editor.refresh();renderLogos();
        showToast(brandingTitle,'Primary logo saved automatically.');
      }
      async function loadLogos(){
        try { const result=await window.PlatformAPI.brandingMedia.list(orgId(),{imageOnly:true});logos=arrayValue(result?.media);renderLogos(); }
        catch(error){const list=body.querySelector('#dsAlternateLogoList');if(list)list.textContent='Could not load logos.';fail(error);}
      }
      editor=shared.bind(body,{prefix:'ds',value:kit,onChange:scheduleSave,onError:fail,
        onGeneratePalette:async()=>shared.extractPalette(kit.logo),
        onLogoUpload:async(file)=>{
          try {const result=await window.PlatformAPI.brandingMedia.upload(orgId(),file,{slot:'logo',purpose:'logo'});const logo=window.PlatformAPI.brandingMedia.imageRef(orgId(),result.media);if(!logo.media_id)throw new Error('Logo upload returned no media ID.');await selectLogo(logo);await loadLogos();}catch(error){fail(error);}
        },
        onAlternateUpload:async(files)=>{
          try {for(const file of files)await window.PlatformAPI.brandingMedia.upload(orgId(),file,{slot:'alternate_logo',purpose:'alternate_logo',metadata:{label:file.name}});await loadLogos();showToast(brandingTitle,'Logos saved automatically.');}catch(error){fail(error);}
        }
      });
      loadLogos();
    }

    async function applyFontToBlankDocument(definition){
      const styleResult = state.brandKit?.style ? null : await window.PlatformAPI.branchModules.get(orgId(), brandBranchId(), 'presentation_style').catch(() => null);
      const style = state.brandKit?.style || objectValue(objectValue(styleResult).data);
      const font = firstText(objectValue(objectValue(style.branding).typography).document_font_family, objectValue(style.proposal_defaults).font_family, style.proposal_font_family, 'Montserrat');
      const titleFont=firstText(style.branding?.typography?.display_font_family,style.branding?.typography?.heading_font_family,font);
      const styles = objectValue(definition.styles);
      const names = Object.keys(styles).length ? Object.keys(styles) : ['Normal text', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3'];
      definition.styles = { ...styles };
      names.forEach((name) => { const current = objectValue(styles[name]); definition.styles[name] = { ...current, font:{ ...objectValue(current.font), family:/^(title|subtitle|heading)/i.test(name) ? titleFont : font } }; });
      return definition;
    }

    // The studio header's buttons, bound once per drawn header; each reads the open section when clicked.
    function bindStudioHeader(header){
      if (!header) return;
      header.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target || !header.contains(target) || target.hasAttribute('data-collapsed')) return;
        if (target.dataset.tab != null || target.hasAttribute('data-studio-settings')) {
          const tab = target.dataset.tab != null ? target.dataset.tab : 'settings';
          if (tab === state.tab) return;
          if (tab === 'brand-kit') state.brandKit = null;
          state.tab = tab;
          writeStudioRoute(state.tab, {}, { source:'documents-studio-tab' });
          render();
        } else if (target.hasAttribute('data-folder-menu')) {
          const folder = currentFolder();
          if (folder && folder.system !== true) { event.preventDefault(); event.stopPropagation(); openFolderActionsMenu(target, folder); }
        } else if (target.hasAttribute('data-new-folder')) openNewFolderModal();
        else if (target.hasAttribute('data-studio-new')) openStudioNew(target);
      });
    }

    // "New" makes what the open section holds. Branding and Settings hold no items, so there it asks what to make.
    function openStudioNew(trigger){
      const lt = (key, fallback) => globalThis.PlatformLanguage?.text("documents", key, fallback) ?? fallback;
      if (isFolderTab()) { const folder = currentFolder(); if (folder) openNewFolderItemModal(folder); return; }
      if (state.tab === 'websites' || state.tab === 'portal' || state.tab === 'forms') { void openMaker(state.tab); return; }
      if (state.tab === 'workflows' && canWorkflows()) { if (scriptsOnly) openNewWorkflowModal(); else void openMaker('workflows'); return; }
      if (state.tab === 'themes' && capabilityEnabled('documents.theme_authoring')) { void openMaker('themes'); return; }
      if (state.tab !== 'brand-kit' && state.tab !== 'settings') { void openMaker('templates'); return; }
      const folders = arrayValue(state.folders).filter((folder) => folder.system === true || canCreateFolders());
      openFloatingMenu(trigger, [
        { icon:'fa-file-invoice', label:lt('studio_new_document', 'Document'), onSelect:() => void openMaker('templates') },
        ...(canWorkflows() ? [{ icon:'fa-list-check', label:lt('studio_new_workflow', 'Workflow'), onSelect:() => void openMaker('workflows') }] : []),
        ...(capabilityEnabled('documents.theme_authoring') ? [{ icon:'fa-palette', label:lt('studio_new_theme', 'Theme'), onSelect:() => void openMaker('themes') }] : []),
        ...folders.map((folder) => ({ icon:firstText(folder.icon, 'fa-folder'), label:firstText(folder.label, 'Folder'), onSelect:() => openNewFolderItemModal(folder) }))
      ]);
    }

    // ------------------------------------------------- New: what to make (GP-707)
    // New opens the agentic workspace `studio_new` (config flow_template/studio_new) over the section, with no editor yet:
    // the agent asks what to make and the picker beside it (the host widget `make`) lists what this section makes (the
    // kinds of document, themes or workflows to start from, a website, the portal's page templates). A tap, or the agent
    // (agentic_flow_show { widget: 'make', set: { make, name } }), makes it, and its editor opens in the same place: the
    // template and theme workspaces go on in the same conversation (`thread`); workflows, websites and portal pages open
    // their own editors. Without the agent (or the flow) New opens the dialogs as before. Call scripts never come here.
    const MAKE_FLOW = 'studio_new';
    const makeText = (key, fallback, vars) => themeText(key, fallback, vars);
    /** The section's old dialog: what New opened before, and still opens without the agent. */
    function openNewDialog(section){
      if (section === 'websites' || section === 'portal') state.web?.handle?.create?.();
      else if (section === 'forms') state.forms?.handle?.create?.();
      else if (section === 'workflows') openNewWorkflowModal();
      else if (section === 'themes') openNewThemeModal();
      else openNewTemplateModal();
    }
    /** What the section makes: { id, label, note?, icon?, html?, make(name) -> Promise<() => void> } (the opener of its editor). */
    async function makeOptions(section, { kind = '' } = {}){
      if (section === 'websites' || section === 'portal') {
        const handle = state.web?.handle;
        const offered = arrayValue(await handle?.makeOptions?.({ kind }).catch(() => []));
        return offered.map((option) => ({ ...option, make: async (name, thread) => { await handle.make(option.id, name, { thread }); return null; } }));
      }
      if (section === 'forms') {
        // A form opens its builder in Templates' editor space (the opener); a call script or staff workflow opens the flow
        // editor's own window over the list, so New's workspace goes back to the list.
        const offered = arrayValue(await state.forms?.handle?.makeOptions?.().catch(() => []));
        return offered.map((option) => ({ ...option, make: async (name) => {
          const opener = await option.make(name);
          if (option.window) { opener?.(); return null; }
          return opener;
        } }));
      }
      if (section === 'themes') {
        const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
        const sources = arrayValue(state.themes).filter((theme) => cleanText(theme.status).toLowerCase() !== 'archived');
        const theme = (source) => ({
          id: source ? cleanText(source.id) : 'default',
          label: source ? firstText(source.name, 'Theme') : makeText('studio_make_theme_default', 'Engine default'),
          html: themeCardHtml({ definition: source ? objectValue(source.definition) : defaultThemeDefinition(), branding, attr: 'data-make-option', value: source ? cleanText(source.id) : 'default', name: source ? firstText(source.name, 'Theme') : makeText('studio_make_theme_default', 'Engine default'), sub: source ? `v${Number(source.current_version || 0)}` : makeText('studio_make_theme_default_note', 'Minimal starting tokens') }),
          make: async (name) => {
            const definition = source ? ((await themeDefinition(source)) || defaultThemeDefinition()) : defaultThemeDefinition();
            const res = await api().themes.create(orgId(), { name: firstText(name, source ? `${firstText(source.name, 'Theme')} (copy)` : 'New Theme'), definition });
            const made = objectValue(res.theme || res);
            const detail = objectValue(await api().themes.get(orgId(), made.id).catch(() => null));
            const record = objectValue(detail.theme || detail);
            return (thread) => { state.carryThread = thread; void openThemeEditor({ ...made, ...record, definition: record.definition || made.definition || definition }); };
          }
        });
        return [...sources.map(theme), theme(null)];
      }
      if (section === 'workflows') {
        const sources = arrayValue(state.workflows).filter((workflow) => cleanText(workflow.status).toLowerCase() !== 'archived');
        const workflow = (source) => ({
          id: source ? cleanText(source.id) : 'blank',
          label: source ? firstText(source.name, 'Workflow') : makeText('m_2416f559649d73', 'Blank workflow'),
          note: source ? makeText('studio_make_copy_note', 'Start from a copy') : makeText('studio_make_blank_note', 'Start from scratch'),
          icon: source ? firstText(source.icon, 'fa-list-check') : 'fa-file',
          make: async (name) => {
            const named = firstText(name, source ? `${firstText(source.name, 'Workflow')} (copy)` : 'New Workflow');
            const definition = source ? ((await workflowDefinition(source)) || blankWorkflowDefinition(named)) : blankWorkflowDefinition(named);
            definition.name = named;
            const res = await api().workflows.create(orgId(), { ...purpose, name: named, tags: arrayValue(source?.tags), definition });
            const made = objectValue(res.workflow || res);
            return () => { void openWorkflowEditor({ ...made, definition: made.definition || definition }); };
          }
        });
        return [workflow(null), ...sources.map(workflow)];
      }
      await loadCatalog();
      const types = arrayValue(state.catalog?.types).length
        ? state.catalog.types
        : Object.keys(TYPE_ICONS).filter((key) => key !== 'receipt').map((id) => ({ id, label: typeLabel(id), icon: TYPE_ICONS[id] }));
      return types.map((type) => {
        const id = firstText(type.id, type.type);
        return {
          id, label: typeLabel(id, types), icon: typeIcon(id, types),
          make: async (name) => {
            const seeded = arrayValue(type.seeded_templates)[0];
            const definition = objectValue(seeded?.definition).pages ? clone(seeded.definition) : blankDefinition(id);
            if (!objectValue(seeded?.definition).pages) await applyFontToBlankDocument(definition);
            definition.metadata = { ...objectValue(definition.metadata), document_type: id };
            const res = await api().templates.create(orgId(), { name: firstText(name, `${typeLabel(id, types)} Template`), document_type: id, definition });
            const made = objectValue(res.template || res);
            return (thread) => { state.carryThread = thread; void openTemplateEditor({ ...made, definition: made.definition || definition }); };
          }
        };
      }).filter((option) => option.id);
    }
    /** The option the agent named (set.make): its id or name, else the one whose name holds it. */
    function makeOptionNamed(options, value){
      const wanted = cleanText(value).toLowerCase();
      if (!wanted) return null;
      return options.find((option) => cleanText(option.id).toLowerCase() === wanted || cleanText(option.label).toLowerCase() === wanted)
        || options.find((option) => cleanText(option.label).toLowerCase().includes(wanted) || wanted.includes(cleanText(option.label).toLowerCase()))
        || null;
    }
    function closeMaker({ toList = true } = {}){
      const token = state.maker;
      state.maker = null;
      if (!token) return;
      token.closed = true;
      try { token.releaseDock?.(); } catch (_) {}
      try { token.flow?.close?.(); } catch (_) {}
      token.host?.remove();
      window.PlatformAssistant?.dock?.syncButton?.();
      if (!toList) return;
      root.querySelector(':scope > [data-studio-lists]')?.style.removeProperty('display');
      state.view = 'list';
      releaseEditorSidebar();
      render();
    }
    async function openMaker(section, { kind = '' } = {}){
      if (state.maker) return;
      const token = { section };
      state.maker = token;
      // `kind: 'page'` (a site's New page button): its dialog is the web editor's own.
      const fallback = () => { if (state.maker === token) state.maker = null; if (kind === 'page') state.web?.handle?.newPageDialog?.(); else openNewDialog(section); };
      const [player, options] = await Promise.all([agenticPlayer(MAKE_FLOW), makeOptions(section, { kind }).catch((error) => { console.warn('[documents] what New makes', error); return []; })]);
      if (state.maker !== token || state.destroyed) return;
      if (!player || !options.length) { fallback(); return; }
      const titles = { templates: makeText('studio_make_document', 'New document'), workflows: makeText('m_71fab9f4454614', 'New workflow').trim(), themes: makeText('m_015bb33b569839', 'New theme').trim(), websites: makeText('studio_make_website', 'New website'), forms: makeText('studio_make_form', 'New form'), portal: makeText('studio_make_portal_page', 'New portal page') };
      const title = kind === 'page' && section === 'websites' ? makeText('studio_make_page', 'New page') : titles[section] || titles.templates;
      // Over the section: its list stays as it is under the workspace, so the way back finds it unchanged.
      const lists = root.querySelector(':scope > [data-studio-lists]');
      lists?.style.setProperty('display', 'none');
      token.host = document.createElement('div');
      token.host.className = 'fmdx-shell';
      token.host.dataset.studioMake = section;
      token.host.innerHTML = '<div class="fmdx-studio-editor fmdx-make-workspace" data-studio-make-screen></div>';
      root.append(token.host);
      state.view = 'make';
      requestEditorSidebar();
      const titleBar = document.createElement('div');
      titleBar.className = 'fmdx-make-title';
      titleBar.textContent = title;
      let widget = null;
      /** Makes the option and opens its editor here, the conversation going on there; the picker says while it works. */
      async function make(option, name){
        if (!option || token.making || token.closed) return;
        token.making = true;
        widget?.busy(option.id, true);
        try {
          const thread = cleanText(token.ctx?.conversation?.thread?.id);
          const opened = await option.make(cleanText(name), thread);
          if (state.maker !== token) return;
          closeMaker({ toList: typeof opened !== 'function' });
          if (typeof opened === 'function') opened(thread);
          void loadLists();
        } catch (error) {
          token.making = false;
          widget?.busy(option.id, false);
          showToast(toastTitle(), errorMessage(error, makeText('studio_make_failed', 'That could not be made.')), false);
        }
      }
      const fromAgent = (render) => {
        const set = objectValue(render?.set);
        const option = makeOptionNamed(options, set.make);
        if (option) void make(option, set.name);
      };
      try {
        token.flow = player.open(token.host.firstElementChild, {
          orgId: orgId(), flowId: MAKE_FLOW, subject: {}, open: 'make', card: true, canvas: true, title,
          style: { chat_side: 'left', chat_width: 30 },
          back: { label: toastTitle(), run: () => closeMaker() },
          // A phone's header is the title already.
          ...(window.matchMedia?.('(max-width: 900px)').matches ? {} : { bar: { before: titleBar } }),
          widgets: { make: {
            label: () => title,
            mount(el, ctx){
              token.ctx = ctx;
              el.classList.add('fmdx-make');
              el.innerHTML = `<div class="fmdx-pick-grid fmdx-make-grid${section === 'themes' ? ' is-themes' : ''}">${options.map((option) => option.html || `<button type="button" class="fmdx-pick-card" data-make-option="${esc(option.id)}">
                  <span class="fmdx-pick-icon"><i class="fas ${esc(firstText(option.icon, 'fa-file'))}" aria-hidden="true"></i></span>
                  <strong>${esc(option.label)}</strong>${option.note ? `<small>${esc(option.note)}</small>` : ''}
                </button>`).join('')}</div>${section === 'templates' ? `<button type="button" class="fmdx-make-more" data-make-more><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(makeText('studio_make_more', 'Upload examples or more options'))}</button>` : ''}`;
              el.addEventListener('click', (event) => {
                const card = event.target.closest('[data-make-option]');
                if (card && el.contains(card)) { void make(options.find((option) => option.id === card.dataset.makeOption), ''); return; }
                if (event.target.closest('[data-make-more]')) { closeMaker(); openNewDialog(section); }
              });
              widget = {
                busy(id, on){
                  el.querySelectorAll('[data-make-option]').forEach((card) => { card.disabled = on; card.classList.toggle('is-making', on && card.dataset.makeOption === id); });
                }
              };
              fromAgent(ctx.render);
              return { refresh: fromAgent, destroy(){ widget = null; } };
            }
          } },
          // What the picker offers, so the agent can make one by name (set.make).
          getContext: () => ({ make_section: section, make_options: options.map((option) => option.label).join(', ').slice(0, 200) }),
          onClose: () => { if (state.maker === token) closeMaker(); }
        });
        const handle = token.flow;
        token.releaseDock = window.PlatformAssistant?.dock?.host?.(handle.element, { tray: true, isOpen: () => !handle.chatHidden, toggle: () => handle.setChatHidden(!handle.chatHidden) }) || null;
      } catch (error) {
        console.warn('[documents] the New workspace could not open; the dialog instead', error);
        closeMaker();
        openNewDialog(section);
      }
    }

    function renderLists(){
      // A deleted/archived folder can leave a stale folder tab selected.
      if (isFolderTab() && Array.isArray(state.folders) && !currentFolder()) state.tab = 'templates';
      const canAuthorWorkflows = canWorkflows();
      const canAuthorThemes = capabilityEnabled('documents.theme_authoring');
      if (state.tab === 'workflows' && !canAuthorWorkflows) state.tab = 'templates';
      if (state.tab === 'themes' && !canAuthorThemes) state.tab = 'templates';
      const canWebsites = webSectionOn('websites');
      const canPortal = webSectionOn('portal');
      const formsOn = formsSectionOn();
      const canForms = formsOn === true || (formsOn === null && state.tab === 'forms');
      if ((state.tab === 'websites' && !canWebsites) || (state.tab === 'portal' && !canPortal) || (state.tab === 'forms' && !canForms)) state.tab = 'templates';
      const folders = arrayValue(state.folders).filter((folder) => folder.system === true || canCreateFolders());
      // The shared app header (AppChrome.header, as My Projects, Feed, Feedback and Financials): the icon and title top
      // left, the studio's sections as the shared tab strip beside it (full width under the title on a phone), and the
      // tools on the right. A custom folder's Rename/Delete is a tool while that folder is open.
      const lt = (key, fallback) => globalThis.PlatformLanguage?.text("documents", key, fallback) ?? fallback;
      const sections = [
        { id:'templates', title:lt('studio_tab_documents', 'Documents'), short:lt('studio_tab_documents_short', 'Docs'), icon:'fa-file-invoice' },
        ...(canAuthorWorkflows ? [{ id:'workflows', title:lt('m_caa1a5770356df', 'Workflows').trim(), short:lt('studio_tab_workflows_short', 'Flows'), icon:'fa-list-check' }] : []),
        ...(canAuthorThemes ? [{ id:'themes', title:lt('m_8c3b47976bfe5d', 'Themes').trim(), icon:'fa-palette' }] : []),
        ...folders.map((folder) => ({ id:`folder:${cleanText(folder.id)}`, title:firstText(folder.label, 'Folder'), icon:firstText(folder.icon, 'fa-folder') })),
        ...(canWebsites ? [{ id:'websites', title:lt('studio_tab_websites', 'Websites'), short:lt('studio_tab_websites_short', 'Web'), icon:'fa-globe' }] : []),
        ...(canForms ? [{ id:'forms', title:lt('studio_tab_forms', 'Forms'), icon:'fa-clipboard-list' }] : []),
        ...(canPortal ? [{ id:'portal', title:lt('studio_tab_portal', 'Portal'), icon:'fa-id-badge' }] : []),
        { id:'brand-kit', title:lt('studio_tab_branding', 'Branding'), short:lt('studio_tab_brand_short', 'Brand'), icon:'fa-swatchbook' }
      ];
      const openFolder = currentFolder();
      // The tools are the same on every section, so the header never changes width when the section does: one "New"
      // (it creates what the open section holds; on Branding and Settings it asks what to make), "New Folder" and the
      // Settings gear, always last (top right). The only
      // section-specific tool, a custom folder's actions, is always drawn and slides open or shut (CSS, data-collapsed).
      const tool = (attribute, icon, label, { primary = false, collapsed = false, iconOnly = false } = {}) => `<button type="button" class="fmdx-studio-tool${primary ? ' primary' : ''}${iconOnly ? ' icon-only' : ''}" ${attribute} aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"${collapsed ? ' data-collapsed aria-hidden="true" tabindex="-1"' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span class="fmdx-studio-tool-label">${esc(label)}</span></button>`;
      const customFolderOpen = !!(openFolder && openFolder.system !== true);
      const tools = [
        tool(`data-folder-menu="${esc(customFolderOpen ? openFolder.id : '')}"`, 'fa-ellipsis', lt('m_a93919b739869a', 'Folder actions'), { collapsed:!customFolderOpen }),
        canCreateFolders() ? tool('data-new-folder', 'fa-folder-plus', lt('studio_new_folder', 'New Folder')) : '',
        tool('data-studio-new', 'fa-plus', lt('studio_new', 'New'), { primary:true }),
        tool(`data-studio-settings aria-pressed="${state.tab === 'settings'}"`, 'fa-gear', lt('studio_settings', 'Settings'), { iconOnly:true })
      ].join('');
      const title = lt('templates_app_title', 'Templates');
      const sectionsLabel = lt('templates_sections_label', 'Templates sections');
      const chrome = window.AppChrome?.header && window.AppChrome?.tabStrip ? window.AppChrome
        : window.AppSlots?.chrome ? { header:window.AppSlots.chrome.headerHtml, tabStrip:window.AppSlots.chrome.tabStripHtml } : null;
      // A section change keeps the header that is on the page (so its strip and tools can animate) and redraws only
      // the body; the header is drawn again only when what it holds changes (sections, folders, switches).
      const signature = JSON.stringify([sections.map((item) => [item.id, item.title, item.icon]), canCreateFolders(), !!chrome]);
      let shell = root.querySelector(':scope > [data-studio-lists]');
      if (scriptsOnly) {
        if (!shell) {
          root.innerHTML = `<div class="fmdx-shell fmdx-studio fmdx-call-scripts" data-studio-lists><div class="fmdx-body" data-studio-body></div></div>`;
          shell = root.querySelector(':scope > [data-studio-lists]');
        }
        shell.dataset.signature = signature;
      }
      const previousTab = state.listsTab;
      state.listsTab = state.tab;
      if (shell && shell.dataset.signature === signature) {
        shell.querySelectorAll('[data-app-header] [data-tab]').forEach((btn) => btn.setAttribute('aria-current', btn.dataset.tab === state.tab ? 'page' : 'false'));
        shell.querySelector('[data-studio-settings]')?.setAttribute('aria-pressed', String(state.tab === 'settings'));
        const folderTool = shell.querySelector('[data-folder-menu]');
        if (folderTool) {
          folderTool.dataset.folderMenu = customFolderOpen ? cleanText(openFolder.id) : '';
          folderTool.toggleAttribute('data-collapsed', !customFolderOpen);
          if (customFolderOpen) { folderTool.removeAttribute('aria-hidden'); folderTool.removeAttribute('tabindex'); }
          else { folderTool.setAttribute('aria-hidden', 'true'); folderTool.setAttribute('tabindex', '-1'); }
        }
      } else {
        const header = chrome
          ? chrome.header({ title, icon:'fa-pen-ruler', strip:chrome.tabStrip({ label:sectionsLabel, attribute:'data-tab', selected:state.tab, items:sections }), actions:tools })
          // Without the platform chrome (a bare test page): the same parts, unstyled by the shared library.
          : `<header data-app-header="shared"><div class="app-heading"><i class="fas fa-pen-ruler" aria-hidden="true"></i><div><h1>${esc(title)}</h1></div></div><div class="app-header-strip"><nav aria-label="${esc(sectionsLabel)}">${sections.map((item) => `<button type="button" data-tab="${esc(item.id)}" aria-current="${item.id === state.tab ? 'page' : 'false'}"><i class="fas ${esc(item.icon)}" aria-hidden="true"></i> ${esc(item.title)}</button>`).join('')}</nav></div><div class="app-header-tools">${tools}</div></header>`;
        root.innerHTML = `
        <div class="fmdx-shell fmdx-studio" data-studio-lists>
          ${header}
          <div class="fmdx-body" data-studio-body></div>
        </div>`;
        shell = root.querySelector(':scope > [data-studio-lists]');
        shell.dataset.signature = signature;
        bindStudioHeader(shell.querySelector('[data-app-header]'));
      }
      const body = shell.querySelector('[data-studio-body]');
      // A new section's page slides in (documents.css .fmdx-studio-enter; none with reduced motion).
      if (previousTab && previousTab !== state.tab) {
        body.classList.remove('fmdx-studio-enter');
        void body.offsetWidth;
        body.classList.add('fmdx-studio-enter');
        body.scrollTop = 0;
      }
      if (state.tab !== 'forms') destroyFormsSection();
      if (state.tab === 'websites' || state.tab === 'portal') { renderWebSection(body, state.tab); return; }
      destroyWebSection();
      if (state.tab === 'forms') {
        if (formsOn === true) renderFormsSection(body);
        else body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div></div>`;
        return;
      }
      if (state.tab === 'brand-kit') { renderBrandKit(body); return; }
      if (state.tab === 'settings') { renderStudioSettings(body); return; }
      if (state.loading && state.templates === null) {
        body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_c867f3b4567afc","Loading studio") ?? "Loading studio")}</strong></div>`;
        return;
      }
      if (state.loadError?.missing || !api()) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-plug-circle-xmark"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ba70ff7085cae0","Documents service unavailable") ?? "Documents service unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_4643897f23dcba","The documents API client is not loaded for this session.") ?? "The documents API client is not loaded for this session.")}</span></div>`;
        return;
      }
      if (state.loadError) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-cloud-bolt"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_e7ab9059cb9989","Couldn’t load the studio") ?? "Couldn’t load the studio")}</strong><span>${String(esc(errorMessage(state.loadError, '')))}</span><button type="button" class="fmdx-btn" data-retry><i class="fas fa-rotate-right"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button></div>`;
        body.querySelector('[data-retry]')?.addEventListener('click', () => loadLists());
        return;
      }
      if (isFolderTab()) renderFolderItemList(body);
      else if (state.tab === 'templates') renderTemplateList(body);
      else if (state.tab === 'workflows') renderWorkflowList(body);
      else renderThemeList(body);
    }

    // Settings (the gear, top right): the organization's document settings, a page like the sections'. Tags first.
    function renderStudioSettings(body){
      const lt = (key, fallback) => globalThis.PlatformLanguage?.text("documents", key, fallback) ?? fallback;
      // Laid out like Branding: one card per kind of setting, two to a row where there is room.
      const card = (key, icon, title, hint = '') => `<section class="fmdx-brand-card fmdx-settings-card-${key}">
          <h3><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(title)}</span>${hint ? `<button type="button" class="fmdx-settings-hint" aria-label="${esc(hint)}" data-fm-tooltip="${esc(hint)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button>` : ''}</h3>
          <div class="fmdx-brand-card-body" data-settings-${key}></div>
        </section>`;
      const websites = webSectionOn('websites');
      body.innerHTML = `<div class="fmdx-brand-kit fmdx-studio-settings"><header class="fmdx-brand-head"><h2>${esc(lt('studio_settings', 'Settings'))}</h2></header>
        <div class="fmdx-brand-grid">
          ${card('tags', 'fa-tags', lt('tags_title', 'Tags'), lt('tags_settings_hint', 'Tags say what kind of document something is. Documents copy their template’s and workflow’s tags, and automations and notifications can match on them when a document is signed. Renaming keeps a tag’s key, so rules keep working.'))}
          ${websites ? card('domains', 'fa-globe', lt('settings_domains', 'Domains & Hosting')) : ''}
        </div></div>`;
      const tags = body.querySelector('[data-settings-tags]');
      import(documentModuleUrl('./tag-manager.js'))
        .then(({ mountTagSettings }) => tags.isConnected && mountTagSettings(tags, orgId()))
        .catch((error) => { tags.textContent = errorMessage(error, 'Tags could not load.'); });
      const domains = body.querySelector('[data-settings-domains]');
      if (domains) Promise.resolve(runtime.prepare?.('templates.websites'))
        .then(() => domains.isConnected && window.FirstMateDomainsSettings?.mount({
          pane: domains, orgId: orgId(), embedded: true, compact: true,
          onOpenWebsite: (webSite) => window.Portal?.navigation?.navigate?.({ ...studioRouteForTab('websites'), webSite }, { source: 'templates-settings-domains' })
        }))
        .catch((error) => { domains.textContent = errorMessage(error, 'Domains could not load.'); });
    }

    function renderTemplateList(body){
      if (!arrayValue(state.templates).some(listed) && !filterOf('template').archived) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-file-circle-plus"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_01b6cbbf151638","No templates yet") ?? "No templates yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_620050b9f2a4e1","Create your first document template — proposals, contracts, invoices — and every project can issue from it.") ?? "Create your first document template — proposals, contracts, invoices — and every project can issue from it.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc61a22aa7a62e"," New template") ?? " New template")}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => openNewTemplateModal());
        return;
      }
      drawCardList(body, 'template');
    }

    // ------------------------------------------------------------------ the list
    // Templates, workflows and themes are one continuous grid (docs/architecture/document-templates.md, "The list"):
    // the pinned ones first, then everything else in the order the organization's document types have (the one New
    // document and Document types use), by name within a type. One card is one document, at its latest version. A
    // redraw changes only the cards that differ, so a menu, the search and the scroll stay where they are.
    const FILTERED = { template: 'templates', workflow: 'workflows' };
    const newFilter = () => ({ query: '', hiddenTypes: new Set(), hiddenTags: new Set(), archived: false, archivedRows: null });
    const filterOf = (kind) => state.filters[kind] ||= newFilter();
    const NO_TAG = '-';
    const isArchived = (row) => cleanText(row.status).toLowerCase() === 'archived';
    const listKind = () => ({ templates: 'template', workflows: 'workflow', themes: 'theme' })[state.tab] || '';

    /** A row's type in the organization's own types: { id, label, icon, at (its place in their order) }. A workflow has the type of the templates that start with it. */
    function typeOfRow(kind, row){
      const template = kind === 'template' ? row : kind === 'workflow'
        ? arrayValue(state.templates).find((entry) => cleanText(objectValue(entry.metadata).default_workflow_id) === cleanText(row.id)) : null;
      if (!template) return { id: '', label: '', icon: 'fa-file', at: 999 };
      const types = arrayValue(objectValue(state.filed).types), type = api()?.filing?.typeOf(state.filed, template);
      const key = cleanText(template.document_type).toLowerCase() || 'generic', catalogAt = arrayValue(state.catalog?.types).findIndex((entry) => cleanText(entry.id || entry.type) === key);
      return type ? { id: type.id, label: firstText(type.label, typeLabel(type.kind, state.catalog?.types)), icon: firstText(type.icon, typeIcon(type.kind, state.catalog?.types)), at: types.indexOf(type) }
        : { id: key, label: typeLabel(key, state.catalog?.types), icon: typeIcon(key, state.catalog?.types), at: 500 + (catalogAt < 0 ? 99 : catalogAt) };
    }
    const tagLabel = (id) => arrayValue(state.tagNames).find((tag) => tag.id === id)?.label || id;
    const pinnedIds = () => api()?.filing?.pins(state.docSettings, arrayValue(state.templates).filter((row) => !isArchived(row))) || [];
    /** Marketing's templates are shown in the Marketing tab (marketing.js), not among the project documents. */
    const listed = (row) => cleanText(row.document_type).toLowerCase() !== 'marketing';
    function listRows(kind){
      const live = arrayValue(CARDS[kind].rows()).filter((row) => !isArchived(row));
      return (FILTERED[kind] && filterOf(kind).archived ? [...live, ...arrayValue(filterOf(kind).archivedRows)] : live).filter(listed);
    }

    /** The cards to show: { pinned, rest }, in order. */
    function listOrder(kind){
      const filter = FILTERED[kind] ? filterOf(kind) : newFilter(), pins = kind === 'template' ? pinnedIds() : [];
      const words = cleanText(filter.query).toLowerCase().split(/\s+/).filter(Boolean);
      const entries = listRows(kind).map((row) => ({ row, type: typeOfRow(kind, row), tags: arrayValue(row.tags).map(cleanText).filter(Boolean) }))
        .filter(({ row, type, tags }) => !filter.hiddenTypes.has(type.id)
          && (tags.length ? tags : [NO_TAG]).some((tag) => !filter.hiddenTags.has(tag))
          && words.every((word) => [row.name, type.label, ...tags.map(tagLabel)].join(' ').toLowerCase().includes(word)));
      const pinAt = (entry) => isArchived(entry.row) ? -1 : pins.indexOf(cleanText(entry.row.id));
      const name = (entry) => firstText(entry.row.name, 'Untitled');
      return {
        pinned: entries.filter((entry) => pinAt(entry) >= 0).sort((a, b) => pinAt(a) - pinAt(b)).map((entry) => entry.row),
        rest: entries.filter((entry) => pinAt(entry) < 0).sort((a, b) => isArchived(a.row) - isArchived(b.row) || a.type.at - b.type.at
          || name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' })).map((entry) => entry.row)
      };
    }

    const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    /** Moves cards about with `change`, then lets each glide from where it was (transforms only). New ones fade in. */
    function glide(cardsOf, change, skip = null){
      const from = new Map(cardsOf().map((card) => [card, card.getBoundingClientRect()]));
      change();
      for (const [card, to] of cardsOf().map((entry) => [entry, entry.getBoundingClientRect()])) {
        const was = from.get(card), x = was ? was.left - to.left : 0, y = was ? was.top - to.top : 0;
        if (!was) card.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
        else if (card !== skip && Math.abs(x) + Math.abs(y) > 1) card.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.25,1)' });
      }
    }

    function drawCardList(body, kind){
      let list = body.querySelector(':scope > [data-list]');
      const fresh = list?.dataset.list !== kind;
      if (fresh) {
        closeVersions();
        state.listTools?.destroy();
        state.listTools = null;
        const tools = !FILTERED[kind] ? '' : scriptsOnly
          ? `<div class="fmdx-list-toolsrow"><div class="fmdx-list-tools" data-list-tools></div>${state.canEditScripts ? `<button type="button" class="fmdx-btn primary" data-scripts-new><i class="fas fa-plus"></i>${esc(st('call_scripts_new', 'New script'))}</button>` : ''}</div>`
          : '<div class="fmdx-list-tools" data-list-tools></div>';
        body.innerHTML = `<div class="fmdx-list" data-list="${kind}">${tools}
          <div class="${gridClass(kind)}" data-list-group="pinned"></div><div class="fmdx-list-divider" data-list-divider role="separator"></div>
          <div class="${gridClass(kind)}" data-list-group="rest"></div>
          <div class="fmdx-state" data-list-none hidden><strong>${esc(themeText('list_none', 'Nothing matches'))}</strong><button type="button" class="fmdx-btn" data-list-reset>${esc(themeText('list_show_all', 'Show everything'))}</button></div></div>`;
        list = body.querySelector(':scope > [data-list]');
        list.querySelector('[data-list-reset]').addEventListener('click', () => {
          state.filters[kind] = newFilter();
          state.listTools?.refresh();
          drawCardList(body, kind);
          list.querySelector('[data-list-tools] input')?.focus({ preventScroll: true });
        });
        wirePinDrag(list.querySelector('[data-list-group="pinned"]'));
        list.querySelector('[data-scripts-new]')?.addEventListener('click', () => openNewWorkflowModal());
        mountListTools(list, kind);
      }
      const cardsOf = () => [...list.querySelectorAll('[data-card]')];
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const place = () => {
        const order = listOrder(kind), cards = new Map(cardsOf().map((card) => [card.dataset.cardId, card]));
        for (const group of ['pinned', 'rest']) {
          const grid = list.querySelector(`[data-list-group="${group}"]`);
          const wanted = order[group].flatMap((row) => {
            const id = cleanText(row.id);
            let card = cards.get(id);
            cards.delete(id);
            if (!card) { card = document.createRange().createContextualFragment(cardHtml(kind, row)).firstElementChild; wireCard(card); }
            card.toggleAttribute('data-pinned', group === 'pinned');
            card.draggable = group === 'pinned';
            return state.versions?.el.dataset.versionsOf === id ? [card, state.versions.el] : [card];
          });
          wanted.forEach((node, at) => { if (grid.children[at] !== node) grid.insertBefore(node, grid.children[at] || null); });
          grid.hidden = !wanted.length;
        }
        // Filtered out or archived: its card goes, and its open versions with it.
        cards.forEach((card, id) => { if (state.versions?.el.dataset.versionsOf === id) closeVersions(); card.remove(); });
        list.querySelector('[data-list-divider]').hidden = !order.pinned.length || !order.rest.length;
        list.querySelector('[data-list-none]').hidden = order.pinned.length + order.rest.length > 0;
        cardsOf().forEach(fillCard);
      };
      if (fresh || calm() || body.offsetParent === null || cardsOf().length > 120) place(); else glide(cardsOf, place);
      if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    }
    function redrawList(){
      const body = root.querySelector('[data-studio-body]'), kind = listKind();
      if (kind && state.view === 'list' && body?.querySelector(':scope > [data-list]')?.dataset.list === kind) drawCardList(body, kind);
    }

    // -- the search and the Shown menu: the slot documents.studio.list (platform/slots/registry.ts)
    function mountListTools(list, kind){
      const host = list.querySelector('[data-list-tools]'), slots = window.AppSlots;
      if (!host || !slots?.ready) return;
      listController = {
        state: () => shownState(kind), query: () => filterOf(kind).query,
        search(value){ filterOf(kind).query = value; redrawList(); },
        shown: (panel) => openShown(panel, kind)
      };
      if (state.tagNames === null && arrayValue(CARDS[kind].rows()).some((row) => arrayValue(row.tags).length)) void loadTagNames();
      slots.ready.then(() => {
        if (state.destroyed || !host.isConnected || !slots.has('documents.studio.list')) return;
        state.listTools = slots.mount(host, 'documents.studio.list', { context: { studio: { section: FILTERED[kind] } } });
      });
    }
    async function loadTagNames(){
      state.tagNames = [];
      const result = await api().request(`/organizations/${encodeURIComponent(orgId())}/tags`).catch(() => null);
      state.tagNames = arrayValue(objectValue(result).tags).map(objectValue);
    }
    function listTypes(kind){
      const types = new Map();
      for (const row of listRows(kind)) { const type = typeOfRow(kind, row); types.set(type.id, { ...type, count: (types.get(type.id)?.count || 0) + 1 }); }
      return [...types.values()].sort((a, b) => a.at - b.at);
    }
    const otherType = () => themeText('list_other', 'Other');
    /** What the Shown button says: everything, the types shown by name, or how many of them. */
    function shownState(kind){
      const filter = filterOf(kind), types = listTypes(kind), on = types.filter((type) => !filter.hiddenTypes.has(type.id));
      const what = on.length === types.length ? (filter.archived ? themeText('list_with_archived', 'Everything and archived') : themeText('list_everything', 'Everything'))
        : !on.length ? themeText('list_nothing', 'Nothing')
          : on.length <= 2 ? on.map((type) => type.label || otherType()).join(', ') : themeText('list_types_of', '{n} of {total} types', { n: on.length, total: types.length });
      return { label: themeText('list_shown', 'Shown: {what}', { what }), pressed: on.length < types.length || filter.archived || filter.hiddenTags.size > 0 };
    }
    function openShown(panel, kind){
      return window.AppSlots.shown(panel, {
        title: themeText('list_shown_title', 'Shown in this list'),
        sections: () => {
          const filter = filterOf(kind), tags = [...new Set(listRows(kind).flatMap((row) => arrayValue(row.tags).map(cleanText)).filter(Boolean))];
          return [
            ...(scriptsOnly ? [] : [{ id: 'types', label: themeText('list_types', 'Types'), icon: 'fa-layer-group', options: listTypes(kind).map((type) => ({ id: type.id, label: type.label || otherType(), icon: type.icon, count: type.count, on: !filter.hiddenTypes.has(type.id) })) }]),
            ...(tags.length ? [{ id: 'tags', label: themeText('list_tags', 'Tags'), icon: 'fa-tag', options: [...tags.map((id) => ({ id, label: tagLabel(id), icon: 'fa-tag' })), { id: NO_TAG, label: themeText('list_no_tag', 'No tag'), icon: 'fa-minus' }].map((tag) => ({ ...tag, on: !filter.hiddenTags.has(tag.id) })) }] : []),
            { id: 'archived', options: [{ id: 'archived', label: themeText('list_archived', 'Archived'), icon: 'fa-box-archive', on: filter.archived }] }
          ];
        },
        async set(section, ids, on){
          const filter = filterOf(kind);
          if (section === 'archived') {
            filter.archived = on;
            if (on) await loadArchived(kind);
          } else for (const id of ids) filter[section === 'tags' ? 'hiddenTags' : 'hiddenTypes'][on ? 'delete' : 'add'](id);
          state.listTools?.refresh();
          redrawList();
        }
      });
    }
    async function loadArchived(kind){
      const tab = FILTERED[kind], result = await api()[tab].list(orgId(), { status: 'archived' }).catch(() => null);
      if (result) filterOf(kind).archivedRows = arrayValue(result[tab]).map(objectValue);
    }
    async function restoreArchived(kind, row){
      try { await api()[FILTERED[kind]].patch(orgId(), row.id, { status: 'active' }); await loadLists(); }
      catch (error) { showToast(studioTitle(), errorMessage(error, 'Could not restore it.'), false); }
    }

    // -- pins: the organization's pinned templates, the same ones at the top of a project's New document
    async function savePins(ids){
      const limit = api().filing.PIN_LIMIT, before = state.docSettings;
      if (ids.length > limit) { showToast(studioTitle(), themeText('pin_limit', '{n} templates can be pinned. Unpin one first.', { n: limit }), false); return; }
      state.docSettings = { ...objectValue(before), settings: { ...objectValue(objectValue(before).settings), pinned_template_ids: ids } };
      redrawList();
      try { await api().documents.pinTemplates(orgId(), ids); }
      catch (error) { state.docSettings = before; redrawList(); showToast(studioTitle(), errorMessage(error, 'The pinned templates could not be saved.'), false); }
    }
    const togglePin = (id) => { const ids = pinnedIds(); return savePins(ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id]); };
    function movePin(id, by){
      const ids = pinnedIds(), at = ids.indexOf(id), to = at + by;
      if (at < 0 || to < 0 || to >= ids.length) return;
      ids.splice(to, 0, ids.splice(at, 1)[0]);
      void savePins(ids);
    }
    /** Pinned cards are dragged into order with a mouse; the menu's Move entries do the same from a keyboard or a phone. */
    function wirePinDrag(grid){
      let dragged = null, last = null, settled = 0;
      const cardsOf = () => [...grid.querySelectorAll('[data-card]')];
      grid.addEventListener('dragstart', (event) => {
        dragged = event.target.closest?.('[data-card][data-pinned]') || null;
        if (!dragged) return;
        closeVersions();
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', '');
        requestAnimationFrame(() => dragged?.classList.add('dragging'));
      });
      grid.addEventListener('dragover', (event) => {
        if (!dragged) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const over = event.target.closest?.('[data-card]');
        // A card still gliding under the pointer is not a new place.
        if (!over || over === dragged || (over === last && Date.now() < settled)) return;
        last = over;
        settled = Date.now() + 280;
        const cards = cardsOf(), change = () => over[cards.indexOf(over) > cards.indexOf(dragged) ? 'after' : 'before'](dragged);
        if (calm()) change(); else glide(cardsOf, change, dragged);
      });
      grid.addEventListener('drop', (event) => { if (dragged) event.preventDefault(); });
      grid.addEventListener('dragend', () => {
        if (!dragged) return;
        dragged.classList.remove('dragging');
        dragged = last = null;
        // A filter may hide some pinned ones: those keep their places, and the ones on screen take the new order.
        const shown = cardsOf().map((card) => card.dataset.cardId), ids = pinnedIds(), next = ids.map((id) => shown.includes(id) ? null : id);
        shown.forEach((id) => { next[next.indexOf(null)] = id; });
        if (next.join() !== ids.join()) void savePins(next);
      });
    }

    // -- a card's earlier versions (version-history.js), opening outward under its row
    function closeVersions(){ state.versions?.close(); }
    async function toggleVersions(card, kind, row){
      const again = state.versions?.el.dataset.versionsOf === cleanText(row.id);
      closeVersions();
      if (again) return;
      const { openVersions } = await import(documentModuleUrl('./version-history.js'));
      if (state.destroyed || !card.isConnected || state.versions) return;
      const button = card.querySelector('[data-card-versions]');
      const view = state.versions = openVersions({
        orgId: orgId(), kind, row, text: themeText, openModal,
        toast: (message, ok) => showToast(studioTitle(), message, ok),
        onClose(){
          if (state.versions !== view) return;
          const inside = view.el.contains(document.activeElement);
          state.versions = null;
          card.classList.remove('versions-open');
          button.setAttribute('aria-expanded', 'false');
          if (inside) (button.hidden ? card.querySelector('[data-card-menu]') : button).focus({ preventScroll: true });
        },
        onPublished: () => { if (kind === 'theme') { state.catalog = null; void loadCatalog(); } void loadLists(); }
      });
      card.classList.add('versions-open');
      button.setAttribute('aria-expanded', 'true');
      card.after(view.el);
      void view.el.offsetHeight;
      view.el.classList.add('open');
      // Into view once it has its height, and no further than needed.
      setTimeout(() => { if (state.versions === view) view.el.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }, 260);
    }
    function refreshVersions(){
      const open = state.versions, row = open && listKind() && cardRow(listKind(), open.el.dataset.versionsOf);
      if (row) open.refresh(row);
    }
    const versionsItem = (trigger, kind, row) => Number(row.current_version) > 1
      ? [{ icon: 'fa-clock-rotate-left', label: themeText('card_versions', 'Earlier versions'), onSelect: () => toggleVersions(trigger.closest('[data-card]'), kind, row) }] : [];
    const restoreItem = (kind, row) => ({ icon: 'fa-box-open', label: themeText('card_restore', 'Restore'), onSelect: () => restoreArchived(kind, row) });

    function openTemplateActionsMenu(trigger, tpl){
      if (isArchived(tpl)) { openFloatingMenu(trigger, [restoreItem('template', tpl)]); return; }
      const id = cleanText(tpl.id), pins = pinnedIds(), at = pins.indexOf(id);
      openFloatingMenu(trigger, [
        { icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_5b9378df7220c1","Edit") ?? "Edit"), onSelect: () => openTemplateEditor(tpl) },
        ...(objectValue(tpl.metadata).default_for_type === true ? [] : [{ icon: 'fa-star', label: themeText('card_make_default', 'Make default'), onSelect: () => setDefaultTemplate(tpl) }]),
        { icon: 'fa-thumbtack', label: at < 0 ? themeText('card_pin', 'Pin for everyone') : themeText('card_unpin', 'Unpin for everyone'), onSelect: () => togglePin(id) },
        ...(at > 0 ? [{ icon: 'fa-arrow-left', label: themeText('card_pin_earlier', 'Move earlier'), onSelect: () => movePin(id, -1) }] : []),
        ...(at >= 0 && at < pins.length - 1 ? [{ icon: 'fa-arrow-right', label: themeText('card_pin_later', 'Move later'), onSelect: () => movePin(id, 1) }] : []),
        ...versionsItem(trigger, 'template', tpl),
        { icon: 'fa-copy', label: (globalThis.PlatformLanguage?.text("documents","m_24fc1d3519ef6a","Duplicate") ?? "Duplicate"), onSelect: () => duplicateTemplate(tpl) },
        { icon: 'fa-box-archive', label: (globalThis.PlatformLanguage?.text("documents","m_5546a92389e386","Archive") ?? "Archive"), danger: true, onSelect: () => archiveTemplate(tpl) }
      ]);
    }

    // ------------------------------------------------------------------ cards
    // Themes, templates, workflows and folder items are one near-square card: the thing's own picture on top
    // (documents/thumbnails.ts), its name and details under it, its actions behind the one menu button.
    const CARDS = {
      theme: { rows: () => state.themes, open: (row) => openThemeEditor(row), menu: (trigger, row) => openThemeActionsMenu(trigger, row) },
      template: { rows: () => state.templates, open: (row) => openTemplateEditor(row), menu: (trigger, row) => openTemplateActionsMenu(trigger, row) },
      workflow: { rows: () => state.workflows, open: (row) => openWorkflowEditor(row), menu: (trigger, row) => openWorkflowActionsMenu(trigger, row) },
      item: { rows: () => state.folderItems[cleanText(currentFolder()?.id)], open: (row) => openFolderItem(row, currentFolder()), menu: (trigger, row) => openFolderItemActionsMenu(trigger, row, currentFolder()) }
    };
    const cardRow = (kind, id) => [...arrayValue(CARDS[kind]?.rows()), ...arrayValue(objectValue(state.filters[kind]).archivedRows)].find((row) => cleanText(row.id) === id);
    const studioTitle = () => globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates";

    // A list whose things have no picture of their own (workflows: an icon) uses the short icon tile, 3-4 to a desktop row.
    const ICON_ONLY = new Set(['workflow']);
    const gridClass = (kind) => ICON_ONLY.has(kind) ? 'fmdx-tile-grid fmdx-tile-grid-compact' : 'fmdx-tile-grid';
    function cardHtml(kind, row){
      const button = (name, icon, label) => `<button type="button" class="fmdx-icon-btn" data-card-${name} aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
      return `<div class="fmdx-tile${ICON_ONLY.has(kind) ? ' fmdx-tile-compact' : ''}" data-card="${kind}" data-card-id="${esc(row.id)}">
          <button type="button" class="fmdx-tile-open" data-card-open>
            <span class="fmdx-thumb" data-card-picture></span>
            <span class="fmdx-tile-info" data-card-info></span>
          </button>
          ${kind === 'template' ? button('pin', 'fa-thumbtack', themeText('card_pin', 'Pin for everyone')) : ''}
          <button type="button" class="fmdx-icon-btn" data-card-menu title="${esc(themeText('card_actions', 'Actions'))}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("documents","m_4ced6981451d49",`Actions for ${v1}`,{v1}) ?? `Actions for ${v1}`)(esc(firstText(row.name, 'item')))}"><i class="fas fa-ellipsis"></i></button>
          ${kind === 'item' ? '' : button('versions', 'fa-clock-rotate-left', themeText('card_versions', 'Earlier versions'))}
        </div>`;
    }
    const cardGridHtml = (kind, rows) => `<div class="${gridClass(kind)}">${rows.map((row) => cardHtml(kind, row)).join('')}</div>`;

    const wireCards = (body) => body.querySelectorAll('[data-card]').forEach((card) => { wireCard(card); fillCard(card); });
    function wireCard(card){
      const { card: kind, cardId } = card.dataset;
      const on = (name, run) => card.querySelector(`[data-card-${name}]`)?.addEventListener('click', (event) => {
        event.stopPropagation();
        const row = cardRow(kind, cardId);
        if (row) run(row, event.currentTarget);
      });
      const menu = card.querySelector('[data-card-menu]');
      on('open', (row) => { if (isArchived(row)) CARDS[kind].menu(menu, row); else CARDS[kind].open(row); });
      on('menu', (row) => CARDS[kind].menu(menu, row));
      on('pin', () => togglePin(cardId));
      on('versions', (row) => toggleVersions(card, kind, row));
    }

    /** A card's details and picture, as its row is now. Run again on a live card, it changes only what differs. */
    function fillCard(card){
      const kind = card.dataset.card, row = cardRow(kind, card.dataset.cardId);
      if (!row) return;
      const info = cardInfoHtml(kind, row);
      const infoEl = card.querySelector('[data-card-info]');
      if (infoEl._html !== info) { infoEl._html = info; infoEl.innerHTML = info; }
      const versions = card.querySelector('[data-card-versions]'), pin = card.querySelector('[data-card-pin]');
      if (versions) {
        const none = !(Number(row.current_version) > 1) || isArchived(row);
        if (versions.hidden !== none) versions.hidden = none;
        if (!versions.hasAttribute('aria-expanded')) versions.setAttribute('aria-expanded', 'false');
      }
      if (card.hasAttribute('data-archived') !== isArchived(row)) card.toggleAttribute('data-archived', isArchived(row));
      if (pin) {
        const on = card.hasAttribute('data-pinned'), label = on ? themeText('card_unpin', 'Unpin for everyone') : themeText('card_pin', 'Pin for everyone');
        if (pin.getAttribute('aria-pressed') !== String(on)) { pin.setAttribute('aria-pressed', String(on)); pin.setAttribute('aria-label', label); pin.setAttribute('data-fm-tooltip', label); }
        if (pin.hidden !== isArchived(row)) pin.hidden = isArchived(row);
      }
      const picture = card.querySelector('[data-card-picture]');
      if (kind === 'item' && !isDocItem(row)) paintUpload(picture, row);
      else if (kind === 'workflow') api()?.thumbnails?.icon(picture, scriptsOnly && (!row.icon || row.icon_source === 'default') ? 'fa-phone-volume' : row.icon);
      else api()?.thumbnails?.paint(picture, orgId(), kind, row);
    }

    function cardInfoHtml(kind, row){
      const when = row.updated_at ? timeAgo(row.updated_at) : '';
      const updated = when ? themeText('theme_card_updated', 'updated {when}', { when }) : '';
      const details = (parts, extra = '') => `<strong>${esc(firstText(row.name, 'Untitled'))}</strong><small>${extra}<span>${esc(parts.filter(Boolean).join(' · '))}</span></small>`;
      if (kind === 'item') return details([objectValue(row.piece).product || (ITEM_TYPE_META[cleanText(row.item_type)] || ITEM_TYPE_META.file).label, updated]);
      const draft = objectValue(objectValue(row.draft).definition);
      const edited = row.has_draft === true || Object.keys(draft).length > 0;
      // One short line: what it is, and what is out of the ordinary about it. An active, published one says only its type.
      const status = cleanText(row.status).toLowerCase(), unpublished = edited ? themeText('theme_widgets_unpublished', 'Unpublished changes') : '';
      const odd = status && status !== 'active' ? { draft: themeText('card_status_draft', 'Draft'), archived: themeText('list_archived', 'Archived') }[status] || status : unpublished;
      // A call script has no document type (GP-708): its line says what is out of the ordinary, else when it changed.
      if (scriptsOnly && kind === 'workflow') return details([odd || updated || st('call_scripts_card_kind', 'Call script')]);
      if (kind === 'theme') {
        const colors = objectValue(objectValue((edited ? draft : objectValue(row.definition)).tokens).colors);
        return details([odd], `<span class="fmdx-theme-dots">${['primary', 'accent', 'text'].map((key) => `<i style="background:${esc(tokenColor(colors[key], key === 'text' ? '#111827' : studioBrandColor(key === 'accent' ? 'secondary' : 'primary')))}"></i>`).join('')}</span>`);
      }
      const star = themeText('card_default', 'Default for its type');
      return details([typeOfRow(kind, row).label, odd], kind === 'template' && objectValue(row.metadata).default_for_type === true ? `<i class="fas fa-star" role="img" aria-label="${esc(star)}" title="${esc(star)}"></i>` : '');
    }

    /** An uploaded photo is its own picture, at card size; any other file is a sheet with its type on it. */
    function paintUpload(el, item){
      const ref = objectValue(item.media_ref);
      const name = firstText(ref.file_name, item.name), ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || '';
      const sheet = () => { el.classList.remove('photo'); el.innerHTML = `<span class="fmdx-thumb-file">${esc((ext || (ITEM_TYPE_META[cleanText(item.item_type)] || ITEM_TYPE_META.file).label).toUpperCase())}</span>`; };
      const mediaId = firstText(ref.media_id, ref.id), video = /^video\//i.test(firstText(ref.content_type, ref.mime_type)) || /^(mp4|mov|webm|m4v)$/i.test(ext);
      const source = video || cleanText(item.item_type) !== 'media' ? '' : ref.url || (mediaId ? window.PlatformAPI?.media?.imageUrl?.(orgId(), mediaId, 'thumb_640') || mediaRefUrl(ref, 'thumb_640') : '');
      if (el.dataset.key === (source || ext || '-')) return;
      el.dataset.key = source || ext || '-';
      if (!source) { sheet(); return; }
      el.classList.add('photo');
      const image = new Image();
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.onerror = sheet;
      image.src = source;
      el.replaceChildren(image);
    }

    /** A picture was drawn, for this person's change or someone else's: its card follows without the list being redrawn. */
    let cardsTimer = 0;
    function onThumbnail(drawn){
      if (state.destroyed) return;
      if (!drawn) { rereadCards(300); return; }
      const lists = { theme: [state.themes], template: [state.templates], item: Object.values(state.folderItems) }[drawn.kind] || [];
      for (const row of lists.flatMap(arrayValue).filter((entry) => cleanText(entry.id) === drawn.id)) {
        const part = drawn.draft ? 'draft_thumbnail' : 'thumbnail';
        // A picture that replaces another belongs to a change: the details under it are read again.
        if (row[part]?.key) rereadCards(900);
        row[part] = drawn.thumbnail;
      }
      const card = [...root.querySelectorAll(`[data-card="${drawn.kind}"]`)].find((entry) => entry.dataset.cardId === drawn.id);
      if (card) fillCard(card);
      state.versions?.drawn(drawn);
    }
    function rereadCards(wait){
      clearTimeout(cardsTimer);
      cardsTimer = setTimeout(async () => {
        const showing = () => !state.destroyed && state.active !== false && state.view === 'list' && !document.hidden;
        if (!showing() || !api()) return;
        const tab = state.tab, folderId = isFolderTab() ? cleanText(currentFolder()?.id) : '';
        const res = await (folderId ? api().folders.items.list(orgId(), folderId) : ['themes', 'templates', 'workflows'].includes(tab) ? api()[tab].list(orgId()) : Promise.resolve(null)).catch(() => null);
        if (!res || !showing() || state.tab !== tab) return;
        const rows = arrayValue(folderId ? res.items : res[tab]).map(objectValue);
        if (folderId) state.folderItems[folderId] = rows; else state[tab] = rows;
        if (folderId) root.querySelectorAll('[data-card]').forEach(fillCard); else redrawList();
        refreshVersions();
      }, wait);
    }

    async function duplicateTemplate(tpl, button){
      if (button) button.disabled = true;
      try {
        const definition = (await templateDefinition(tpl)) || blankDefinition(tpl.document_type);
        await api().templates.create(orgId(), {
          name: `${firstText(tpl.name, 'Template')} (copy)`,
          tags: arrayValue(tpl.tags),
          document_type: cleanText(tpl.document_type) || 'generic',
          definition
        });
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_a8cfd2d4eacb65","Template duplicated.") ?? "Template duplicated."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not duplicate the template.'), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    async function archiveTemplate(tpl){
      const prompt = `Archive "${firstText(tpl.name, 'this template')}"? Existing documents keep their issued version.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().templates.archive(orgId(), tpl.id);
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_1da828e5f6c1ce","Template archived.") ?? "Template archived."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not archive the template.'), false);
      }
    }

    // Org default for the type: metadata.default_for_type=true on this one,
    // cleared client-side on its peers (contract leaves the flag to metadata).
    async function setDefaultTemplate(tpl, button){
      if (button) button.disabled = true;
      try {
        await api().templates.patch(orgId(), tpl.id, { metadata: { ...objectValue(tpl.metadata), default_for_type: true } });
        const peers = arrayValue(state.templates).filter((t) => (
          cleanText(t.id) !== cleanText(tpl.id)
          && cleanText(t.document_type).toLowerCase() === cleanText(tpl.document_type).toLowerCase()
          && objectValue(t.metadata).default_for_type === true
        ));
        for (const peer of peers) {
          await api().templates.patch(orgId(), peer.id, { metadata: { ...objectValue(peer.metadata), default_for_type: false } }).catch(() => {});
        }
        showToast(toastTitle(), ((v0,v1) => globalThis.PlatformLanguage?.text("documents","m_86def4c38d5939",`"${v0}" is now the default ${v1} template.`,{v0,v1}) ?? `"${v0}" is now the default ${v1} template.`)(firstText(tpl.name, 'Template'),typeLabel(tpl.document_type, state.catalog?.types).toLowerCase()), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not set the default template.'), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    function renderThemeList(body){
      const themes = arrayValue(state.themes).filter((t) => cleanText(t.status).toLowerCase() !== 'archived');
      if (!themes.length) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-palette"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_879da400b922a1","No themes yet") ?? "No themes yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_ff2de1607328d0","Themes carry your colors, fonts, and page chrome — one theme restyles every document type together.") ?? "Themes carry your colors, fonts, and page chrome — one theme restyles every document type together.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_015bb33b569839"," New theme") ?? " New theme")}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => openNewThemeModal());
        return;
      }
      drawCardList(body, 'theme');
    }

    // Shared floating kebab menu (theme cards, folder tabs, folder items) —
    // positioned against the trigger, closed on outside pointerdown / Escape.
    let floatingMenu = null;
    let floatingMenuTrigger = null;

    function closeFloatingMenu(){
      if (!floatingMenu) return;
      floatingMenu.remove();
      floatingMenu = null;
      floatingMenuTrigger = null;
      document.removeEventListener('pointerdown', closeFloatingMenuOutsidePointer, true);
      document.removeEventListener('keydown', closeFloatingMenuOnEscape, true);
    }

    function closeFloatingMenuOutsidePointer(event){
      if (floatingMenu?.contains(event.target) || floatingMenuTrigger?.contains(event.target)) return;
      closeFloatingMenu();
    }

    function closeFloatingMenuOnEscape(event){
      if (event.key === 'Escape') closeFloatingMenu();
    }

    /** items: [{ icon, label, danger?, onSelect }] */
    function openFloatingMenu(trigger, items){
      closeFloatingMenu();
      const menu = document.createElement('div');
      menu.className = 'fmdx-menu';
      menu.setAttribute('role', 'menu');
      menu.style.minWidth = '190px';
      menu.innerHTML = arrayValue(items).map((item, index) => `
        <button type="button" class="fmdx-menu-item" data-menu-index="${index}" ${item.danger ? 'style="color:#b42318"' : ''}>
          <i class="fas ${esc(item.icon)}" ${item.danger ? 'style="color:#b42318"' : ''}></i><span>${esc(item.label)}</span>
        </button>`).join('');
      document.body.appendChild(menu);
      floatingMenu = menu;
      floatingMenuTrigger = trigger;
      const rect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, rect.right - menuRect.width));
      const below = rect.bottom + 6;
      const top = below + menuRect.height <= window.innerHeight - 8
        ? below
        : Math.max(8, rect.top - menuRect.height - 6);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      menu.querySelectorAll('[data-menu-index]').forEach((btn) => btn.addEventListener('click', () => {
        const item = arrayValue(items)[Number(btn.dataset.menuIndex)];
        closeFloatingMenu();
        item?.onSelect?.();
      }));
      setTimeout(() => {
        document.addEventListener('pointerdown', closeFloatingMenuOutsidePointer, true);
        document.addEventListener('keydown', closeFloatingMenuOnEscape, true);
      }, 0);
      menu.querySelector('[data-menu-index]')?.focus();
    }

    function openThemeActionsMenu(trigger, theme){
      openFloatingMenu(trigger, [
        { icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_33b3fd936fdbdc","Edit theme") ?? "Edit theme"), onSelect: () => openThemeEditor(theme) },
        ...versionsItem(trigger, 'theme', theme),
        { icon: 'fa-copy', label: (globalThis.PlatformLanguage?.text("documents","m_6178df8e88c8e1","Duplicate theme") ?? "Duplicate theme"), onSelect: () => duplicateTheme(theme) },
        { icon: 'fa-box-archive', label: (globalThis.PlatformLanguage?.text("documents","m_d5098c84051c53","Archive theme") ?? "Archive theme"), danger: true, onSelect: () => archiveTheme(theme) }
      ]);
    }

    async function duplicateTheme(theme){
      try {
        const definition = (await themeDefinition(theme)) || defaultThemeDefinition();
        await api().themes.create(orgId(), {
          name: `${firstText(theme.name, 'Theme')} (copy)`,
          definition,
          use_company_defaults: false
        });
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_bf5db74076b288","Theme duplicated.") ?? "Theme duplicated."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not duplicate the theme.'), false);
      }
    }

    async function archiveTheme(theme){
      const prompt = `Archive "${firstText(theme.name, 'this theme')}"? Existing documents keep their saved theme version.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().themes.archive(orgId(), theme.id);
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_4e2391e59d5a56","Theme archived.") ?? "Theme archived."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not archive the theme.'), false);
      }
    }

    // ------------------------------------------- folders (Marketing + custom)
    function mediaRefUrl(mediaRef, variant){
      const ref = typeof mediaRef === 'string' ? { media_id: mediaRef } : objectValue(mediaRef);
      if (ref.url) return ref.url;
      if (!window.PlatformAPI?.media?.fileUrl) return '';
      const id = firstText(ref.media_id, ref.id);
      return id ? window.PlatformAPI.media.fileUrl(orgId(), id, variant || ref.variant || 'original') : '';
    }

    function invalidateFolderItems(folderId){
      delete state.folderItems[cleanText(folderId)];
    }

    function openFolderActionsMenu(trigger, folder){
      openFloatingMenu(trigger, [
        { icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_4fbd57e6fae372","Rename folder") ?? "Rename folder"), onSelect: () => renameFolder(folder) },
        { icon: 'fa-trash-can', label: (globalThis.PlatformLanguage?.text("documents","m_b4a7a9edd9f873","Delete folder") ?? "Delete folder"), danger: true, onSelect: () => deleteFolder(folder) }
      ]);
    }

    function openNameModal({ title, icon, label, value, cta, onSave }){
      const modal = openModal(`
        <h2><i class="fas ${esc(icon || 'fa-pen')}"></i> ${esc(title)}</h2>
        <label class="fmdx-field"><span>${esc(label || 'Name')}</span><input type="text" data-name-input value="${esc(value || '')}"></label>
        <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-name-save><i class="fas fa-check"></i> ${esc(cta || 'Save')}</button></div>`);
      const input = modal.el.querySelector('[data-name-input]');
      const save = async () => {
        const name = cleanText(input.value);
        if (!name) { input.focus(); return; }
        const button = modal.el.querySelector('[data-name-save]');
        button.disabled = true;
        try {
          await onSave(name);
          modal.close();
        } catch (error) {
          button.disabled = false;
          showToast(toastTitle(), errorMessage(error, 'Something went wrong.'), false);
        }
      };
      modal.el.querySelector('[data-name-save]').addEventListener('click', save);
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });
      input.focus();
      input.select();
    }

    function openNewFolderModal(){
      openNameModal({
        title: (globalThis.PlatformLanguage?.text("documents","m_cc38a3691907b3","New folder") ?? "New folder"),
        icon: 'fa-folder-plus',
        label: (globalThis.PlatformLanguage?.text("documents","m_96112ed67bcbac","Folder name") ?? "Folder name"),
        cta: 'Create',
        onSave: async (label) => {
          const res = await api().folders.create(orgId(), { label });
          const folder = objectValue(res.folder || res);
          showToast(toastTitle(), ((v0) => globalThis.PlatformLanguage?.text("documents","m_41233ac28bf7ec",`"${v0}" created.`,{v0}) ?? `"${v0}" created.`)(firstText(folder.label, label)), true);
          await loadLists();
          state.tab = `folder:${cleanText(folder.id)}`;
          render();
        }
      });
    }

    function renameFolder(folder){
      openNameModal({
        title: (globalThis.PlatformLanguage?.text("documents","m_4fbd57e6fae372","Rename folder") ?? "Rename folder"),
        label: (globalThis.PlatformLanguage?.text("documents","m_96112ed67bcbac","Folder name") ?? "Folder name"),
        value: firstText(folder.label),
        onSave: async (label) => {
          await api().folders.patch(orgId(), folder.id, { label });
          await loadLists();
          render();
        }
      });
    }

    async function deleteFolder(folder){
      const prompt = `Delete "${firstText(folder.label, 'this folder')}"? Its contents are kept but the folder disappears from the studio.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().folders.archive(orgId(), folder.id);
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_98c741a42741d1","Folder deleted.") ?? "Folder deleted."), true);
        if (state.tab === `folder:${cleanText(folder.id)}`) state.tab = 'templates';
        await loadLists();
        render();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not delete the folder.'), false);
      }
    }

    // ----------------------------------------------------- folder item list
    async function loadFolderItems(folderId){
      try {
        const res = await api().folders.items.list(orgId(), folderId);
        state.folderItems[cleanText(folderId)] = arrayValue(res.items).map(objectValue);
      } catch (error) {
        state.folderItems[cleanText(folderId)] = [];
        showToast(toastTitle(), errorMessage(error, 'Could not load this folder.'), false);
      }
    }

    function renderFolderItemList(body){
      const folder = currentFolder();
      if (!folder) return;
      const folderId = cleanText(folder.id);
      const items = state.folderItems[folderId];
      if (!Array.isArray(items)) {
        body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ef1731c651caee","Loading folder") ?? "Loading folder")}</strong></div>`;
        loadFolderItems(folderId).then(() => {
          if (!state.destroyed && state.view === 'list' && state.tab === `folder:${folderId}`) render();
        });
        return;
      }
      if (folderId === MARKETING_FOLDER_ID) { renderMarketing(body, items, folder); return; }
      renderFolderItems(body, items, folder);
    }

    /** Marketing (marketing.js): what was made or uploaded, then the designs to make something from. */
    async function renderMarketing(body, items, folder){
      state.marketing?.destroy(); state.marketing = null;
      body.innerHTML = '<div data-mine></div><div data-designs></div>';
      const mine = body.querySelector('[data-mine]'), designs = body.querySelector('[data-designs]');
      if (items.length) { mine.innerHTML = `<h2 class="fmkt-h">${esc(themeText('mkt_yours', 'Yours'))}</h2>${cardGridHtml('item', items)}`; wireCards(body); }
      else designs.innerHTML = '<div class="fmdx-state"><div class="fmdx-spinner"></div></div>';
      try {
        const { mountDesigns } = await marketingModule();
        if (!designs.isConnected) return;
        const mounted = await mountDesigns(designs, { orgId:orgId(), menu:openFloatingMenu,
          openPiece:(item) => { invalidateFolderItems(folder.id); openFolderItemEditor(item, folder); },
          editDesign:(design) => openTemplateEditor({ id:design.id, name:design.name, document_type:'marketing' }),
          copyDesign:async (design) => {
            try {
              const made = await api().templates.create(orgId(), { name:`${design.name} (copy)`, document_type:'marketing', definition:await templateDefinition({ id:design.id, current_version:1 }) });
              openTemplateEditor(objectValue(made.template || made));
            } catch (error) { showToast(themeText('mkt_title', 'Marketing'), errorMessage(error, 'Could not duplicate the template.'), false); }
          } });
        if (!designs.isConnected) { mounted.destroy(); return; }
        state.marketing = mounted;
        if (!mounted.count && !items.length) renderFolderItems(body, items, folder);
      } catch (error) { console.warn('[documents] marketing', error); if (designs.isConnected && !items.length) renderFolderItems(body, items, folder); }
    }

    function renderFolderItems(body, items, folder){
      if (!items.length) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas ${String(esc(firstText(folder.icon, 'fa-folder')))}"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_2da7c8038631f3","Nothing here yet") ?? "Nothing here yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_e1d2bb78d22ce9","Upload media or files, or design a document — everything in this folder stays organized in one place.") ?? "Upload media or files, or design a document — everything in this folder stays organized in one place.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_5fe01108f83039"," New") ?? " New")}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => openNewFolderItemModal(folder));
        return;
      }
      body.innerHTML = cardGridHtml('item', items);
      wireCards(body);
    }

    function isDocItem(item){
      return ['document', 'visual_document'].includes(cleanText(item?.item_type));
    }

    function openFolderItem(item, folder){
      if (isDocItem(item)) { openFolderItemEditor(item, folder); return; }
      if (cleanText(item.item_type) === 'media') { openFolderItemPreview(item); return; }
      downloadFolderItem(item);
    }

    function openFolderItemActionsMenu(trigger, item, folder){
      const entries = [];
      if (isDocItem(item)) entries.push({ icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_5b9378df7220c1","Edit") ?? "Edit"), onSelect: () => openFolderItemEditor(item, folder) });
      entries.push({ icon: 'fa-eye', label: (globalThis.PlatformLanguage?.text("documents","m_afff48796c3165","Preview") ?? "Preview"), onSelect: () => openFolderItemPreview(item) });
      entries.push({ icon: 'fa-download', label: (globalThis.PlatformLanguage?.text("documents","m_871659bb2df660","Download") ?? "Download"), onSelect: () => downloadFolderItem(item) });
      entries.push({ icon: 'fa-i-cursor', label: (globalThis.PlatformLanguage?.text("documents","m_e32e6dab52dcf9","Rename") ?? "Rename"), onSelect: () => renameFolderItem(item) });
      entries.push({ icon: 'fa-box-archive', label: (globalThis.PlatformLanguage?.text("documents","m_5546a92389e386","Archive") ?? "Archive"), danger: true, onSelect: () => archiveFolderItem(item) });
      openFloatingMenu(trigger, entries);
    }

    function renameFolderItem(item){
      openNameModal({
        title: (globalThis.PlatformLanguage?.text("documents","m_22f99c71c3518b","Rename item") ?? "Rename item"),
        value: firstText(item.name),
        onSave: async (name) => {
          await api().folders.items.patch(orgId(), item.folder_id, item.id, { name });
          invalidateFolderItems(item.folder_id);
          render();
        }
      });
    }

    async function archiveFolderItem(item){
      const prompt = `Archive "${firstText(item.name, 'this item')}"? It disappears from the folder but is never truly deleted.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().folders.items.archive(orgId(), item.folder_id, item.id);
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_0ecc664a17a7a0","Item archived.") ?? "Item archived."), true);
        invalidateFolderItems(item.folder_id);
        render();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not archive the item.'), false);
      }
    }

    function downloadFolderItem(item){
      if (item.piece) { void marketingModule().then(({ openPrint }) => openPrint({ orgId:orgId(), itemId:item.id, name:item.name })); return; }
      if (isDocItem(item)) {
        const url = api().folders.itemPdfUrl?.(orgId(), item.folder_id, item.id);
        if (url) window.open(url, '_blank', 'noopener');
        return;
      }
      const url = mediaRefUrl(item.media_ref, 'original');
      if (!url) { showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_4dd57512381b98","This file has no stored media.") ?? "This file has no stored media."), false); return; }
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = firstText(objectValue(item.media_ref).file_name, item.name, 'download');
      anchor.rel = 'noopener';
      anchor.target = '_blank';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }

    async function openFolderItemPreview(item){
      if (cleanText(item.item_type) === 'media') {
        const url = mediaRefUrl(item.media_ref, 'original');
        openModal(`
          <h2><i class="fas fa-image"></i> ${esc(firstText(item.name, 'Media'))}</h2>
          <div style="display:grid;place-items:center;background:#0f172a;border-radius:12px;overflow:hidden;min-height:200px">
            <img src="${esc(url)}" alt="${esc(firstText(item.name, 'Media'))}" style="max-width:100%;max-height:70vh;display:block">
          </div>`, { className: 'fmdx-modal-wide' });
        return;
      }
      if (!isDocItem(item)) { downloadFolderItem(item); return; }
      const modal = openModal(`
        <h2><i class="fas fa-eye"></i> ${esc(firstText(item.name, 'Preview'))}</h2>
        <div data-item-preview style="background:#39435a;border-radius:12px;min-height:300px;max-height:70vh;overflow:auto;display:flex;justify-content:center;padding:20px">
          <div class="fmdx-state" style="margin:auto;border:0;background:transparent"><div class="fmdx-spinner"></div></div>
        </div>`, { className: 'fmdx-modal-wide' });
      const holder = modal.el.querySelector('[data-item-preview]');
      try {
        const res = await api().folders.items.get(orgId(), item.folder_id, item.id);
        const full = objectValue(res.item || res);
        const definition = objectValue(full.definition);
        if (!Object.keys(definition).length) throw new Error('This item has no content yet.');
        if (!window.FMDocRenderer?.render) throw new Error('The document renderer library is not loaded.');
        await loadCatalog();
        holder.innerHTML = '';
        const available = Math.max(240, holder.clientWidth - 40);
        const baseWidthPt = cleanText(item.item_type) === 'visual_document' ? 720 : 612;
        window.FMDocRenderer.render(holder, {
          document: clone(definition),
          theme: arrayValue(state.catalog?.themes)[0]?.definition || null,
          themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding) },
          mode: 'static',
          widgetData: {},
          scale: Math.min(1, available / (baseWidthPt * (96 / 72)))
        });
      } catch (error) {
        holder.innerHTML = `<div class="fmdx-state" style="margin:auto;border:0;background:transparent"><i class="fas fa-triangle-exclamation" style="color:#f5b357"></i><strong style="color:#e7ecf5">${(globalThis.PlatformLanguage?.htmlText("documents","m_fc865c9558abcb","Preview unavailable") ?? "Preview unavailable")}</strong><span style="color:#9aa6bd">${String(esc(errorMessage(error, '')))}</span></div>`;
      }
    }

    // ------------------------------------------------------ new folder item
    function blankViewDefinition(){
      // kind:"view" DocModel — the same flow-root shape the web editor and
      // websites seeds use (720pt design width, height grows with content).
      if (!window.FMDocModel?.createDocument) return null;
      try {
        const doc = window.FMDocModel.createDocument({ kind: 'view' });
        const rootNode = objectValue(doc.root);
        rootNode.frame = { ...objectValue(rootNode.frame), w: 720, h: 0, layout: 'flow' };
        rootNode.props = {
          ...objectValue(rootNode.props),
          flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }
        };
        rootNode.children = arrayValue(rootNode.children);
        doc.root = rootNode;
        doc.settings = { ...objectValue(doc.settings), paper: { size: { w_pt: 720 } } };
        return doc;
      } catch (error) {
        console.warn('Could not create a view document', error);
        return null;
      }
    }

    function pickFolderFiles(accept, onFiles){
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (accept) input.accept = accept;
      input.onchange = () => {
        const files = [...(input.files || [])];
        if (files.length) onFiles(files);
      };
      input.click();
    }

    async function uploadFolderItemFiles(folder, files, itemType){
      if (!window.PlatformAPI?.media?.upload) {
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_56c94155d45b25","Media uploads are unavailable in this session.") ?? "Media uploads are unavailable in this session."), false);
        return;
      }
      let uploaded = 0;
      for (const file of files) {
        try {
          const result = await window.PlatformAPI.media.upload(orgId(), file, {
            ownerType: 'document_folder_item',
            ownerId: cleanText(folder.id),
            collection: 'documents'
          });
          const media = objectValue(result.media || result);
          await api().folders.items.create(orgId(), folder.id, {
            item_type: itemType,
            name: firstText(file.name, 'Upload'),
            media_ref: {
              media_id: firstText(media.id, media.media_id),
              variant: 'original',
              file_name: cleanText(file.name),
              content_type: cleanText(file.type)
            }
          });
          uploaded += 1;
        } catch (error) {
          showToast(toastTitle(), errorMessage(error, `Could not upload ${file.name}.`), false);
        }
      }
      if (uploaded) showToast(toastTitle(), ((v0,v1) => globalThis.PlatformLanguage?.text("documents","m_8a29dd87263426",`${v0} ${v1} added.`,{v0,v1}) ?? `${v0} ${v1} added.`)(uploaded,uploaded === 1 ? 'item' : 'items'), true);
      invalidateFolderItems(folder.id);
      render();
    }

    function openNewFolderItemModal(folder){
      const modal = openModal(`<h2><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_5fe01108f83039"," New") ?? " New")}</h2><div data-nfi-body></div>`);
      const body = modal.el.querySelector('[data-nfi-body]');
      function renderChooser(){
        body.innerHTML = `
          <p class="fmdx-data-hint" style="margin-top:0">${((v0) => globalThis.PlatformLanguage?.htmlText("documents","m_8c389572b3287f",`Add to “${v0}”.`,{v0}) ?? `Add to “${v0}”.`)(esc(firstText(folder.label, 'this folder')))}</p>
          <div class="fmdx-pick-grid">
            <button type="button" class="fmdx-pick-card" data-nfi-kind="media">
              <span class="fmdx-pick-icon"><i class="fas fa-image"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_1e937a69c1930d","Media upload") ?? "Media upload")}</strong>
              <small>${(globalThis.PlatformLanguage?.htmlText("documents","m_f2720b2e2418c7","Photos & videos, stored with thumbnails") ?? "Photos & videos, stored with thumbnails")}</small>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="file">
              <span class="fmdx-pick-icon"><i class="fas fa-file-arrow-up"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ac237ff655738b","Document upload") ?? "Document upload")}</strong>
              <small>${(globalThis.PlatformLanguage?.htmlText("documents","m_9098a26abe330f","PDFs & files, stored as-is") ?? "PDFs & files, stored as-is")}</small>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="document">
              <span class="fmdx-pick-icon"><i class="fas fa-file-lines"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_9c9b98b1f4e8c9","Document") ?? "Document")}</strong>
              <small>${(globalThis.PlatformLanguage?.htmlText("documents","m_cae6c3227293b0","Page-based, opens in the document editor") ?? "Page-based, opens in the document editor")}</small>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="visual_document">
              <span class="fmdx-pick-icon"><i class="fas fa-object-group"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61a718221ec5f8","Visual document") ?? "Visual document")}</strong>
              <small>${(globalThis.PlatformLanguage?.htmlText("documents","m_24c9fe24d3a98f","Free-flowing canvas, opens in the visual editor") ?? "Free-flowing canvas, opens in the visual editor")}</small>
            </button>
          </div>`;
        body.querySelectorAll('[data-nfi-kind]').forEach((btn) => btn.addEventListener('click', () => {
          const kind = btn.dataset.nfiKind;
          if (kind === 'media' || kind === 'file') {
            modal.close();
            pickFolderFiles(kind === 'media' ? 'image/*,video/*' : '', (files) => uploadFolderItemFiles(folder, files, kind));
            return;
          }
          renderNameStep(kind);
        }));
      }
      function renderNameStep(kind){
        const meta = ITEM_TYPE_META[kind] || ITEM_TYPE_META.document;
        body.innerHTML = `
          <label class="fmdx-field"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("documents","m_52472813510e82",`${v0} name`,{v0}) ?? `${v0} name`)(esc(meta.label))}</span><input type="text" data-nfi-name placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_1a03e2f4ec7099","e.g. Company Brochure") ?? "e.g. Company Brochure")}"></label>
          <div class="fmdx-modal-foot">
            <button type="button" class="fmdx-btn" data-nfi-back><i class="fas fa-arrow-left"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_206d31a7c795c4"," Back") ?? " Back")}</button>
            <button type="button" class="fmdx-btn primary" data-nfi-create><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_93873c9aca2d63"," Create & design") ?? " Create & design")}</button>
          </div>`;
        const input = body.querySelector('[data-nfi-name]');
        body.querySelector('[data-nfi-back]')?.addEventListener('click', () => renderChooser());
        const create = async () => {
          const name = cleanText(input.value);
          if (!name) { input.focus(); return; }
          const button = body.querySelector('[data-nfi-create]');
          button.disabled = true;
          try {
            const definition = kind === 'visual_document'
              ? (blankViewDefinition() || blankDefinition('generic'))
              : blankDefinition('generic');
            if (kind !== 'visual_document') await applyFontToBlankDocument(definition);
            const res = await api().folders.items.create(orgId(), folder.id, { item_type: kind, name, definition });
            const item = objectValue(res.item || res);
            modal.close();
            invalidateFolderItems(folder.id);
            openFolderItemEditor(item, folder);
          } catch (error) {
            button.disabled = false;
            showToast(toastTitle(), errorMessage(error, 'Could not create the item.'), false);
          }
        };
        body.querySelector('[data-nfi-create]')?.addEventListener('click', create);
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') create(); });
        input.focus();
      }
      renderChooser();
    }

    // ------------------------------------------- folder item editor (autosave)
    function destroyFolderItemEditor(){
      state.pieceView?.destroy(); state.pieceView = null;
      clearTimeout(state.folderItemSaveTimer);
      try { state.folderItemAgent?.destroy?.(); } catch (e) {}
      state.folderItemAgent = null;
      state.pendingFolderItemAgentTask = null;
      try { state.itemEditorHandle?.destroy?.(); } catch (e) {}
      state.itemEditorHandle = null;
      window.Portal?.topbar?.releaseLeft?.(folderItemTopbarOwner);
      state.folderItemHeader = null;
    }

    function downloadDocumentData(documentDef, format, name){
      const base = firstText(name, 'Document').replace(/[\\/:*?"<>|]+/g, '-');
      const text = [];
      const visit = (node) => { if (node?.type === 'text') for (const block of arrayValue(node.props?.blocks)) text.push(arrayValue(block.runs).map((run) => cleanText(run.text)).join('')); for (const child of arrayValue(node?.children)) visit(child); };
      for (const page of arrayValue(documentDef?.pages)) visit(page);
      let blob; let ext;
      if (format === 'json') { blob = new Blob([JSON.stringify(documentDef, null, 2)], { type:'application/json' }); ext = 'json'; }
      else if (format === 'txt') { blob = new Blob([text.join('\n')], { type:'text/plain;charset=utf-8' }); ext = 'txt'; }
      else { blob = new Blob([`<!doctype html><meta charset="utf-8"><title>${base}</title><body>${text.map((line) => `<p>${esc(line) || '&nbsp;'}</p>`).join('')}</body>`], { type:'application/msword' }); ext = 'doc'; }
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${base}.${ext}`; document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function openFolderItemEditor(item, folder, options = {}){
      destroyFolderItemEditor();
      const folderId = firstText(folder?.id, item?.folder_id);
      const itemId = firstText(item?.id);
      const openToken = ++state.folderItemOpenToken;
      state.view = 'folder_item';
      requestEditorSidebar();
      state.folderItem = { ...objectValue(item), folder_id:folderId, id:itemId };
      state.folderItemDef = null;
      state.folderItemDirty = false;
      state.folderItemSaving = false;
      state.folderItemQueued = false;
      if (folderId) state.tab = `folder:${folderId}`;
      if (!options.fromRoute) {
        writeStudioRoute(state.tab, { studioSection:'folder', studioFolder:folderId, studioDocument:itemId }, { source:'documents-studio-document-open' });
      }
      renderFolderItemEditor();
      await loadCatalog();
      if (state.destroyed || openToken !== state.folderItemOpenToken) return;
      try {
        const res = await api().folders.items.get(orgId(), folderId, itemId);
        const full = objectValue(res.item || res);
        state.folderItem = { ...full, folder_id:firstText(full.folder_id, folderId), id:firstText(full.id, itemId) };
        state.folderItemDef = Object.keys(objectValue(full.definition)).length
          ? clone(full.definition)
          : (cleanText(full.item_type) === 'visual_document' ? (blankViewDefinition() || blankDefinition('generic')) : blankDefinition('generic'));
      } catch (error) {
        if (openToken !== state.folderItemOpenToken) return;
        showToast(toastTitle(), errorMessage(error, 'Could not open the item.'), false);
        closeFolderItemEditor({ fromRoute:options.fromRoute });
        return;
      }
      if (state.destroyed || state.view !== 'folder_item' || openToken !== state.folderItemOpenToken) return;
      if (state.folderItem.piece) {
        const { openPiece } = await marketingModule();
        if (state.destroyed || openToken !== state.folderItemOpenToken) return;
        state.folderItemHeader?.remove(); window.Portal?.topbar?.releaseLeft?.(folderItemTopbarOwner); state.folderItemHeader = null;
        state.pieceView = openPiece(root, { orgId:orgId(), itemId:state.folderItem.id, back:() => closeFolderItemEditor(), changed:() => invalidateFolderItems(folderId) });
        return;
      }
      renderFolderItemEditor();
      mountFolderItemCanvas();
    }

    async function closeFolderItemEditor(options = {}){
      // Flush a pending autosave so nothing typed in the last second is lost.
      clearTimeout(state.folderItemSaveTimer);
      if (state.folderItemDirty && !state.folderItemSaving) await saveFolderItem();
      if (!options.fromRoute) {
        const folderId = firstText(state.folderItem?.folder_id, cleanText(state.tab).replace(/^folder:/, ''));
        const result = window.Portal?.navigation?.backOrClose?.(
          ['studioDocument'],
          { studioSection:'folder', studioFolder:folderId || null, studioDocument:null },
          { source:'documents-studio-document-close' }
        );
        if (result?.backed) return;
      }
      state.folderItemOpenToken += 1;
      destroyFolderItemEditor();
      state.view = 'list';
      releaseEditorSidebar();
      if (state.folderItem?.folder_id) invalidateFolderItems(state.folderItem.folder_id);
      state.folderItem = null;
      state.folderItemDef = null;
      render();
    }

    function renderFolderItemEditor(){
      if (state.view !== 'folder_item') return;
      const item = state.folderItem || {};
      const meta = ITEM_TYPE_META[cleanText(item.item_type)] || ITEM_TYPE_META.document;
      const existing = root.querySelector('[data-studio-item-screen]');
      if (existing) {
        syncFolderItemHeader(item, meta);
        syncFolderItemHeaderHost();
        return;
      }
      root.innerHTML = `
        <div class="fmdx-shell">
          <div class="fmdx-studio-editor" data-studio-item-screen>
            <header class="fmdx-editor-top">
              <button type="button" class="fmdx-icon-btn" data-item-back title="${(globalThis.PlatformLanguage?.htmlText("documents","m_9a8ae4bb33e74e","Back to folder") ?? "Back to folder")}"><i class="fas fa-arrow-left"></i></button>
              <input class="fmdx-doc-title-input" data-item-name value="${String(esc(firstText(item.name, 'Untitled')))}" spellcheck="false">${arrayValue(state.folders).find((folder) => cleanText(folder.id) === cleanText(item.folder_id))?.system === true ? '' : '<button type="button" class="fmdx-btn" data-item-tags><i class="fas fa-tags"></i> Tags</button>'}
              <span class="fmdx-chip plain"><i class="fas ${String(esc(meta.icon))}" style="font-size:9px"></i> ${String(esc(meta.label))}</span>
              <span class="fmdx-save-state" data-item-save-state>${(globalThis.PlatformLanguage?.htmlText("documents","m_8942ebbfe02463","Saves automatically") ?? "Saves automatically")}</span>
            </header>
            <div class="fmdx-editor-main">
              <div class="fmdx-editor-canvas" data-item-canvas>
                <div class="fmdx-state" style="margin:20px"><div class="fmdx-spinner"></div><strong>${((v3) => globalThis.PlatformLanguage?.htmlText("documents","m_b9453f8651aeec",`Opening ${v3}`,{v3}) ?? `Opening ${v3}`)(esc(meta.label.toLowerCase()))}</strong></div>
              </div>
            </div>
          </div>
        </div>`;
      state.folderItemHeader = root.querySelector('[data-studio-item-screen] > .fmdx-editor-top');
      state.folderItemHeader?.querySelector('[data-item-back]')?.addEventListener('click', () => closeFolderItemEditor());
      state.folderItemHeader?.querySelector('[data-item-tags]')?.addEventListener('click', async () => {
        try { const { openTagManager } = await import(documentModuleUrl('./tag-manager.js')); await openTagManager(orgId(), { tags:arrayValue(state.folderItem.tags), save:async tags => { const result = await api().folders.items.patch(orgId(),state.folderItem.folder_id,state.folderItem.id,{ tags, expected_revision:state.folderItem.revision }); state.folderItem.tags=tags; if(result?.item?.revision) state.folderItem.revision=result.item.revision; } }); } catch(error) { showToast('Document tags',errorMessage(error),false); }
      });
      const titleInput = state.folderItemHeader?.querySelector('[data-item-name]');
      titleInput?.addEventListener('input', (event) => {
        sizeFolderItemTitle(event.target);
        if (state.folderItem) state.folderItem.name = event.target.value;
      });
      titleInput?.addEventListener('change', async (event) => {
        const name = cleanText(event.target.value) || 'Untitled';
        event.target.value = name;
        sizeFolderItemTitle(event.target);
        try {
          await api().folders.items.patch(orgId(), state.folderItem.folder_id, state.folderItem.id, { name });
          state.folderItem = { ...state.folderItem, name };
          invalidateFolderItems(state.folderItem.folder_id);
        } catch (error) {
          showToast(toastTitle(), errorMessage(error, 'Could not rename the item.'), false);
        }
      });
      syncFolderItemHeader(item, meta);
      syncFolderItemHeaderHost();
    }

    function sizeFolderItemTitle(input){
      if (!input) return;
      const canvas = sizeFolderItemTitle.canvas || (sizeFolderItemTitle.canvas = document.createElement('canvas'));
      const measure = canvas.getContext('2d');
      const style = window.getComputedStyle(input);
      if (measure) measure.font = style.font;
      const textWidth = measure ? measure.measureText(input.value || input.placeholder || (globalThis.PlatformLanguage?.text("documents","m_05017f54f07448","Untitled") ?? "Untitled")).width : String(input.value || '').length * 8;
      const maxWidth = Math.min(340, Math.max(150, window.innerWidth * .38));
      input.style.width = `${Math.max(44, Math.min(maxWidth, Math.ceil(textWidth + 22)))}px`;
    }

    function syncFolderItemHeader(item = state.folderItem || {}, meta = ITEM_TYPE_META[cleanText(state.folderItem?.item_type)] || ITEM_TYPE_META.document){
      const header = state.folderItemHeader;
      if (!header) return;
      const input = header.querySelector('[data-item-name]');
      const name = firstText(item.name, 'Untitled');
      if (input && document.activeElement !== input) input.value = name;
      sizeFolderItemTitle(input);
      const chip = header.querySelector('.fmdx-chip.plain');
      if (chip) chip.innerHTML = `<i class="fas ${esc(meta.icon)}" style="font-size:9px"></i> ${esc(meta.label)}`;
    }

    function syncFolderItemHeaderHost(){
      const header = state.folderItemHeader;
      const screen = root.querySelector('[data-studio-item-screen]');
      const main = screen?.querySelector('.fmdx-editor-main');
      if (!header || !screen || !main) return;
      const topbar = window.Portal?.topbar;
      const injected = state.active !== false && topbar?.isVisible?.() && topbar.mountLeft?.(folderItemTopbarOwner, header);
      header.classList.toggle('platform-topbar-injected', !!injected);
      if (!injected) {
        topbar?.releaseLeft?.(folderItemTopbarOwner);
        if (header.parentElement !== screen) screen.insertBefore(header, main);
      }
      sizeFolderItemTitle(header.querySelector('[data-item-name]'));
    }

    function folderItemDocumentActions(){
      const currentUrl = () => window.location.href;
      return {
        new: async () => { const folder = currentFolder(); await closeFolderItemEditor({ fromRoute:true }); if (!folder) return; writeStudioRoute(`folder:${folder.id}`, { studioSection:'folder', studioFolder:folder.id, studioDocument:null }, { replace:true, source:'documents-studio-document-new' }); requestAnimationFrame(() => openNewFolderItemModal(folder)); },
        open: () => closeFolderItemEditor(),
        copy: async () => {
          const definition = clone(state.itemEditorHandle?.getDocument?.() || state.folderItemDef);
          const res = await api().folders.items.create(orgId(), state.folderItem.folder_id, { item_type: state.folderItem.item_type, name: `${firstText(state.folderItem.name, 'Document')} (copy)`, definition });
          const item = objectValue(res.item || res);
          invalidateFolderItems(state.folderItem.folder_id);
          showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_a571fd03354b1f","Copy created.") ?? "Copy created."), true);
          if (item.id) openFolderItemEditor(item, currentFolder());
        },
        share: async () => {
          const data = { title: firstText(state.folderItem?.name, 'Document'), url: currentUrl() };
          if (navigator.share) await navigator.share(data);
          else { await navigator.clipboard?.writeText?.(data.url); showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_83b3cddc831f9d","Document link copied.") ?? "Document link copied."), true); }
        },
        email: () => { window.location.href = `mailto:?subject=${encodeURIComponent(firstText(state.folderItem?.name, 'Document'))}&body=${encodeURIComponent(currentUrl())}`; },
        download: async ({ format = 'pdf', document: documentDef } = {}) => { await saveFolderItem(); if (format === 'pdf') downloadFolderItem(state.folderItem); else downloadDocumentData(documentDef || state.folderItemDef, format, state.folderItem?.name); },
        rename: () => { const input = state.folderItemHeader?.querySelector('[data-item-name]'); input?.focus(); input?.select(); },
        move: () => {
          const choices = arrayValue(state.folders).filter((folder) => cleanText(folder.id) !== cleanText(state.folderItem?.folder_id));
          const modal = openModal(`<h2><i class="fas fa-folder-tree"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f560ff2bcfdb50"," Move document") ?? " Move document")}</h2><label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_9636a74fb73e2d","Destination folder") ?? "Destination folder")}</span><select data-move-folder>${String(choices.map((folder) => `<option value="${esc(folder.id)}">${esc(folder.label)}</option>`).join(''))}</select></label><div class="fmdx-modal-actions"><button type="button" class="fmdx-btn" data-move-cancel>${(globalThis.PlatformLanguage?.htmlText("documents","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="fmdx-btn primary" data-move-save ${String(choices.length ? '' : 'disabled')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_552d55b4b2e140","Move") ?? "Move")}</button></div>`);
          modal.el.querySelector('[data-move-cancel]')?.addEventListener('click', modal.close);
          modal.el.querySelector('[data-move-save]')?.addEventListener('click', async () => {
            const folderId = cleanText(modal.el.querySelector('[data-move-folder]')?.value);
            if (!folderId) return;
            await saveFolderItem();
            const res = await api().folders.items.patch(orgId(), state.folderItem.folder_id, state.folderItem.id, { folder_id: folderId });
            state.folderItem = { ...state.folderItem, ...objectValue(res.item || res), folder_id: folderId };
            invalidateFolderItems(folderId); modal.close(); showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_a6b49c975dfdae","Document moved.") ?? "Document moved."), true);
          });
        },
        versions: async () => {
          const item = state.folderItem || {};
          const modal = openModal(`<h2><i class="fas fa-clock-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_b5edeb48c05298"," Version history") ?? " Version history")}</h2><div class="fmdx-state" style="margin:0" data-item-versions><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_086b015c3e8bf8","Loading saved versions") ?? "Loading saved versions")}</strong></div>`);
          const result = await api().folders.items.versions(orgId(), item.folder_id, item.id);
          const versions = arrayValue(result.versions || result.items);
          const host = modal.el.querySelector('[data-item-versions]');
          if (!host) return;
          host.className = '';
          host.innerHTML = `<div class="fmdx-menu-note">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("documents","m_3a1a837e75bcde",`Current revision ${v0} · saved ${v1}`,{v0,v1}) ?? `Current revision ${v0} · saved ${v1}`)(Number(item.revision || 1),esc(item.updated_at ? timeAgo(item.updated_at) : 'just now'))}</div>${String(versions.length ? versions.map((version) => `<div class="fmdx-list-row"><div><strong>${((v0) => globalThis.PlatformLanguage?.htmlText("documents","m_b485bf55fda42c",`Revision ${v0}`,{v0}) ?? `Revision ${v0}`)(Number(version.source_revision || 0))}</strong><small>${esc(version.captured_at ? timeAgo(version.captured_at) : '')} · ${esc(firstText(version.updated_by_user_id, 'Autosave'))}</small></div></div>`).join('') : `<div class="fmdx-state" style="margin:0"><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_c2ca11a09530eb","No earlier versions yet") ?? "No earlier versions yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_7b5b72178f4987","Earlier revisions appear here after the document is saved.") ?? "Earlier revisions appear here after the document is saved.")}</span></div>`)}`;
        },
        trash: async () => { await archiveFolderItem(state.folderItem); await closeFolderItemEditor({ fromRoute:true }); },
        agent: ({ task } = {}) => {
          state.pendingFolderItemAgentTask = firstText(task) || null;
          state.itemEditorHandle?.openSidePanel?.('agent');
          if (state.folderItemAgent && state.pendingFolderItemAgentTask) {
            const prompt = state.pendingFolderItemAgentTask;
            state.pendingFolderItemAgentTask = null;
            state.folderItemAgent.send?.(prompt);
          }
        }
      };
    }

    function mountFolderItemAgent(host){
      try { state.folderItemAgent?.destroy?.(); } catch (e) {}
      state.folderItemAgent = null;
      if (!window.FMDocAgentPanel?.create) {
        host.innerHTML = `<div class="fmdx-state" style="margin:14px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_b81cd219469c9b","The document copilot library is not loaded.") ?? "The document copilot library is not loaded.")}</span></div>`;
        return;
      }
      const kickoff = firstText(state.pendingFolderItemAgentTask);
      state.pendingFolderItemAgentTask = null;
      state.folderItemAgent = window.FMDocAgentPanel.create(host, {
        orgId: orgId(),
        subjectId: firstText(state.folderItem?.id),
        title: (globalThis.PlatformLanguage?.text("documents","m_ec99d1d510fb3c","Document copilot") ?? "Document copilot"),
        initialMessage: kickoff,
        placeholder: (globalThis.PlatformLanguage?.text("documents","m_a6794f2378bc40","Describe the change…") ?? "Describe the change…"),
        welcome: 'Tell me what should change on this document — wording, layout, sections — and I’ll edit it in real time.',
        suggestions: [
          'Rewrite the introduction to be warmer',
          'Add a page with our workmanship warranty',
          'Make the totals section more prominent'
        ],
        getInput: () => ({
          mode: 'document',
          subject: {
            id: firstText(state.folderItem?.id),
            name: firstText(state.folderItem?.name),
            status: 'draft',
            document_type: cleanText(state.folderItem?.item_type) || 'document'
          },
          definition: objectValue(state.itemEditorHandle?.getDocument?.() || state.folderItemDef)
        }),
        onAction: (action) => {
          if (cleanText(objectValue(action).type) !== 'document.set_definition') return;
          const docModel = clone(objectValue(objectValue(action).document));
          if (!arrayValue(docModel.pages).length && !docModel.root) return;
          state.itemEditorHandle?.setDocument?.(clone(docModel), { source: 'agent' });
          state.folderItemDef = clone(state.itemEditorHandle?.getDocument?.() || docModel);
          state.folderItemDirty = true;
          setItemSaveState('Unsaved changes', 'dirty');
          scheduleFolderItemAutosave();
        }
      });
    }

    function setItemSaveState(text, cls){
      const el = state.folderItemHeader?.querySelector('[data-item-save-state]') || root.querySelector('[data-item-save-state]');
      if (!el) return;
      el.className = `fmdx-save-state ${cls || ''}`;
      el.textContent = text || '';
    }

    function mountFolderItemCanvas(){
      const canvas = root.querySelector('[data-item-canvas]');
      if (!canvas || !state.folderItemDef) return;
      if (!window.FMDocEditor?.mount) {
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-pen-ruler"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_d08399aef41777","Editor unavailable") ?? "Editor unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_a501de9d8db031","The document editor library is not loaded for this session.") ?? "The document editor library is not loaded for this session.")}</span></div>`;
        return;
      }
      canvas.innerHTML = '';
      // Visual documents use the web editor's "website" profile; if this
      // session ships an older doc-editor library, fall back to designer
      // rather than fail to mount (same guard as the web editor).
      const isVisualDocument = cleanText(state.folderItem?.item_type) === 'visual_document';
      let profile = isVisualDocument ? 'website' : 'designer';
      if (profile === 'website' && typeof window.FMDocEditor.registerProfile !== 'function') {
        profile = 'designer';
        console.warn('Templates: FMDocEditor "website" profile unavailable — falling back to "designer".');
      }
      try {
        // Shared visual-editor chrome (global FMVisualEditor): identical
        // Canva-style rail/panels as the Web Editor, document-flavored
        // defaults. Falls back to the bare doc editor on older loaders.
        const mountEditor = window.FMVisualEditor?.mount || window.FMDocEditor.mount;
        const chromeOpts = window.FMVisualEditor?.mount ? { chrome: {
          contentKind: 'document',
          orgId: orgId(),
          upload: { ownerType: 'document_folder_item', ownerId: firstText(state.folderItem?.id, 'item'), collection: 'documents' }
        } } : {};
        state.itemEditorHandle = mountEditor(canvas, {
          ...chromeOpts,
          document: clone(state.folderItemDef),
          theme: arrayValue(state.catalog?.themes)[0]?.definition || null,
          themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding) },
          profile,
          // Folder documents are word-processing documents, so open them in
          // Doc mode. Visual documents keep the free-form media canvas.
          mode: isVisualDocument ? 'visual' : 'doc',
          agentEnabled: capabilityEnabled('documents.agent'),
          catalog: state.catalog,
          capabilities: objectValue(state.catalog?.capabilities),
          resolveScope: TE.sampleScope(),
          collaboration: { actor: editorActor() },
          documentActions: folderItemDocumentActions(),
          sidePanels: capabilityEnabled('documents.agent')
            ? [{ id: 'agent', label: (globalThis.PlatformLanguage?.text("documents","m_b8071e017821d8","Agent") ?? "Agent"), render: (host) => mountFolderItemAgent(host) }]
            : [],
          onDictate: () => transcribeDocumentDictation(orgId(), state.folderItem?.name),
          media: {
            pick(){
              return pickDocumentMedia({ organizationId: orgId(), ownerType: 'document_folder_item', ownerId: firstText(state.folderItem?.id, 'item') });
            },
            url(mediaRef, variant){ return mediaRefUrl(mediaRef, variant); }
          },
          onChange: (doc) => {
            state.folderItemDef = doc;
            state.folderItemDirty = true;
            setItemSaveState('Unsaved changes', 'dirty');
            scheduleFolderItemAutosave();
          }
        });
      } catch (error) {
        console.warn('FMDocEditor mount failed', error);
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61445ee660b4e6","Editor failed to start") ?? "Editor failed to start")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
      }
    }

    function scheduleFolderItemAutosave(){
      clearTimeout(state.folderItemSaveTimer);
      state.folderItemSaveTimer = setTimeout(() => saveFolderItem(), 800);
    }

    async function saveFolderItem(){
      if (!state.folderItem?.id) return;
      if (state.folderItemSaving) { state.folderItemQueued = true; return; }
      state.folderItemSaving = true;
      setItemSaveState('Saving…', 'saving');
      try {
        const definition = clone(state.itemEditorHandle?.getDocument?.() || state.folderItemDef);
        const res = await api().folders.items.patch(orgId(), state.folderItem.folder_id, state.folderItem.id, {
          definition,
          expected_revision: Number(state.folderItem.revision || 0) || undefined
        });
        const updated = objectValue(res.item || res);
        if (updated.id) state.folderItem = { ...state.folderItem, ...updated };
        state.folderItemDirty = false;
        setItemSaveState('Saved', 'saved');
      } catch (error) {
        if (Number(error?.status) === 409) {
          setItemSaveState('Conflict — reopen to continue', 'error');
          showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_8fb661900ff3cb","Someone else saved this item. Go back and reopen it to continue.") ?? "Someone else saved this item. Go back and reopen it to continue."), false);
        } else {
          setItemSaveState('Save failed — retrying on next change', 'error');
          showToast(toastTitle(), errorMessage(error, 'Could not save the item.'), false);
        }
      } finally {
        state.folderItemSaving = false;
        if (state.folderItemQueued) { state.folderItemQueued = false; scheduleFolderItemAutosave(); }
      }
    }

    // -------------------------------------------------------- new template
    async function openNewTemplateModal(){
      await loadCatalog();
      const types = arrayValue(state.catalog.types).length
        ? state.catalog.types
        : Object.keys(TYPE_ICONS).filter((k) => k !== 'receipt').map((id) => ({ id, label: typeLabel(id), icon: TYPE_ICONS[id] }));
      let selectedType = '';
      const modal = openModal(`<h2><i class="fas fa-file-circle-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc61a22aa7a62e"," New template") ?? " New template")}</h2><div data-nt-body></div>`);
      const body = modal.el.querySelector('[data-nt-body]');
      function renderBody(){
        body.innerHTML = `
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_61cd09102e4af8","Document type") ?? "Document type")}</p>
          <div class="fmdx-pick-grid" style="margin-bottom:14px">
            ${String(types.map((type) => {
              const id = firstText(type.id, type.type);
              return `<button type="button" class="fmdx-pick-card ${selectedType === id ? 'selected' : ''}" data-nt-type="${esc(id)}">
                <span class="fmdx-pick-icon"><i class="fas ${esc(typeIcon(id, types))}"></i></span>
                <strong>${esc(typeLabel(id, types))}</strong>
              </button>`;
            }).join(''))}
          </div>
          <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_c4b7cbfdc9b700","Template name") ?? "Template name")}</span><input type="text" data-nt-name placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_a3fa22cfb77342","e.g. Roofing Proposal") ?? "e.g. Roofing Proposal")}" value="${String(selectedType ? esc(`${typeLabel(selectedType, types)} Template`) : '')}"></label>
          ${String(capabilityEnabled('documents.agent') ? `<label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_716c0be5c7a7c1","Describe it to the design copilot (optional)") ?? "Describe it to the design copilot (optional)")}</span><textarea data-nt-brief rows="3" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_a7231e6357e05e","Describe the pages and content you want the agent to build") ?? "Describe the pages and content you want the agent to build")}"></textarea></label>` : '')}
          ${String(capabilityEnabled('documents.agent') && capabilityEnabled('documents.ingestion') ? `<label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_037e435ae78813","Or upload examples (optional — PDFs or photos of your current documents)") ?? "Or upload examples (optional — PDFs or photos of your current documents)")}</span><input type="file" data-nt-files multiple accept="application/pdf,image/jpeg,image/png,image/webp"></label>` : '')}
          <label style="display:${String(capabilityEnabled('documents.agent') && capabilityEnabled('documents.ingestion') ? 'flex' : 'none')};align-items:flex-start;gap:8px;margin:2px 0 8px;font-size:12.5px;color:#344054;cursor:pointer">
            <input type="checkbox" data-nt-upload-intake style="margin-top:2px">
            <span><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_a8ed0c6ffb232c","Paper-upload template") ?? "Paper-upload template")}</strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_948818a6bffdc0"," — the document stays on paper. Instead of recreating pages, the copilot drafts the ") ?? " — the document stays on paper. Instead of recreating pages, the copilot drafts the ")}<em>${(globalThis.PlatformLanguage?.htmlText("documents","m_52ef509a9e98db","fields to capture") ?? "fields to capture")}</em>${(globalThis.PlatformLanguage?.htmlText("documents","m_d413785abac736"," from each uploaded contract (parties, dates, prices, signatures); you adjust them visually in the editor.") ?? " from each uploaded contract (parties, dates, prices, signatures); you adjust them visually in the editor.")}</span>
          </label>
          ${String(capabilityEnabled('documents.agent') && capabilityEnabled('documents.ingestion') ? `<p class="fmdx-data-hint" style="margin:0">${(globalThis.PlatformLanguage?.htmlText("documents","m_3dfffa1326b3b2","With examples the copilot recreates your existing paperwork as a reusable template and you refine it in the editor.") ?? "With examples the copilot recreates your existing paperwork as a reusable template and you refine it in the editor.")}</p>` : '')}
          <div class="fmdx-modal-foot">
            <button type="button" class="fmdx-btn primary" data-nt-create ${String(selectedType ? '' : 'disabled')}><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_93873c9aca2d63"," Create & design") ?? " Create & design")}</button>
          </div>`;
        body.querySelectorAll('[data-nt-type]').forEach((btn) => btn.addEventListener('click', () => { selectedType = btn.dataset.ntType; renderBody(); }));
        body.querySelector('[data-nt-create]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          const originalHtml = button.innerHTML;
          try {
            const name = firstText(body.querySelector('[data-nt-name]')?.value, `${typeLabel(selectedType, types)} Template`);
            const brief = firstText(body.querySelector('[data-nt-brief]')?.value);
            const exampleFiles = [...(body.querySelector('[data-nt-files]')?.files || [])];
            const uploadIntake = body.querySelector('[data-nt-upload-intake]')?.checked === true;
            if (uploadIntake) {
              // Paper-upload template: draft the FIELD SCHEMA (not pages).
              button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Drafting fields…';
              let created;
              if (exampleFiles.length) {
                const file = exampleFiles[0];
                const res = await api().ingestion.draftTemplate(orgId(), {
                  file_name: file.name,
                  content_type: cleanText(file.type) || undefined,
                  data_base64: await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '');
                    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
                    reader.readAsDataURL(file);
                  }),
                  name,
                  document_type: selectedType
                });
                const draft = objectValue(res.draft);
                if (firstText(draft.notes)) showToast(toastTitle(), cleanText(draft.notes), true);
                created = await api().templates.create(orgId(), {
                  name: firstText(name, draft.name),
                  document_type: firstText(draft.document_type, selectedType),
                  description: (globalThis.PlatformLanguage?.text("documents","m_a3b3f938c99af0","Paper contract upload with agent-assisted field extraction.") ?? "Paper contract upload with agent-assisted field extraction."),
                  definition: objectValue(draft.definition),
                  metadata: { intake: 'upload' }
                });
              } else {
                // No example: start from the standard contract fields.
                const definition = objectValue(window.FMDocModel?.createDocument?.({ kind: 'document', first_page_role: 'body', metadata: { intake: 'upload' } }));
                definition.params = {
                  customer_name: { type: 'string', label: (globalThis.PlatformLanguage?.text("documents","m_753e7b59d4e9aa","Customer name") ?? "Customer name") },
                  contract_date: { type: 'date', label: (globalThis.PlatformLanguage?.text("documents","m_5d35a4cf804863","Contract date") ?? "Contract date") },
                  total_cents: { type: 'currency', label: (globalThis.PlatformLanguage?.text("documents","m_1e2d8af0f2039b","Contract total") ?? "Contract total") },
                  deposit_cents: { type: 'currency', label: (globalThis.PlatformLanguage?.text("documents","m_894309a0cbf8a4","Deposit") ?? "Deposit") },
                  work_summary: { type: 'text', label: (globalThis.PlatformLanguage?.text("documents","m_655db76de2288c","Work summary") ?? "Work summary") }
                };
                definition.outputs = {
                  sig_customer: { type: 'signature', required: true, signer: 'customer', label: (globalThis.PlatformLanguage?.text("documents","m_043a279788edc3","Customer signature") ?? "Customer signature") },
                  sig_company: { type: 'signature', signer: 'internal', label: (globalThis.PlatformLanguage?.text("documents","m_4f0f06ee7056a5","Company signature") ?? "Company signature") }
                };
                definition.metadata = { ...objectValue(definition.metadata), intake: 'upload' };
                created = await api().templates.create(orgId(), {
                  name,
                  document_type: selectedType,
                  description: (globalThis.PlatformLanguage?.text("documents","m_a3b3f938c99af0","Paper contract upload with agent-assisted field extraction.") ?? "Paper contract upload with agent-assisted field extraction."),
                  definition,
                  metadata: { intake: 'upload' }
                });
              }
              const template = objectValue(created.template || created);
              modal.close();
              await loadLists();
              openTemplateEditor(template);
              return;
            }
            if (exampleFiles.length) {
              // Vision path: the server drafts the template from the examples;
              // the studio opens it beside the agent for refinement.
              button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Designing from your examples…';
              const files = [];
              for (const file of exampleFiles.slice(0, 6)) {
                files.push({
                  file_name: file.name,
                  content_type: cleanText(file.type) || undefined,
                  data_base64: await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '');
                    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
                    reader.readAsDataURL(file);
                  })
                });
              }
              const res = await api().templates.fromExamples(orgId(), {
                name,
                document_type: selectedType,
                ...(brief ? { notes: brief } : {}),
                files
              });
              const template = objectValue(res.template);
              if (firstText(res.notes)) showToast(toastTitle(), cleanText(res.notes), true);
              modal.close();
              await loadLists();
              openTemplateEditor(template);
              return;
            }
            const catalogType = types.find((t) => firstText(t.id, t.type) === selectedType) || {};
            // Seed from the type's seeded template when available, else blank.
            const seeded = arrayValue(catalogType.seeded_templates)[0];
            const definition = objectValue(seeded?.definition).pages ? clone(seeded.definition) : blankDefinition(selectedType);
            if (!objectValue(seeded?.definition).pages) await applyFontToBlankDocument(definition);
            definition.metadata = { ...objectValue(definition.metadata), document_type: selectedType };
            const res = await api().templates.create(orgId(), { name, document_type: selectedType, definition });
            const template = objectValue(res.template || res);
            state.pendingAgentBrief = brief || null;
            modal.close();
            await loadLists();
            openTemplateEditor({ ...template, definition: template.definition || definition });
          } catch (error) {
            button.disabled = false;
            button.innerHTML = originalHtml;
            showToast(toastTitle(), errorMessage(error, 'Could not create the template.'), false);
          }
        });
      }
      renderBody();
    }

    // ----------------------------------------------------- template editor
    // A template opens as the template workspace: the agentic flow `template_edit` (documents/template-flow.ts) about the
    // template, the agent on the left, and the template's document with its panel floating on the page beside it
    // (template-editor.js, the same pieces the assistant opens beside any conversation). Its header holds the name, the
    // save state, Save draft and Publish. Without the agent the same pieces fill the screen with the way back in the header.
    const TEMPLATE_FLOW = 'template_edit';
    /** A theme opened from a template's theme list. What was changed in the template is saved first. */
    async function editThemeFrom(theme){
      const token = state.templateEditor, at = token?.editor?.place?.(), template = state.template;
      if (!token) return;
      await token.store.flush();
      if (state.templateEditor !== token || token.store.dirty) return;
      destroyTemplateEditor();
      openThemeEditor(theme, { template, at });
    }
    function openTemplateEditor(template, at){
      state.templateAt = at || null;
      destroyTemplateEditor();
      state.view = 'template';
      requestEditorSidebar();
      state.template = objectValue(template);
      return renderTemplateEditor(true);
    }

    function destroyTemplateEditor(){
      const handle = state.templateEditor;
      state.templateEditor = null;
      try { handle?.releaseWidth?.(); } catch (e) {}
      try { handle?.releaseSearch?.(); } catch (e) {}
      try { handle?.releaseDock?.(); } catch (e) {}
      try { handle?.flow?.close?.(); } catch (e) {}
      try { handle?.editor?.destroy?.(); } catch (e) {}
      try { handle?.store?.release?.(); } catch (e) {}
      if (handle) window.PlatformAssistant?.dock?.syncButton?.();
    }

    /** Back to the host that embedded the editor: what was changed is published first, so the host reads it. */
    async function leaveEmbedded(){
      const store = state.templateEditor?.store;
      if (store?.changedHere && (store.dirty || store.hasDraft)) {
        if (!(await store.publish())) {
          showToast(toastTitle(), firstText(store.error, 'Could not publish the template.'), false);
          return;
        }
      }
      const template = store ? { ...state.template, ...objectValue(store.template) } : state.template;
      const published = Number(template?.current_version || 0) > embedVersion;
      destroyTemplateEditor();
      try { embed.onClose?.({ template, published }); } catch (error) { console.warn('Returning from the template editor failed', error); }
    }

    function closeTemplateEditor(){
      destroyTemplateEditor();
      state.view = 'list';
      releaseEditorSidebar();
      state.template = null;
      render();
      loadLists();
    }

    async function renderTemplateEditor(force){
      if (state.view !== 'template') return;
      if (root.querySelector('[data-studio-tpl-screen]') && !force) return;
      destroyTemplateEditor();
      root.innerHTML = `<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-template-workspace" data-studio-tpl-screen><div class="fmdx-state" style="margin:auto;border:0;background:transparent"><div class="fmdx-spinner"></div></div></div></div>`;
      const host = root.querySelector('[data-studio-tpl-screen]');
      const templateId = cleanText(state.template?.id);
      const token = { store: TE.store(orgId(), templateId) };
      state.templateEditor = token;
      // A phone has no room for the header search over an open template (GP-685).
      if (!embedded) token.releaseSearch = window.Portal?.topbar?.hidePhoneSearch?.('documents_studio') || null;
      const { store } = token, at = state.templateAt, editTheme = embedded ? undefined : (theme) => void editThemeFrom(theme);
      state.templateAt = null;
      if (embedded) void store.ready.then(() => { embedVersion = Number(store.template.current_version || 0); }, () => {});
      const backLabel = embedded ? firstText(embed.backLabel, 'Back') : (globalThis.PlatformLanguage?.text('documents', 'template_editor_back', 'Templates') ?? 'Templates');
      let leaving = false;
      const back = () => {
        if (leaving || state.templateEditor !== token) return;
        leaving = true;
        void (embedded ? leaveEmbedded() : store.flush().finally(() => { if (state.templateEditor === token) closeTemplateEditor(); })).finally(() => { leaving = false; });
      };
      // "Describe it" in New: told to the workspace's agent.
      let brief = firstText(state.pendingAgentBrief);
      state.pendingAgentBrief = null;
      // Made in New's workspace (GP-707): its conversation goes on here.
      const thread = cleanText(state.carryThread);
      state.carryThread = '';

      const player = await agenticPlayer(TEMPLATE_FLOW);
      if (state.templateEditor !== token) return;
      host.innerHTML = '';
      if (player) {
        try {
          token.flow = player.open(host, {
            orgId: orgId(), flowId: TEMPLATE_FLOW, subject: { template_id: templateId }, open: 'template', card: true, canvas: true, paneFirst: true, ...(thread ? { thread } : {}),
            style: { chat_side: 'left', chat_width: 26 },
            back: { label: backLabel, run: back },
            tabs: ['template'],
            ownHead: true,
            widgets: { template: {
              label: () => globalThis.PlatformLanguage?.text('documents', 'template_editor_tab', 'Template') ?? 'Template',
              layout: 'padded', phone: 'pane',
              mount(el){
                // A phone (GP-685): the template's name and version are the title of the workspace's row.
                const title = el.closest('.fmaf.is-phone')?.querySelector(':scope>.fmaf-head .fmaf-titles') || undefined;
                token.editor = TE.mountEditor(el, { store, at, editTheme, title, onHead: (height) => token.flow?.setHeadHeight(height), agent: {
                  // The menu's agent items: the conversation comes up, and what one asks for is said in it.
                  ask(task){ const flow = token.flow; if (!flow) return; flow.setChatHidden(false); if (task) flow.say(task); }
                } });
                return {
                  // What the agent pointed at: an item's settings or full view, the template's settings, or the document.
                  refresh(shown){ const set = objectValue(shown?.set); token.editor?.focus({ view: cleanText(set.view), node: cleanText(set.node), sample: cleanText(set.sample), count: Number(set.count) || 0, theme: cleanText(set.theme) }); },
                  destroy(){ token.editor?.destroy(); token.editor = null; }
                };
              }
            } },
            getContext: () => token.editor?.showing?.() || {},
            // The agent reads the draft: what is on screen is saved before it answers.
            onTurn: (phase) => { if (phase === 'sent') void store.flush(); },
            onClose: () => { if (state.templateEditor === token) back(); }
          });
          const handle = token.flow;
          // The workspace is a phone's or a desktop's from the moment it opens: past that width it is drawn again.
          const narrow = window.matchMedia?.('(max-width: 900px)');
          const redraw = () => void store.flush().finally(() => { if (state.templateEditor === token && !leaving) void renderTemplateEditor(true); });
          narrow?.addEventListener?.('change', redraw);
          token.releaseWidth = () => narrow?.removeEventListener?.('change', redraw);
          token.releaseDock = window.PlatformAssistant?.dock?.host?.(handle.element, { tray: true, isOpen: () => !handle.chatHidden, toggle: () => handle.setChatHidden(!handle.chatHidden) }) || null;
          if (brief) { const text = brief; brief = ''; void store.ready.then(() => { if (state.templateEditor === token) handle.say(text); }, () => {}); }
          return;
        } catch (error) {
          console.warn('[documents] the template agent could not open; the editor without it', error);
          try { token.flow?.close?.(); } catch (_) {}
          token.flow = null;
          host.innerHTML = '';
        }
      }
      const way = document.createElement('button');
      way.type = 'button';
      way.className = 'fmte-btn';
      way.dataset.tplBack = '';
      way.innerHTML = `<i class="fas fa-arrow-left"></i><span>${esc(backLabel)}</span>`;
      way.addEventListener('click', back);
      host.innerHTML = '<div class="fmdx-template-solo"></div>';
      token.editor = TE.mountEditor(host.firstChild, { store, at, editTheme, start: way });
      if (brief) showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","template_editor_brief_no_agent","The assistant is not available, so your description was not used.") ?? "The assistant is not available, so your description was not used."), false);
    }

    // ----------------------------------------------------------- workflows
    function workflowStepSummary(definition){
      return arrayValue(objectValue(definition).steps).map((stepValue) => {
        const step = objectValue(stepValue);
        const audiences = arrayValue(step.audience).map(cleanText).filter(Boolean);
        const items = (Array.isArray(step.sections) ? workflowSectionItems(step) : arrayValue(step.items)).map((item) => cleanText(objectValue(item).kind)).filter(Boolean);
        return { id: cleanText(step.id), title: firstText(step.title, step.id, 'Step'), audiences: audiences.length ? audiences : ['internal'], items };
      });
    }

    function renderWorkflowList(body){
      if (scriptsOnly && !arrayValue(state.workflows).length && !filterOf('workflow').archived) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-phone-volume"></i><strong>${esc(st('call_scripts_empty', 'No call scripts yet'))}</strong>${state.canEditScripts ? `<button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${esc(st('call_scripts_new', 'New script'))}</button>` : ''}</div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => openNewWorkflowModal());
        return;
      }
      if (!arrayValue(state.workflows).length && !filterOf('workflow').archived) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-list-check"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_a5f2d1a7c197e8","No workflows yet") ?? "No workflows yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_010acc914dcb68","Workflows are the guided steppers reps and customers walk through — they fill the same params and outputs the document renders.") ?? "Workflows are the guided steppers reps and customers walk through — they fill the same params and outputs the document renders.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(scriptsOnly ? esc(st('call_scripts_new_title', ' New call script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_71fab9f4454614"," New workflow") ?? " New workflow"))}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => openNewWorkflowModal());
        return;
      }
      drawCardList(body, 'workflow');
    }

    function openWorkflowActionsMenu(trigger, workflow){
      if (isArchived(workflow)) { openFloatingMenu(trigger, [restoreItem('workflow', workflow)]); return; }
      openFloatingMenu(trigger, [
        { icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_5b9378df7220c1","Edit") ?? "Edit"), onSelect: () => openWorkflowEditor(workflow) },
        ...versionsItem(trigger, 'workflow', workflow),
        { icon: 'fa-copy', label: (globalThis.PlatformLanguage?.text("documents","m_24fc1d3519ef6a","Duplicate") ?? "Duplicate"), onSelect: () => duplicateWorkflow(workflow) },
        { icon: 'fa-box-archive', label: (globalThis.PlatformLanguage?.text("documents","m_5546a92389e386","Archive") ?? "Archive"), danger: true, onSelect: () => archiveWorkflow(workflow) }
      ]);
    }

    async function workflowDefinition(workflow){
      if (arrayValue(objectValue(workflow?.definition).steps).length) return clone(workflow.definition);
      try {
        const detail = await api().workflows.get(orgId(), workflow.id);
        const record = objectValue(detail.workflow || detail);
        if (arrayValue(objectValue(record.definition).steps).length) return clone(record.definition);
      } catch (error) { console.warn('Workflow definition unavailable', error); }
      return null;
    }

    function blankWorkflowDefinition(name){
      return {
        schema_version: 1,
        name: firstText(name, 'New Workflow'),
        contract: { params: {}, outputs: {} },
        steps: [{ id: 'st_page_1', title: (globalThis.PlatformLanguage?.text("documents","m_6bb8069fae869e","Page 1") ?? "Page 1"), audience: ['internal'], sections: [{ id: 'sec_page_1', title: (globalThis.PlatformLanguage?.text("documents","m_2128b09a02a1b0","Field section") ?? "Field section"), items: [], style: {}, transition: { type: 'grow', duration_ms: 220 } }] }]
      };
    }

    async function duplicateWorkflow(workflow, button){
      if (button) button.disabled = true;
      try {
        const definition = (await workflowDefinition(workflow)) || blankWorkflowDefinition(workflow.name);
        await api().workflows.create(orgId(), { ...purpose, name: `${firstText(workflow.name, 'Workflow')} (copy)`, tags:arrayValue(workflow.tags), definition });
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_93bd678bd4a810","Workflow duplicated.") ?? "Workflow duplicated."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, `Could not duplicate the ${scriptsOnly ? 'script' : 'workflow'}.`), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    async function archiveWorkflow(workflow){
      const prompt = scriptsOnly ? st('call_scripts_archive', 'Archive "{name}"? Calls keep the version they started on.').replace('{name}', firstText(workflow.name, 'this script'))
        : `Archive "${firstText(workflow.name, 'this workflow')}"? Documents keep the version they were issued with.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        await api().workflows.archive(orgId(), workflow.id);
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_f7c07108755d43","Workflow archived.") ?? "Workflow archived."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, `Could not archive the ${scriptsOnly ? 'script' : 'workflow'}.`), false);
      }
    }

    // New script (GP-706): no modal. A blank, untitled call script opens in its workspace, where the agent asks what to
    // call it and what it should do (the agentic flow call_script_edit, comms/calls/script-agent.ts).
    let creatingScript = false;
    async function createCallScript(){
      if (creatingScript) return;
      creatingScript = true;
      const name = st('call_scripts_untitled', 'Untitled script');
      try {
        const definition = blankWorkflowDefinition(name);
        const res = await api().workflows.create(orgId(), { ...purpose, name, metadata: { untitled: true }, definition });
        const workflow = objectValue(res.workflow || res);
        await loadLists();
        await openWorkflowEditor({ ...workflow, definition: workflow.definition || definition });
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, 'Could not create the script.'), false);
      } finally {
        creatingScript = false;
      }
    }

    function openNewWorkflowModal(){
      if (scriptsOnly) { void createCallScript(); return; }
      const sources = arrayValue(state.workflows).filter((w) => cleanText(w.status).toLowerCase() !== 'archived');
      let sourceId = '';
      const modal = openModal(`<h2><i class="fas fa-list-check"></i>${(scriptsOnly ? esc(st('call_scripts_new_title', ' New call script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_71fab9f4454614"," New workflow") ?? " New workflow"))}</h2><div data-wf-body></div>`, { className: 'narrow' });
      const body = modal.el.querySelector('[data-wf-body]');
      function renderBody(){
        body.innerHTML = `
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_1ceddb8b63f512","Start from") ?? "Start from")}</p>
          <div class="fmdx-filter-chips" style="margin-bottom:14px">
            <button type="button" class="fmdx-filter-chip ${String(sourceId ? '' : 'active')}" data-wf-source="">${(scriptsOnly ? esc(st('call_scripts_blank', 'Blank script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_2416f559649d73","Blank workflow") ?? "Blank workflow"))}</button>
            ${String(sources.map((workflow) => `<button type="button" class="fmdx-filter-chip ${sourceId === cleanText(workflow.id) ? 'active' : ''}" data-wf-source="${esc(workflow.id)}">${esc(firstText(workflow.name, 'Workflow'))}</button>`).join(''))}
          </div>
          <label class="fmdx-field"><span>${(scriptsOnly ? esc(st('call_scripts_name', 'Script name')) : (globalThis.PlatformLanguage?.htmlText("documents","m_ae07d3959ed6a0","Workflow name") ?? "Workflow name"))}</span><input type="text" data-wf-name placeholder="${(scriptsOnly ? esc(st('call_scripts_name_example', 'e.g. First call')) : (globalThis.PlatformLanguage?.htmlText("documents","m_72a0e216fbae38","e.g. HVAC Start-Work Signature") ?? "e.g. HVAC Start-Work Signature"))}" value="${String(esc(sourceId ? `${firstText(sources.find((w) => cleanText(w.id) === sourceId)?.name, 'Workflow')} (copy)` : ''))}"></label>
          <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_552be4c8c79e7c","Describe it to the copilot (optional)") ?? "Describe it to the copilot (optional)")}</span><textarea data-wf-brief rows="3" placeholder="${(scriptsOnly ? esc(st('call_scripts_brief_example', 'e.g. Greet the caller, ask what they need and when they are free, then book a visit')) : (globalThis.PlatformLanguage?.htmlText("documents","m_cf3ea4c7e55f21","e.g. Field rep measures the roof, picks line items, customer reviews, signs, and pays a 25% deposit — the agent builds the steps and you refine together") ?? "e.g. Field rep measures the roof, picks line items, customer reviews, signs, and pays a 25% deposit — the agent builds the steps and you refine together"))}"></textarea></label>
          <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-wf-create><i class="fas fa-plus"></i>${(scriptsOnly ? esc(st('call_scripts_create', ' Create script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_b784be7d40f6fd"," Create workflow") ?? " Create workflow"))}</button></div>`;
        body.querySelectorAll('[data-wf-source]').forEach((btn) => btn.addEventListener('click', () => {
          sourceId = btn.dataset.wfSource || '';
          renderBody();
        }));
        body.querySelector('[data-wf-create]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const source = sources.find((w) => cleanText(w.id) === sourceId) || null;
            const name = firstText(body.querySelector('[data-wf-name]')?.value, source ? `${firstText(source.name, 'Workflow')} (copy)` : 'New Workflow');
            const definition = source ? ((await workflowDefinition(source)) || blankWorkflowDefinition(name)) : blankWorkflowDefinition(name);
            definition.name = name;
            const res = await api().workflows.create(orgId(), { ...purpose, name, tags:arrayValue(source?.tags), definition });
            const workflow = objectValue(res.workflow || res);
            state.pendingAgentBrief = firstText(body.querySelector('[data-wf-brief]')?.value) || null;
            modal.close();
            await loadLists();
            openWorkflowEditor({ ...workflow, definition: workflow.definition || definition });
          } catch (error) {
            button.disabled = false;
            showToast(toastTitle(), errorMessage(error, `Could not create the ${scriptsOnly ? 'script' : 'workflow'}.`), false);
          }
        });
      }
      renderBody();
    }

    async function openWorkflowEditor(workflow){
      closeScriptWorkspace();
      state.view = 'workflow';
      if (scriptsOnly) embed.onEditing?.(true);
      requestEditorSidebar();
      state.workflow = objectValue(workflow);
      state.workflowDef = null;
      state.workflowDirty = false;
      renderWorkflowEditor(true);
      await loadCatalog();
      const draft = await readScriptDraft(state.workflow);
      state.workflowDef = draft || (await workflowDefinition(state.workflow)) || blankWorkflowDefinition(state.workflow.name);
      if (state.destroyed || state.view !== 'workflow') return;
      if (draft) state.workflowDirty = true;
      renderWorkflowEditor(true);
      sayWorkspaceBrief();
    }

    // ── A workflow's or call script's draft (GP-706, GP-709) ─────────────────
    // What its editor and its agent are changing, kept on the server (the workflow's `draft`) until it is published: the
    // editor saves it a moment after each change, and the agent's call_script_write leaves pages of lines that the editor
    // lays out here (FMWorkflowEditor.stepFromLines) and saves as the definition; a workflow's agent (workflow_write)
    // leaves a whole definition.
    /** The script's draft definition (read fresh), or null when it has none. Pages the agent wrote are laid out and saved. */
    async function readScriptDraft(workflow){
      const id = cleanText(workflow?.id);
      if (!id) return null;
      let record = objectValue(workflow);
      try { const detail = objectValue(await api().workflows.get(orgId(), id)); record = objectValue(detail.workflow || detail); } catch (error) { return null; }
      if (cleanText(state.workflow?.id) === id) state.workflow = { ...state.workflow, ...record, draft: undefined };
      const draft = objectValue(record.draft);
      if (arrayValue(objectValue(draft.definition).steps).length) return clone(draft.definition);
      const pages = arrayValue(draft.pages);
      if (!pages.length || !window.FMWorkflowEditor?.stepFromLines) return null;
      const base = arrayValue(objectValue(record.definition).steps).length ? clone(record.definition) : blankWorkflowDefinition(record.name);
      const steps = pages.map((page, index) => window.FMWorkflowEditor.stepFromLines({ id: `page_${index + 1}`, title: firstText(objectValue(page).title), lines: arrayValue(objectValue(page).lines) }));
      const definition = { ...base, name: firstText(record.name, base.name), steps };
      state.workflowDraftPending = true;
      return definition;
    }

    let draftTimer = 0;
    function scheduleScriptDraft(){
      if (!cleanText(state.workflow?.id)) return;
      state.workflowDraftPending = true;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => void saveScriptDraft(), 800);
    }
    /** Saves the script's draft now when something changed since the last save. */
    function saveScriptDraft(){
      clearTimeout(draftTimer);
      draftTimer = 0;
      const id = cleanText(state.workflow?.id);
      if (!id || !state.workflowDraftPending) return Promise.resolve();
      const definition = currentWorkflowDefinition();
      if (!definition) return Promise.resolve();
      state.workflowDraftPending = false;
      return api().workflows.patch(orgId(), id, { draft: { definition: clone(definition), saved_at: new Date().toISOString() } })
        .then((res) => { const updated = objectValue(res?.workflow || res); if (cleanText(state.workflow?.id) === id) state.workflow = { ...state.workflow, revision: updated.revision, updated_at: updated.updated_at }; })
        .catch((error) => { console.warn('[workflows] the draft was not saved', error); });
    }
    /** After the agent answers: its new name and pages, when it changed them. */
    async function reloadScriptDraft(){
      const id = cleanText(state.workflow?.id);
      if (!id || state.view !== 'workflow') return;
      const before = { name: cleanText(state.workflow.name), revision: Number(state.workflow.revision || 0) };
      let record;
      try { const detail = objectValue(await api().workflows.get(orgId(), id)); record = objectValue(detail.workflow || detail); } catch (_) { return; }
      if (cleanText(state.workflow?.id) !== id || state.view !== 'workflow') return;
      if (Number(record.revision || 0) === before.revision) return;
      state.workflow = { ...state.workflow, name: record.name, metadata: record.metadata, revision: record.revision, updated_at: record.updated_at, current_version: record.current_version };
      const nameInput = root.querySelector('[data-wf-name]');
      if (nameInput && document.activeElement !== nameInput) nameInput.value = firstText(record.name);
      const draft = objectValue(record.draft);
      // Pages a script's agent wrote, or a definition a workflow's agent wrote (GP-709); the editor's own saves are already on screen.
      if (!arrayValue(draft.pages).length && !(cleanText(draft.by) === 'agent' && arrayValue(objectValue(draft.definition).steps).length)) return;
      const definition = await readScriptDraft(record);
      if (!definition || cleanText(state.workflow?.id) !== id) return;
      state.workflowDef = definition;
      state.workflowEditorHandle?.setDefinition?.(definition);
      markWorkflowDirty();
      void saveScriptDraft();
    }

    // ── The workflow and call script workspace (GP-706, GP-709) ──────────────
    // A call script opens beside its agent: the agentic flow call_script_edit (comms/calls/script-agent.ts), the
    // conversation on the left and the script's editor (the screen below) as its host widget. A document workflow opens
    // the same way, beside the agentic flow workflow_edit (documents/workflows/workflow-flow.ts), as templates open
    // beside template_edit. Without the agent it is the editor alone.
    const CALL_SCRIPT_FLOW = 'call_script_edit';
    const WORKFLOW_FLOW = 'workflow_edit';
    /** "Describe it" in New workflow: said to the workspace's agent once the workflow is open in it. */
    function sayWorkspaceBrief(){
      const token = state.scriptWorkspace;
      const brief = firstText(state.pendingAgentBrief);
      if (!brief || !token || typeof token !== 'object' || !token.flow || !state.workflowDef) return;
      state.pendingAgentBrief = null;
      try { token.flow.say(brief); } catch (error) { console.warn('[workflows] the description was not told to the agent', error); }
    }
    function closeScriptWorkspace(){
      const token = state.scriptWorkspace;
      state.scriptWorkspace = null;
      state.scriptWidgetEl = null;
      if (!token || typeof token !== 'object') return;
      try { token.releaseDock?.(); } catch (_) {}
      try { token.flow?.close?.(); } catch (_) {}
    }
    /** Where the editor's palette (Fields, Templates, Elements, Widgets…) sits in the workspace (GP-709): 'left', 'right'
     *  (past the document and its settings panel, so nothing comes between the agent and the document), 'top' or
     *  'bottom' (a row over or under it). Change it here, or live with state.workflowEditorHandle.setPalette(where). */
    const WORKSPACE_PALETTE = 'right';
    async function openScriptWorkspace(){
      // The open layout Templates' workspace uses (GP-709): the editor draws the workspace's one header row itself (ownHead),
      // the name and state after the way back and its floating toolbar at the right with Publish; the document floats on
      // the page's background, and the settings panel opens only while something is being changed.
      const token = { workflowId: cleanText(state.workflow?.id) };
      state.scriptWorkspace = token;
      root.innerHTML = `<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-script-workspace" data-script-workspace><div class="fmdx-state" style="margin:auto;border:0;background:transparent"><div class="fmdx-spinner"></div></div></div></div>`;
      const flowId = scriptsOnly ? CALL_SCRIPT_FLOW : WORKFLOW_FLOW, widgetId = scriptsOnly ? 'script' : 'workflow';
      const player = await agenticPlayer(flowId);
      if (state.scriptWorkspace !== token || state.view !== 'workflow') return;
      const host = root.querySelector('[data-script-workspace]');
      const fallback = () => { if (state.scriptWorkspace !== token) return; closeScriptWorkspace(); state.scriptWorkspace = false; renderWorkflowEditor(true); };
      if (!player || !host) { fallback(); return; }
      host.innerHTML = '';
      try {
        token.flow = player.open(host, {
          orgId: orgId(), flowId, subject: scriptsOnly ? { call_script_id: token.workflowId } : { workflow_id: token.workflowId }, open: widgetId, card: true, canvas: true, paneFirst: true,
          style: { chat_side: 'left', chat_width: 28 },
          back: { label: scriptsOnly ? st('call_scripts_title', 'Call scripts') : (globalThis.PlatformLanguage?.text('documents', 'workflow_editor_back', 'Workflows') ?? 'Workflows'), run: () => { if (state.scriptWorkspace === token) closeWorkflowEditor(); } },
          ownHead: true,
          tabs: [widgetId],
          widgets: { [widgetId]: {
            label: () => scriptsOnly ? st('call_scripts_script_tab', 'Script') : (globalThis.PlatformLanguage?.text('documents', 'workflow_editor_tab', 'Workflow') ?? 'Workflow'),
            layout: 'padded', phone: 'pane',
            mount(el){
              state.scriptWidgetEl = el;
              el.classList.add('fmdx-wf-open-host');
              renderWorkflowEditor(true);
              return {
                refresh(){ void reloadScriptDraft(); },
                destroy(){ if (state.scriptWidgetEl === el) { destroyWorkflowEditorHandle(); state.scriptWidgetEl = null; } }
              };
            }
          } },
          // The agent reads the draft: what is on screen is saved before it answers, and what it changed comes back after.
          onTurn: (phase) => { if (phase === 'sent') void saveScriptDraft(); },
          onReply: () => { void reloadScriptDraft(); },
          onError: () => fallback(),
          onClose: () => { if (state.scriptWorkspace === token) closeWorkflowEditor(); }
        });
        const handle = token.flow;
        token.releaseDock = window.PlatformAssistant?.dock?.host?.(handle.element, { tray: true, isOpen: () => !handle.chatHidden, toggle: () => handle.setChatHidden(!handle.chatHidden) }) || null;
        sayWorkspaceBrief();
      } catch (error) {
        console.warn('[workflows] the workspace agent could not open; the editor without it', error);
        fallback();
      }
    }

    function destroyWorkflowAgent(){
      try { state.workflowAgent?.destroy?.(); } catch (e) {}
      state.workflowAgent = null;
    }

    function destroyWorkflowEditorHandle(){
      destroyWorkflowAgent();
      try { state.workflowHeadWatch?.disconnect?.(); } catch (e) {}
      state.workflowHeadWatch = null;
      try { state.workflowEditorHandle?.destroy?.(); } catch (e) {}
      state.workflowEditorHandle = null;
    }

    function closeWorkflowEditor(){
      void saveScriptDraft();
      closeScriptWorkspace();
      destroyWorkflowEditorHandle();
      state.view = 'list';
      if (scriptsOnly) embed.onEditing?.(false);
      releaseEditorSidebar();
      state.tab = 'workflows';
      state.workflow = null;
      state.workflowDef = null;
      render();
      loadLists();
    }

    // ── Workflow editor: thin host around the shared visual editor ────────────
    // What a call can ask (comms/calls/script-workflows.ts INPUTS): a call script's Fields offer only these.
    const CALL_SCRIPT_KINDS = new Set(['text', 'number', 'currency', 'percent', 'date', 'select', 'multi_select', 'boolean', 'choice_group']);
    function workflowItemKinds(){
      const kinds = allWorkflowItemKinds();
      return scriptsOnly ? kinds.filter((kind) => CALL_SCRIPT_KINDS.has(kind.id)) : kinds;
    }
    function allWorkflowItemKinds(){
      const kinds = arrayValue(state.catalog?.itemKinds)
        .map((entry) => ({
          ...objectValue(entry),
          id: firstText(objectValue(entry).id),
          disabled: objectValue(entry).disabled === true,
          disabled_reason: firstText(objectValue(entry).disabled_reason),
          disabled_capability: firstText(objectValue(entry).disabled_capability)
        }))
        .filter((entry) => entry.id);
      if (kinds.length) return kinds;
      return [
        { id: 'text' }, { id: 'currency' }, { id: 'number' }, { id: 'select' }, { id: 'multi_select' },
        { id: 'boolean' }, { id: 'date' }, { id: 'media_picker' }, { id: 'measurements' }, { id: 'piece_select' },
        { id: 'line_items_review' }, { id: 'content_blocks' }, { id: 'line_item_editor' }, { id: 'choice_group' },
        { id: 'review' }, { id: 'generate_document' },
        { id: 'signature', disabled: !capabilityEnabled('documents.esign'), disabled_reason: 'E-signature is disabled for this organization.', disabled_capability: 'documents.esign' },
        { id: 'payment', disabled: !capabilityEnabled('documents.payments'), disabled_reason: 'Payments is disabled for this organization.', disabled_capability: 'documents.payments' }
      ];
    }

    function setWorkflowSaveState(text, cls){
      const el = root.querySelector('[data-wf-save-state]');
      if (!el) return;
      el.className = `fmdx-save-state ${cls || ''}`;
      el.textContent = text || '';
    }

    function markWorkflowDirty(message){
      state.workflowDirty = true;
      setWorkflowSaveState(message || 'Unpublished changes', 'dirty');
      scheduleScriptDraft();
    }

    function currentWorkflowDefinition(){
      if (state.workflowEditorHandle?.getDefinition) state.workflowDef = state.workflowEditorHandle.getDefinition();
      if (state.workflowDef) state.workflowDef.name = firstText(state.workflow?.name, state.workflowDef.name, 'Workflow');
      return state.workflowDef;
    }

    function renderWorkflowDefinitionPanel(host){
      if (!host) return;
      const definition = objectValue(currentWorkflowDefinition());
      host.innerHTML = `
        <div class="fmdx-data-head"><strong><i class="fas fa-code"></i>${(scriptsOnly ? esc(st('call_scripts_definition', ' Script definition')) : (globalThis.PlatformLanguage?.htmlText("documents","m_cb3ffee428ed81"," Workflow definition") ?? " Workflow definition"))}</strong></div>
        <div class="fmdx-data-body">
          <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_2b7026aa5bda31","The shared visual editor owns page and element design. This JSON contains the same workflow contract, conditions, and the visual page documents.") ?? "The shared visual editor owns page and element design. This JSON contains the same workflow contract, conditions, and the visual page documents.")}</p>
          <textarea class="fmdx-wf-json" data-wf-definition-json spellcheck="false" style="min-height:420px">${String(esc(JSON.stringify(definition, null, 2)))}</textarea>
          <button type="button" class="fmdx-btn primary" data-wf-definition-apply><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_71b6a6dfb3851c"," Apply definition") ?? " Apply definition")}</button>
        </div>`;
      host.querySelector('[data-wf-definition-apply]')?.addEventListener('click', () => {
        try {
          const next = objectValue(JSON.parse(host.querySelector('[data-wf-definition-json]')?.value || '{}'));
          if (!Array.isArray(next.steps) || !next.steps.length) throw new Error('A workflow needs at least one page.');
          next.name = firstText(state.workflow?.name, next.name, 'Workflow');
          state.workflowDef = next;
          state.workflowEditorHandle?.setDefinition?.(next);
          markWorkflowDirty('Definition changes staged — publish to go live');
        } catch (error) {
          showToast(toastTitle(), errorMessage(error, 'The definition is not valid JSON.'), false);
        }
      });
    }

    /**
     * The icon Template Studio shows for this workflow (documents/workflows/icon.ts). It is part of the definition, so it
     * is published with the rest; without one it is worked out from what the workflow makes and does.
     */
    function mountWorkflowIconField(host){
      if (!host) return;
      const t = (key, fallback) => globalThis.PlatformLanguage?.text('documents', key, fallback) ?? fallback;
      const draw = () => {
        const own = cleanText(objectValue(currentWorkflowDefinition()).icon);
        const automatic = firstText(state.workflow?.icon_automatic, state.workflow?.icon_source === 'workflow' ? '' : state.workflow?.icon, 'fa-diagram-project');
        host.innerHTML = `<div class="fmdx-icon-field">
            <span data-wf-icon-preview></span>
            <div><strong>${esc(t('workflow_icon_title', 'Icon'))}</strong>
              <small>${esc(own ? t('workflow_icon_own', 'Chosen for this workflow') : t('workflow_icon_automatic', 'Automatic, from what this workflow makes'))}</small>
              <div class="fmdx-icon-field-actions">
                <button type="button" class="fmdx-btn" data-wf-icon-change><i class="fas fa-icons" aria-hidden="true"></i> ${esc(t('workflow_icon_change', 'Change icon'))}</button>
                ${own ? `<button type="button" class="fmdx-btn" data-wf-icon-auto>${esc(t('workflow_icon_use_automatic', 'Use automatic'))}</button>` : ''}
              </div>
            </div>
          </div>`;
        api()?.thumbnails?.icon(host.querySelector('[data-wf-icon-preview]'), own || automatic);
        host.querySelector('[data-wf-icon-change]').addEventListener('click', () => chooseWorkflowIcon(own || automatic, (icon) => set(icon)));
        host.querySelector('[data-wf-icon-auto]')?.addEventListener('click', () => set(''));
      };
      const set = (icon) => {
        const definition = clone(objectValue(currentWorkflowDefinition()));
        if (icon) definition.icon = icon; else delete definition.icon;
        state.workflowDef = definition;
        state.workflowEditorHandle?.setDefinition?.(definition);
        markWorkflowDirty();
        draw();
        host.querySelector('[data-wf-icon-change]')?.focus();
      };
      draw();
    }

    /** The app's searchable icon list (the icon.picker widget), with the icons a workflow is offered. */
    function chooseWorkflowIcon(value, onPick){
      const widgets = window.FirstMateWidgets;
      if (!widgets?.mount) { showToast(toastTitle(), 'The icon list is not loaded.', false); return; }
      const dialog = document.createElement('dialog');
      dialog.className = 'fmdx-icon-dialog';
      const label = globalThis.PlatformLanguage?.text('documents', 'workflow_icon_close', 'Close') ?? 'Close';
      dialog.innerHTML = `<button type="button" class="fmdx-icon-btn" data-icon-close aria-label="${esc(label)}"><i class="fas fa-xmark" aria-hidden="true"></i></button><div data-icon-stage></div>`;
      document.body.append(dialog);
      const known = arrayValue(state.workflows).flatMap((row) => [row.icon, row.icon_automatic]).filter((icon) => /^fa-[a-z0-9-]+$/.test(cleanText(icon)));
      const icons = arrayValue(state.workflowIconChoices).length ? [...new Set([...state.workflowIconChoices, ...known])].slice(0, 100) : undefined;
      // Widgets declare the surfaces they run on; an organization page is 'dashboard'.
      const widget = widgets.mount(dialog.querySelector('[data-icon-stage]'), { id: 'icon.picker', version: '1', config: { prompt: globalThis.PlatformLanguage?.text('documents', 'workflow_icon_prompt', 'Workflow icon') ?? 'Workflow icon', value, ...(icons ? { icons } : {}) } }, {
        surface: 'dashboard',
        onSelect: (selection, detail) => { if (detail?.confirmed === false || !selection?.value) return; onPick(cleanText(selection.value)); dialog.close(); }
      });
      dialog.querySelector('[data-icon-close]').addEventListener('click', () => dialog.close());
      dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => { Promise.resolve(widget).then((mounted) => { try { mounted?.destroy?.(); } catch (e) {} }); dialog.remove(); });
      dialog.showModal();
      setTimeout(() => dialog.querySelector('input[type=search]')?.focus(), 60);
    }

    function mountWorkflowAgent(hostEl){
      destroyWorkflowAgent();
      if (!hostEl) return;
      if (!window.FMDocAgentPanel?.create) {
        hostEl.innerHTML = `<div class="fmdx-state" style="margin:14px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_85a6a9fb425b48","The design copilot library is not loaded.") ?? "The design copilot library is not loaded.")}</span></div>`;
        return;
      }
      const kickoffBrief = state.workflowDef ? firstText(state.pendingAgentBrief) : '';
      if (state.workflowDef) state.pendingAgentBrief = null;
      state.workflowAgent = window.FMDocAgentPanel.create(hostEl, {
        orgId: orgId(),
        subjectId: firstText(state.workflow?.id),
        title: (globalThis.PlatformLanguage?.text("documents","m_5bf6eed0ca7dde","Workflow copilot") ?? "Workflow copilot"),
        initialMessage: kickoffBrief,
        placeholder: (scriptsOnly ? st('call_scripts_agent_placeholder', 'Describe the script change…') : (globalThis.PlatformLanguage?.text("documents","m_6a6106ad2dc7f1","Describe the workflow change…") ?? "Describe the workflow change…")),
        welcome: 'Tell me what this workflow should collect. Changes land directly in the shared visual editor.',
        suggestions: [
          'Add a customer page with a signature and a deposit payment',
          'Add an internal measurements page before the line items',
          'Make every field on the first page required'
        ],
        getInput: () => ({
          mode: 'workflow',
          subject: { id: firstText(state.workflow?.id), name: firstText(state.workflow?.name), current_version: Number(state.workflow?.current_version || 0) },
          definition: objectValue(currentWorkflowDefinition())
        }),
        onAction: (action) => {
          if (cleanText(objectValue(action).type) !== 'workflow.set_definition') return;
          state.workflowDef = clone(objectValue(objectValue(action).definition));
          state.workflowDef.name = firstText(state.workflow?.name, state.workflowDef.name);
          state.workflowEditorHandle?.setDefinition?.(state.workflowDef);
          markWorkflowDirty('Agent changes staged — publish to go live');
        }
      });
    }

    async function publishWorkflow(button){
      const definition = currentWorkflowDefinition();
      if (!definition) return;
      button.disabled = true;
      button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Publishing…';
      try {
        const res = await api().workflows.publish(orgId(), state.workflow.id, {
          definition,
          expected_version: Number(state.workflow.current_version || 0)
        });
        const updated = objectValue(res.workflow || res);
        state.workflow = { ...state.workflow, ...updated, current_version: Number(updated.current_version || (Number(state.workflow.current_version || 0) + 1)) };
        state.workflowDef = definition;
        state.workflowDirty = false;
        showToast(toastTitle(), (scriptsOnly ? st('call_scripts_published', 'Published as v{v0}. New calls play it.').replace('{v0}', String(state.workflow.current_version)) : ((v0) => globalThis.PlatformLanguage?.text("documents","m_b704249adc66d7",`Workflow published as v${v0}.`,{v0}) ?? `Workflow published as v${v0}.`)(state.workflow.current_version)), true);
        renderWorkflowEditor(true);
      } catch (error) {
        const issues = arrayValue(objectValue(error?.body || error?.data).issues || error?.issues);
        const detail = issues.length
          ? issues.slice(0, 3).map((issue) => `${arrayValue(objectValue(issue).path).join('.')}: ${cleanText(objectValue(issue).message)}`).join(' · ')
          : errorMessage(error, `Could not publish the ${scriptsOnly ? 'script' : 'workflow'}.`);
        showToast(toastTitle(), detail, false);
        button.disabled = false;
        button.innerHTML = '<i class="fas fa-rocket"></i> Publish';
      }
    }

    function mountWorkflowCanvas(){
      const canvas = root.querySelector('[data-wf-canvas]');
      if (!canvas || !state.workflowDef) return;
      if (!window.FMWorkflowEditor?.mount) {
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_d08399aef41777","Editor unavailable") ?? "Editor unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_effa54f1cbb776","The shared workflow wrapper is not loaded.") ?? "The shared workflow wrapper is not loaded.")}</span></div>`;
        return;
      }
      canvas.innerHTML = '';
      // In the workspace (GP-709) the editor is the document editor's open layout: its top row is the workspace's header
      // (the name and state, then the floating toolbar with Publish), Setup and the other panels are in its menu, the
      // settings panel is closed until something is being changed, and the palette sits where WORKSPACE_PALETTE says.
      const inWorkspace = !!state.scriptWidgetEl && !!state.scriptWorkspace;
      const panel = (id) => () => { state.workflowEditorHandle?.openSidePanel?.(id); };
      const shell = inWorkspace ? {
        shell: {
          layout: 'open', panel: 'closed',
          panelLabel: globalThis.PlatformLanguage?.text("documents","m_b3ecc234f63212","Details") ?? "Details",
          lead(lead){
            lead.innerHTML = `<div class="fmdx-wf-head">${workflowHeadHtml()}</div>`;
            wireWorkflowHead(lead);
            const flow = objectValue(state.scriptWorkspace).flow;
            if (flow?.setHeadHeight && window.ResizeObserver) {
              state.workflowHeadWatch = new ResizeObserver(() => { if (lead.parentElement) flow.setHeadHeight(lead.parentElement.offsetHeight + 12); });
              state.workflowHeadWatch.observe(lead.parentElement || lead);
            }
          },
          trail(trail){
            trail.innerHTML = `<button type="button" class="fmdx-btn primary" data-wf-publish><i class="fas fa-rocket"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_920f7e99dda4ea"," Publish") ?? " Publish")}</button>`;
            wireWorkflowHead(trail);
          },
          menu: () => [
            { label: globalThis.PlatformLanguage?.text("documents","m_b06faf127e1505","Setup") ?? "Setup", icon: 'fa-sliders', onClick: panel('setup') },
            { label: globalThis.PlatformLanguage?.text("doc-workflow","m_6c20fde3fabebb","Flow") ?? "Flow", icon: 'fa-diagram-project', onClick: panel('flow') },
            { label: globalThis.PlatformLanguage?.text("documents","m_f8e3874860785b","Data & behavior") ?? "Data & behavior", icon: 'fa-database', onClick: panel('program') },
            ...(capabilityEnabled('documents.advanced_definition_editing') ? [{ label: globalThis.PlatformLanguage?.text("documents","m_1846607b19e14c","Definition") ?? "Definition", icon: 'fa-code', onClick: panel('definition') }] : [])
          ]
        }
      } : {};
      try {
        state.workflowEditorHandle = window.FMWorkflowEditor.mount(canvas, {
          ...shell,
          definition: clone(state.workflowDef),
          name: firstText(state.workflow?.name),
          itemKinds: workflowItemKinds(),
          itemKindsOnly: scriptsOnly,
          catalog: state.catalog,
          capabilities: objectValue(state.catalog?.capabilities),
          theme: arrayValue(state.catalog?.themes)[0]?.definition || null,
          themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding) },
          profile: capabilityEnabled('documents.designer_profile') ? 'designer' : 'website',
          mode: 'visual',
          allowedModes: ['visual', 'preview'],
          agentEnabled: capabilityEnabled('documents.agent'),
          resolveScope: TE.sampleScope(),
          collaboration: { actor: editorActor() },
          sidePanels: [
            { id: 'setup', label: (globalThis.PlatformLanguage?.text("documents","m_b06faf127e1505","Setup") ?? "Setup"), render: (host) => {
              host.innerHTML = `<div class="fmdx-data-head"><strong><i class="fas fa-sliders"></i> ${esc(scriptsOnly ? st('call_scripts_setup_title', 'Script setup') : globalThis.PlatformLanguage?.text("documents","workflow_setup_title","Workflow setup") ?? "Workflow setup")}</strong></div><div class="fmdx-data-body"><div data-wf-icon-field></div><div data-wf-tags-field></div></div>`;
              mountWorkflowIconField(host.querySelector('[data-wf-icon-field]'));
              TE.mountAssetTagField(host.querySelector('[data-wf-tags-field]'), orgId(), state.workflow, 'workflows');
            } },
            ...(capabilityEnabled('documents.advanced_definition_editing') ? [{ id: 'definition', label: (globalThis.PlatformLanguage?.text("documents","m_1846607b19e14c","Definition") ?? "Definition"), render: renderWorkflowDefinitionPanel }] : []),
            { id: 'program', label: (globalThis.PlatformLanguage?.text("documents","m_f8e3874860785b","Data & behavior") ?? "Data & behavior"), render: async host => {
              const { mountProgramPanel } = await import('/libraries/apps/documents/program-panel.js');
              if (!host.isConnected) return;
              await mountProgramPanel(host, { organizationId: orgId(), getProgram: () => currentWorkflowDefinition().program, onChange(program) {
                const definition = clone(currentWorkflowDefinition()); definition.program = program;
                state.workflowDef = definition; state.workflowEditorHandle?.setDefinition?.(definition); markWorkflowDirty();
              } });
            } },
            ...(capabilityEnabled('documents.agent') && !state.scriptWidgetEl ? [{ id: 'agent', label: (globalThis.PlatformLanguage?.text("documents","m_b8071e017821d8","Agent") ?? "Agent"), render: mountWorkflowAgent }] : [])
          ],
          chrome: {
            orgId: orgId(),
            ...(inWorkspace ? { palette: WORKSPACE_PALETTE } : {}),
            upload: { ownerType: 'document_workflow', ownerId: firstText(state.workflow?.id, 'workflow'), collection: 'documents' }
          },
          media: {
            pick(){ return pickDocumentMedia({ organizationId: orgId(), ownerType: 'document_workflow', ownerId: firstText(state.workflow?.id, 'workflow') }); },
            url(mediaRef, variant){
              const ref = typeof mediaRef === 'string' ? { media_id: mediaRef } : objectValue(mediaRef);
              if (ref.url) return ref.url;
              if (!window.PlatformAPI?.media?.fileUrl) return '';
              return window.PlatformAPI.media.fileUrl(orgId(), firstText(ref.media_id, ref.id), variant || ref.variant || 'original');
            }
          },
          onChange: (definition) => {
            state.workflowDef = definition;
            markWorkflowDirty();
          }
        });
      } catch (error) {
        console.warn('FMWorkflowEditor mount failed', error);
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61445ee660b4e6","Editor failed to start") ?? "Editor failed to start")}</strong><span>${String(esc(errorMessage(error, '')))}</span></div>`;
      }
    }

    /** The workflow's name and state: the editor's own header, or the workspace's row (GP-709). */
    function workflowHeadHtml(){
      const workflow = state.workflow || {};
      return `
              <input class="fmdx-doc-title-input" data-wf-name value="${String(esc(firstText(workflow.name, scriptsOnly ? st('call_scripts_untitled', 'Untitled script') : 'Untitled workflow')))}" spellcheck="false">
              ${String(statusChip(workflow.status))}
              <span class="fmdx-chip plain">v${String(Number(workflow.current_version || 0))}</span>
              <span class="fmdx-save-state" data-wf-save-state></span>`;
    }

    /** The header's controls, wherever they are drawn: the way back, the name, Setup, Definition, Agent and Publish. */
    function wireWorkflowHead(scope){
      scope.querySelector('[data-wf-back]')?.addEventListener('click', closeWorkflowEditor);
      scope.querySelector('[data-wf-name]')?.addEventListener('change', async (event) => {
        const name = cleanText(event.target.value) || (scriptsOnly ? st('call_scripts_untitled', 'Untitled script') : 'Untitled workflow');
        try {
          // A call script named by hand is no longer new: its agent stops asking for a name (GP-706).
          const res = await api().workflows.patch(orgId(), state.workflow.id, { name, ...(scriptsOnly ? { metadata: { untitled: false } } : {}) });
          const updated = objectValue(res?.workflow || res);
          state.workflow = { ...state.workflow, name, ...(updated.revision ? { revision: updated.revision, metadata: updated.metadata } : {}) };
          if (state.workflowDef) state.workflowDef.name = name;
        } catch (error) {
          showToast(toastTitle(), errorMessage(error, `Could not rename the ${scriptsOnly ? 'script' : 'workflow'}.`), false);
        }
      });
      scope.querySelector('[data-wf-setup]')?.addEventListener('click', () => state.workflowEditorHandle?.openSidePanel?.('setup'));
      scope.querySelector('[data-wf-definition]')?.addEventListener('click', () => state.workflowEditorHandle?.openSidePanel?.('definition'));
      scope.querySelector('[data-wf-agent]')?.addEventListener('click', () => state.workflowEditorHandle?.openSidePanel?.('agent'));
      scope.querySelector('[data-wf-publish]')?.addEventListener('click', (event) => publishWorkflow(event.currentTarget));
    }

    function renderWorkflowEditor(force){
      if (state.view !== 'workflow') return;
      if (!canWorkflows()) { closeWorkflowEditor(); return; }
      // A workflow or call script opens in its workspace, which draws this screen as its widget (GP-706, GP-709).
      if (state.scriptWorkspace == null) { void openScriptWorkspace(); return; }
      const inWorkspace = !!state.scriptWidgetEl;
      if (state.scriptWorkspace && !inWorkspace) return;
      if (root.querySelector('[data-studio-workflow-screen]') && !force) return;
      destroyWorkflowEditorHandle();
      const canvasHtml = `
              <div class="fmdx-editor-canvas" data-wf-canvas>
                <div class="fmdx-state" style="margin:20px"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ea1987b091d45d","Opening shared visual editor") ?? "Opening shared visual editor")}</strong></div>
              </div>`;
      if (inWorkspace) {
        // The workspace (GP-709): the editor's open layout draws the header row, the toolbar and the panels itself.
        state.scriptWidgetEl.innerHTML = `<div class="fmdx-wf-open" data-studio-workflow-screen>${canvasHtml}</div>`;
      } else {
        // Without the agent: the editor alone, with its own header.
        const buttons = `
                <button type="button" class="fmdx-btn" data-wf-setup aria-label="${esc(globalThis.PlatformLanguage?.text("documents","m_b06faf127e1505","Setup") ?? "Setup")}"><i class="fas fa-sliders"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_6b124d14be8596"," Setup") ?? " Setup")}</button>
                ${String(capabilityEnabled('documents.advanced_definition_editing') ? `<button type="button" class="fmdx-btn" data-wf-definition aria-label="${esc(globalThis.PlatformLanguage?.text("documents","m_1846607b19e14c","Definition") ?? "Definition")}"><i class="fas fa-code"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f2596a5b512721"," Definition") ?? " Definition")}</button>` : '')}
                ${String(capabilityEnabled('documents.agent') ? `<button type="button" class="fmdx-btn" data-wf-agent><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_6132f8a9f6606d"," Agent") ?? " Agent")}</button>` : '')}
                <button type="button" class="fmdx-btn primary" data-wf-publish><i class="fas fa-rocket"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_920f7e99dda4ea"," Publish") ?? " Publish")}</button>`;
        root.innerHTML = `<div class="fmdx-shell">
          <div class="fmdx-studio-editor" data-studio-workflow-screen>
            <header class="fmdx-editor-top">
              <button type="button" class="fmdx-icon-btn" data-wf-back title="${(scriptsOnly ? esc(st('call_scripts_back', 'Back to call scripts')) : (globalThis.PlatformLanguage?.htmlText("documents","m_02976e3fab1e2d","Back to workflows") ?? "Back to workflows"))}"><i class="fas fa-arrow-left"></i></button>
              ${workflowHeadHtml()}
              <div style="margin-left:auto;display:flex;gap:7px;align-items:center;flex-wrap:wrap">${buttons}
              </div>
            </header>
            <div class="fmdx-editor-main">${canvasHtml}
            </div>
          </div></div>`;
        wireWorkflowHead(root);
      }
      if (state.workflowDef) mountWorkflowCanvas();
      if (state.workflowDirty) setWorkflowSaveState('Unpublished changes', 'dirty');
    }

    // ----------------------------------------------------------- new theme
    // New themes duplicate an existing (seeded) theme so page masters and
    // widget skins come along — Margin/Triangles/Clean ship as presets.
    function openNewThemeModal(){
      const sources = arrayValue(state.themes).filter((t) => cleanText(t.status).toLowerCase() !== 'archived');
      let sourceId = firstText(sources[0]?.id);
      const modal = openModal(`<h2><i class="fas fa-palette"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_015bb33b569839"," New theme") ?? " New theme")}</h2><div data-th-body></div>`, { className: 'narrow' });
      const body = modal.el.querySelector('[data-th-body]');
      function renderBody(){
        const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
        body.innerHTML = `
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_1ceddb8b63f512","Start from") ?? "Start from")}</p>
          <div class="fmdx-pick-grid" style="margin-bottom:14px;grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">
            ${String(sources.map((theme) => themeCardHtml({
              definition: objectValue(theme.definition),
              branding,
              attr: 'data-th-source',
              value: theme.id,
              name: firstText(theme.name, 'Theme'),
              sub: `v${Number(theme.current_version || 0)}`,
              current: sourceId === cleanText(theme.id)
            })).join(''))}
            ${String(themeCardHtml({
              definition: defaultThemeDefinition(),
              branding,
              attr: 'data-th-source',
              value: '',
              name: 'Engine default',
              sub: 'Minimal starting tokens',
              current: !sourceId
            }))}
          </div>
          <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_4a008c5725873c","Theme name") ?? "Theme name")}</span><input type="text" data-th-name placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_c46945258b07c0","e.g. Company Blue") ?? "e.g. Company Blue")}" value="${String(esc(sourceId ? `${firstText(sources.find((t) => cleanText(t.id) === sourceId)?.name, 'Theme')} (copy)` : ''))}"></label>
          <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-th-create><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_cfb6e8e16b6d82"," Create theme") ?? " Create theme")}</button></div>`;
        body.querySelectorAll('[data-th-source]').forEach((btn) => btn.addEventListener('click', () => {
          sourceId = btn.dataset.thSource || '';
          renderBody();
        }));
        body.querySelector('[data-th-create]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const source = sources.find((t) => cleanText(t.id) === sourceId) || null;
            const definition = source ? ((await themeDefinition(source)) || defaultThemeDefinition()) : defaultThemeDefinition();
            const name = firstText(body.querySelector('[data-th-name]')?.value, source ? `${firstText(source.name, 'Theme')} (copy)` : 'New Theme');
            const res = await api().themes.create(orgId(), { name, definition });
            const theme = objectValue(res.theme || res);
            const detail = await api().themes.get(orgId(), theme.id).catch(() => null);
            const createdTheme = objectValue(detail?.theme || detail || theme);
            modal.close();
            await loadLists();
            openThemeEditor({ ...theme, ...createdTheme, definition: createdTheme.definition || theme.definition || definition });
          } catch (error) {
            button.disabled = false;
            showToast(toastTitle(), errorMessage(error, 'Could not create the theme.'), false);
          }
        });
      }
      renderBody();
    }

    // -------------------------------------------------------- theme editor
    // A theme opens as the theme workspace: the agentic flow `theme_edit` (documents/theme-flow.ts) about the theme,
    // the agent on the left with no border of its own, and the theme widgets in its card on the right: the page preview
    // and the settings groups (libraries/platform-widgets/theme-widgets.js), the same widgets the assistant opens beside
    // any conversation. Every change is saved as the theme's draft and published with Publish. Without the agent the
    // same widgets fill the screen under the way back.
    // Its styles are documents.css .fmdx-theme-* (one widget, so the card shows no tab for it); the theme menu's
    // newer-version note is .fmdx-theme-newer.
    const THEME_FLOW = 'theme_edit';
    async function openThemeEditor(theme, from = null){
      state.themeFrom = from;
      state.view = 'theme';
      requestEditorSidebar();
      state.theme = objectValue(theme);
      renderThemeEditor(true);
    }

    function destroyThemeEditor(){
      const handle = state.themeEditor;
      state.themeEditor = null;
      try { handle?.releaseDock?.(); } catch (e) {}
      try { handle?.flow?.close?.(); } catch (e) {}
      try { handle?.widgets?.destroy?.(); } catch (e) {}
      try { handle?.store?.release?.(); } catch (e) {}
      try { handle?.off?.(); } catch (e) {}
      window.PlatformAssistant?.dock?.syncButton?.();
    }

    function closeThemeEditor(){
      destroyThemeEditor();
      TE.forgetCatalog(orgId());
      // Opened from a template's theme list: back to that template, where it was left.
      const from = state.themeFrom;
      state.themeFrom = null;
      if (from) { openTemplateEditor(from.template, from.at); return; }
      state.view = 'list';
      releaseEditorSidebar();
      state.tab = 'themes';
      state.theme = null;
      render();
      loadLists();
    }

    let agenticScript = null;
    /** The agentic flow player for one of the studio's flows, when the assistant is on here; null otherwise. */
    async function agenticPlayer(flowId){
      if (!capabilityEnabled('documents.agent')) return null;
      try {
        const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
        if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return null;
      } catch (_) {}
      try {
        if (!window.PlatformAssistant?.workspace) await window.FirstMateEmbeddableApps?.need?.('PlatformAssistant');
        if (!window.PlatformAssistant?.workspace) return null;
        if (!window.FirstMateAgenticFlow?.open) {
          agenticScript ||= new Promise((resolve, reject) => {
            const tag = document.createElement('script');
            tag.src = '/libraries/flows/agentic.js?v=20261221-web-page';
            tag.onload = () => window.FirstMateAgenticFlow?.open ? resolve() : reject(new Error('agentic.js'));
            tag.onerror = () => { agenticScript = null; reject(new Error('agentic.js')); };
            document.head.append(tag);
          });
          await agenticScript;
        }
        const base = (cleanText(window.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows');
        const url = `${base}/organizations/${encodeURIComponent(orgId())}/flows/${flowId}`;
        const answer = window.PlatformAPI?.request ? await window.PlatformAPI.request(url) : await fetch(url, { credentials: 'include' }).then((response) => response.ok ? response.json() : null);
        return answer?.flow?.definition?.kind === 'agentic' ? window.FirstMateAgenticFlow : null;
      } catch (_) { return null; }
    }

    const themeText = (key, fallback, vars) => {
      let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
      for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
      return value;
    };

    async function renderThemeEditor(force){
      if (state.view !== 'theme') return;
      if (root.querySelector('[data-studio-theme-screen]') && !force) return;
      destroyThemeEditor();
      root.innerHTML = `<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-theme-workspace" data-studio-theme-screen><div class="fmdx-state" style="margin:auto;border:0;background:transparent"><div class="fmdx-spinner"></div></div></div></div>`;
      const host = root.querySelector('[data-studio-theme-screen]');
      const themeId = cleanText(state.theme?.id);
      const W = window.FirstMateThemeWidgets;
      if (!themeId || !W?.store) {
        host.innerHTML = `<div class="fmdx-state" style="margin:auto"><strong>${(globalThis.PlatformLanguage?.htmlText("documents","theme_editor_load_failed","The theme editor could not load. Reload the page to try again.") ?? "The theme editor could not load. Reload the page to try again.")}</strong></div>`;
        return;
      }
      const token = {};
      state.themeEditor = token;
      // Made in New's workspace (GP-707): its conversation goes on here.
      const thread = cleanText(state.carryThread);
      state.carryThread = '';
      // A theme that has nothing to edit yet starts from the default theme, as its draft.
      try {
        const editing = await api().themes.editing(orgId(), themeId);
        if (!Object.keys(objectValue(editing?.definition)).length) await api().themes.saveDraft(orgId(), themeId, defaultThemeDefinition());
      } catch (_) {}
      if (state.themeEditor !== token) return;
      const store = W.store(orgId(), themeId);
      token.store = store;

      // The theme's name, its save state and Publish: beside the widget tabs in the agent's card, or in the bar without it.
      const nameBar = document.createElement('div');
      nameBar.className = 'fmdx-theme-namebar';
      nameBar.innerHTML = `<input class="fmdx-theme-name" data-theme-name value="${esc(cleanText(state.theme.name) || themeText('theme_editor_untitled', 'Untitled theme'))}" spellcheck="false" maxlength="120" aria-label="${esc(themeText('theme_editor_name', 'Theme name'))}"><span class="fmdx-theme-save" data-theme-save></span>`;
      const publishButton = document.createElement('button');
      publishButton.type = 'button';
      publishButton.className = 'fmdx-theme-publish';
      publishButton.innerHTML = `<i class="fas fa-rocket"></i><span>${esc(themeText('theme_editor_publish', 'Publish'))}</span>`;
      publishButton.title = themeText('theme_widgets_publish_tip', 'Documents use the theme as published');
      const drawSave = () => {
        const el = nameBar.querySelector('[data-theme-save]');
        const text = store.status === 'saving' ? themeText('theme_widgets_saving', 'Saving…')
          : store.status === 'unsaved' ? themeText('theme_editor_unsaved', 'Unsaved changes')
          : store.status === 'error' ? (store.error || themeText('theme_editor_save_failed', 'Not saved'))
          : store.status === 'published' ? themeText('theme_editor_published', 'Published v{v}', { v: Number(store.theme?.current_version || 0) })
          : store.status === 'loading' ? '' : store.hasDraft ? themeText('theme_widgets_unpublished', 'Unpublished changes') : themeText('theme_widgets_up_to_date', 'Published');
        if (el) { el.textContent = text; el.dataset.state = store.status; el.title = store.status === 'error' ? store.error : ''; }
        publishButton.disabled = store.status === 'saving' || !(store.hasDraft || store.status === 'unsaved');
      };
      token.off = store.subscribe(drawSave);
      drawSave();
      publishButton.addEventListener('click', async () => {
        await store.publish();
        if (store.status === 'published') {
          state.theme = { ...state.theme, ...objectValue(store.theme) };
          showToast(toastTitle(), ((v0) => globalThis.PlatformLanguage?.text("documents","m_0cbb42af0f25c4",`Theme published as v${v0}.`,{v0}) ?? `Theme published as v${v0}.`)(store.theme?.current_version), true);
        }
      });
      nameBar.querySelector('[data-theme-name]').addEventListener('change', async (event) => {
        const name = cleanText(event.target.value) || themeText('theme_editor_untitled', 'Untitled theme');
        try {
          await api().themes.patch(orgId(), themeId, { name });
          state.theme = { ...state.theme, name };
        } catch (error) {
          showToast(toastTitle(), errorMessage(error, 'Could not rename the theme.'), false);
        }
      });
      const backLabel = state.themeFrom ? firstText(state.themeFrom.template?.name, globalThis.PlatformLanguage?.text('documents', 'template_editor_tab', 'Template') ?? 'Template') : themeText('theme_widgets_back', 'Themes');
      const back = () => { void store.flush().finally(() => { if (state.themeEditor === token) closeThemeEditor(); }); };

      /** The widget the flow shows: the preview and the settings, told what the agent pointed at (its `set`). */
      const themeWidget = {
        label: () => themeText('theme_widgets_tab', 'Theme'),
        layout: 'expanded',
        mount(el){
          el.classList.add('fmdx-theme-widget');
          const editor = W.mountEditor(el, { orgId: orgId(), themeId, bar: false });
          return {
            refresh(render){
              const set = objectValue(render?.set);
              editor.focus({ view: cleanText(set.view) || undefined, groups: cleanText(set.groups) ? cleanText(set.groups) : undefined, open: cleanText(set.open) || undefined, design: cleanText(set.design) || undefined });
            },
            destroy(){ editor.destroy(); }
          };
        }
      };

      const player = await agenticPlayer(THEME_FLOW);
      if (state.themeEditor !== token) return;
      host.innerHTML = '';
      if (player) {
        try {
          token.flow = player.open(host, {
            orgId: orgId(), flowId: THEME_FLOW, subject: { theme_id: themeId }, open: 'theme', card: true, canvas: true, ...(thread ? { thread, title: themeText('theme_widgets_tab', 'Theme') } : {}),
            style: { chat_side: 'left', chat_width: 30 },
            back: { label: backLabel, run: back },
            bar: { before: nameBar, after: publishButton },
            tabs: ['theme'],
            widgets: { theme: themeWidget },
            onTurn: (phase) => { if (phase === 'sent') void store.flush(); },
            onClose: () => { if (state.themeEditor === token) back(); }
          });
          const handle = token.flow;
          token.releaseDock = window.PlatformAssistant?.dock?.host?.(handle.element, { tray: true, isOpen: () => !handle.chatHidden, toggle: () => handle.setChatHidden(!handle.chatHidden) }) || null;
          return;
        } catch (error) {
          console.warn('[documents] the theme agent could not open; the widgets without it', error);
          try { token.flow?.close?.(); } catch (_) {}
          token.flow = null;
          host.innerHTML = '';
        }
      }
      // Without the agent: the way back, the name and Publish over the same widgets.
      host.innerHTML = `<div class="fmdx-theme-solo"><div class="fmdx-theme-solobar"><button type="button" class="fmdx-theme-back" data-theme-back><i class="fas fa-arrow-left"></i><span>${esc(backLabel)}</span></button></div><div class="fmdx-theme-solobody" data-theme-body></div></div>`;
      const solobar = host.querySelector('.fmdx-theme-solobar');
      solobar.append(nameBar, publishButton);
      host.querySelector('[data-theme-back]').addEventListener('click', back);
      token.widgets = W.mountEditor(host.querySelector('[data-theme-body]'), { orgId: orgId(), themeId, bar: false });
    }

    async function applyStudioRoute(route){
      if (cleanText(route?.tab) !== 'documents_studio') return;
      const section = [...STUDIO_SECTIONS, 'folder'].includes(cleanText(route?.studioSection))
        ? cleanText(route.studioSection)
        : 'templates';
      const folderId = cleanText(route?.studioFolder);
      const documentId = cleanText(route?.studioDocument);
      const nextTab = section === 'folder' && folderId ? `folder:${folderId}` : section;

      if (documentId && folderId) {
        if (state.view === 'folder_item'
          && cleanText(state.folderItem?.id) === documentId
          && cleanText(state.folderItem?.folder_id) === folderId) return;
        await openFolderItemEditor(
          { id:documentId, folder_id:folderId, item_type:'document', name:'Opening document' },
          { id:folderId },
          { fromRoute:true }
        );
        return;
      }

      if (state.view === 'folder_item') await closeFolderItemEditor({ fromRoute:true });
      // Forms › a form (GP-728): opened when Forms mounts; its builder writes the route itself after that.
      if (section === 'forms' && documentId.startsWith('form:') && !state.forms?.handle) state.formsOpen = documentId.slice('form:'.length);
      if (state.tab === nextTab && (state.web || state.forms)) return;
      state.tab = nextTab;
      if (state.view === 'list') render();
    }

    // ---------------------------------------------------------------- boot
    if (scriptsOnly) {
      loadCatalog();
      loadLists();
      return {
        /** Opens one call script in the editor (the Call Center's "Open script"). */
        async open(id){
          let row = arrayValue(state.workflows).find((workflow) => cleanText(workflow.id) === cleanText(id));
          if (!row) row = objectValue(objectValue(await api().workflows.get(orgId(), id).catch(() => null)).workflow);
          if (cleanText(row.id) && !state.destroyed) openWorkflowEditor(row);
        },
        setActive(active){ state.active = active !== false; if (!state.active) { closeFloatingMenu(); releaseEditorSidebar(); } else if (state.view === 'list') loadLists(); },
        update(){},
        destroy(){
          state.destroyed = true;
          closeScriptWorkspace();
          closeVersions();
          state.listTools?.destroy();
          clearTimeout(cardsTimer);
          closeFloatingMenu();
          clearTimeout(state.listRetryTimer);
          closeMaker({ toList: false });
          destroyWorkflowEditorHandle();
          releaseEditorSidebar();
          root.innerHTML = '';
        }
      };
    }
    if (embedded) {
      root.innerHTML = `<div class="fmdx-state" style="margin:48px auto"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_dbcfeaabac54d0","Opening template") ?? "Opening template")}</strong></div>`;
      api().templates.get(orgId(), cleanText(embed.templateId))
        .then((result) => { if (!state.destroyed) return openTemplateEditor(objectValue(result.template || result)); })
        .catch((error) => { if (!state.destroyed) root.innerHTML = `<div class="fmdx-state" style="margin:48px auto"><strong>${esc(errorMessage(error, 'Could not open the template.'))}</strong><button type="button" class="fmdx-btn" data-tpl-back><i class="fas fa-arrow-left"></i> ${esc(firstText(embed.backLabel, 'Back'))}</button></div>`; root.querySelector('[data-tpl-back]')?.addEventListener('click', () => embed.onClose?.({ template: null, published: false })); });
      return { update(){}, destroy(){ state.destroyed = true; destroyTemplateEditor(); root.innerHTML = ''; } };
    }
    const unregisterStudioRoute = window.Portal?.navigation?.registerHandler?.(`documents-studio:${context.instanceId || 'main'}`, {
      priority: 420,
      immediate: true,
      apply: applyStudioRoute
    });
    const onPlatformTopbarVisibility = () => { if (!state.destroyed && state.view === 'folder_item') syncFolderItemHeaderHost(); };
    // The company's colors or logo changed: the pictures drawn with them are out of date, and reading the list says so.
    const onCompanyThemeUpdated = () => { if (!state.destroyed) { syncOnPrimaryVar(root); rereadCards(1500); } };
    // The switches or the session were read (or changed): a section they decide (Forms) comes, goes or stops waiting.
    let formsKnown = formsSectionOn();
    const onAccessRead = () => {
      if (state.destroyed || state.view !== 'list') return;
      const now = formsSectionOn();
      if (now === formsKnown) return;
      formsKnown = now;
      render();
    };
    window.addEventListener('fm:capabilities:updated', onAccessRead);
    window.addEventListener('fm:platform-session:updated', onAccessRead);
    window.addEventListener('fm:perms:updated', onAccessRead);
    window.addEventListener('fm:platform-topbar-visibility', onPlatformTopbarVisibility);
    window.addEventListener('fm:theme:updated', onCompanyThemeUpdated);
    window.addEventListener('resize', onPlatformTopbarVisibility);
    const offThumbnails = api()?.thumbnails?.follow(orgId(), onThumbnail);
    loadCatalog().then(() => { if (!state.destroyed && state.view === 'list') render(); });
    loadLists();

    return {
      setActive(active){
        state.active = active !== false;
        state.web?.handle?.setActive?.(state.active);
        if (!state.active) { closeFloatingMenu(); releaseEditorSidebar(); window.Portal?.topbar?.releaseLeft?.(folderItemTopbarOwner); }
        else if (state.view !== 'list') { requestEditorSidebar(); syncFolderItemHeaderHost(); }
        if (active && state.view === 'list') loadLists();
      },
      update(){},
      destroy(){
        state.destroyed = true;
        offThumbnails?.();
        closeVersions();
        state.listTools?.destroy();
        clearTimeout(cardsTimer);
        unregisterStudioRoute?.();
        window.removeEventListener('fm:platform-topbar-visibility', onPlatformTopbarVisibility);
        window.removeEventListener('fm:theme:updated', onCompanyThemeUpdated);
        window.removeEventListener('resize', onPlatformTopbarVisibility);
        window.removeEventListener('fm:capabilities:updated', onAccessRead);
        window.removeEventListener('fm:platform-session:updated', onAccessRead);
        window.removeEventListener('fm:perms:updated', onAccessRead);
        closeFloatingMenu();
        clearTimeout(state.folderItemSaveTimer);
        clearTimeout(state.listRetryTimer);
        destroyThemeEditor();
        destroyWorkflowAgent();
        destroyTemplateEditor();
        destroyFolderItemEditor();
        destroyWebSection();
        destroyFormsSection();
        releaseEditorSidebar();
        root.innerHTML = '';
      }
    };
  }

  // The list's own buttons (docs/architecture/slots.md: slot documents.studio.list). They act on the list on screen.
  let listController = null;
  window.AppSlots?.handler?.('documents.studio_search', {
    state: () => ({ value: listController?.query() || '' }),
    run: (_context, _item, event) => listController?.search(event.target.value)
  });
  window.AppSlots?.handler?.('documents.studio_shown', {
    state: () => listController?.state() || {},
    run(){},
    popover: (panel) => listController?.shown(panel)
  });

  runtime.registerApp({
    id: 'documents.studio',
    kind: 'portal_tab',
    portalTabId: 'documents_studio',
    // The manifest pre-registers every app visible:false; the real bundle must
    // re-assert visibility or the merge keeps the placeholder hidden.
    visible: true,
    title: (globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates"),
    label: (globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates"),
    icon: 'fa-pen-ruler',
    order: 58,
    fullBleed: true,
    surfaces: ['portal_tab'],
    regions: ['main'],
    mount: (context = {}) => mountStudio(context)
  });
})();
