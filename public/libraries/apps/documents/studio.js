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
  const STUDIO_SECTIONS = ['templates', 'presentations', 'workflows', 'themes', 'websites', 'forms', 'portal', 'messages', 'brand-kit', 'settings'];
  // The web editor's own route keys (apps/web-editor/app.js ROUTE_KEYS), cleared on a change of section.
  const WEB_ROUTE_CLEAR = { webSite: null, webPage: null, webView: null, webDomains: null };
  const ownModule = (file) => import(new URL(file, new URL(SCRIPT_URL || '/libraries/apps/documents/studio.js', window.location.href)).href);
  const marketingModule = () => ownModule('./marketing.js');
  const messagesModule = () => ownModule('./messages.js');

  // ------------------------------------------------------------- utilities
  // The template being edited, and what the studio's other editors share with it (template-editor.js).
  const TE = window.FirstMateTemplateEditor;
  // The row, the assistant and the saving every editor here has (libraries/editor-frame/editor-frame.js).
  const EF = window.FirstMateEditorFrame;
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
  /** options: { definition, branding, attr, value, name, sub, current }. The theme's own colours reach only its picture
   *  and its dots: the card's words are the app's, so they are readable in the dark. */
  function themeCardHtml(options = {}){
    const vars = themeVarsInline(options.definition, options.branding);
    const varStyle = Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
    const fonts = firstText(options.sub, themeFontLabel(vars));
    return `
      <button type="button" class="fmdx-theme-card ${String(options.current ? 'current' : '')}" ${String(esc(options.attr || 'data-menu-theme'))}="${String(esc(options.value ?? ''))}">
        ${String(themeThumbHtml(options.definition).replace('<span class="fmdx-theme-thumb"', `<span class="fmdx-theme-thumb" style="${esc(varStyle)}"`))}
        <span class="fmdx-theme-card-info">
          <strong>${String(esc(firstText(options.name, 'Theme')))}${String(options.current ? ' <i class="fas fa-circle-check"></i>' : '')}</strong>
          ${String(fonts ? `<small>${esc(fonts)}</small>` : '')}
          <span class="fmdx-theme-dots" style="${String(esc(varStyle))}">
            <i style="background:var(--fm-primary,var(--primary,#d93025))" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_2436076ece8629","Primary") ?? "Primary")}"></i>
            <i style="background:var(--fm-accent,var(--secondary,#202124))" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_12ab6737efe605","Accent") ?? "Accent")}"></i>
            <i style="background:var(--fm-text,#111827)" title="${(globalThis.PlatformLanguage?.htmlText("documents","m_124287f184b88b","Text") ?? "Text")}"></i>
          </span>
        </span>
      </button>`;
  }

  const TYPE_ICONS = {
    proposal: 'fa-file-signature', invoice: 'fa-file-invoice-dollar', change_order: 'fa-file-contract',
    contract: 'fa-file-signature', work_order: 'fa-clipboard-list', receipt: 'fa-receipt', generic: 'fa-file-lines'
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
    const isScript = (row) => scriptsOnly || cleanText(row?.kind) === 'call_script' || cleanText(row?.purpose) === 'call_script';
    /** What is open is a call script: always in Communications, and in Templates when that is what was picked (GP-753). */
    const scriptOpen = () => isScript(state.workflow);
    let embedVersion = 0;

    const state = {
      destroyed: false,
      active: true,
      sidebarCompactRelease: null,
      tab: scriptsOnly ? 'workflows' : 'templates', // 'templates' | 'presentations' | 'workflows' | 'themes' | 'websites' | 'forms' | 'portal' | 'brand-kit' | 'folder:<id>'
      brandKit: null,
      web: null,                     // the web editor shown in Websites or Portal: { section, body, host, handle }
      forms: null,                   // the Forms library shown in Forms (GP-728): { body, host, handle }
      formsOpen: '',                 // a form the route asked for (studioDocument form:<id>), opened when Forms mounts
      messages: null,                // the Messages tab's texts and emails (messages.js), read when it is first opened
      message: null,                 // the message open in the editor: { row, close }
      messageOpen: '',               // a message the route asked for (studioDocument message:<id>), opened when they are read
      view: 'list',                  // 'list' | 'make' | 'template' | 'workflow' | 'theme' | 'folder_item' | 'form' | 'message' | 'presentation'
      workflows: null,
      // folders (Marketing + custom tabs) and their items
      folders: null,
      folderItems: {},               // folderId -> items array (definition omitted)
      folderItem: null,              // item open in the folder-item editor
      folderItemOpenToken: 0,
      folderEditor: null,            // its editor: { store, editor, workspace }
      pendingFolderItemAgentTask: null,
      // workflow editor
      workflow: null,
      workflowDef: null,
      workflowDirty: false,
      workflowEditorHandle: null,    // FMWorkflowEditor (thin FMVisualEditor wrapper)
      workflowSaver: null,           // saves the open workflow or call script as its draft (openWorkflowSaver)
      workflowHead: null,            // its row in the editor frame
      scriptWorkspace: null,         // the workflow or call script workspace: null not opened yet, else its token
      scriptWidgetEl: null,          // where the workspace draws the workflow's editor
      catalog: null,
      templates: null,
      themes: null,
      presentations: null,           // the Presentations tab's rows, read when it is first opened (readPresentations)
      presentationKit: null,         // what its cards say and do (presentations.js)
      presentationsError: null,
      presentation: null,            // the one open in its editor: { id, host }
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
      maker: null,                   // New's workspace (openMaker, GP-707): what to make, beside the agent
      carryThread: '',               // the conversation New's workspace hands to the editor it opens (GP-707)
      templateEditor: null,          // the open template workspace (renderTemplateEditor): its flow, store and editor
      // theme editor
      theme: null,
      themeEditor: null              // the open theme workspace (renderThemeEditor): its flow, store and widgets
    };

    const orgId = () => firstText(context.orgId, window.Portal?.cfg?.userOrgId, window.__APP?.userOrgId, window.__APP?.orgId);
    const api = () => window.DocumentsAPI;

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
    const webSectionOn = (section) => capabilityEnabled('apps.web_editor') && (section === 'websites'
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
        const start = state.webStart; state.webStart = '';
        web.handle = app.mount({
          ...context,
          root: web.host,
          panelRoot: web.host,
          roots: { main: web.host },
          // A page opens as the page workspace, with the same agentic player as a template or a theme.
          // A site's New page asks in New's workspace too (GP-707): false when it cannot open, so the dialog opens instead.
          embed: { section, start, agentic: agenticPlayer, onNewPage: () => { if (state.maker) return true; void openMaker(section, { kind: 'page' }); return true; }, onView: (view) => shell?.toggleAttribute('data-web-editing', view === 'editor') }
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

    // Presentations: the proposals' slides (presentations.js). Null while the switches or the session are not read yet,
    // as for Forms; the server checks every read and write.
    const presentationsOn = () => {
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null, mayUse = window.Portal?.util?.mayUse;
      const allowed = typeof mayUse === 'function' ? mayUse('manage_company_settings') : true;
      return !caps?.effective_by_key || allowed === null ? null : allowed === true && capabilityEnabled('documents.templates_studio');
    };

    function destroyFormsSection(){
      const forms = state.forms;
      state.forms = null;
      if (!forms) return;
      try { forms.handle?.destroy?.(); } catch (error) { console.warn('Could not close forms', error); }
    }

    /** Templates' editor space for a form's builder, a message or a presentation: over the lists, the portal's sidebar compact, as a template's. */
    function editorSpace(view){
      const lists = root.querySelector(':scope > [data-studio-lists]');
      lists?.style.setProperty('display', 'none');
      const host = document.createElement('div');
      host.className = 'fmdx-shell';
      host.dataset.studioSpace = view;
      host.innerHTML = '<div class="fmdx-studio-editor fmdx-form-workspace"><div class="fmdx-form-workspace-body"></div></div>';
      root.append(host);
      state.view = view;
      requestEditorSidebar();
      return {
        body: host.querySelector('.fmdx-form-workspace-body'),
        close(){
          host.remove();
          if (state.view !== view) return;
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
      state.listTools?.destroy(); state.listTools = null;
      body.innerHTML = `<div class="fmdx-list"><div class="fmdx-list-tools" data-list-tools></div><div class="fmdx-forms-host"><div class="fmdx-state"><div class="fmdx-spinner"></div></div></div></div>`;
      const forms = state.forms = { body, host: body.querySelector('.fmdx-forms-host'), handle: null, tools: false };
      // The bar every list has, over the forms' own list (settings/forms.js rows, query, shown).
      const bar = () => {
        const host = body.querySelector('[data-list-tools]'), slots = window.AppSlots, handle = forms.handle;
        if (state.forms !== forms || !handle?.shown) return;
        if (forms.tools) { state.listTools?.refresh(); return; }
        if (!host || !slots?.ready || !handle.rows().length) return;
        forms.tools = true;
        listController = {
          state(){ const now = handle.shown(); return { label: themeText('list_shown', 'Shown: {what}', { what: now.label }), pressed: now.pressed }; },
          query: () => handle.query(), search: (value) => handle.query(value),
          shown: (panel) => { const now = handle.shown(); return slots.shown(panel, { title: now.title, sections: () => handle.shown().sections(), set(section, ids, on){ handle.shown().set(section, ids, on); state.listTools?.refresh(); } }); }
        };
        slots.ready.then(() => { if (state.forms === forms && host.isConnected && slots.has('documents.studio.list')) state.listTools = slots.mount(host, 'documents.studio.list', { context: { studio: { section: 'forms' } } }); });
      };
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
          kinds: ['website_form'],
          initialFormId,
          branding: { primary: /^#[0-9a-f]{6}$/i.test(primary) ? primary : '' },
          showToast: (title, message, ok = true) => showToast(title, message, ok),
          confirm: (message, options) => window.PlatformUI?.confirm ? window.PlatformUI.confirm(message, options) : Promise.resolve(window.confirm(message)),
          menu: (trigger, items) => openFloatingMenu(trigger, items),
          workspace: () => editorSpace('form'),
          openProject: window.FirstMateProjectWindows?.open ? (projectId) => window.FirstMateProjectWindows.open(projectId) : null,
          onFilter: () => bar(),
          onNavigate: (formId) => { if (state.tab === 'forms') writeStudioRoute('forms', formId ? { studioDocument: `form:${formId}` } : {}, { source: 'documents-studio-forms' }); }
        });
        bar();
      }).catch((error) => {
        if (state.forms !== forms) return;
        forms.host.innerHTML = `<div class="fmdx-state"><strong>${esc(errorMessage(error, 'Could not load.'))}</strong><button type="button" class="fmdx-btn" data-forms-retry><i class="fas fa-rotate-right"></i></button></div>`;
        forms.host.querySelector('[data-forms-retry]')?.addEventListener('click', () => { destroyFormsSection(); renderFormsSection(body); });
      });
    }

    // Messages (messages.js): the texts and emails the company has, each kept where its own settings keep it. Which of
    // those places this person has is decided here, by each one's app and permission; the server checks every read and
    // write. Null while the switches or the session are not read yet, as Forms.
    function messagePlaces(){
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null, mayUse = window.Portal?.util?.mayUse;
      const may = (permission) => typeof mayUse === 'function' ? mayUse(permission) : true;
      const company = may('manage_company_settings'), replies = may('manage_communications|manage_company_settings');
      if (!caps?.effective_by_key || company === null || replies === null) return null;
      const on = (...keys) => keys.every(capabilityEnabled), places = new Set();
      if (company && on('apps.comms') && (on('comms.sms') || on('comms.email'))) places.add('templates');
      if (replies && on('apps.comms', 'comms.sms')) places.add('replies');
      if (company && on('platform.scheduling')) places.add('visits');
      if (company && on('apps.feedback')) places.add('feedback');
      if (company && on('platform.money', 'money.invoices')) places.add('reminders');
      if (formsSectionOn() === true) places.add('forms');
      if (company && on('apps.crm', 'crm.automations')) places.add('automations');
      return places;
    }
    const messagesSectionOn = () => { const places = messagePlaces(); return places && places.size > 0; };
    let messagesRead = null;
    function readMessages(){
      messagesRead ||= messagesModule().then(({ openMessages }) => {
        if (state.destroyed) return;
        state.messages = openMessages({
          orgId: orgId(), branchId: cleanText(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId) || 'default',
          places: () => messagePlaces() || new Set(), can: capabilityEnabled,
          navigate: (route) => window.Portal?.navigation?.navigate?.(route, { source: 'documents-studio-messages', ownedKeys: Object.keys(route) }),
          openForm: (id) => { state.formsOpen = id; openTab('forms'); },
          menu: openFloatingMenu,
          rename: ({ value, onSave }) => openNameModal({ title: themeText('msg_rename', 'Rename'), icon: 'fa-i-cursor', value, onSave }),
          confirm: (words) => window.Portal?.ui?.confirm ? window.Portal.ui.confirm(words) : Promise.resolve(window.confirm(words)),
          toast: (words, ok) => showToast(studioTitle(), words, ok),
          changed(){
            if (state.tab !== 'messages' || state.view !== 'list') return;
            const asked = state.messageOpen, row = asked && state.messages?.find(asked);
            state.messageOpen = '';
            if (row) openMessage(row); else render();
          }
        });
      }).catch((error) => { messagesRead = null; throw error; });
      return messagesRead.then(() => state.messages?.load());
    }
    function renderMessages(body){
      const messages = state.messages;
      const wait = () => { state.listTools?.destroy(); state.listTools = null; body.innerHTML = '<div class="fmdx-state"><div class="fmdx-spinner"></div></div>'; };
      const lost = (error) => {
        body.innerHTML = `<div class="fmdx-state"><strong>${esc(errorMessage(error, 'Could not load.'))}</strong><button type="button" class="fmdx-btn" data-messages-retry><i class="fas fa-rotate-right"></i></button></div>`;
        body.querySelector('[data-messages-retry]').addEventListener('click', () => { wait(); void readMessages().catch(lost); });
      };
      if (!messages?.ready) { wait(); if (!messagesRead) void readMessages().catch((error) => { if (state.tab === 'messages') lost(error); }); return; }
      if (messages.error) { lost(messages.error); return; }
      if (!messages.rows().length) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-comment-dots"></i><strong>${esc(themeText('msg_none', 'No messages yet'))}</strong>${messages.makes().length ? `<button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${esc(themeText('msg_new', 'New message'))}</button>` : ''}</div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => void openMaker('messages'));
        return;
      }
      drawCardList(body, 'message');
    }
    /** A message in the editor. One that belongs to something larger (a form's email, an automation's text) opens that. */
    function openMessage(row, { fromRoute = false } = {}){
      if (row.go) { row.go(); return; }
      if (state.message) return;
      const space = editorSpace('message');
      const write = (id, options) => writeStudioRoute('messages', id ? { studioDocument: `message:${id}` } : {}, { source: 'documents-studio-message', ...options });
      const leave = () => closeMessage();
      state.message = { space, edit: state.messages.edit(row, space.body, { back: leave, gone: leave, made: (saved) => write(saved.id, { replace: true }) }) };
      if (row.id && !fromRoute) write(row.id);
    }
    function closeMessage({ fromRoute = false } = {}){
      const open = state.message;
      if (!open) return;
      state.message = null;
      open.space.close();
      void open.edit.close();
      if (!fromRoute) writeStudioRoute('messages', {}, { source: 'documents-studio-message' });
      if (!state.destroyed) render();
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
          readWorkflows(),
          loadCompleteFolderList(),
          Promise.resolve(api().documents?.types?.(orgId())).catch(() => null),
          Promise.resolve(api().documents?.settings?.(orgId())).catch(() => null),
          state.presentations && readPresentations(),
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

    /** The call scripts and staff workflows Workflows lists beside the documents' (GP-753, DocumentsAPI.workflows.library). */
    /** Everything the Workflows list holds: the document workflows, then the call scripts and staff workflows. */
    async function readWorkflows(){
      const [mine, others] = await Promise.all([api().workflows.list(orgId()).catch(() => ({ workflows: [] })), otherWorkflows()]);
      return { ...objectValue(mine), workflows: [...arrayValue(mine.workflows || mine.items), ...others] };
    }
    async function otherWorkflows(archived = false){
      if (typeof api().workflows.library !== 'function') return [];
      const kept = () => archived ? [] : arrayValue(state.workflows).filter((row) => cleanText(row.kind) && cleanText(row.kind) !== 'document');
      const rows = arrayValue(await api().workflows.library(orgId(), { archived }).catch(kept));
      return rows.map(objectValue).filter((row) => cleanText(row.kind) !== 'document' && (!archived || isArchived(row)));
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
      if (['make', 'form', 'message', 'presentation'].includes(state.view)) return;
      if (state.view === 'template') { renderTemplateEditor(); return; }
      if (state.view === 'workflow') { renderWorkflowEditor(); return; }
      if (state.view === 'flow') return;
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

    const brandBranchId = () => firstText(context.branchId, window.Portal?.cfg?.userBranchId, window.__APP?.userBranchId, 'default');
    let brandBand = null;
    /** The brand band (logo, colors, fonts) on top of the Brand page: libraries/brand-kit, the same one Settings has. */
    function renderBrandKit(host){
      const was = brandBand;
      brandBand = state.brandKit = state.brandDrawn = window.PlatformBrandKit.mount(host, { orgId: orgId(), branchId: brandBranchId(), prefix: 'ds' });
      was?.destroy();
    }

    async function applyFontToBlankDocument(definition){
      const styleResult = await window.PlatformAPI.branchModules.get(orgId(), brandBranchId(), 'presentation_style').catch(() => null);
      const style = objectValue(objectValue(styleResult).data);
      const font = firstText(objectValue(objectValue(style.branding).typography).document_font_family, objectValue(style.proposal_defaults).font_family, style.proposal_font_family, 'Montserrat');
      const titleFont=firstText(style.branding?.typography?.display_font_family,style.branding?.typography?.heading_font_family,font);
      const styles = objectValue(definition.styles);
      const names = Object.keys(styles).length ? Object.keys(styles) : ['Normal text', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3'];
      definition.styles = { ...styles };
      names.forEach((name) => { const current = objectValue(styles[name]); definition.styles[name] = { ...current, font:{ ...objectValue(current.font), family:/^(title|subtitle|heading)/i.test(name) ? titleFont : font } }; });
      return definition;
    }

    // Themes are the lower half of Brand, and keep their own address.
    const stripTab = (tab) => tab === 'themes' ? 'brand-kit' : tab;
    function openTab(tab){
      if (tab === state.tab) return;
      if (tab === 'brand-kit') state.brandKit = null;
      state.tab = tab;
      writeStudioRoute(state.tab, {}, { source:'documents-studio-tab' });
      render();
      if (tab === 'messages') void state.messages?.load();
    }

    // The studio header's buttons, bound once per drawn header; each reads the open section when clicked.
    function bindStudioHeader(header){
      if (!header) return;
      header.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target || !header.contains(target) || target.hasAttribute('data-collapsed')) return;
        if (target.dataset.tab != null || target.hasAttribute('data-studio-settings')) {
          openTab(target.dataset.tab != null ? target.dataset.tab : 'settings');
        } else if (target.hasAttribute('data-folder-menu')) {
          const folder = currentFolder();
          if (folder && folder.system !== true) { event.preventDefault(); event.stopPropagation(); openFolderActionsMenu(target, folder); }
        } else if (target.hasAttribute('data-studio-new')) openStudioNew(target);
      });
    }

    // "New" makes what the open section holds. Settings holds no items, so there it asks what to make.
    function openStudioNew(trigger){
      const lt = (key, fallback) => globalThis.PlatformLanguage?.text("documents", key, fallback) ?? fallback;
      if (isFolderTab()) { const folder = currentFolder(); if (folder) void openMaker(`folder:${folder.id}`); return; }
      if (['websites', 'forms', 'presentations'].includes(state.tab) || (state.tab === 'messages' && state.messages?.makes().length)) { void openMaker(state.tab); return; }
      if (state.tab === 'workflows' && canWorkflows()) { if (scriptsOnly) openNewWorkflowModal(); else void openMaker('workflows'); return; }
      if (stripTab(state.tab) === 'brand-kit' && capabilityEnabled('documents.theme_authoring')) { void openMaker('themes'); return; }
      if (state.tab !== 'brand-kit' && state.tab !== 'settings') { void openMaker('templates'); return; }
      const folders = arrayValue(state.folders).filter((folder) => folder.system === true || canCreateFolders());
      openFloatingMenu(trigger, [
        { icon:'fa-file-invoice', label:lt('studio_new_document', 'Document'), onSelect:() => void openMaker('templates') },
        ...(presentationsOn() ? [{ icon:'fa-desktop', label:lt('studio_new_presentation', 'Presentation'), onSelect:() => void openMaker('presentations') }] : []),
        ...(canWorkflows() ? [{ icon:'fa-list-check', label:lt('studio_new_workflow', 'Workflow'), onSelect:() => void openMaker('workflows') }] : []),
        ...(capabilityEnabled('documents.theme_authoring') ? [{ icon:'fa-palette', label:lt('studio_new_theme', 'Theme'), onSelect:() => void openMaker('themes') }] : []),
        ...folders.map((folder) => ({ icon:firstText(folder.icon, 'fa-folder'), label:firstText(folder.label, 'Folder'), onSelect:() => void openMaker(`folder:${folder.id}`) })),
        ...(canCreateFolders() ? [{ icon:'fa-folder-plus', label:lt('studio_new_folder', 'New Folder'), onSelect:() => openNewFolderModal() }] : [])
      ]);
    }

    // ------------------------------------------------- New: what to make (GP-707)
    // New opens the agentic workspace `studio_new` (config flow_template/studio_new) over the section, with no editor yet:
    // the agent asks what to make and the picker beside it (the host widget `make`) lists what this section makes (the
    // kinds of document, themes or workflows to start from, a website, the portal's page templates). A tap, or the agent
    // (agentic_flow_show { widget: 'make', set: { make, name } }), makes it (what it made itself opens with set.open), and its editor opens in the same place: the
    // template and theme workspaces go on in the same conversation (`thread`); workflows, websites and portal pages open
    // their own editors. Without the agent (or the flow) New opens the dialogs as before. Call scripts never come here.
    const MAKE_FLOW = 'studio_new';
    const makeText = (key, fallback, vars) => themeText(key, fallback, vars);
    /** The section's old dialog: what New opened before, and still opens without the agent. */
    function openNewDialog(section){
      if (section === 'websites' || section === 'portal') state.web?.handle?.create?.();
      else if (section === 'forms') state.forms?.handle?.create?.();
      else if (section === 'presentations') void presentationKit().then((kit) => kit.newDialog(), (error) => showToast(toastTitle(), errorMessage(error, 'Could not load.'), false));
      else if (section === 'workflows') openNewWorkflowModal();
      else if (section === 'themes') openNewThemeModal();
      else if (section === 'messages') openFloatingMenu(root.querySelector('[data-studio-new]'), state.messages.makes().map((one) => ({ icon: one.icon, label: one.label, onSelect: () => void state.messages.fresh(one.id).then((row) => openMessage(row)) })));
      else if (folderOf(section)) openNewFolderItemModal(folderOf(section));
      else openNewTemplateModal();
    }
    /** The folder a section `folder:<id>` is (Marketing is one). */
    const folderOf = (section) => arrayValue(state.folders).find((folder) => section === `folder:${folder.id}`) || null;
    /** What a folder holds: Marketing's designs, a blank document or canvas, and what is uploaded into it. */
    async function folderMakeOptions(folder){
      const blank = (kind, label, icon) => ({ id: kind, label, icon, make: async (name) => {
        const definition = kind === 'visual_document' ? (blankViewDefinition() || blankDefinition('generic')) : blankDefinition('generic');
        if (kind !== 'visual_document') await applyFontToBlankDocument(definition);
        const res = await api().folders.items.create(orgId(), folder.id, { item_type: kind, name: firstText(name, label), definition });
        invalidateFolderItems(folder.id);
        return (thread) => { state.carryThread = thread; openFolderItemEditor(objectValue(res.item || res), folder); };
      } });
      const upload = (kind, label, icon, accept) => ({ id: kind, label, icon, make: async () => { pickFolderFiles(accept, (files) => uploadFolderItemFiles(folder, files, kind)); return null; } });
      const designs = cleanText(folder.id) === MARKETING_FOLDER_ID ? arrayValue(objectValue(await api().marketing.designs(orgId()).catch(() => null)).designs) : [];
      const module = designs.length ? await marketingModule() : null;
      return [
        ...designs.map((design) => ({ id: cleanText(design.id), label: firstText(design.name, 'Design'), picture: design,
          // What a design asks is its own window (marketing.js), over the list.
          // What was wanted is already said: it is made as the design is, and changed in its editor.
          make: async (_name, _thread, build) => {
            const made = build ? await api().marketing.create(orgId(), { template_id: cleanText(design.id) }).catch(() => null) : null;
            if (made?.item) { invalidateFolderItems(folder.id); return (thread) => { state.carryThread = thread; openFolderItemEditor(made.item, folder); }; }
            void module.openMaker({ orgId: orgId(), design, onDone: (item) => { invalidateFolderItems(folder.id); openFolderItemEditor(item, folder); } });
            return null;
          } })),
        blank('document', makeText('studio_make_blank_document', 'Blank document'), 'fa-file-lines'),
        blank('visual_document', makeText('studio_make_blank_canvas', 'Blank canvas'), 'fa-object-group'),
        upload('media', makeText('studio_make_upload_media', 'Upload photos or videos'), 'fa-image', 'image/*,video/*'),
        upload('file', makeText('studio_make_upload_files', 'Upload files'), 'fa-file-arrow-up', '')
      ];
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
      if (section === 'presentations') return (await presentationKit()).makeOptions();
      if (section === 'themes') {
        const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
        const sources = arrayValue(state.themes).filter((theme) => cleanText(theme.status).toLowerCase() !== 'archived');
        const theme = (source) => ({
          id: source ? cleanText(source.id) : 'default',
          label: source ? firstText(source.name, 'Theme') : makeText('studio_make_theme_plain', 'Plain'),
          html: themeCardHtml({ definition: source ? objectValue(source.definition) : defaultThemeDefinition(), branding, attr: 'data-make-option', value: source ? cleanText(source.id) : 'default', name: source ? firstText(source.name, 'Theme') : makeText('studio_make_theme_plain', 'Plain') }),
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
        const sources = arrayValue(state.workflows).filter((workflow) => cleanText(workflow.status).toLowerCase() !== 'archived' && !cleanText(workflow.kind).match(/^(call_script|staff)$/));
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
        return [workflow(null), ...await flowStarts(), ...sources.map(workflow)];
      }
      if (section === 'messages') return state.messages.makes().map((one) => ({ ...one, make: async (name) => { const row = await state.messages.fresh(one.id, name); return () => openMessage(row); } }));
      if (folderOf(section)) return folderMakeOptions(folderOf(section));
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
    /** The ready-made call scripts (config library), read once. Nothing is copied into the organization until one is started. */
    const scriptStarts = () => state.scriptStarts ||= Promise.resolve(api().workflows.starts?.(orgId())).then((list) => arrayValue(list).map(objectValue).filter((start) => cleanText(start.name))).catch(() => { state.scriptStarts = null; return []; });
    /** Makes a call script, blank or from a ready-made one, and gives back what opens it. */
    async function makeCallScript(start, name = ''){
      const named = firstText(name, start?.name, st('call_scripts_untitled', 'Untitled script')), definition = start ? { ...clone(start.definition), name: named } : blankWorkflowDefinition(named);
      // One still without a name of its own: its assistant asks for one.
      const res = await api().workflows.create(orgId(), { purpose: 'call_script', name: named, ...(start || cleanText(name) ? {} : { metadata: { untitled: true } }), description: cleanText(start?.description), definition });
      const made = objectValue(res.workflow || res);
      return () => { void openWorkflowEditor({ ...made, purpose: 'call_script', definition: made.definition || definition }); };
    }
    /** Where there is no call script yet: the ready-made ones and a blank one, a press away. */
    function drawNoScripts(host, may){
      const card = (id, icon, name, about) => `<button type="button" class="fmdx-start-card" data-script-start="${esc(id)}"><i class="fas ${icon}" aria-hidden="true"></i><span><strong>${esc(name)}</strong>${about ? `<small>${esc(about)}</small>` : ''}</span></button>`;
      host.innerHTML = `<strong>${esc(st('call_scripts_empty', 'No call scripts yet'))}</strong><span>${esc(st('call_scripts_empty_about', 'A script takes whoever calls through the call, step by step.'))}</span>${may ? `<div class="fmdx-starts">${card('', 'fa-plus', st('call_scripts_blank', 'Blank script'), '')}</div>` : ''}`;
      if (!may) return;
      const starts = scriptStarts();
      void starts.then((list) => { const place = host.querySelector('.fmdx-starts'); if (place) place.insertAdjacentHTML('afterbegin', list.map((start) => card(start.id, 'fa-headset', start.name, start.description)).join('')); });
      host.querySelector('.fmdx-starts').addEventListener('click', async (event) => {
        const button = event.target.closest('[data-script-start]'); if (!button || button.disabled) return;
        button.disabled = true;
        try { const open = await makeCallScript((await starts).find((start) => start.id === button.dataset.scriptStart) || null); void loadLists(); open(); }
        catch (error) { button.disabled = false; showToast(toastTitle(), errorMessage(error, 'Could not create the script.'), false); }
      });
    }
    /** A call script or a staff workflow to start from, for whoever may edit them (GP-753). */
    async function flowStarts(){
      const editor = window.FirstMateFlowEditor || await Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateFlowEditor')).catch(() => null) || window.FirstMateFlowEditor;
      const library = objectValue(await Promise.resolve(editor?.library?.()).catch(() => null));
      if (library.can_edit !== true) return [];
      const scratch = makeText('studio_make_blank_note', 'Start from scratch');
      const staff = (id, label, icon, note, definition) => ({ id, label, icon, note, make: async (name) => {
        const made = await createFlow({ ...definition(), name: firstText(name, label) });
        return (thread) => { state.carryThread = thread; void openStaffWorkflow(made.id); };
      } });
      return [
        { id: 'call_script', label: themeText('workflow_kind_call', 'Call script'), icon: 'fa-headset', note: scratch, make: (name) => makeCallScript(null, name) },
        ...(await scriptStarts()).map((start) => ({ id: `script:${start.id}`, label: start.name, icon: 'fa-headset', note: themeText('workflow_kind_call', 'Call script'), make: (name) => makeCallScript(start, name) })),
        staff('staff_workflow', themeText('workflow_kind_staff', 'Staff workflow'), 'fa-diagram-project', scratch, () => editor.blankFlow('workflow')),
        ...arrayValue(library.templates).filter((template) => cleanText(objectValue(template.definition).kind) === 'workflow').map((template) => staff(`flow:${template.id}`, firstText(template.title, 'Workflow'), firstText(objectValue(template.definition).icon, 'fa-diagram-project'), themeText('workflow_kind_staff', 'Staff workflow'), () => clone(template.definition)))
      ];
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
    /** What opens a thing the assistant made (`{ kind, open: its id, name }`) in its editor, as its card in the list does. */
    function openerOfMade(set){
      const id = cleanText(set.open), name = cleanText(set.name);
      // A page's and a form's editor open inside their section, so the section comes back from under New first.
      if (set.kind === 'page') return state.web?.handle ? Object.assign((thread) => { void state.web.handle.openPage({ siteId: cleanText(set.site), pageId: id, thread }); }, { inSection: true }) : null;
      if (set.kind === 'form') return state.forms?.handle ? Object.assign(() => { void state.forms.handle.open(id); }, { inSection: true }) : null;
      if (set.kind === 'piece') return (thread) => { state.carryThread = thread; invalidateFolderItems(cleanText(set.folder)); void openFolderItemEditor({ id, name, item_type: 'document' }, { id: cleanText(set.folder) }); };
      return (thread) => { state.carryThread = thread; void openTemplateEditor({ id, name }); };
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
      const titles = { templates: makeText('studio_make_document', 'New document'), presentations: makeText('studio_make_presentation', 'New presentation'), workflows: makeText('m_71fab9f4454614', 'New workflow').trim(), themes: makeText('m_015bb33b569839', 'New theme').trim(), websites: makeText('studio_make_website', 'New website'), forms: makeText('studio_make_form', 'New form'), messages: makeText('msg_new', 'New message'), portal: makeText('studio_make_portal_page', 'New portal page') };
      const title = kind === 'page' && section === 'websites' ? makeText('studio_make_page', 'New page') : titles[section] || (folderOf(section) ? makeText('studio_make_in', 'New in {folder}', { folder: firstText(folderOf(section).label, 'Folder') }) : titles.templates);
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
      async function make(option, name, build = ''){
        if (!option || token.making || token.closed) return;
        token.making = true;
        widget?.busy(option.id, true);
        try {
          const thread = cleanText(token.ctx?.conversation?.thread?.id);
          window.FirstMateEditorFrame?.carry?.(build);
          const opened = await option.make(cleanText(name), thread, cleanText(build));
          if (state.maker !== token) return;
          closeMaker({ toList: typeof opened !== 'function' || opened.inSection === true });
          if (typeof opened === 'function') opened(thread);
          void loadLists();
        } catch (error) {
          token.making = false;
          window.FirstMateEditorFrame?.carry?.('');
          widget?.busy(option.id, false);
          showToast(toastTitle(), errorMessage(error, makeText('studio_make_failed', 'That could not be made.')), false);
        }
      }
      const fromAgent = (render) => {
        const set = objectValue(render?.set);
        // Something it made itself with a tool (flows/agentic.ts openMadeInTemplates): opened here, going on in the same conversation.
        if (cleanText(set.open)) { void make({ id: cleanText(set.open), make: async () => openerOfMade(set) }, set.name); return; }
        const option = makeOptionNamed(options, set.make);
        if (option) void make(option, set.name, set.build);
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
              el.innerHTML = `<div class="fmdx-pick-grid fmdx-make-grid${{ themes: ' is-themes', presentations: ' is-slides' }[section] || ''}">${options.map((option) => option.html || `<button type="button" class="fmdx-pick-card" data-make-option="${esc(option.id)}">
                  ${option.picture ? '<span class="fmdx-thumb" data-make-picture></span>' : `<span class="fmdx-pick-icon"><i class="fas ${esc(firstText(option.icon, 'fa-file'))}" aria-hidden="true"></i></span>`}
                  <strong>${esc(option.label)}</strong>${option.note ? `<small>${esc(option.note)}</small>` : ''}
                </button>`).join('')}</div>${section === 'templates' ? `<div class="fmdx-make-also">${canCreateFolders() ? `<button type="button" class="fmdx-make-more" data-make-folder><i class="fas fa-folder-plus" aria-hidden="true"></i>${esc(makeText('studio_new_folder', 'New Folder'))}</button>` : ''}<button type="button" class="fmdx-make-more" data-make-more><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(makeText('studio_make_more', 'Upload examples or more options'))}</button></div>` : ''}`;
              const paint = () => { for (const card of el.querySelectorAll('[data-make-option]:has([data-make-picture])')) { const option = options.find((entry) => entry.id === card.dataset.makeOption); api().thumbnails.paint(card.querySelector('[data-make-picture]'), orgId(), option.pictureKind || 'template', option.picture); } };
              paint();
              // A picture drawn while New is open is put on its card.
              token.drawn = ({ kind: drawnKind, id, draft, thumbnail }) => { const option = !draft && options.find((entry) => entry.picture && (entry.pictureKind || 'template') === drawnKind && cleanText(entry.picture.id) === id); if (option) { option.picture = { ...option.picture, thumbnail }; paint(); } };
              el.addEventListener('click', (event) => {
                const card = event.target.closest('[data-make-option]');
                if (card && el.contains(card)) { void make(options.find((option) => option.id === card.dataset.makeOption), ''); return; }
                if (event.target.closest('[data-make-folder]')) { closeMaker(); openNewFolderModal(); }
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
      // The customer portal is a card in Websites; its old address opens it there.
      if (state.tab === 'portal') { state.tab = 'websites'; state.webStart = 'portal'; }
      const canAuthorWorkflows = canWorkflows();
      const canAuthorThemes = capabilityEnabled('documents.theme_authoring');
      if (state.tab === 'workflows' && !canAuthorWorkflows) state.tab = 'templates';
      if (state.tab === 'themes' && !canAuthorThemes) state.tab = 'brand-kit';
      const canWebsites = webSectionOn('websites');
      const canPortal = webSectionOn('portal');
      const formsOn = formsSectionOn();
      const presentationsShown = presentationsOn() ?? state.tab === 'presentations';
      if (state.tab === 'presentations' && !presentationsShown) state.tab = 'templates';
      const canForms = formsOn === true || (formsOn === null && state.tab === 'forms');
      if ((state.tab === 'websites' && !canWebsites && !canPortal) || (state.tab === 'forms' && !canForms)) state.tab = 'templates';
      const messagesOn = messagesSectionOn(), canMessages = messagesOn === true || (messagesOn === null && state.tab === 'messages');
      if (state.tab === 'messages' && !canMessages) state.tab = 'templates';
      let folders = arrayValue(state.folders).filter((folder) => folder.system === true || canCreateFolders());
      // Marketing is always one of them: its tab stands there from the start, not a moment later than the others.
      if (!folders.length) folders = [{ id:MARKETING_FOLDER_ID, label:globalThis.PlatformLanguage?.text('documents', 'studio_tab_marketing', 'Marketing') ?? 'Marketing', icon:'fa-bullhorn', system:true }];
      // The shared app header (AppChrome.header, as My Projects, Feed, Feedback and Financials): the icon and title top
      // left, the studio's sections as the shared tab strip beside it (full width under the title on a phone), and the
      // tools on the right. A custom folder's Rename/Delete is a tool while that folder is open.
      const lt = (key, fallback) => globalThis.PlatformLanguage?.text("documents", key, fallback) ?? fallback;
      const sections = [
        { id:'templates', title:lt('studio_tab_documents', 'Documents'), short:lt('studio_tab_documents_short', 'Docs'), icon:'fa-file-invoice' },
        ...(presentationsShown ? [{ id:'presentations', title:lt('studio_tab_presentations', 'Presentations'), short:lt('studio_tab_presentations_short', 'Slides'), icon:'fa-desktop' }] : []),
        ...folders.map((folder) => ({ id:`folder:${cleanText(folder.id)}`, title:firstText(folder.label, 'Folder'), icon:firstText(folder.icon, 'fa-folder') })),
        ...(canWebsites || canPortal ? [{ id:'websites', title:lt('studio_tab_websites', 'Websites'), short:lt('studio_tab_websites_short', 'Web'), icon:'fa-globe' }] : []),
        ...(canForms ? [{ id:'forms', title:lt('studio_tab_forms', 'Forms'), icon:'fa-clipboard-list' }] : []),
        ...(canAuthorWorkflows ? [{ id:'workflows', title:lt('m_caa1a5770356df', 'Workflows').trim(), short:lt('studio_tab_workflows_short', 'Flows'), icon:'fa-list-check' }] : []),
        ...(canMessages ? [{ id:'messages', title:lt('studio_tab_messages', 'Messages'), icon:'fa-comment-dots' }] : []),
        { id:'brand-kit', title:lt('studio_tab_brand', 'Brand'), icon:'fa-swatchbook' }
      ];
      const openFolder = currentFolder();
      // The tools are the same on every section, so the header never changes width when the section does: one "New"
      // (it creates what the open section holds; on Settings it asks what to make; a folder is one of its choices) and the
      // Settings gear, always last (top right). The only
      // section-specific tool, a custom folder's actions, is always drawn and slides open or shut (CSS, data-collapsed).
      const tool = (attribute, icon, label, { primary = false, collapsed = false, iconOnly = false } = {}) => `<button type="button" class="fmdx-studio-tool${primary ? ' primary' : ''}${iconOnly ? ' icon-only' : ''}" ${attribute} aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"${collapsed ? ' data-collapsed aria-hidden="true" tabindex="-1"' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span class="fmdx-studio-tool-label">${esc(label)}</span></button>`;
      const customFolderOpen = !!(openFolder && openFolder.system !== true);
      const tools = [
        tool(`data-folder-menu="${esc(customFolderOpen ? openFolder.id : '')}"`, 'fa-ellipsis', lt('m_a93919b739869a', 'Folder actions'), { collapsed:!customFolderOpen }),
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
        shell.querySelectorAll('[data-app-header] [data-tab]').forEach((btn) => btn.setAttribute('aria-current', btn.dataset.tab === stripTab(state.tab) ? 'page' : 'false'));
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
          ? chrome.header({ title, icon:'fa-pen-ruler', strip:chrome.tabStrip({ label:sectionsLabel, attribute:'data-tab', selected:stripTab(state.tab), items:sections }), actions:tools })
          // Without the platform chrome (a bare test page): the same parts, unstyled by the shared library.
          : `<header data-app-header="shared"><div class="app-heading"><i class="fas fa-pen-ruler" aria-hidden="true"></i><div><h1>${esc(title)}</h1></div></div><div class="app-header-strip"><nav aria-label="${esc(sectionsLabel)}">${sections.map((item) => `<button type="button" data-tab="${esc(item.id)}" aria-current="${item.id === stripTab(state.tab) ? 'page' : 'false'}"><i class="fas ${esc(item.icon)}" aria-hidden="true"></i> ${esc(item.title)}</button>`).join('')}</nav></div><div class="app-header-tools">${tools}</div></header>`;
        root.innerHTML = `
        <div class="fmdx-shell fmdx-studio" data-studio-lists>
          ${header}
          <div class="fmdx-body fmdx-studio-enter" data-studio-body></div>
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
      if (state.tab === 'websites') { renderWebSection(body, state.tab); return; }
      destroyWebSection();
      if (state.tab === 'forms') {
        if (formsOn === true) renderFormsSection(body);
        else body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div></div>`;
        return;
      }
      if (state.tab === 'settings') { renderStudioSettings(body); return; }
      if (state.tab === 'messages') {
        if (messagesOn === true) renderMessages(body); else body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div></div>`;
        return;
      }
      if (state.loading && state.templates === null) {
        body.innerHTML = `<div class="fmdx-state"><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_c867f3b4567afc","Loading studio") ?? "Loading studio")}</strong></div>`;
        return;
      }
      if (state.loadError?.missing || !api()) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-plug"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ba70ff7085cae0","Documents service unavailable") ?? "Documents service unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_4643897f23dcba","The documents API client is not loaded for this session.") ?? "The documents API client is not loaded for this session.")}</span></div>`;
        return;
      }
      if (state.loadError) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_e7ab9059cb9989","Couldn’t load the studio") ?? "Couldn’t load the studio")}</strong><span>${String(esc(errorMessage(state.loadError, '')))}</span><button type="button" class="fmdx-btn" data-retry><i class="fas fa-rotate-right"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button></div>`;
        body.querySelector('[data-retry]')?.addEventListener('click', () => loadLists());
        return;
      }
      if (isFolderTab()) renderFolderItemList(body);
      else if (state.tab === 'templates') renderTemplateList(body);
      else if (state.tab === 'presentations') renderPresentationList(body);
      else if (state.tab === 'workflows') renderWorkflowList(body);
      else renderBrand(body);
    }

    /** Brand: the company's logo, colours and fonts on top, the themes its documents are drawn in below. */
    function renderBrand(body){
      let page = body.querySelector(':scope > [data-brand-page]');
      if (!page) {
        body.innerHTML = '<div class="fmdx-brand-page" data-brand-page><div data-brand-band></div><div data-brand-themes></div></div>';
        page = body.firstElementChild;
        state.brandDrawn = null;
      }
      if (!state.brandKit || state.brandDrawn !== state.brandKit) { state.brandDrawn = state.brandKit; renderBrandKit(page.querySelector('[data-brand-band]')); }
      const themes = page.querySelector('[data-brand-themes]');
      themes.hidden = !capabilityEnabled('documents.theme_authoring');
      if (!themes.hidden) renderThemeList(themes);
    }
    /** Where the open section's cards are. */
    const listHost = () => { const body = root.querySelector('[data-studio-body]'); return body?.querySelector(':scope > [data-brand-page] > [data-brand-themes]') || body; };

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
          ${presentationsOn() ? card('activity', 'fa-chart-column', lt('settings_presentations', 'Presentations')) : ''}
          ${websites ? card('domains', 'fa-globe', lt('settings_domains', 'Domains & Hosting')) : ''}
        </div></div>`;
      const tags = body.querySelector('[data-settings-tags]');
      import(documentModuleUrl('./tag-manager.js'))
        .then(({ mountTagSettings }) => tags.isConnected && mountTagSettings(tags, orgId()))
        .catch((error) => { tags.textContent = errorMessage(error, 'Tags could not load.'); });
      const activity = body.querySelector('[data-settings-activity]');
      if (activity) Promise.resolve(window.FirstMatePresentationActivity || runtime.need('FirstMatePresentationActivity'))
        .then((library) => { if (activity.isConnected) library.setting(activity, orgId()); })
        .catch((error) => { activity.textContent = errorMessage(error, 'Could not load.'); });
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
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-file-medical"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_01b6cbbf151638","No templates yet") ?? "No templates yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_620050b9f2a4e1","Create your first document template — proposals, contracts, invoices — and every project can issue from it.") ?? "Create your first document template — proposals, contracts, invoices — and every project can issue from it.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc61a22aa7a62e"," New template") ?? " New template")}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => void openMaker('templates'));
        return;
      }
      drawCardList(body, 'template');
    }

    // ------------------------------------------------------------------ presentations (presentations.js)
    /** What the tab's cards say and do, and what New makes. */
    async function presentationKit(){
      if (state.presentationKit) return state.presentationKit;
      const module = await ownModule('./presentations.js');
      return state.presentationKit ||= { cardDetails: module.cardDetails, ...module.presentationActions({
        orgId: orgId(), api: api(), menu: openFloatingMenu,
        library: async () => (window.FMVisualLibrary || await runtime.need('FMVisualLibrary')), builder: async () => (window.FMSetBuilder || await runtime.need('FMSetBuilder')), modal: openModal, rename: openNameModal, open: openPresentation, activity: openActivity,
        restore: (row) => restoreItem('presentation', row),
        confirm: (words) => window.Portal?.ui?.confirm ? window.Portal.ui.confirm(words) : Promise.resolve(window.confirm(words)),
        failed: (error, words) => showToast(toastTitle(), errorMessage(error, words), false), toast: (words, good) => showToast(toastTitle(), words, good),
        reload: async () => { await Promise.all([readPresentations(), filterOf('presentation').archived && loadArchived('presentation')]); if (!state.destroyed) render(); }
      }) };
    }
    async function readPresentations(){
      try {
        const [result] = await Promise.all([api().presentations.list(orgId()), presentationKit()]);
        state.presentations = arrayValue(result.presentations).map(objectValue);
        state.presentationsError = null;
        // The company's own visualizations are cards here too. They never hold the presentations up.
        void state.presentationKit.visuals().then((rows) => { if (state.destroyed || JSON.stringify(rows) === JSON.stringify(state.visuals || [])) return; state.visuals = rows; render(); }, () => {});
      } catch (error) { state.presentationsError = error; }
    }
    function renderPresentationList(body){
      const again = () => { state.presentationsError = null; state.presentationsReading ||= readPresentations().finally(() => { state.presentationsReading = null; if (!state.destroyed) render(); }); };
      const page = (html) => { body.innerHTML = `<div class="fmdx-state">${html}</div>`; };
      if (!state.presentations && !state.presentationsError) { page('<div class="fmdx-spinner"></div>'); again(); return; }
      if (!state.presentations) {
        page(`<i class="fas fa-triangle-exclamation"></i><strong>${esc(errorMessage(state.presentationsError, 'Could not load.'))}</strong><button type="button" class="fmdx-btn" data-retry><i class="fas fa-rotate-right"></i>${esc(themeText('m_cbfbb44ff35f0f', ' Try again'))}</button>`);
        body.querySelector('[data-retry]').addEventListener('click', () => { again(); render(); });
        return;
      }
      if (!state.presentations.length && !arrayValue(state.visuals).length && !filterOf('presentation').archived) {
        page(`<i class="fas fa-desktop"></i><strong>${esc(themeText('pres_none', 'No presentations yet'))}</strong><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i> ${esc(themeText('studio_make_presentation', 'New presentation'))}</button>`);
        body.querySelector('[data-empty-new]').addEventListener('click', () => void openMaker('presentations'));
        return;
      }
      drawCardList(body, 'presentation');
    }
    /** Opens one in the presentation editor, in Templates' editor space, at its own address. */
    async function openPresentation(id, thread = '', { fromRoute = false } = {}){
      if (!id || state.presentation) return;
      let over;
      const token = state.presentation = { id, host: null, left: false, over: new Promise((resolve) => { over = resolve; }) }, space = editorSpace('presentation');
      state.tab = 'presentations';
      if (!fromRoute) writeStudioRoute(state.tab, { studioDocument: id }, { source: 'documents-studio-presentation-open' });
      try {
        token.host = window.FMPresentationEditorHost || await runtime.need('FMPresentationEditorHost');
        if (!token.host) throw new Error(themeText('present_open_failed', 'The presentation could not be opened.'));
        if (!token.left && !state.destroyed) await token.host.open({ orgId: orgId(), moduleId: id, container: space.body, thread, tab: 'documents_studio', agent: capabilityEnabled('documents.agent'), backLabel: themeText('studio_tab_presentations', 'Presentations') });
      } catch (error) { showToast(toastTitle(), errorMessage(error, 'The presentation could not be opened.'), false); }
      state.presentation = null;
      space.close();
      over();
      if (state.destroyed) return;
      if (!token.left) window.Portal?.navigation?.backOrClose?.(['studioDocument'], { studioSection: 'presentations', studioDocument: null }, { source: 'documents-studio-presentation-close' });
      render();
      if (state.presentations) void readPresentations().then(() => { if (!state.destroyed) render(); });
    }
    /** What presentations did when they were shown (apps/presentation-activity): the company's page, or one's, at `studioDocument=activity[:<presentation>]`. */
    async function openActivity(module = '', { fromRoute = false } = {}){
      const place = (id, options) => writeStudioRoute('presentations', { studioDocument: ['activity', id].filter(Boolean).join(':') }, { source: 'documents-studio-activity', ...options });
      if (state.activity) { state.activity.handle?.show(module); return; }
      const space = editorSpace('presentation_activity'), token = state.activity = { space, handle: null };
      state.tab = 'presentations';
      if (!fromRoute) place(module);
      try {
        const library = window.FirstMatePresentationActivity || await runtime.need('FirstMatePresentationActivity');
        if (!library) throw new Error(themeText('list_load_failed', 'Could not load.'));
        if (state.activity === token) token.handle = library.open(space.body, { orgId: orgId(), module, back: () => closeActivity(), onPlace: place });
      } catch (error) { showToast(toastTitle(), errorMessage(error, 'Could not load.'), false); if (state.activity === token) closeActivity(); }
    }
    function closeActivity({ fromRoute = false } = {}){
      const open = state.activity;
      if (!open) return;
      state.activity = null;
      open.handle?.destroy();
      open.space.close();
      if (!fromRoute) writeStudioRoute('presentations', {}, { source: 'documents-studio-activity' });
      if (!state.destroyed) render();
    }
    /** The address left it (Back, a link): closed as its own way back does. False while a change could not be saved: it stays open. */
    async function leavePresentation(){
      const token = state.presentation;
      if (!token) return true;
      token.left = true;
      await token.host?.close?.();
      if (!token.host?.isOpen?.()) { await token.over; return true; }
      token.left = false;
      writeStudioRoute('presentations', { studioDocument: token.id }, { source: 'documents-studio-presentation-stay' });
      return false;
    }

    // ------------------------------------------------------------------ the list
    // Templates, workflows and themes are one continuous grid (docs/architecture/document-templates.md, "The list"):
    // the pinned ones first, then everything else in the order the organization's document types have (the one New
    // document and Document types use), by name within a type. One card is one document, at its latest version. A
    // redraw changes only the cards that differ, so a menu, the search and the scroll stay where they are.
    const FILTERED = { template: 'templates', presentation: 'presentations', workflow: 'workflows', message: 'messages' };
    /** The lists that keep what was archived: a deleted message is gone. */
    const archives = (kind) => kind !== 'message';
    const newFilter = () => ({ query: '', hiddenTypes: new Set(), hiddenTags: new Set(), archived: false, archivedRows: null });
    const filterOf = (kind) => state.filters[kind] ||= newFilter();
    const NO_TAG = '-';
    const isArchived = (row) => cleanText(row.status).toLowerCase() === 'archived';
    const listKind = () => ({ templates: 'template', presentations: 'presentation', workflows: 'workflow', messages: 'message', themes: 'theme', 'brand-kit': 'theme' })[state.tab] || '';

    /** A row's type in the organization's own types: { id, label, icon, at (its place in their order) }. A workflow has the type of the templates that start with it. */
    function typeOfRow(kind, row){
      if (kind === 'message') return state.messages.type(row);
      const own = kind === 'workflow' && { call_script: ['workflow_kind_call', 'Call script', 'fa-headset', 1000], staff: ['workflow_kind_staff', 'Staff workflow', 'fa-diagram-project', 1010] }[cleanText(row.kind)];
      if (row.visual) return { id: 'kind:visual', label: themeText('pres_visual', 'Visualization'), icon: 'fa-cube', at: 1000 };
      if (own) return { id: `kind:${row.kind}`, label: themeText(own[0], own[1]), icon: own[2], at: own[3] };
      const template = kind === 'template' ? row : kind === 'workflow'
        ? arrayValue(state.templates).find((entry) => cleanText(objectValue(entry.metadata).default_workflow_id) === cleanText(row.id)) : null;
      if (!template) return { id: '', label: '', icon: 'fa-file', at: 999 };
      const types = arrayValue(objectValue(state.filed).types), type = api()?.filing?.typeOf(state.filed, template);
      const key = cleanText(template.document_type).toLowerCase() || 'generic', catalogAt = arrayValue(state.catalog?.types).findIndex((entry) => cleanText(entry.id || entry.type) === key);
      return type ? { id: type.id, label: firstText(type.label, typeLabel(type.kind, state.catalog?.types)), icon: firstText(type.icon, typeIcon(type.kind, state.catalog?.types)), at: types.indexOf(type) }
        : { id: key, label: typeLabel(key, state.catalog?.types), icon: typeIcon(key, state.catalog?.types), at: 500 + (catalogAt < 0 ? 99 : catalogAt) };
    }
    /** What the second group in Shown says: the organization's tags; for a message, who sends it. */
    const tagLabel = (id, kind = '') => kind === 'message' ? state.messages.sender(id).label : arrayValue(state.tagNames).find((tag) => tag.id === id)?.label || id;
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
          && words.every((word) => [row.name, type.label, ...tags.map((tag) => tagLabel(tag, kind)), ...(kind === 'message' ? [row.value.subject, row.value.body] : [])].join(' ').toLowerCase().includes(word)));
      const pinAt = (entry) => isArchived(entry.row) ? -1 : pins.indexOf(cleanText(entry.row.id));
      const name = (entry) => firstText(entry.row.name, 'Untitled'), typeAt = (entry) => kind === 'message' ? state.messages.place(entry.row) : entry.type.at;
      return {
        pinned: entries.filter((entry) => pinAt(entry) >= 0).sort((a, b) => pinAt(a) - pinAt(b)).map((entry) => entry.row),
        rest: entries.filter((entry) => pinAt(entry) < 0).sort((a, b) => isArchived(a.row) - isArchived(b.row) || typeAt(a) - typeAt(b)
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
      const wireReset = () => list.querySelector('[data-list-reset]')?.addEventListener('click', () => {
        state.filters[kind] = newFilter();
        state.listTools?.refresh();
        drawCardList(body, kind);
        list.querySelector('[data-list-tools] input')?.focus({ preventScroll: true });
      });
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
        wireReset();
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
        const none = list.querySelector('[data-list-none]'), empty = !(order.pinned.length + order.rest.length);
        // Looking at call scripts only, and there is none: that is where the first one is made.
        const on = empty && kind === 'workflow' ? listTypes(kind).filter((type) => !filterOf(kind).hiddenTypes.has(type.id)) : [], scripts = on.length === 1 && on[0].id === 'kind:call_script' && !on[0].count && !filterOf(kind).query;
        none.hidden = !empty;
        if (scripts !== !!none.dataset.scripts) { if (scripts) { none.dataset.scripts = '1'; none.dataset.plain = none.innerHTML; drawNoScripts(none, true); } else { delete none.dataset.scripts; none.innerHTML = none.dataset.plain; wireReset(); } }
        cardsOf().forEach(fillCard);
      };
      if (fresh || calm() || body.offsetParent === null || cardsOf().length > 120) place(); else glide(cardsOf, place);
      if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    }
    function redrawList(){
      const body = listHost(), kind = listKind();
      if (kind && state.view === 'list' && body?.querySelector(':scope > [data-list]')?.dataset.list === kind) drawCardList(body, kind);
    }

    // -- the search and the Shown menu: the slot documents.studio.list (platform/slots/registry.ts)
    function mountListTools(list, kind){
      const host = list.querySelector('[data-list-tools]'), slots = window.AppSlots;
      if (!host || !slots?.ready) return;
      listController = {
        state: () => shownState(kind), query: () => filterOf(kind).query,
        search(value){ filterOf(kind).query = value; redrawList(); },
        shown: (panel) => openShown(panel, kind),
        activity: kind === 'presentation' ? () => void openActivity() : null
      };
      if (state.tagNames === null && kind !== 'message' && arrayValue(CARDS[kind].rows()).some((row) => arrayValue(row.tags).length)) void loadTagNames();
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
      // A workflow is a document's, a call script or a staff workflow, whether or not there is one yet.
      if (kind === 'workflow' && !scriptsOnly) for (const own of ['call_script', 'staff']) { const type = typeOfRow(kind, { kind: own }); if (!types.has(type.id)) types.set(type.id, { ...type, count: 0 }); }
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
          const filter = filterOf(kind), senders = kind === 'message' ? state.messages.senders() : null;
          const tags = senders || [...new Set(listRows(kind).flatMap((row) => arrayValue(row.tags).map(cleanText)).filter(Boolean))];
          return [
            ...(scriptsOnly || kind === 'presentation' ? [] : [{ id: 'types', label: themeText('list_types', 'Types'), icon: 'fa-layer-group', options: listTypes(kind).map((type) => ({ id: type.id, label: type.label || otherType(), icon: type.icon, count: type.count, on: !filter.hiddenTypes.has(type.id) })) }]),
            ...(senders ? [{ id: 'tags', label: themeText('msg_sent_by', 'Sent by'), icon: 'fa-paper-plane', options: senders.map((id) => ({ id, ...state.messages.sender(id), count: listRows(kind).filter((row) => row.by === id).length, on: !filter.hiddenTags.has(id) })) }] : tags.length ? [{ id: 'tags', label: themeText('list_tags', 'Tags'), icon: 'fa-tag', options: [...tags.map((id) => ({ id, label: tagLabel(id), icon: 'fa-tag' })), { id: NO_TAG, label: themeText('list_no_tag', 'No tag'), icon: 'fa-minus' }].map((tag) => ({ ...tag, on: !filter.hiddenTags.has(tag.id) })) }] : []),
            ...(!archives(kind) ? [] : [{ id: 'archived', options: [{ id: 'archived', label: themeText('list_archived', 'Archived'), icon: 'fa-box-archive', on: filter.archived }] }])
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
      if (result) filterOf(kind).archivedRows = [...arrayValue(result[tab]).map(objectValue), ...(kind === 'workflow' && !scriptsOnly ? await otherWorkflows(true) : [])];
    }
    async function restoreArchived(kind, row){
      try {
        if (isFlow(row)) await flowsApi(`/flows/${encodeURIComponent(row.id)}/archive`, { method: 'POST', body: { archived: false } });
        else await api()[FILTERED[kind]].patch(orgId(), row.id, { status: 'active' });
        await loadLists();
      }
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
      presentation: { rows: () => state.presentations && [...state.presentations, ...arrayValue(state.visuals)], open: (row) => row.visual ? state.presentationKit.openVisual(row, document.activeElement) : openPresentation(cleanText(row.id)), menu: (trigger, row) => state.presentationKit?.menu(trigger, row) },
      workflow: { rows: () => state.workflows, open: (row) => openWorkflow(row), menu: (trigger, row) => openWorkflowActionsMenu(trigger, row) },
      message: { rows: () => state.messages?.rows(), open: (row) => openMessage(row), menu: (trigger, row) => state.messages.menu(trigger, row, openMessage) },
      item: { rows: () => state.folderItems[cleanText(currentFolder()?.id)], open: (row) => openFolderItem(row, currentFolder()), menu: (trigger, row) => openFolderItemActionsMenu(trigger, row, currentFolder()) }
    };
    const cardRow = (kind, id) => [...arrayValue(CARDS[kind]?.rows()), ...arrayValue(objectValue(state.filters[kind]).archivedRows)].find((row) => cleanText(row.id) === id);
    const studioTitle = () => globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates";

    // A list whose things have no picture of their own (workflows: an icon) uses the short icon tile, 3-4 to a desktop row.
    const ICON_ONLY = new Set(['workflow']);
    const gridClass = (kind) => `fmdx-tile-grid${ICON_ONLY.has(kind) ? ' fmdx-tile-grid-compact' : kind === 'presentation' ? ' is-slides' : ''}`;
    function cardHtml(kind, row){
      const button = (name, icon, label) => `<button type="button" class="fmdx-icon-btn" data-card-${name} aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
      return `<div class="fmdx-tile${ICON_ONLY.has(kind) ? ' fmdx-tile-compact' : ''}" data-card="${kind}" data-card-id="${esc(row.id)}">
          <button type="button" class="fmdx-tile-open" data-card-open>
            <span class="fmdx-thumb" data-card-picture></span>
            <span class="fmdx-tile-info" data-card-info></span>
          </button>
          ${kind === 'template' ? button('pin', 'fa-thumbtack', themeText('card_pin', 'Pin for everyone')) : ''}
          <button type="button" class="fmdx-icon-btn" data-card-menu title="${esc(themeText('card_actions', 'Actions'))}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("documents","m_4ced6981451d49",`Actions for ${v1}`,{v1}) ?? `Actions for ${v1}`)(esc(firstText(row.name, 'item')))}"><i class="fas fa-ellipsis"></i></button>
          ${['item', 'message', 'presentation'].includes(kind) || (kind === 'workflow' && isFlow(row)) ? '' : button('versions', 'fa-clock-rotate-left', themeText('card_versions', 'Earlier versions'))}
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
      if (row.visual) state.presentationKit.paintVisual(picture, row);
      else if (kind === 'message') state.messages.paint(picture, row);
      else if (kind === 'item' && !isDocItem(row)) paintUpload(picture, row);
      else if (kind === 'workflow') api()?.thumbnails?.icon(picture, scriptsOnly && (!row.icon || row.icon_source === 'default') ? 'fa-phone-volume' : row.icon);
      else api()?.thumbnails?.paint(picture, orgId(), kind, row);
    }

    function cardInfoHtml(kind, row){
      const when = row.updated_at ? timeAgo(row.updated_at) : '';
      const updated = when ? themeText('theme_card_updated', 'updated {when}', { when }) : '';
      const details = (parts, extra = '', more = '') => `<strong>${esc(firstText(row.name, 'Untitled'))}</strong><small>${extra}<span${more ? ` title="${esc(more)}"` : ''}>${esc(parts.filter(Boolean).join(' · '))}</span></small>`;
      if (kind === 'message') { const type = typeOfRow(kind, row); return details([type.label, row.by === 'team' ? '' : tagLabel(row.by, kind)], `<i class="fas ${esc(type.icon)}" aria-hidden="true"></i>`); }
      if (kind === 'item') return details([objectValue(row.piece).product || (ITEM_TYPE_META[cleanText(row.item_type)] || ITEM_TYPE_META.file).label, updated]);
      if (kind === 'presentation') { const { parts, title } = state.presentationKit.cardDetails(row); return details(parts, '', title); }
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
      state.maker?.drawn?.(drawn);
      const lists = { theme: [state.themes], template: [state.templates], presentation: [state.presentations], item: Object.values(state.folderItems) }[drawn.kind] || [];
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
        const open = state.tab, tab = open === 'brand-kit' ? 'themes' : open, folderId = isFolderTab() ? cleanText(currentFolder()?.id) : '';
        const res = await (folderId ? api().folders.items.list(orgId(), folderId) : tab === 'workflows' ? readWorkflows() : ['themes', 'templates', 'presentations'].includes(tab) ? api()[tab].list(orgId()) : Promise.resolve(null)).catch(() => null);
        if (!res || !showing() || state.tab !== open) return;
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
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => void openMaker('themes'));
        return;
      }
      drawCardList(body, 'theme');
    }

    /** The frame's menu, opened from a card or a button. items: [{ icon, label, danger?, onSelect }] */
    let floatingMenu = null;
    function closeFloatingMenu(){ floatingMenu?.close(); floatingMenu = null; }
    function openFloatingMenu(trigger, items){
      floatingMenu = EF.menu(trigger, arrayValue(items).map(({ icon, label, danger, onSelect }) => ({ icon, label, danger, run: onSelect })));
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
      state.marketing?.destroy(); state.marketing = null; state.listTools?.destroy(); state.listTools = null;
      const filter = state.marketingFilter ||= { query:'', hiddenTypes:new Set() };
      body.innerHTML = `<div class="fmdx-list fmkt-list"><div class="fmdx-list-tools" data-list-tools></div><div data-mine hidden></div><div data-designs></div>
        <div class="fmdx-state" data-list-none hidden><strong>${esc(themeText('list_none', 'Nothing matches'))}</strong><button type="button" class="fmdx-btn" data-list-reset>${esc(themeText('list_show_all', 'Show everything'))}</button></div></div>`;
      const mine = body.querySelector('[data-mine]'), designs = body.querySelector('[data-designs]');
      // One search and one Shown menu over what was made and what can be made: a piece goes by its product, an upload has none.
      const productOf = (row) => cleanText(row.product || objectValue(row.piece).product);
      const shows = (row) => !filter.hiddenTypes.has(productOf(row)) && filter.query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => `${cleanText(row.name)} ${productOf(row)}`.toLowerCase().includes(word));
      const rows = () => [...items, ...arrayValue(state.marketing?.rows)];
      const empty = () => { body.querySelector('[data-list-none]').hidden = !rows().length || rows().some(shows); };
      const drawMine = () => { for (const card of mine.querySelectorAll('[data-card]')) card.hidden = !shows(items.find((item) => cleanText(item.id) === card.dataset.cardId) || {}); mine.hidden = !items.some(shows); };
      const redraw = () => { drawMine(); state.marketing?.draw(); empty(); };
      const types = () => { const found = new Map(); for (const row of rows()) { const id = productOf(row); found.set(id, (found.get(id) || 0) + 1); } return [...found].map(([id, count]) => ({ id, label:id || otherType(), icon:id ? 'fa-bullhorn' : 'fa-file', count, on:!filter.hiddenTypes.has(id) })).sort((a, b) => !a.id - !b.id || a.label.localeCompare(b.label)); };
      const mountTools = () => {
        const host = body.querySelector('[data-list-tools]'), slots = window.AppSlots;
        if (!slots?.ready || !rows().length) return;
        listController = {
          state(){ const all = types(), on = all.filter((type) => type.on); return { label:themeText('list_shown', 'Shown: {what}', { what:on.length === all.length ? themeText('list_everything', 'Everything') : !on.length ? themeText('list_nothing', 'Nothing') : on.length <= 2 ? on.map((type) => type.label).join(', ') : themeText('list_types_of', '{n} of {total} types', { n:on.length, total:all.length }) }), pressed:on.length < all.length }; },
          query:() => filter.query, search(value){ filter.query = value; redraw(); },
          shown:(panel) => slots.shown(panel, { title:themeText('list_shown_title', 'Shown in this list'), sections:() => [{ id:'types', label:themeText('list_types', 'Types'), icon:'fa-layer-group', options:types() }],
            set(section, ids, on){ for (const id of ids) filter.hiddenTypes[on ? 'delete' : 'add'](id); state.listTools?.refresh(); redraw(); } })
        };
        slots.ready.then(() => { if (!state.destroyed && host.isConnected && slots.has('documents.studio.list')) state.listTools = slots.mount(host, 'documents.studio.list', { context:{ studio:{ section:'marketing' } } }); });
      };
      body.querySelector('[data-list-reset]').addEventListener('click', () => { filter.query = ''; filter.hiddenTypes.clear(); state.listTools?.refresh(); redraw(); });
      if (items.length) { mine.innerHTML = `<h2 class="fmkt-h">${esc(themeText('mkt_yours', 'Yours'))}</h2>${cardGridHtml('item', items)}`; wireCards(mine); drawMine(); }
      else designs.innerHTML = '<div class="fmdx-state"><div class="fmdx-spinner"></div></div>';
      try {
        const { mountDesigns } = await marketingModule();
        if (!designs.isConnected) return;
        const mounted = await mountDesigns(designs, { orgId:orgId(), menu:openFloatingMenu, shows, drawn:() => empty(),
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
        empty(); mountTools();
        if (!mounted.count && !items.length) renderFolderItems(body, items, folder);
      } catch (error) { console.warn('[documents] marketing', error); if (designs.isConnected && !items.length) renderFolderItems(body, items, folder); }
    }

    function renderFolderItems(body, items, folder){
      if (!items.length) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas ${String(esc(firstText(folder.icon, 'fa-folder')))}"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_2da7c8038631f3","Nothing here yet") ?? "Nothing here yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_e1d2bb78d22ce9","Upload media or files, or design a document — everything in this folder stays organized in one place.") ?? "Upload media or files, or design a document — everything in this folder stays organized in one place.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_5fe01108f83039"," New") ?? " New")}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => void openMaker(`folder:${folder.id}`));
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
        rootNode.style = { ...objectValue(rootNode.style), fill: { type: 'solid', color: '#ffffff' } };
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
          <div class="fmdx-pick-grid">
            <button type="button" class="fmdx-pick-card" data-nfi-kind="media">
              <span class="fmdx-pick-icon"><i class="fas fa-image"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_1e937a69c1930d","Media upload") ?? "Media upload")}</strong>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="file">
              <span class="fmdx-pick-icon"><i class="fas fa-file-arrow-up"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_ac237ff655738b","Document upload") ?? "Document upload")}</strong>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="document">
              <span class="fmdx-pick-icon"><i class="fas fa-file-lines"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_9c9b98b1f4e8c9","Document") ?? "Document")}</strong>
            </button>
            <button type="button" class="fmdx-pick-card" data-nfi-kind="visual_document">
              <span class="fmdx-pick-icon"><i class="fas fa-object-group"></i></span>
              <strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61a718221ec5f8","Visual document") ?? "Visual document")}</strong>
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
    /** Takes it off the screen; resolves when what it had is saved. */
    function destroyFolderItemEditor(){
      state.pieceView?.destroy(); state.pieceView = null;
      const token = state.folderEditor;
      state.folderEditor = null;
      if (!token) return Promise.resolve();
      const last = token.store.flush().catch(() => {});
      token.workspace?.close();
      token.editor?.destroy(); token.editor = null;
      return last.finally(() => token.store.destroy());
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
      // Until it is read nothing says whether it is a piece or a document: a redraw of the list waits.
      state.folderItemReading = openToken;
      state.view = 'folder_item';
      requestEditorSidebar();
      state.folderItem = { ...objectValue(item), folder_id:folderId, id:itemId };
      if (folderId) state.tab = `folder:${folderId}`;
      if (!options.fromRoute) {
        writeStudioRoute(state.tab, { studioSection:'folder', studioFolder:folderId, studioDocument:itemId }, { source:'documents-studio-document-open' });
      }
      root.innerHTML = `<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-template-workspace" data-studio-item-screen><div class="fmdx-state" style="margin:auto;border:0;background:transparent"><div class="fmdx-spinner"></div></div></div></div>`;
      try {
        const res = await api().folders.items.get(orgId(), folderId, itemId);
        const full = objectValue(res.item || res);
        if (openToken !== state.folderItemOpenToken) return;
        state.folderItem = { ...full, folder_id:firstText(full.folder_id, folderId), id:firstText(full.id, itemId) };
      } catch (error) {
        if (openToken !== state.folderItemOpenToken) return;
        showToast(toastTitle(), errorMessage(error, 'Could not open the item.'), false);
        closeFolderItemEditor({ fromRoute:options.fromRoute });
        return;
      }
      if (state.destroyed || state.view !== 'folder_item' || openToken !== state.folderItemOpenToken) return;
      state.folderItemReading = 0;
      if (state.folderItem.piece) {
        const { openPiece } = await marketingModule();
        if (state.destroyed || openToken !== state.folderItemOpenToken) return;
        // Made in New's workspace: its conversation goes on here.
        const thread = cleanText(state.carryThread);
        state.carryThread = '';
        state.pieceView = openPiece(root, { orgId:orgId(), thread, itemId:state.folderItem.id, agent:capabilityEnabled('documents.agent'), back:() => closeFolderItemEditor(), changed:() => invalidateFolderItems(folderId) });
        return;
      }
      void renderFolderItemEditor();
    }

    async function closeFolderItemEditor(options = {}){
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
      const saved = destroyFolderItemEditor(), left = state.folderItem?.folder_id;
      state.view = 'list';
      releaseEditorSidebar();
      state.folderItem = null;
      // The list shows what was just saved.
      await saved;
      if (left) invalidateFolderItems(left);
      if (state.view === 'list') render();
    }

    /** Where the open item lives, for the editor every document has (document-editor.js). It has no template and no data
     *  of its own: the definition is the document, shown with sample values. */
    function folderItemIo(){
      const { id, folder_id:folderId } = state.folderItem;
      const recordOf = (res) => {
        const item = { ...state.folderItem, ...objectValue(res?.item || res) };
        const blank = () => (cleanText(item.item_type) === 'visual_document' && blankViewDefinition()) || blankDefinition('generic');
        const definition = Object.keys(objectValue(item.definition)).length ? item.definition : blank();
        return { ...item, title:firstText(item.name), definition, theme_ref:definition.theme_ref || null };
      };
      const mine = () => cleanText(state.folderItem?.id) === cleanText(id);
      return {
        orgId:orgId(), id, kind:'folder_document',
        catalog: async () => { await loadCatalog(); return state.catalog; },
        load: async () => ({ record:recordOf(state.folderItem), template:null, answer:{} }),
        get: () => api().folders.items.get(orgId(), state.folderItem?.folder_id || folderId, id).then(recordOf),
        patch: ({ title, ...body }) => api().folders.items.patch(orgId(), mine() ? state.folderItem.folder_id : folderId, id, { ...body, ...(title === undefined ? {} : { name:title }) }).then(recordOf),
        resolve: async () => ({}),
        onRecord(record){ if (mine()) state.folderItem = { ...state.folderItem, ...record, name:record.title }; }
      };
    }

    async function renderFolderItemEditor(){
      const host = root.querySelector('[data-studio-item-screen]'), DE = window.FirstMateDocumentEditor;
      if (state.view !== 'folder_item' || !host || state.folderEditor || state.folderItemReading === state.folderItemOpenToken || state.folderItem?.piece) return;
      if (!DE) { host.innerHTML = `<div class="fmdx-state" style="margin:auto"><i class="fas fa-triangle-exclamation"></i><strong>${esc(globalThis.PlatformLanguage?.text('documents', 'template_editor_library_missing', 'The document editor could not be loaded. Reload the page to try again.') ?? 'The document editor could not be loaded. Reload the page to try again.')}</strong></div>`; return; }
      const id = cleanText(state.folderItem.id), visual = cleanText(state.folderItem.item_type) === 'visual_document';
      const token = state.folderEditor = { store:DE.store(folderItemIo()), editor:null, workspace:null };
      const { store } = token, open = () => state.folderEditor === token && !state.destroyed;
      // Made in New's workspace: its conversation goes on here.
      const thread = cleanText(state.carryThread);
      state.carryThread = '';
      const folder = arrayValue(state.folders).find((entry) => cleanText(entry.id) === cleanText(state.folderItem.folder_id));
      const text = (key, fallback) => globalThis.PlatformLanguage?.text('documents', key, fallback) ?? fallback;
      token.workspace = await EF.workspace(host, {
        orgId:orgId(), tab:embedded ? '' : 'documents_studio', kind:'folder_document', flowId:'folder_document_edit', agent:capabilityEnabled('documents.agent'), subject:{ item_id:id }, ready:store.ready, ...(thread ? { thread } : {}),
        back:{ label:firstText(folder?.label, text('m_9a8ae4bb33e74e', 'Back to folder')), run:() => void store.flush().finally(() => { if (open()) void closeFolderItemEditor(); }) },
        widget:{ id:'document', label:() => text('document_widget', 'Document'), mount(el, frame){
          const actions = folderItemDocumentActions();
          token.editor = DE.mount(el, {
            store, ...frame, designer:visual || capabilityEnabled('documents.designer_profile'),
            // A page that grows with what is on it is laid out by eye; it has no words view.
            ...(visual ? { profile:'website', mode:'visual', modes:['visual', 'preview'] } : {}),
            head:() => ({
              actions:() => [{ id:'download', label:text('m_4944e59816b60a', 'Download PDF'), icon:'fa-download', primary:true, run:() => actions.download() }],
              menu:() => [
                ...(folder?.system === true ? [] : [{ label:text('m_562d2cd3a48b8f', 'Tags'), icon:'fa-tags', run:() => void editFolderItemTags() }]),
                { label:text('m_3fe33cd11f8a29', 'History'), icon:'fa-clock-rotate-left', run:() => void actions.versions() },
                { label:text('document_duplicate', 'Duplicate'), icon:'fa-copy', run:() => void actions.copy() }
              ]
            }),
            documentActions:actions,
            upload:{ ownerType:'document_folder_item', ownerId:id, collection:'documents' },
            onDictate:() => transcribeDocumentDictation(orgId(), state.folderItem?.name),
            media:{
              pick:() => pickDocumentMedia({ organizationId:orgId(), ownerType:'document_folder_item', ownerId:id }),
              url:(mediaRef, variant) => mediaRefUrl(mediaRef, variant)
            }
          });
          return { refresh:(set) => token.editor?.focus({ node:cleanText(set?.node) }), destroy(){ token.editor?.destroy(); token.editor = null; } };
        } },
        context:() => token.editor?.showing(),
        // The assistant reads the document as it is saved, and its change is shown when it answers.
        onTurn:(phase) => { if (phase === 'sent') void store.flush(); },
        onReply:() => { if (open()) void store.refresh().catch((error) => console.warn('The document could not be read again', error)); },
        redraw:() => void store.flush().finally(() => { if (open()) void destroyFolderItemEditor().then(() => renderFolderItemEditor()); })
      });
      if (!open()) token.workspace.close();
    }

    async function editFolderItemTags(){
      try {
        const { openTagManager } = await import(documentModuleUrl('./tag-manager.js')), store = state.folderEditor?.store, item = state.folderItem;
        openTagManager(orgId(), { tags:arrayValue(item.tags), save:async (tags) => {
          await store?.flush();
          await api().folders.items.patch(orgId(), item.folder_id, item.id, { tags, expected_revision:state.folderItem?.revision });
          await store?.refresh();
        } });
      } catch (error) { showToast(toastTitle(), errorMessage(error), false); }
    }

    function folderItemDocumentActions(){
      const currentUrl = () => window.location.href;
      return {
        new: async () => { const folder = currentFolder(); await closeFolderItemEditor({ fromRoute:true }); if (!folder) return; writeStudioRoute(`folder:${folder.id}`, { studioSection:'folder', studioFolder:folder.id, studioDocument:null }, { replace:true, source:'documents-studio-document-new' }); requestAnimationFrame(() => openNewFolderItemModal(folder)); },
        open: () => closeFolderItemEditor(),
        copy: async () => {
          const definition = clone(state.folderEditor?.editor?.editor?.getDocument() || state.folderItem.definition);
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
        download: async ({ format = 'pdf', document: documentDef } = {}) => { await state.folderEditor?.store.flush(); if (format === 'pdf') downloadFolderItem(state.folderItem); else downloadDocumentData(documentDef || state.folderItem.definition, format, state.folderItem?.name); },
        rename: () => { const input = root.querySelector('[data-studio-item-screen] .efr-name'); input?.focus(); input?.select(); },
        move: () => {
          const choices = arrayValue(state.folders).filter((folder) => cleanText(folder.id) !== cleanText(state.folderItem?.folder_id));
          const modal = openModal(`<h2><i class="fas fa-folder-tree"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_f560ff2bcfdb50"," Move document") ?? " Move document")}</h2><label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_9636a74fb73e2d","Destination folder") ?? "Destination folder")}</span><select data-move-folder>${String(choices.map((folder) => `<option value="${esc(folder.id)}">${esc(folder.label)}</option>`).join(''))}</select></label><div class="fmdx-modal-actions"><button type="button" class="fmdx-btn" data-move-cancel>${(globalThis.PlatformLanguage?.htmlText("documents","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="fmdx-btn primary" data-move-save ${String(choices.length ? '' : 'disabled')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_552d55b4b2e140","Move") ?? "Move")}</button></div>`);
          modal.el.querySelector('[data-move-cancel]')?.addEventListener('click', modal.close);
          modal.el.querySelector('[data-move-save]')?.addEventListener('click', async () => {
            const folderId = cleanText(modal.el.querySelector('[data-move-folder]')?.value);
            if (!folderId) return;
            await state.folderEditor?.store.flush();
            const res = await api().folders.items.patch(orgId(), state.folderItem.folder_id, state.folderItem.id, { folder_id: folderId });
            state.folderItem = { ...state.folderItem, folder_id: folderId };
            await state.folderEditor?.store.refresh();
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
        agent: ({ task } = {}) => { state.folderEditor?.workspace?.ask(firstText(task)); }
      };
    }

    // -------------------------------------------------------- new template
    async function openNewTemplateModal(){
      await loadCatalog();
      const types = arrayValue(state.catalog.types).length
        ? state.catalog.types
        : Object.keys(TYPE_ICONS).filter((k) => k !== 'receipt').map((id) => ({ id, label: typeLabel(id), icon: TYPE_ICONS[id] }));
      let selectedType = '';
      const modal = openModal(`<h2><i class="fas fa-file-medical"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_fc61a22aa7a62e"," New template") ?? " New template")}</h2><div data-nt-body></div>`);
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
      try { handle?.workspace?.close?.(); } catch (e) {}
      try { handle?.editor?.destroy?.(); } catch (e) {}
      try { handle?.store?.release?.(); } catch (e) {}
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
      // Made in New's workspace (GP-707): its conversation goes on here.
      const thread = cleanText(state.carryThread);
      state.carryThread = '';
      token.workspace = await EF.workspace(host, {
        orgId: orgId(), tab: embedded ? '' : 'documents_studio', kind: store.template?.document_type === 'marketing' ? 'marketing_design' : 'document_template', flowId: TEMPLATE_FLOW, agent: capabilityEnabled('documents.agent'), subject: { template_id: templateId }, thread, ready: store.ready,
        back: { label: backLabel, run: back },
        widget: { id: 'template', label: () => globalThis.PlatformLanguage?.text('documents', 'template_editor_tab', 'Template') ?? 'Template',
          mount(el, frame){
            token.editor = TE.mountEditor(el, { store, at, editTheme, ...frame });
            return {
              // What the agent pointed at: an item's settings or full view, the template's settings, or the document.
              refresh: (set) => token.editor?.focus({ view: cleanText(set.view), node: cleanText(set.node), sample: cleanText(set.sample), count: Number(set.count) || 0, theme: cleanText(set.theme) }),
              destroy(){ token.editor?.destroy(); token.editor = null; }
            };
          } },
        context: () => token.editor?.showing?.(),
        // The agent reads the draft: what is on screen is saved before it answers.
        onTurn: (phase) => { if (phase === 'sent') void store.flush(); },
        // The workspace is a phone's or a desktop's from the moment it opens: past that width it is drawn again.
        redraw: () => void store.flush().finally(() => { if (state.templateEditor === token && !leaving) void renderTemplateEditor(true); })
      });
      if (state.templateEditor !== token) token.workspace.close();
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
        body.innerHTML = '<div class="fmdx-state" data-no-scripts></div>';
        drawNoScripts(body.firstElementChild, state.canEditScripts);
        return;
      }
      if (!arrayValue(state.workflows).length && !filterOf('workflow').archived) {
        body.innerHTML = `<div class="fmdx-state"><i class="fas fa-list-check"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_a5f2d1a7c197e8","No workflows yet") ?? "No workflows yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_010acc914dcb68","Workflows are the guided steppers reps and customers walk through — they fill the same params and outputs the document renders.") ?? "Workflows are the guided steppers reps and customers walk through — they fill the same params and outputs the document renders.")}</span><button type="button" class="fmdx-btn primary" data-empty-new><i class="fas fa-plus"></i>${(scriptsOnly ? esc(st('call_scripts_new_title', ' New call script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_71fab9f4454614"," New workflow") ?? " New workflow"))}</button></div>`;
        body.querySelector('[data-empty-new]')?.addEventListener('click', () => { if (scriptsOnly) openNewWorkflowModal(); else void openMaker('workflows'); });
        return;
      }
      drawCardList(body, 'workflow');
    }

    function openWorkflowActionsMenu(trigger, workflow){
      if (isArchived(workflow)) { openFloatingMenu(trigger, [restoreItem('workflow', workflow)]); return; }
      openFloatingMenu(trigger, [
        { icon: 'fa-pen', label: (globalThis.PlatformLanguage?.text("documents","m_5b9378df7220c1","Edit") ?? "Edit"), onSelect: () => openWorkflow(workflow) },
        ...(isFlow(workflow) ? [] : versionsItem(trigger, 'workflow', workflow)),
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
        steps: [{ id: 'page_1', title: '', audience: ['internal'], sections: [{ id: 'page_1_1', title: '', items: [] }] }]
      };
    }

    /** Kept as a flow (a staff workflow): the flows routes duplicate and archive it. */
    const isFlow = (row) => row?.flow === true || cleanText(row?.kind) === 'staff';
    const flowsApi = async (path, options) => { const flows = window.FirstMateFlows || await Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateFlows')).catch(() => null) || window.FirstMateFlows; return flows.api(path, options); };
    /** Makes a staff workflow: not published until somebody does. */
    const createFlow = async (definition) => objectValue((await flowsApi('/flows', { method: 'POST', body: { definition, publish: false } })).flow);
    async function duplicateWorkflow(workflow, button){
      if (button) button.disabled = true;
      try {
        const copy = `${firstText(workflow.name, 'Workflow')} (copy)`;
        if (isFlow(workflow)) {
          const found = objectValue((await flowsApi(`/flows/${encodeURIComponent(workflow.id)}?latest=1`)).flow);
          await createFlow({ ...objectValue(found.definition), name: copy, entry: {} });
          showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_93bd678bd4a810","Workflow duplicated.") ?? "Workflow duplicated."), true);
          await loadLists();
          return;
        }
        const definition = (await workflowDefinition(workflow)) || blankWorkflowDefinition(workflow.name);
        await api().workflows.create(orgId(), { ...(isScript(workflow) ? { purpose: 'call_script' } : purpose), name: `${firstText(workflow.name, 'Workflow')} (copy)`, tags:arrayValue(workflow.tags), definition });
        showToast(toastTitle(), (globalThis.PlatformLanguage?.text("documents","m_93bd678bd4a810","Workflow duplicated.") ?? "Workflow duplicated."), true);
        await loadLists();
      } catch (error) {
        showToast(toastTitle(), errorMessage(error, `Could not duplicate the ${scriptsOnly ? 'script' : 'workflow'}.`), false);
      } finally {
        if (button) button.disabled = false;
      }
    }

    async function archiveWorkflow(workflow){
      const prompt = isScript(workflow) ? st('call_scripts_archive', 'Archive "{name}"? Calls keep the version they started on.').replace('{name}', firstText(workflow.name, 'this script'))
        : isFlow(workflow) ? themeText('workflow_archive_staff', 'Archive "{name}"?', { name: firstText(workflow.name, 'Workflow') })
        : `Archive "${firstText(workflow.name, 'this workflow')}"? Documents keep the version they were issued with.`;
      const confirmed = window.Portal?.ui?.confirm ? await window.Portal.ui.confirm(prompt) : window.confirm(prompt);
      if (!confirmed) return;
      try {
        if (isFlow(workflow)) await flowsApi(`/flows/${encodeURIComponent(workflow.id)}/archive`, { method: 'POST', body: { archived: true } });
        else await api().workflows.archive(orgId(), workflow.id);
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
      const sources = arrayValue(state.workflows).filter((w) => cleanText(w.status).toLowerCase() !== 'archived' && !isFlow(w) && !isScript(w));
      let sourceId = '', starts = [];
      // A call script or a staff workflow, as New's own window offers them.
      if (!scriptsOnly) void flowStarts().then((found) => { starts = found; if (found.length && body.isConnected) renderBody(); }).catch(() => null);
      const modal = openModal(`<h2><i class="fas fa-list-check"></i>${(scriptsOnly ? esc(st('call_scripts_new_title', ' New call script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_71fab9f4454614"," New workflow") ?? " New workflow"))}</h2><div data-wf-body></div>`, { className: 'narrow' });
      const body = modal.el.querySelector('[data-wf-body]');
      function renderBody(){
        const typed = ['name', 'brief'].map((field) => body.querySelector(`[data-wf-${field}]`)?.value || '');
        body.innerHTML = `
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_1ceddb8b63f512","Start from") ?? "Start from")}</p>
          <div class="fmdx-filter-chips" style="margin-bottom:14px">
            <button type="button" class="fmdx-filter-chip ${String(sourceId ? '' : 'active')}" data-wf-source="">${(scriptsOnly ? esc(st('call_scripts_blank', 'Blank script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_2416f559649d73","Blank workflow") ?? "Blank workflow"))}</button>
            ${starts.map((start) => `<button type="button" class="fmdx-filter-chip ${sourceId === start.id ? 'active' : ''}" data-wf-source="${esc(start.id)}">${esc(start.label)}</button>`).join('')}
            ${String(sources.map((workflow) => `<button type="button" class="fmdx-filter-chip ${sourceId === cleanText(workflow.id) ? 'active' : ''}" data-wf-source="${esc(workflow.id)}">${esc(firstText(workflow.name, 'Workflow'))}</button>`).join(''))}
          </div>
          <label class="fmdx-field"><span>${(scriptsOnly ? esc(st('call_scripts_name', 'Script name')) : (globalThis.PlatformLanguage?.htmlText("documents","m_ae07d3959ed6a0","Workflow name") ?? "Workflow name"))}</span><input type="text" data-wf-name placeholder="${(scriptsOnly ? esc(st('call_scripts_name_example', 'e.g. First call')) : (globalThis.PlatformLanguage?.htmlText("documents","m_72a0e216fbae38","e.g. HVAC Start-Work Signature") ?? "e.g. HVAC Start-Work Signature"))}" value="${String(esc(sourceId ? `${firstText(sources.find((w) => cleanText(w.id) === sourceId)?.name, 'Workflow')} (copy)` : ''))}"></label>
          <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-wf-create><i class="fas fa-plus"></i>${(scriptsOnly ? esc(st('call_scripts_create', ' Create script')) : (globalThis.PlatformLanguage?.htmlText("documents","m_b784be7d40f6fd"," Create workflow") ?? " Create workflow"))}</button></div>`;
        ['name', 'brief'].forEach((field, at) => { body.querySelector(`[data-wf-${field}]`).value = typed[at]; });
        body.querySelectorAll('[data-wf-source]').forEach((btn) => btn.addEventListener('click', () => {
          sourceId = btn.dataset.wfSource || '';
          renderBody();
        }));
        body.querySelector('[data-wf-create]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const start = starts.find((entry) => entry.id === sourceId);
            if (start) { const opener = await start.make(cleanText(body.querySelector('[data-wf-name]')?.value)); modal.close(); await loadLists(); opener?.(); return; }
            const source = sources.find((w) => cleanText(w.id) === sourceId) || null;
            const name = firstText(body.querySelector('[data-wf-name]')?.value, source ? `${firstText(source.name, 'Workflow')} (copy)` : 'New Workflow');
            const definition = source ? ((await workflowDefinition(source)) || blankWorkflowDefinition(name)) : blankWorkflowDefinition(name);
            definition.name = name;
            const res = await api().workflows.create(orgId(), { ...purpose, name, tags:arrayValue(source?.tags), definition });
            const workflow = objectValue(res.workflow || res);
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
      openWorkflowSaver(cleanText(workflow?.id));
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
    }

    // ── A workflow's or call script's draft (GP-706, GP-709) ─────────────────
    // What its editor and its agent are changing, kept on the server (the workflow's `draft`) until it is published: the
    // editor saves it a moment after each change, and its agent leaves a whole definition there. (A draft from before GP-746
    // may hold only the pages the agent wrote: they are read here as the definition they stand for.)
    /** The script's draft definition (read fresh), or null when it has none. */
    async function readScriptDraft(workflow){
      const id = cleanText(workflow?.id);
      if (!id) return null;
      let record = objectValue(workflow);
      try { const detail = objectValue(await api().workflows.get(orgId(), id)); record = objectValue(detail.workflow || detail); } catch (error) { return null; }
      if (cleanText(state.workflow?.id) === id) state.workflow = { ...state.workflow, ...record, draft: undefined };
      const draft = objectValue(record.draft);
      if (arrayValue(objectValue(draft.definition).steps).length) return clone(draft.definition);
      const pages = arrayValue(draft.pages);
      if (!pages.length) return null;
      const base = arrayValue(objectValue(record.definition).steps).length ? clone(record.definition) : blankWorkflowDefinition(record.name);
      const steps = pages.map(objectValue).map((page, index) => ({ id: `page_${index + 1}`, title: firstText(page.title), audience: ['internal'], sections: [{ id: `page_${index + 1}_1`, title: '',
        items: arrayValue(page.lines).map(objectValue).map((line, at) => ({ id: `page_${index + 1}_${at + 1}`, ...(line.item ? objectValue(line.item) : { kind: 'say', text: cleanText(line.say) }) })) }] }));
      const definition = { ...base, name: firstText(record.name, base.name), steps };
      state.workflowSaver?.touch();
      return definition;
    }

    /** Saves this workflow's draft a moment after each change, and again by itself when it could not (the editor frame). */
    function openWorkflowSaver(id){
      closeWorkflowSaver();
      if (!id) return;
      const saver = state.workflowSaver = EF.saver({
        after: 800,
        async save(){
          const definition = saver.last || (cleanText(state.workflow?.id) === id ? clone(currentWorkflowDefinition()) : null);
          if (!definition) return;
          const res = await api().workflows.patch(orgId(), id, { draft: { definition, saved_at: new Date().toISOString() } });
          const updated = objectValue(res?.workflow || res);
          if (cleanText(state.workflow?.id) === id) state.workflow = { ...state.workflow, revision: updated.revision, updated_at: updated.updated_at };
        },
        onState: () => state.workflowHead?.draw()
      });
    }
    function closeWorkflowSaver(){
      const saver = state.workflowSaver;
      state.workflowSaver = null;
      if (!saver) return;
      // What is on screen now is what its last save writes, however long an earlier one still takes.
      if (saver.dirty) saver.last = clone(currentWorkflowDefinition());
      void saver.destroy();
    }
    /** Saves the draft now when something changed since the last save. */
    const saveScriptDraft = () => state.workflowSaver?.flush() || Promise.resolve();
    /** The workflow or call script as the editor frame's source: its name, state and saving. */
    function workflowSource(){
      const listeners = new Set();
      return {
        get name(){ return firstText(state.workflow?.name); },
        async rename(name){
          // A call script named by hand is no longer new: its agent stops asking for a name (GP-706).
          const res = await api().workflows.patch(orgId(), state.workflow.id, { name, ...(scriptOpen() ? { metadata: { untitled: false } } : {}) });
          const updated = objectValue(res?.workflow || res);
          state.workflow = { ...state.workflow, name, ...(updated.revision ? { revision: updated.revision, metadata: updated.metadata } : {}) };
          if (state.workflowDef) state.workflowDef.name = name;
        },
        state(){
          const version = Number(state.workflow?.current_version || 0), saving = state.workflowSaver?.state || 'saved';
          if (!state.workflowDef) return { id: 'loading' };
          if (saving !== 'saved') return { id: saving, text: errorMessage(state.workflowSaver?.error, ''), version };
          return { id: state.workflowDirty || !version ? 'draft' : 'published', version };
        },
        subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
        retry: () => state.workflowSaver?.retry()
      };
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
      state.workflowHead?.draw();
      const draft = objectValue(record.draft);
      // Pages a script's agent wrote, or a definition a workflow's agent wrote (GP-709); the editor's own saves are already on screen.
      if (!arrayValue(draft.pages).length && !(cleanText(draft.by) === 'agent' && arrayValue(objectValue(draft.definition).steps).length)) return;
      const definition = await readScriptDraft(record);
      if (!definition || cleanText(state.workflow?.id) !== id) return;
      state.workflowDef = definition;
      state.workflowEditorHandle?.setDefinition?.(definition, { source: 'agent' });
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
    function closeScriptWorkspace(){
      const token = state.scriptWorkspace;
      state.scriptWorkspace = null;
      state.scriptWidgetEl = null;
      if (!token || typeof token !== 'object') return;
      try { token.workspace?.close(); } catch (_) {}
    }
    async function openScriptWorkspace(){
      // The open layout Templates' workspace uses (GP-709), in the editor frame every editor has.
      const token = { workflowId: cleanText(state.workflow?.id) };
      state.scriptWorkspace = token;
      root.innerHTML = `<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-script-workspace" data-script-workspace></div></div>`;
      const id = scriptOpen() ? 'script' : 'workflow';
      token.workspace = await EF.workspace(root.querySelector('[data-script-workspace]'), {
        orgId: orgId(), tab: scriptsOnly ? '' : 'documents_studio', kind: scriptOpen() ? 'call_script' : 'workflow', flowId: scriptOpen() ? CALL_SCRIPT_FLOW : WORKFLOW_FLOW, agent: capabilityEnabled('documents.agent'),
        subject: scriptOpen() ? { call_script_id: token.workflowId } : { workflow_id: token.workflowId }, chatWidth: 28,
        back: { label: scriptsOnly ? st('call_scripts_title', 'Call scripts') : (globalThis.PlatformLanguage?.text('documents', 'workflow_editor_back', 'Workflows') ?? 'Workflows'), run: () => { if (state.scriptWorkspace === token) closeWorkflowEditor(); } },
        widget: { id, label: () => scriptOpen() ? st('call_scripts_script_tab', 'Script') : (globalThis.PlatformLanguage?.text('documents', 'workflow_editor_tab', 'Workflow') ?? 'Workflow'),
          mount(el, frame){
            state.scriptWidgetEl = el;
            token.frame = frame;
            renderWorkflowEditor(true);
            return {
              refresh(){ void reloadScriptDraft(); },
              destroy(){ if (state.scriptWidgetEl === el) { destroyWorkflowEditorHandle(); state.scriptWidgetEl = null; } }
            };
          } },
        context: () => ({ surface: scriptOpen() ? 'call_script_editor' : 'workflow_editor', workflow_id: token.workflowId, ...objectValue(state.workflowEditorHandle?.selected?.()) }),
        // The agent reads the draft: what is on screen is saved before it answers, and what it changed comes back after.
        onTurn: (phase) => { if (phase === 'sent') void saveScriptDraft(); },
        onReply: () => { void reloadScriptDraft(); },
        redraw: () => void saveScriptDraft().finally(() => { if (state.scriptWorkspace === token) { closeScriptWorkspace(); renderWorkflowEditor(true); } })
      });
      if (state.scriptWorkspace !== token) { token.workspace.close(); return; }
    }

    function destroyWorkflowEditorHandle(){
      try { state.workflowHead?.destroy(); } catch (e) {}
      state.workflowHead = null;
      try { state.workflowEditorHandle?.destroy?.(); } catch (e) {}
      state.workflowEditorHandle = null;
    }

    function closeWorkflowEditor(){
      closeWorkflowSaver();
      closeScriptWorkspace();
      destroyWorkflowEditorHandle();
      state.view = 'list';
      if (scriptsOnly) embed.onEditing?.(false);
      if (cleanText(embed.scriptId)) return;
      releaseEditorSidebar();
      state.tab = 'workflows';
      state.workflow = null;
      state.workflowDef = null;
      render();
      loadLists();
    }

    // ── Workflow editor: thin host around the shared visual editor ────────────
    /** What a document's workflow can ask, with what this organization has turned off. */
    function workflowItemKinds(){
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

    function markWorkflowDirty(){
      state.workflowDirty = true;
      state.workflowSaver?.touch();
      state.workflowHead?.draw();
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
        <div class="fmdx-data-body" style="padding:0">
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
          markWorkflowDirty();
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

    async function publishWorkflow(){
      const definition = currentWorkflowDefinition();
      if (!definition || state.workflowPublishing) return;
      state.workflowPublishing = true;
      state.workflowHead?.draw();
      try {
        await saveScriptDraft();
        const res = await api().workflows.publish(orgId(), state.workflow.id, {
          definition,
          expected_version: Number(state.workflow.current_version || 0)
        });
        const updated = objectValue(res.workflow || res);
        state.workflow = { ...state.workflow, ...updated, current_version: Number(updated.current_version || (Number(state.workflow.current_version || 0) + 1)) };
        state.workflowDef = definition;
        state.workflowDirty = false;
        showToast(toastTitle(), (scriptOpen() ? st('call_scripts_published', 'Published as v{v0}. New calls play it.').replace('{v0}', String(state.workflow.current_version)) : ((v0) => globalThis.PlatformLanguage?.text("documents","m_b704249adc66d7",`Workflow published as v${v0}.`,{v0}) ?? `Workflow published as v${v0}.`)(state.workflow.current_version)), true);
      } catch (error) {
        const issues = arrayValue(objectValue(error?.body || error?.data).issues || error?.issues);
        const detail = issues.length
          ? issues.slice(0, 3).map((issue) => `${arrayValue(objectValue(issue).path).join('.')}: ${cleanText(objectValue(issue).message)}`).join(' · ')
          : errorMessage(error, `Could not publish the ${scriptOpen() ? 'script' : 'workflow'}.`);
        showToast(toastTitle(), detail, false);
      } finally {
        state.workflowPublishing = false;
        state.workflowHead?.draw();
      }
    }

    /** The one workflow editor (doc-workflow/firstmate-workflow-editor.js) over the open workflow or call script. */
    function mountWorkflowCanvas(){
      const canvas = root.querySelector('[data-wf-canvas]');
      if (!canvas || !state.workflowDef) return;
      const t = (key, fallback) => globalThis.PlatformLanguage?.text('documents', key, fallback) ?? fallback;
      if (!window.FMWorkflowEditor?.mount) {
        canvas.innerHTML = `<div class="fmdx-state" style="margin:20px"><i class="fas fa-triangle-exclamation"></i><strong>${esc(t('m_d08399aef41777', 'Editor unavailable'))}</strong></div>`;
        return;
      }
      canvas.innerHTML = '';
      const call = scriptOpen(), frame = objectValue(objectValue(state.scriptWorkspace).frame);
      const upload = { organizationId: orgId(), ownerType: 'document_workflow', ownerId: firstText(state.workflow?.id, 'workflow') };
      const mediaUrl = (ref) => cleanText(ref?.url) || cleanText(window.PlatformAPI?.media?.fileUrl?.(orgId(), firstText(ref?.media_id, ref?.id), 'original'));
      const handle = state.workflowEditorHandle = window.FMWorkflowEditor.mount(canvas, {
        definition: clone(state.workflowDef), call, workflow: () => ({ id: state.workflow?.id, name: firstText(state.workflow?.name) }), frame,
        itemKinds: workflowItemKinds(),
        // The name, the state and Publish are the workflow's own; its panels are in the menu, and nothing is open until asked for.
        head: {
          source: workflowSource(), icon: call ? 'fa-headset' : 'fa-diagram-project', untitled: call ? st('call_scripts_untitled', 'Untitled script') : t('workflow_untitled', 'Untitled workflow'),
          actions: () => [{ id: 'publish', label: t('template_editor_menu_publish', 'Publish'), icon: 'fa-rocket', primary: true,
            busy: state.workflowPublishing === true, disabled: state.workflowPublishing === true || !state.workflowDirty && Number(state.workflow?.current_version || 0) > 0, run: () => void publishWorkflow() }],
          menu: (open) => [{ label: t('m_b06faf127e1505', 'Setup'), icon: 'fa-sliders', run: () => open('panel:setup') },
            ...(call ? [] : [{ label: t('m_f8e3874860785b', 'Data & behavior'), icon: 'fa-database', run: () => open('panel:program') }]),
            ...(capabilityEnabled('documents.advanced_definition_editing') ? [{ label: t('m_1846607b19e14c', 'Definition'), icon: 'fa-code', run: () => open('panel:definition') }] : [])]
        },
        panels: [
          { id: 'setup', label: call ? st('call_scripts_setup_title', 'Script setup') : t('workflow_setup_title', 'Workflow setup'), render: (host) => {
            host.innerHTML = '<div data-wf-icon-field></div><div data-wf-tags-field></div>';
            mountWorkflowIconField(host.querySelector('[data-wf-icon-field]'));
            TE.mountAssetTagField(host.querySelector('[data-wf-tags-field]'), orgId(), state.workflow, 'workflows');
          } },
          { id: 'definition', wide: true, label: call ? st('call_scripts_definition', ' Script definition').trim() : t('m_cb3ffee428ed81', ' Workflow definition').trim(), render: renderWorkflowDefinitionPanel },
          { id: 'program', wide: true, label: t('m_f8e3874860785b', 'Data & behavior'), render: async (host) => {
            const { mountProgramPanel } = await import('/libraries/apps/documents/program-panel.js');
            if (!host.isConnected) return;
            await mountProgramPanel(host, { organizationId: orgId(), getProgram: () => currentWorkflowDefinition().program, onChange(program) {
              const definition = clone(currentWorkflowDefinition()); definition.program = program;
              state.workflowDef = definition; handle.setDefinition(definition); markWorkflowDirty();
            } });
          } }
        ],
        values: () => TE.flowValues(false),
        resolveScope: TE.sampleScope(),
        theme: arrayValue(state.catalog?.themes)[0]?.definition || null,
        async pickImage(){ const picked = await pickDocumentMedia(upload); return picked ? mediaUrl(Array.isArray(picked) ? picked[0] : picked) : ''; },
        onChange: (definition) => { state.workflowDef = definition; markWorkflowDirty(); }
      });
      state.workflowHead = { draw: () => handle.draw(), destroy(){} };
    }

    function renderWorkflowEditor(force){
      if (state.view !== 'workflow') return;
      if (!canWorkflows()) { closeWorkflowEditor(); return; }
      // A workflow or call script opens in its workspace, which draws this screen as its widget (GP-706, GP-709).
      if (!state.scriptWorkspace) { void openScriptWorkspace(); return; }
      if (!state.scriptWidgetEl) return;
      if (root.querySelector('[data-studio-workflow-screen]') && !force) return;
      destroyWorkflowEditorHandle();
      state.scriptWidgetEl.innerHTML = `<div class="fmdx-wf-open" data-studio-workflow-screen><div class="fmdx-editor-canvas" data-wf-canvas><div class="efr-wait" role="status"></div></div></div>`;
      if (state.workflowDef) mountWorkflowCanvas();
    }

    // --------------------------------------------- staff workflows (GP-753)
    /** A staff workflow is kept as a flow and has the same editor's three views (libraries/flows/flow-editor.js). */
    async function openStaffWorkflow(flowId, options = {}){
      const editor = window.FirstMateFlowEditor || await Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateFlowEditor')).catch(() => null) || window.FirstMateFlowEditor;
      if (state.destroyed) return;
      if (!editor?.workspace) { showToast(toastTitle(), globalThis.PlatformLanguage?.text("documents","m_d08399aef41777","Editor unavailable") ?? 'Editor unavailable', false); return; }
      closeScriptWorkspace();
      state.view = 'flow';
      requestEditorSidebar();
      root.innerHTML = '<div class="fmdx-shell"><div class="fmdx-studio-editor fmdx-script-workspace" data-staff-workflow></div></div>';
      const token = state.flowWorkspace = editor.workspace(root.querySelector('[data-staff-workflow]'), {
        ...options, flowId, tab: 'documents_studio',
        back: { label: globalThis.PlatformLanguage?.text('documents', 'workflow_editor_back', 'Workflows') ?? 'Workflows', run: () => { if (state.flowWorkspace === token) closeStaffWorkflow(); } }
      });
    }
    function closeStaffWorkflow({ toList = true } = {}){
      const token = state.flowWorkspace;
      state.flowWorkspace = null;
      const saved = Promise.resolve(token?.close()).catch(() => undefined);
      if (!toList) return;
      state.view = 'list'; state.tab = 'workflows';
      releaseEditorSidebar();
      render();
      void saved.then(() => { if (!state.destroyed && state.view === 'list') loadLists(); });
    }
    /**
     * Opens what Templates › Workflows lists (DocumentsAPI.workflows.library): a document workflow, a call script or a
     * staff workflow, in the one editor. `row` is a library row, or { id, kind }.
     */
    async function openWorkflow(row){
      const kind = cleanText(row?.kind) || 'document', id = cleanText(row?.id);
      if (!id) return;
      if (kind === 'staff') { await openStaffWorkflow(id); return; }
      if (row.flow === true) {
        // A call script nobody has opened since scripts became workflows: it becomes one now, as Communications does it.
        const workflow = canWorkflows() ? await window.FMWorkflowEditor?.convertCallFlow?.(orgId(), id, { published: true }).catch(() => null) : null;
        if (state.destroyed) return;
        if (!cleanText(workflow?.id)) { await openStaffWorkflow(id); return; }
        void loadLists();
        await openWorkflowEditor(workflow);
        return;
      }
      const found = arrayValue(state.workflows).find((entry) => cleanText(entry.id) === id && entry.definition);
      const record = found || objectValue(objectValue(await api().workflows.get(orgId(), id).catch((error) => { showToast(toastTitle(), errorMessage(error, ''), false); return null; })).workflow);
      if (cleanText(record.id) && !state.destroyed) await openWorkflowEditor(record);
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
              current: sourceId === cleanText(theme.id)
            })).join(''))}
            ${String(themeCardHtml({
              definition: defaultThemeDefinition(),
              branding,
              attr: 'data-th-source',
              value: '',
              name: makeText('studio_make_theme_plain', 'Plain'),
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
      try { handle?.workspace?.close?.(); } catch (e) {}
      try { handle?.store?.release?.(); } catch (e) {}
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

    /** The agentic flow player for one of the studio's flows, when the assistant is on here; null otherwise. */
    const agenticPlayer = (flowId) => capabilityEnabled('documents.agent') ? EF.player(orgId(), flowId) : Promise.resolve(null);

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

      const parts = W.head(store, { onPublished: () => {
        state.theme = { ...state.theme, ...objectValue(store.theme) };
        showToast(toastTitle(), ((v0) => globalThis.PlatformLanguage?.text("documents","m_0cbb42af0f25c4",`Theme published as v${v0}.`,{v0}) ?? `Theme published as v${v0}.`)(store.theme?.current_version), true);
      } });
      const backLabel = state.themeFrom ? firstText(state.themeFrom.template?.name, globalThis.PlatformLanguage?.text('documents', 'template_editor_tab', 'Template') ?? 'Template') : themeText('theme_widgets_back', 'Themes');
      const back = () => { void store.flush().finally(() => { if (state.themeEditor === token) closeThemeEditor(); }); };

      token.workspace = await EF.workspace(host, {
        orgId: orgId(), tab: 'documents_studio', kind: 'theme', flowId: THEME_FLOW, agent: capabilityEnabled('documents.agent'), subject: { theme_id: themeId }, thread, ...(thread ? { title: themeText('theme_widgets_tab', 'Theme') } : {}), chatWidth: 28,
        back: { label: backLabel, run: back },
        widget: { id: 'theme', label: () => themeText('theme_widgets_tab', 'Theme'), layout: 'expanded',
          mount(el, frame){
            el.classList.add('fmdx-theme-widget');
            const head = EF.head({
              ...parts, kind: 'theme', icon: 'fa-palette', start: frame.start, title: frame.title, onHead: frame.onHead, untitled: themeText('theme_editor_untitled', 'Untitled theme')
            });
            const body = document.createElement('div');
            body.className = 'fmdx-theme-body efr-under';
            el.append(body);
            const editor = token.editor = W.mountEditor(body, { orgId: orgId(), themeId, bar: false });
            head.row(el, { tools: editor.tools });
            return {
              refresh: (set) => editor.focus({ view: cleanText(set.view) || undefined, groups: cleanText(set.groups) ? cleanText(set.groups) : undefined, open: cleanText(set.open) || undefined, design: cleanText(set.design) || undefined }),
              destroy(){ head.destroy(); editor.destroy(); if (token.editor === editor) token.editor = null; }
            };
          } },
        context: () => token.editor?.showing?.() || {},
        onTurn: (phase) => { if (phase === 'sent') void store.flush(); },
        redraw: () => void store.flush().finally(() => { if (state.themeEditor === token) void renderThemeEditor(true); })
      });
      if (state.themeEditor !== token) token.workspace.close();
    }

    async function applyStudioRoute(route){
      if (cleanText(route?.tab) !== 'documents_studio') return;
      const section = [...STUDIO_SECTIONS, 'folder'].includes(cleanText(route?.studioSection))
        ? cleanText(route.studioSection)
        : 'templates';
      const folderId = cleanText(route?.studioFolder);
      const documentId = cleanText(route?.studioDocument);
      const nextTab = section === 'folder' && folderId ? `folder:${folderId}` : section;

      if (state.presentation) {
        if (section === 'presentations' && documentId === state.presentation.id) return;
        if (!await leavePresentation()) return;
      }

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
      const activity = section === 'presentations' ? /^activity(?::(.+))?$/.exec(documentId) : null;
      if (activity) { if (state.activity || state.view === 'list') void openActivity(activity[1] || '', { fromRoute: true }); return; }
      closeActivity({ fromRoute: true });
      if (section === 'presentations' && documentId && state.view === 'list') { void openPresentation(documentId, '', { fromRoute: true }); return; }
      // Forms › a form (GP-728): opened when Forms mounts; its builder writes the route itself after that.
      if (section === 'forms' && documentId.startsWith('form:') && !state.forms?.handle) state.formsOpen = documentId.slice('form:'.length);
      // A message (messages.js): opened from its address once they are read, closed by going back.
      const messageId = section === 'messages' && documentId.startsWith('message:') ? documentId.slice('message:'.length) : '';
      if (state.message && messageId !== cleanText(state.message.edit.row.id)) closeMessage({ fromRoute: true });
      if (messageId && !state.message) {
        const row = state.messages?.find(messageId);
        if (row && state.view === 'list') { state.tab = nextTab; render(); openMessage(row, { fromRoute: true }); return; }
        state.messageOpen = messageId;
      }
      if (state.tab === nextTab && (state.web || state.forms)) return;
      state.tab = nextTab;
      if (state.view === 'list') render();
    }

    // ---------------------------------------------------------------- boot
    if (scriptsOnly) {
      // embed.scriptId: one script and nothing else (the window FirstMateFlowEditor.edit opens); its way back is the host's.
      if (cleanText(embed.scriptId)) void openWorkflow({ id: embed.scriptId, kind: 'call_script' }); else { loadCatalog(); loadLists(); }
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
          brandBand?.destroy();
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
    // The company's colors or logo changed: the pictures drawn with them are out of date, and reading the list says so.
    const onCompanyThemeUpdated = () => { if (!state.destroyed) { syncOnPrimaryVar(root); rereadCards(1500); } };
    // The switches or the session were read (or changed): a section they decide (Forms, Presentations, Messages) comes, goes or stops waiting.
    const sectionsRead = () => JSON.stringify([formsSectionOn(), presentationsOn(), [...(messagePlaces() || ['?'])]]);
    let sectionsKnown = sectionsRead();
    const onAccessRead = () => {
      if (state.destroyed || state.view !== 'list') return;
      const now = sectionsRead();
      if (now === sectionsKnown) return;
      sectionsKnown = now;
      render();
    };
    window.addEventListener('fm:capabilities:updated', onAccessRead);
    window.addEventListener('fm:platform-session:updated', onAccessRead);
    window.addEventListener('fm:perms:updated', onAccessRead);
    window.addEventListener('fm:theme:updated', onCompanyThemeUpdated);
    const offThumbnails = api()?.thumbnails?.follow(orgId(), onThumbnail);
    loadCatalog().then(() => { if (!state.destroyed && state.view === 'list') render(); });
    loadLists();

    return {
      setActive(active){
        state.active = active !== false;
        state.web?.handle?.setActive?.(state.active);
        if (!state.active) { closeFloatingMenu(); releaseEditorSidebar(); void state.messages?.flush(); }
        else if (state.view !== 'list') { requestEditorSidebar(); }
        if (active && state.view === 'list') { loadLists(); if (state.tab === 'messages') void state.messages?.load(); }
      },
      update(){},
      /** One way in for a workflow of any kind: { id, kind: 'document' | 'call_script' | 'staff' }. */
      openWorkflow: (row) => openWorkflow(row),
      destroy(){
        state.destroyed = true;
        offThumbnails?.();
        brandBand?.destroy();
        closeVersions();
        state.listTools?.destroy();
        clearTimeout(cardsTimer);
        unregisterStudioRoute?.();
        window.removeEventListener('fm:theme:updated', onCompanyThemeUpdated);
        window.removeEventListener('fm:capabilities:updated', onAccessRead);
        window.removeEventListener('fm:platform-session:updated', onAccessRead);
        window.removeEventListener('fm:perms:updated', onAccessRead);
        closeFloatingMenu();
        clearTimeout(state.listRetryTimer);
        destroyThemeEditor();
        closeScriptWorkspace();
        if (state.flowWorkspace) closeStaffWorkflow({ toList: false });
        destroyTemplateEditor();
        destroyFolderItemEditor();
        destroyWebSection();
        destroyFormsSection();
        closeMessage({ fromRoute: true });
        void state.presentation?.host?.close?.();
        closeActivity({ fromRoute: true });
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
  window.AppSlots?.handler?.('documents.studio_activity', { run: () => listController?.activity?.() });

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
