/* public/libraries/apps/firstmate-apps-manifest.js
 * Canonical manifest for FirstMate embeddable app packages.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerManifest) return;

  const scriptUrl = document.currentScript?.src || '';
  const baseUrl = scriptUrl ? new URL('.', scriptUrl).href : '../libraries/apps/';
  const bundle = (path) => new URL(path, baseUrl).href;
  const versionedBundle = (path, version) => {
    const url = new URL(path, baseUrl);
    url.searchParams.set('v', version);
    return url.href;
  };
  // Keep the management shell usable while the session/access API is still
  // loading (or temporarily unavailable). Once access data arrives the runtime
  // still applies application and explicit entitlement denials, but a missing
  // entitlement snapshot must not remove every established portal tab.
  const crewProjectPresentation = {
    projectModal: {
      mobileInfo: 'none',
      mobileTabs: 'labels',
      mobileFullscreenControl: false
    }
  };
  const bookingBundle = versionedBundle('../appointment-booking/booking.js', '20261124-gp181');
  // Scheduling's calendar, also drawn by Crew's Schedule tab in its crew mode (GP-564).
  const schedulingAppBundles = ['waiting-column', 'placement', 'event-editor', 'app'].map((file) => versionedBundle(`scheduling/${file}.js`, '20261231-gp775d'));
  const priorityFieldsBundle = versionedBundle('../priority-fields/priority-fields.js', '20261015-ready-event');
  const gifDisplayBundle=versionedBundle('../platform-widgets/gifs.js','20261012-composer-media-fixes-v1');
  const quickbooksMarksBundle = versionedBundle('../platform-widgets/quickbooks-marks.js', '20261227-gp744b');
  // Financials, the company's and a project's (GP-750): what it stands on. Its screens load themselves when they are shown (finance/core.js).
  const financeForms = ['payment','invoice','statement','bill','expense','receipt','send','remind','refund','apply','credit','schedule','pay_bill','respond','invoice_many','receipt_many','payment_edit'];
  const financeRev = '20261230-gp750s';
  const financeBundles = [versionedBundle('../payments-api/payments-api.js', financeRev), versionedBundle('../financials-api/financials-api.js', financeRev), versionedBundle('../app-screens/app-screens.js', financeRev), versionedBundle('finance/core.js', financeRev), versionedBundle('finance/app.js', financeRev)];
  const widgetBundles = [gifDisplayBundle,...['scope-data','runtime','project-widgets'].map(name=>versionedBundle('../platform-widgets/'+name+'.js',name==='runtime'?'20261201-gp449':name==='project-widgets'?'20261124-gp212-grow':'20261003-project-widgets-v1'))];
  // Saving a tick, switch or rating the person can flip faster than the server answers (GP-249).
  const latestWriteBundle = versionedBundle('../platform-latest-write/platform-latest-write.js', '20261125-gp249');
  // The Photos view as a gallery (docs/architecture/feed-views.md, "Galleries"); its viewer, what can be done with photos
  // and adding them come when they are first needed (FirstMateViewKinds.library).
  const photoGalleryBundles = ['view-kinds', 'photos', 'photo-gallery', 'photo-actions', 'photo-viewer', 'photo-add'].map((name) => versionedBundle(`../view-kinds/${name}.js`, '20261230-gp776e'));
  const channelsLibBundles = [
    latestWriteBundle,
    ...widgetBundles, bookingBundle, priorityFieldsBundle,
    versionedBundle('../platform-realtime/platform-realtime.js', '20261204-reconnect-jitter'),
    versionedBundle('../channels-api/channels-api.js', '20261206-crew-pinned-notes'),
    versionedBundle('../audio-player/audio-player.js', '20261205-audio-player'), versionedBundle('../audio-notes/audio-notes.js', '20261205-audio-player'),
    versionedBundle('../audio-structure/audio-structure.js', '20260725-checklist-voice-v1'),
    versionedBundle('../window-manager/window-manager.js', '20261119-fm621-phone-landscape'),
    versionedBundle('../window-manager/window-shell.js', '20261116-fm-509-phone-setup'),
    versionedBundle('../agent-chat/agent-chat.js', '20261002-widget-controls'),
    versionedBundle('../assistant-api/assistant-api.js', '20261002-agent-persistence-v1'),
    versionedBundle('../platform-assistant/platform-assistant.js', '20261229-gp770'),
    versionedBundle('photos/feed.js', '20261230-gp776e'), ...photoGalleryBundles,
    versionedBundle('../markup/firstmate-markup.js', '20261230-gp776e'),
    versionedBundle('../channels-ui/channels-ui.js', '20261231-gp781'),
    versionedBundle('../project-notes/project-notes.js', '20261207-gp583'),
    versionedBundle('../project-trays/activity-presenter.js', '20261205-gp533-contact'),
    versionedBundle('../project-trays/project-trays.js', '20261227-gp743b')
  ];
  const fieldApprovalBundles = [
    versionedBundle('../crew-api/crew-api.js', '20261207-timeclock-edge-cases'),
    versionedBundle('../field-visit/field-visit.js', '20261228-gp745'),
    versionedBundle('../doc-model/firstmate-doc-model.js', '20261228-gp751'),
    versionedBundle('../payment-intake/payment-intake.js', '20261229-gp764d'),
    // Same version string as crewBundles so the runtime's URL dedupe keeps a
    // single load; the field checkout resolves provider tokenization here.
    versionedBundle('../payments-api/payments-api.js', financeRev),
    versionedBundle('../doc-widgets/firstmate-doc-widgets.js', '20261231-gp805'),
    versionedBundle('../doc-widgets/slide-widgets.js', '20261231-gp805'),
    versionedBundle('../doc-renderer/firstmate-doc-renderer.js', '20261229-gp746g'),
    versionedBundle('../doc-workflow/firstmate-doc-workflow.js', '20261229-gp746h'),
    versionedBundle('signatures/project.js', '20261019-forward-cert')
  ];
  // The phone bar shows the tab's title, so the crew pages' own eyebrow and title are hidden there (the date or
  // description under them stays). Remove once the page marks its heading data-fm-page-title itself.
  const crewPhonePresentation = { phonePageTitle: ['.crew-head .crew-eyebrow', '.crew-head .crew-title', '.mp-title'] };
  const crewBundles = [
    ...channelsLibBundles,
    ...fieldApprovalBundles,
    versionedBundle('../equipment-api/equipment-api.js', '20261013-functions'),
    versionedBundle('../payroll-api/payroll-api.js', '20261207-timeclock-edge-cases'),
    versionedBundle('../payments-api/payments-api.js', financeRev),
    versionedBundle('../proposals-api/proposals-api.js', '20261019-forward-cert'),
    versionedBundle('payroll/my-pay.js', '20261229-gp743l'),
    versionedBundle('crew/today.js', '20261207-timeclock-edge-cases'),
    versionedBundle('crew/job-layout.js', '20261206-crew-checklist-min-slide'),
    versionedBundle('crew/receipts.js', '20261206-crew-receipts-offline'),
    versionedBundle('crew/app.js', '20261228-gp743d')
  ];
  const crewSignatureBundles = [...fieldApprovalBundles];
  const salesBundles = [
    ...fieldApprovalBundles,
    versionedBundle('../sales-api/sales-api.js', '20260801-field-flows-v4'),
    versionedBundle('../payroll-api/payroll-api.js', '20261207-timeclock-edge-cases'),
    versionedBundle('payroll/my-pay.js', '20261229-gp743l'),
    versionedBundle('sales/app.js', '20261227-gp743b')
  ];

  const apps = [
    {id:'portal.partners',package:'partners',title:'Partners',terminologyKey:'partners.partners',kind:'portal_tab',surfaces:['portal_tab'],portalTabId:'partners',bundles:[versionedBundle('../payment-intake/payment-intake.js','20261026-ach-link-wait'),versionedBundle('../doc-widgets/firstmate-doc-widgets.js','20261214-financing-2'),versionedBundle('partners/share-dialog.js','20261001-sharing-polish-v1'),versionedBundle('partners/app.js','20261201-gp404')]},
    {
      id: 'portal.viewer',
      package: 'projects',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_1a8d3340c06415","My Projects") ?? "My Projects"),
      terminologyKey: 'projects.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'viewer',
      // Views a person can pin to the left column on their own (left-column-pins.js).
      subviews: [
        { id: 'stages', label: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_projects_stages","Stages") ?? "Stages"), icon: 'fa-table-columns', route: { projectView: 'stages' }, requires: { appFlags: [['platform', 'project_boards'], ['platform', 'project_stages_view']] } },
        { id: 'list', label: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_projects_list","List") ?? "List"), icon: 'fa-list', route: { projectView: 'list' } },
        { id: 'tiles', label: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_projects_tiles","Tiles") ?? "Tiles"), icon: 'fa-grip', route: { projectView: 'tiles' } },
        { id: 'map', label: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_projects_map","Map") ?? "Map"), icon: 'fa-map-location-dot', route: { projectView: 'map' }, requires: { appFlags: [['apps', 'project_map']] } }
      ],
      bundles: [versionedBundle('../stage-board/stage-board.js', '20261215-stage-head'), versionedBundle('partners/shared-list.js','20261001-sharing-polish-v1'), versionedBundle('projects/map-view.js', '20261207-gp583'), versionedBundle('projects/viewer.js', '20261207-gp583')]
    },
    {
      id: 'portal.crm',
      package: 'crm',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_a2d80d4e05523f","CRM") ?? "CRM"),
      terminologyKey: 'crm.portal_tab',
      // "Views" with a dashboard icon (GP-700); the name is the terminology default crm.portal_tab.
      icon: 'fa-gauge-high',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crm',
      fullBleed: true,
      // Its "Search ..." field searches the open view; on a phone the header search folds into an icon (topbar.js).
      presentation: { phoneSearch: 'icon' },
      params: { photo: { history:'push' }, photoScope: { history:'replace' }, crmView: { history:'push' }, crmPanel: { values:['sources','settings'], history:'push' }, crmSettings: { values:['leads','sources','forms','cancellations','general','routing','rescission','flows','automations'], history:'replace' } },
      // crmSettings: the four pages, then the names old links use (crm/settings.js reads them; automations is the Automations app).
      // Its saved views are pinnable subviews, declared by crm/app.js from the organization's views (GP-508).
      dynamicSubviews: true,
      access: { capability: 'apps.crm' },
      bundles: [versionedBundle('../stage-board/stage-board.js', '20261215-stage-head'), bookingBundle, versionedBundle('crm/actions.js', '20261215-stage-menu'), versionedBundle('../platform-dashboard/dashboard.js', '20261230-gp791'), versionedBundle('../automation-marks/marks.js', '20261215-rows2'), versionedBundle('crm/flow-router.js', '20261215-hot1'), versionedBundle('crm/overview.js', '20261230-gp791'), versionedBundle('crm/insight-widgets.js', '20261230-gp791'), versionedBundle('crm/duplicates.js', '20261230-gp791'), versionedBundle('crm/overview-schedule.js', '20261228-message-editor'), versionedBundle('crm/map-widget.js', '20261221-gp700'), versionedBundle('crm/layouts.js', '20261231-gp774'), versionedBundle('../view-kinds/view-kinds.js', '20261231-gp774'), versionedBundle('crm/kinds.js', '20261230-gp774'), versionedBundle('../automation-editor/automation-editor.js', '20261215-ae17'), versionedBundle('crm/app.js', '20261231-gp774')]
    },
    {
      id: 'portal.contacts',
      package: 'contacts',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_2bf043c3cce511","My Contacts") ?? "My Contacts"),
      terminologyKey: 'contacts.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'contacts',
      settingsTabId: 'contacts',
      bundles: [versionedBundle('partners/shared-list.js','20261001-sharing-polish-v1'), ...photoGalleryBundles, versionedBundle('contacts/modal.js', '20261230-gp776e'), versionedBundle('contacts/contact-types.js', '20261207-gp583'), versionedBundle('contacts/app.js', '20261205-gp572')]
    },
    {
      // Photos, Activity and Team (GP-776, docs/architecture/feed-views.md "The Photos app"): the id is the old Feed's.
      id: 'portal.photos_feed',
      package: 'photos',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","photos_app","Photos") ?? "Photos"),
      terminologyKey: 'photos.portal_tab',
      icon: 'fa-images',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'photos_feed',
      fullBleed: true,
      presentation: { phoneSearch: 'icon' },
      // Its views are pinnable subviews, declared by photos/app.js.
      dynamicSubviews: true,
      access: { capability: 'platform.photos_feed' },
      bundles: [versionedBundle('../view-kinds/view-kinds.js', '20261231-gp774'), versionedBundle('crm/kinds.js', '20261230-gp774'), versionedBundle('photos/app.js', '20261230-gp776e')]
    },
    {
      // DEPRECATED (2026-08): legacy proposals surface — hidden by its bundle
      // (visible:false). Kept so historical proposals stay debuggable; the
      // document engine + unified Docs tab replace it.
      id: 'portal.proposals',
      package: 'proposals',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_3129f3f0e39249","Proposals") ?? "Proposals"),
      terminologyKey: 'proposals.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'proposals',
      bundles: [versionedBundle('proposals/global.js', '20260627-global-proposals')]
    },
    {
      id: 'project.photos',
      package: 'photos',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_be4cfb58b9c4d7","Photos") ?? "Photos"),
      terminologyKey: 'photos.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('../camera-capture/camera-capture.js', '20261229-gp750n'), ...photoGalleryBundles, versionedBundle('photos/project.js', '20261230-gp776e')]
    },
    {
      // DEPRECATED (2026-08): legacy Proposals project tab — hidden by its
      // bundle (visible:false). The bundle must keep loading: the document
      // engine still bridges into its scope-generation exports (see the
      // project.documents dependency note below).
      id: 'project.proposal',
      package: 'proposals',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_3129f3f0e39249","Proposals") ?? "Proposals"),
      terminologyKey: 'proposals.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      dependencies: ['project.photos'],
      bundles: [versionedBundle('proposals/project.js', '20261207-gp583')]
    },
    {
      id: 'project.docs',
      package: 'docs',
      // The tab itself keeps the project details tray, as Photos does (GP-358): building a document steps it aside
      // (documents/project.js, syncDetailsTrayHold), not browsing them.
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_e1f126038d5b27","Docs") ?? "Docs"),
      terminologyKey: 'documents.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [...photoGalleryBundles, versionedBundle('docs/project.js', '20261230-gp776e')]
    },
    {
      id: 'project.documents',
      package: 'documents',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_5d7c7ad6033624","Documents") ?? "Documents"),
      terminologyKey: 'document_engine.project_tab',
      icon: 'fa-file-signature',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      // project.proposal: the legacy module still owns scope generation
      // (proposalBuilderScopeForTemplate — customer choice groups, optional
      // items); without it loaded, workflow generation degrades to raw
      // pricebook rows with no customer-selectable options. Remove when the
      // generator moves into the workflow runtime at legacy teardown.
      dependencies: ['pricebook.bridge', 'project.proposal'],
      bundles: [
        versionedBundle('../documents-api/documents-api.js', '20261229-gp746pres'),
        versionedBundle('../doc-model/firstmate-doc-model.js', '20261228-gp751'),
        versionedBundle('../doc-widgets/firstmate-doc-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-widgets/slide-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-renderer/firstmate-doc-renderer.js', '20261229-gp746g'),
        versionedBundle('../editor-frame/editor-frame.js', '20261229-gp746-msg'),
        versionedBundle('../doc-editor/firstmate-doc-editor.js', '20261229-gp746m'),
        versionedBundle('../doc-widgets/widget-previews.js', '20261219-variables'),
        versionedBundle('../doc-editor/sample-previews.js', '20261229-gp746b'),
        versionedBundle('../doc-editor/document-values.js', '20261228-gp751'),
        versionedBundle('../doc-editor/widget-tray.js', '20261228-gp751'),
        versionedBundle('../doc-fields/variable-blocks.js', '20261219-variables'),
        versionedBundle('../doc-fields/doc-fields.js', '20261229-gp746b'),
        versionedBundle('../doc-inline-edit/doc-inline-edit.js', '20261228-gp751'),
        versionedBundle('photos/feed.js', '20261230-gp776e'), ...photoGalleryBundles,
        bundle('../agents-api/agents-api.js'),
        versionedBundle('../agent-chat/agent-chat.js', '20261002-widget-controls'),
        versionedBundle('documents/template-editor.js', '20261229-gp746i'),
        versionedBundle('documents/document-editor.js', '20261229-gp746b'),
        versionedBundle('documents/project.js', '20261229-gp746k')
      ]
    },
    {
      id: 'documents.studio',
      package: 'documents',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","templates_app_title","Templates") ?? "Templates"),
      terminologyKey: 'document_engine.templates_tab',
      icon: 'fa-pen-ruler',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'documents_studio',
      settingsTabId: 'documents',
      params: {
        studioSection: { default:'templates', values:['templates','presentations','workflows','themes','websites','forms','portal','messages','brand-kit','settings','folder'], history:'push' },
        studioFolder: { history:'push' },
        studioDocument: { history:'push' },
        // Websites and Portal: the web editor's own place (apps/web-editor/app.js ROUTE_KEYS).
        webSite: { history:'push' },
        webPage: { history:'push' },
        webView: { history:'replace' },
        webDomains: { values:['domains'], history:'push' }
      },
      bundles: [
        versionedBundle('../documents-api/documents-api.js', '20261229-gp746pres'),
        versionedBundle('../doc-model/firstmate-doc-model.js', '20261228-gp751'),
        versionedBundle('../doc-widgets/firstmate-doc-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-widgets/slide-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-renderer/firstmate-doc-renderer.js', '20261229-gp746g'),
        versionedBundle('../editor-frame/editor-frame.js', '20261229-gp746-msg'),
        versionedBundle('../doc-editor/firstmate-doc-editor.js', '20261229-gp746m'),
        versionedBundle('../doc-widgets/widget-previews.js', '20261219-variables'),
        versionedBundle('../doc-editor/sample-previews.js', '20261229-gp746b'),
        versionedBundle('../doc-editor/document-values.js', '20261228-gp751'),
        versionedBundle('../doc-editor/widget-tray.js', '20261228-gp751'),
        versionedBundle('../doc-fields/variable-blocks.js', '20261219-variables'),
        versionedBundle('../doc-fields/doc-fields.js', '20261229-gp746b'),
        versionedBundle('../doc-inline-edit/doc-inline-edit.js', '20261228-gp751'),
        versionedBundle('photos/feed.js', '20261230-gp776e'), ...photoGalleryBundles,
        bundle('../agents-api/agents-api.js'),
        versionedBundle('../agent-chat/agent-chat.js', '20261002-widget-controls'),
        versionedBundle('../brand-kit/brand-kit.js', '20261228-gp756'),
        versionedBundle('documents/template-editor.js', '20261229-gp746i'),
        versionedBundle('documents/document-editor.js', '20261229-gp746b'),
        versionedBundle('documents/studio.js', '20261230-gp781')
      ]
    },
    {
      // The web editor: no tab of its own. Templates shows it as Websites and Portal and loads these files through
      // this service when one of them first opens (apps/documents/studio.js renderWebSection).
      id: 'templates.websites',
      package: 'web-editor',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","templates_websites_title","Websites") ?? "Websites"),
      kind: 'service',
      surfaces: ['service'],
      bundles: [
        versionedBundle('../websites-api/websites-api.js', '20260731-domains-v10'),
        versionedBundle('../domains-api/domains-api.js', '20261116-fm516'),
        versionedBundle('../doc-model/firstmate-doc-model.js', '20261228-gp751'),
        versionedBundle('../doc-widgets/firstmate-doc-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-widgets/slide-widgets.js', '20261231-gp805'),
        versionedBundle('../doc-renderer/firstmate-doc-renderer.js', '20261229-gp746g'),
        versionedBundle('../web-widgets/firstmate-web-widgets.js', '20261229-gp746g'),
        versionedBundle('../portal-widgets/firstmate-portal-widgets.js', '20261101-prod-sync'),
        versionedBundle('../editor-frame/editor-frame.js', '20261229-gp746-msg'),
        versionedBundle('../doc-editor/firstmate-doc-editor.js', '20261229-gp746m'),
        versionedBundle('../visuals/find.js', '20261231-gp806'),
        versionedBundle('../visuals/library.js', '20261231-gp806'),
        versionedBundle('../visuals/picker.js', '20261231-gp806'),
        versionedBundle('../visual-editor/firstmate-visual-editor.js', '20261231-gp806'),
        versionedBundle('settings/domains.js', '20261229-gp746h'),
        versionedBundle('web-editor/app.js', '20261229-gp746l')
      ]
    },
    {
      id: 'project.materials',
      package: 'materials',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","project_operations_title","Operations") ?? "Operations"),
      terminologyKey: 'scope.project_tab',
      icon: 'fa-clipboard-list',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      // Operations shows the project's measurements itself: its tab takes the project details tray's place while it
      // shows, and gives it back on leaving (project-request/app.js, syncDetailsTrayTab; GP-195).
      presentation: { projectModal: { detailsTray: 'aside' } },
      dependencies: ['pricebook.bridge'],
    bundles: [...channelsLibBundles, versionedBundle('../materials-api/materials-api.js', '20261201-gp399-shown'), versionedBundle('../payments-api/payments-api.js', financeRev), bundle('../comms-api/comms-api.js'), versionedBundle('../equipment-api/equipment-api.js', '20261013-functions'), versionedBundle('materials/settings.js', '20261207-gp624'), versionedBundle('materials/project.js', '20261207-gp583')]
    },
    {
      id: 'project.money',
      package: 'money',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","project_financials_tab","Financials") ?? "Financials"),
      terminologyKey: 'money.project_tab',
      icon: 'fa-dollar-sign',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      // Financials needs the window's width: the project details tray steps aside while it shows and comes back on
      // leaving, if it closed it (GP-607; every version, since the manifest's presentation reaches them all).
      presentation: { projectModal: { detailsTray: 'aside' } },
      dependencies: ['project.proposal', 'project.materials'],
      bundles: financeBundles
    },
    {
      id: 'project.request',
      package: 'project-request',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_f973900d181c17","Project Request") ?? "Project Request"),
      kind: 'modal_app',
      surfaces: ['modal', 'project_modal'],
      dependencies: ['firstmeasure.order', 'project.map', 'project.photos', 'project.proposal', 'project.materials', 'project.money', 'project.customer_portal', 'project.schedule', 'project.measurements', 'project.checklists'],
      bundles: [...channelsLibBundles, versionedBundle('../window-manager/project-windows.js', '20261201-gp440'), versionedBundle('project-request/app.js', '20261230-gp776e')]
    },
    {
      id: 'firstmeasure.order',
      package: 'firstmeasure/order',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_83a10fdb954ac4","FirstMeasure Order Workflow") ?? "FirstMeasure Order Workflow"),
      kind: 'overview_details',
      surfaces: ['project_modal'],
      regions: ['main'],
      bundles: [...channelsLibBundles, versionedBundle('firstmeasure/order/app.js', '20261110-fm382-no-schedule-action')]
    },
    {
      id: 'project.map',
      package: 'project-map',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_b69161f38dacdf","Overview") ?? "Overview"),
      terminologyKey: 'projects.overview_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('project-map/app.js', '20261207-gp583')]
    },
    // The Overview (GP-503, docs/architecture/project-overview.md): where the project is at a glance, as tiles from a
    // layout (data) the person or their agent can change. project.map stays: a report order places its pins on its map.
    {
      id: 'project.overview',
      package: 'project-overview',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_b69161f38dacdf","Overview") ?? "Overview"),
      terminologyKey: 'projects.overview_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('project-overview/app.js', '20261207-gp583')]
    },
    {
      id: 'project.customer_portal',
      package: 'customer-portal',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_61f3d0db590ab0","Customer Portal") ?? "Customer Portal"),
      terminologyKey: 'customer_portal.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('../platform-qr/platform-qr.js', '20261024-qr-v1'), versionedBundle('customer-portal/project.js', '20261229-gp746h')]
    },
    {
      id: 'project.schedule',
      package: 'project-schedule',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_fc05a804bd034c","Schedule") ?? "Schedule"),
      terminologyKey: 'scheduling.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('project-schedule/panel.js', '20261231-gp775')]
    },
    {
      id: 'project.comms',
      package: 'comms',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_da0c54815d9259","Comms") ?? "Comms"),
      terminologyKey: 'comms.project_tab',
      icon: 'fa-comments',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [versionedBundle('../comms-api/comms-api.js', '20261228-gp745b'), versionedBundle('../window-manager/window-shell.js', '20261116-fm-509-phone-setup'), versionedBundle('../agent-chat/agent-chat.js', '20261002-widget-controls'), versionedBundle('../audio-player/audio-player.js', '20261205-audio-player'), versionedBundle('comms/communications-ui.js', '20261230-gp750'), versionedBundle('comms/phone-tray.js', '20261221-gp694'), versionedBundle('comms/calling-runtime.js', '20261228-gp745'), versionedBundle('comms/phone-modal.js', '20261229-gp746b'), versionedBundle('contacts/contact-types.js', '20261207-gp583'), versionedBundle('comms/workspace.js', '20261229-gp746b'), versionedBundle('comms/project-call-tray.js', '20261123-gp155-call-tray'), versionedBundle('comms/project.js', '20261229-gp745')]
    },
    {
      id: 'project.measurements',
      package: 'measurements',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_fc81637c875032","Reports") ?? "Reports"),
      terminologyKey: 'reports.project_tab',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [...widgetBundles, versionedBundle('measurements/roof-viewer.js', '20261207-gp583'), versionedBundle('measurements/holiday-lights.js', '20261201-gp440'), versionedBundle('measurements/project.js', '20261204-report-file-check')]
    },
    {
      id: 'project.checklists',
      package: 'checklists',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_4890d3d11dc3eb","Checklists") ?? "Checklists"),
      terminologyKey: 'checklists.project_tab',
      icon: 'fa-list-check',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      bundles: [
        versionedBundle('../crew-api/crew-api.js', '20261207-timeclock-edge-cases'),
        latestWriteBundle,
        versionedBundle('checklists/app.js', '20261230-gp781')
      ]
    },
    {
      id: 'portal.scheduling',
      package: 'scheduling',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_4249990706c50e","Scheduling") ?? "Scheduling"),
      terminologyKey: 'scheduling.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'scheduling',
      settingsTabId: 'scheduling',
      // The day window (libraries/day-view) draws a day on the one dashboard renderer.
      bundles: [bookingBundle, versionedBundle('../platform-dashboard/dashboard.js', '20261228-gp745'), versionedBundle('../day-view/day-view.js', '20261231-gp775'), ...schedulingAppBundles]
    },
    {
      id: 'portal.training',
      package: 'training',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_de9da7671834b2","Training") ?? "Training"),
      terminologyKey: 'training.portal_tab',
      icon: 'fa-graduation-cap',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'training',
      order: 58,
      bundles: [
        versionedBundle('../training-api/training-api.js', '20260720-training-v1'),
        versionedBundle('training/app.js', '20260720-training-v1')
      ]
    },
    {
      id: 'portal.training_studio',
      package: 'training-studio',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_2b81e8bab27da3","Training Studio") ?? "Training Studio"),
      terminologyKey: 'training.studio_portal_tab',
      icon: 'fa-chalkboard-user',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'training_studio',
      order: 59,
      bundles: [
        versionedBundle('../training-api/training-api.js', '20260720-training-v1'),
        versionedBundle('training/app.js', '20260720-training-v1'),
        versionedBundle('training/studio.js', '20261207-gp583')
      ]
    },
    {
      // docs/architecture/app-studio.md: where an organization builds its own apps. The apps it publishes are not
      // listed here: libraries/app-host adds each person's own at runtime.
      id: 'portal.app_studio',
      package: 'app-studio',
      title: 'App Studio',
      icon: 'fa-cubes',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'app_studio',
      order: 61,
      placement: 'more',
      placementWithoutAppsMenu: 'sidebar',
      fullBleed: true,
      params: { studioApp: { history: 'push' }, studioThread: { history: 'replace' }, studioPanel: { history: 'replace' } },
      bundles: [
        versionedBundle('app-studio/styles.js', '20261124-app-studio-2'),
        versionedBundle('app-studio/panels.js', '20261201-gp-405'),
        versionedBundle('app-studio/studio.js', '20261204-turn-push')
      ]
    },
    {
      id: 'portal.equipment',
      package: 'equipment',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_2813f320a63b94","Equipment") ?? "Equipment"),
      terminologyKey: 'equipment.portal_tab',
      icon: 'fa-truck-pickup',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'equipment',
      order: 57,
      bundles: [
        versionedBundle('../equipment-api/equipment-api.js', '20261013-functions'),
        versionedBundle('equipment/app.js', '20261230-gp781')
      ]
    },
    {
      // Every company document (GP-69), each opened in the document viewer (the project Documents viewer in a modal;
      // it mounts project.documents itself). In More apps and never pinned by default; without the apps menu it has no
      // place of its own and opens from global search.
      id: 'portal.documents',
      package: 'documents',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_5d7c7ad6033624","Documents") ?? "Documents"),
      icon: 'fa-file-signature',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'documents',
      order: 41,
      placement: 'more',
      placementWithoutAppsMenu: 'settings',
      fullBleed: true,
      // Its categories are views a person can pin to the left column, each the gallery of that one kind (GP-511).
      // Receipts and invoices are Financials' (GP-532).
      // Proposals and reports read the organization's terms when they are listed.
      subviews: [
        { id: 'proposals', get label(){ return globalThis.PlatformTerminology?.get?.('proposals.proposals', 'Proposals') || (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_documents_proposals","Proposals") ?? "Proposals"); }, icon: 'fa-file-signature', route: { documentsKind: 'proposal' } },
        { id: 'reports', get label(){ return globalThis.PlatformTerminology?.get?.('reports.reports', 'Reports') || (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","subview_documents_reports","Reports") ?? "Reports"); }, icon: 'fa-file-lines', route: { documentsKind: 'report' } }
      ],
      bundles: [
        versionedBundle('../documents-api/documents-api.js', '20261229-gp746pres'),
        versionedBundle('../payments-api/payments-api.js', financeRev),
        versionedBundle('../doc-viewer/firstmate-doc-viewer.js', '20261227-gp744b'),
        versionedBundle('documents/company.js', '20261229-gp746j')
      ]
    },
    {
      id: 'portal.financials',
      package: 'financials',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_187b087cb700ce","Financials") ?? "Financials"),
      terminologyKey: 'financials.portal_tab',
      icon: 'fa-chart-line',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'financials',
      order: 52,
      bundles: financeBundles
    },
    {
      id: 'portal.stats',
      package: 'stats',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_bd451534def6c4","Stats") ?? "Stats"),
      terminologyKey: 'stats.portal_tab',
      icon: 'fa-chart-column',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'stats',
      order: 53,
      params: {
        statsView: { history:'push' },
        statsThread: { history:'replace' }
      },
      bundles: [
        versionedBundle('../stats-api/stats-api.js', '20260722-stats-v10'),
        versionedBundle('../platform-dashboard/dashboard.js', '20261228-gp745'),
        versionedBundle('stats/app.js', '20261230-gp781')
      ]
    },
    {
      id: 'portal.payroll',
      package: 'payroll',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_45e0abb75231e4","Payroll") ?? "Payroll"),
      terminologyKey: 'payroll.portal_tab',
      icon: 'fa-money-check-dollar',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'payroll',
      settingsTabId: 'payroll',
      order: 55,
      bundles: [versionedBundle('../payroll-api/payroll-api.js', '20261207-timeclock-edge-cases'), versionedBundle('settings/payroll.js', '20261228-gp743i'), versionedBundle('people/people-kit.js', financeRev), versionedBundle('people/list-page.js', '20261201-gp440'), versionedBundle('people/entity-modal.js', '20261201-gp411-patch'), versionedBundle('payroll/my-pay.js', '20261229-gp743l'), versionedBundle('payroll/core.js', '20261228-gp743h'), versionedBundle('payroll/app.js', '20261228-gp743i'), versionedBundle('payroll/time-claims.js', '20261227-gp743b'), versionedBundle('payroll/journey-map.js', '20261228-gp743c')]
    },
    {
      // docs/architecture/timesheets.md: Payroll's Timesheets view as an app of its own (payroll/app.js registers both).
      id: 'portal.timesheets',
      package: 'timesheets',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","timesheets_title","Timesheets") ?? "Timesheets"),
      icon: 'fa-business-time',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'timesheets',
      order: 54,
      bundles: [versionedBundle('../payroll-api/payroll-api.js', '20261207-timeclock-edge-cases'), versionedBundle('people/people-kit.js', financeRev), versionedBundle('people/list-page.js', '20261201-gp440'), versionedBundle('people/entity-modal.js', '20261201-gp411-patch'), versionedBundle('payroll/my-pay.js', '20261229-gp743l'), versionedBundle('payroll/core.js', '20261228-gp743h'), versionedBundle('payroll/app.js', '20261228-gp743i'), versionedBundle('payroll/time-claims.js', '20261227-gp743b'), versionedBundle('payroll/journey-map.js', '20261228-gp743c')]
    },
    {
      id: 'portal.chat',
      package: 'chat',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_643fa01aa77d59","Communications") ?? "Communications"),
      terminologyKey: 'chat.portal_tab',
      icon: 'fa-inbox',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'chat',
      bundles: [
        versionedBundle('../comms-api/comms-api.js', '20261228-gp745b'),
        bundle('../agents-api/agents-api.js'),
        versionedBundle('../agent-chat/agent-chat.js', '20261002-widget-controls'),
        versionedBundle('../audio-player/audio-player.js', '20261205-audio-player'), versionedBundle('comms/communications-ui.js', '20261230-gp750'),
        versionedBundle('../window-manager/window-shell.js', '20261116-fm-509-phone-setup'),
        versionedBundle('comms/phone-tray.js', '20261221-gp694'), versionedBundle('comms/calling-runtime.js', '20261228-gp745'), versionedBundle('comms/phone-modal.js', '20261229-gp746b'),
        versionedBundle('comms/call-tray.js', '20261228-gp745'),
        versionedBundle('comms/workspace.js', '20261229-gp746b'), versionedBundle('comms/project-call-tray.js', '20261123-gp155-call-tray'),
        versionedBundle('chat/app.js', '20261229-gp745')
      ]
    },
    {
      id: 'portal.channels',
      package: 'channels',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_dc8b4f6c066b30","Channels") ?? "Channels"),
      terminologyKey: 'channels.portal_tab',
      icon: 'fa-comments',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'channels',
      settingsTabId: 'channels',
      order: 44,
      bundles: [
        versionedBundle('../platform-realtime/platform-realtime.js', '20261204-reconnect-jitter'),
        versionedBundle('../channels-api/channels-api.js', '20261206-crew-pinned-notes'),
        versionedBundle('../audio-player/audio-player.js', '20261205-audio-player'), versionedBundle('../audio-notes/audio-notes.js', '20261205-audio-player'),
        versionedBundle('../window-manager/window-manager.js', '20261119-fm621-phone-landscape'),
        versionedBundle('../window-manager/window-shell.js', '20261116-fm-509-phone-setup'),
        versionedBundle('../assistant-api/assistant-api.js', '20261002-agent-persistence-v1'),
        ...widgetBundles, bookingBundle, priorityFieldsBundle, versionedBundle('../platform-assistant/platform-assistant.js', '20261229-gp770'),
        versionedBundle('photos/feed.js', '20261230-gp776e'), ...photoGalleryBundles,
    versionedBundle('../markup/firstmate-markup.js', '20261230-gp776e'),
    versionedBundle('../channels-ui/channels-ui.js', '20261231-gp781'),
    versionedBundle('../project-notes/project-notes.js', '20261207-gp583'),
        versionedBundle('partners/shared-list.js','20261001-sharing-polish-v1'),
        versionedBundle('partners/share-dialog.js','20261001-sharing-polish-v1'),versionedBundle('channels/app.js', '20260930-native-sharing-v2')
      ]
    },
    {
      id: 'portal.assistant',
      terminologyKey: 'assistant.portal_tab',
      package: 'assistant',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_4aaef822b47692","FirstMate Assistant") ?? "FirstMate Assistant"),
      icon: 'fa-wand-magic-sparkles',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'assistant',
      settingsTabId: 'assistant',
      order: 45,
      placement: 'more',
      fullBleed: true,
      bundles: [...widgetBundles, bookingBundle, priorityFieldsBundle, bundle('../assistant-api/assistant-api.js'), bundle('../window-manager/window-manager.js'), versionedBundle('../window-manager/window-shell.js', '20261116-fm-509-phone-setup'), versionedBundle('../platform-assistant/platform-assistant.js', '20261229-gp770')]
    },
    {
      id: 'portal.canvassing',
      package: 'canvassing',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_88f66f0b968bb2","Canvassing") ?? "Canvassing"),
      terminologyKey: 'canvassing.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'canvassing',
      icon: 'fa-map-location-dot',
      order: 55,
      // GP-642: in More apps until someone pins it; its files load when it is first opened.
      placement: 'more',
      fullBleed: true,
      bundles: [
        versionedBundle('../platform-realtime/platform-realtime.js', '20261204-reconnect-jitter'),
        versionedBundle('../window-manager/window-manager.js', '20261119-fm621-phone-landscape'),
        versionedBundle('../canvassing-api/canvassing-api.js', '20261215-ui'),
        versionedBundle('../select-list/select-list.js', '20261118-fm-576'),
        versionedBundle('../phone-input/phone-input.js', '20261118-fm-576'),
        versionedBundle('../vendor/polygon-clipping-0.15.7/polygon-clipping.umd.min.js', '0.15.7'),
        versionedBundle('canvassing/map-layer.js', '20261230-storms'),
        versionedBundle('canvassing/knock-sheet.js', '20261230-storms'),
        versionedBundle('canvassing/territories.js', '20261230-storms'),
        versionedBundle('canvassing/appointment.js', '20261215-ui3'),
        versionedBundle('canvassing/storms.js', '20261230-1'),
        versionedBundle('canvassing/app.js', '20261231-gp750')
      ]
    },
    {
      id: 'portal.feedback',
      terminologyKey: 'feedback.portal_tab',
      package: 'feedback',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_d77e00c8c3f0b8","Feedback") ?? "Feedback"),
      icon: 'fa-star',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'feedback',
      // Fills the app area like every other app: no grey portal inset around it or its welcome (GP-71).
      fullBleed: true,
      params: { feedbackView: { default:'responses', values:['responses','delivery','workflow'], history:'push' } },
      placement: 'more',
      order: 56,
      bundles: [versionedBundle('../insights/firstmate-insights.js', '20260901-insights-v1'), versionedBundle('settings/feedback.js', '20261229-gp746-msg'), versionedBundle('feedback/app.js', '20261222-gp727-assistant-open')]
    },
    {
      // The price book full screen. Its home is Settings > Pricebook; the apps
      // overlay opens it as a page, and it can be pinned to the left column.
      // Without the apps overlay it stays in Settings only.
      id: 'portal.pricebook',
      package: 'pricebook',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","portal_pricebook_title","Pricebook") ?? "Pricebook"),
      terminologyKey: 'pricebook.pricebook',
      icon: 'fa-book',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'pricebook',
      settingsTabId: 'pricebook',
      order: 61,
      placement: 'more',
      placementWithoutAppsMenu: 'settings',
      fullBleed: true,
      dependencies: ['pricebook.bridge'],
      bundles: [versionedBundle('pricebook/app.js', '20261024-full-page-v1')]
    },
    {
      // Automations by pipeline and stage (GP-72). In More apps and never pinned by default; without the apps menu it
      // has no place of its own and opens from Checklist settings' "See Advanced Controls". Only for an organization
      // with its own switch, apps.automations_hub, on (off by default, GP-618).
      id: 'portal.automations_hub',
      package: 'automations-hub',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_a677e3388e9b31","Automations Hub") ?? "Automations Hub"),
      icon: 'fa-diagram-project',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'automations_hub',
      order: 62,
      placement: 'more',
      placementWithoutAppsMenu: 'settings',
      fullBleed: true,
      bundles: [versionedBundle('automations-hub/app.js', '20261207-gp618')]
    },
    {
      id: 'portal.company_settings',
      package: 'settings',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_7d461dc7d355cc","Settings") ?? "Settings"),
      terminologyKey: 'settings.portal_tab',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'company_settings',
      placement: 'settings',
      bundles: [priorityFieldsBundle, versionedBundle('../audio-player/audio-player.js', '20261205-audio-player'), versionedBundle('../custom-fields/firstmate-custom-fields.js', '20261207-gp583'), versionedBundle('../payroll-api/payroll-api.js', '20261207-timeclock-edge-cases'), versionedBundle('../websites-api/websites-api.js', '20260731-domains-v10'), versionedBundle('../domains-api/domains-api.js', '20261116-fm516'), versionedBundle('../insights/firstmate-insights.js', '20260901-insights-v1'), versionedBundle('settings/domains.js', '20261229-gp746h'), versionedBundle('settings/payroll.js', '20261228-gp743i'), versionedBundle('settings/platform-billing.js', '20261229-gp746h'), versionedBundle('../brand-kit/brand-kit.js', '20261228-gp756'), versionedBundle('../comms-api/comms-api.js', '20261228-gp745b'), versionedBundle('comms/communications-ui.js', '20261230-gp750'), versionedBundle('people/people-kit.js', financeRev), versionedBundle('people/list-page.js', '20261201-gp440'), versionedBundle('people/entity-modal.js', '20261201-gp411-patch'), versionedBundle('people/hover-card.js', '20261014-people-v4'), versionedBundle('people/permissions-panel.js', '20261014-people-v5'), versionedBundle('people/app-grid.js', '20261205-gp563'), versionedBundle('people/slots.js', '20261019-people-gaps-v1'), versionedBundle('people/people-data.js', '20261205-gp563'), versionedBundle('people/people-directory.js', '20261019-people-gaps-v1'), versionedBundle('people/fields-panel.js', '20261205-audio-player'), versionedBundle('people/compensation-panel.js', '20261228-gp743g'), versionedBundle('people/pay-sheets-model.js', '20261123-gp162'), versionedBundle('people/pay-sheets-editor.js', '20261123-gp162'), versionedBundle('people/pay-sheets-list.js', '20261019-pay-sheets-v1'), versionedBundle('people/page-kit.js', '20261019-people-gaps-v1'), versionedBundle('people/people-lists.js', '20261201-gp404'), versionedBundle('people/branches.js', '20261201-gp404'), versionedBundle('people/onboarding.js', '20261019-people-gaps-v1'), versionedBundle('people/users-page.js', '20261029-owner-handover-v1'), versionedBundle('people/groups-page.js', '20261019-people-gaps-v1'), versionedBundle('people/departments-page.js', '20261019-people-gaps-v1'), versionedBundle('people/companies-page.js', '20261019-people-gaps-v1'), versionedBundle('people/people-home.js', '20261201-gp404'), versionedBundle('people/people-settings.js', '20261119-gp120'), versionedBundle('materials/settings.js', '20261207-gp624'), versionedBundle('../flows/sms-agreement.js', '20261228-gp745'), versionedBundle('settings/sms-registration.js', '20261229-gp746h'), versionedBundle('../brand-colorize/brand-colorize.js', '20261119-gp118'), versionedBundle('../settings-kit/kit.js', '20261230-gp781'), versionedBundle('settings/company.js', '20261231-gp775')]
    },
    {
      id: 'portal.crew_overview',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","crew_tab_home","Home") ?? "Home"),
      terminologyKey: 'crew.home_portal_tab',
      icon: 'fa-house',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crew_overview',
      presentation: crewPhonePresentation,
      // Fills the app area: no grey portal inset; the crew shell's own padding is all the space (GP-569).
      fullBleed: true,
      order: 10,
      defaultHome: true,
      params: { mode: 'crew', assignedOnly: true },
      bundles: crewBundles
    },
    {
      id: 'portal.crew_schedule',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_fc05a804bd034c","Schedule") ?? "Schedule"),
      terminologyKey: 'scheduling.crew_portal_tab',
      icon: 'fa-calendar-days',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crew_schedule',
      order: 20,
      params: { mode: 'crew', crewMode: true, assignedOnly: true },
      bundles: [...crewBundles, ...schedulingAppBundles]
    },
    {
      id: 'portal.crew_receipts',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_fc54001a0cc000","Receipts") ?? "Receipts"),
      terminologyKey: 'receipts.crew_portal_tab',
      icon: 'fa-receipt',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crew_receipts',
      presentation: crewPhonePresentation,
      fullBleed: true,
      order: 30,
      params: { mode: 'crew' },
      bundles: crewBundles
    },
    {
      // Whoever clocks in from Today has it (registry default_visible_with); hours and approvals only.
      id: 'portal.crew_timesheets',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","cts_tab","Timesheets") ?? "Timesheets"),
      icon: 'fa-business-time',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crew_timesheets',
      presentation: crewPhonePresentation,
      order: 35,
      params: { mode: 'crew', assignedOnly: true },
      bundles: crewBundles
    },
    {
      id: 'portal.crew_payouts',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_685ff0ff145929","Earnings") ?? "Earnings"),
      terminologyKey: 'earnings.crew_portal_tab',
      icon: 'fa-wallet',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'crew_payouts',
      presentation: crewPhonePresentation,
      order: 40,
      params: { mode: 'crew', assignedOnly: true },
      bundles: crewBundles
    },
    {
      id: 'portal.sales_overview',
      package: 'sales',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_23929ba4ba84dd","Today") ?? "Today"),
      terminologyKey: 'sales.today_portal_tab',
      icon: 'fa-house',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'sales_overview',
      order: 10,
      defaultHome: true,
      params: { mode: 'sales' },
      bundles: salesBundles
    },
    {
      id: 'portal.sales_schedule',
      package: 'sales',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_fc05a804bd034c","Schedule") ?? "Schedule"),
      terminologyKey: 'scheduling.sales_portal_tab',
      icon: 'fa-calendar-days',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'sales_schedule',
      order: 20,
      params: { mode: 'sales' },
      bundles: salesBundles
    },
    {
      id: 'portal.sales_earnings',
      package: 'sales',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_685ff0ff145929","Earnings") ?? "Earnings"),
      terminologyKey: 'earnings.sales_portal_tab',
      icon: 'fa-wallet',
      kind: 'portal_tab',
      surfaces: ['portal_tab'],
      portalTabId: 'sales_earnings',
      order: 30,
      params: { mode: 'sales' },
      bundles: salesBundles
    },
    {
      id: 'project.sales_overview',
      terminologyKey: 'sales.overview_tab',
      package: 'sales',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_d8d2e84c5e4d8b","Visit") ?? "Visit"),
      icon: 'fa-house',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 10,
      defaultHome: true,
      presentation: crewProjectPresentation,
      bundles: salesBundles
    },
    {
      id: 'project.crew_overview',
      terminologyKey: 'crew.overview_tab',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_d8d2e84c5e4d8b","Visit") ?? "Visit"),
      icon: 'fa-house',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 10,
      defaultHome: true,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.crew_materials',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_691187e28aba8e","Materials") ?? "Materials"),
      terminologyKey: 'materials.crew_project_tab',
      icon: 'fa-boxes-stacked',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 20,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.crew_payouts',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_685ff0ff145929","Earnings") ?? "Earnings"),
      terminologyKey: 'earnings.crew_project_tab',
      icon: 'fa-wallet',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 30,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.crew_payments',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_5842802f6c8cbb","Payments") ?? "Payments"),
      terminologyKey: 'payments.crew_project_tab',
      icon: 'fa-credit-card',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 40,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.crew_change_orders',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_2ab7cbc52241e3","Change Orders") ?? "Change Orders"),
      terminologyKey: 'change_orders.crew_project_tab',
      icon: 'fa-file-signature',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 50,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.crew_checklists',
      terminologyKey: 'checklists.crew_project_tab',
      package: 'crew',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_4890d3d11dc3eb","Checklists") ?? "Checklists"),
      icon: 'fa-list-check',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 60,
      presentation: crewProjectPresentation,
      bundles: crewBundles
    },
    {
      id: 'project.field_customer',
      terminologyKey: 'contacts.field_customer_tab',
      package: 'field_visit',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_ae8e4953e07d70","Customer") ?? "Customer"),
      icon: 'fa-address-card',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 15,
      visible: true,
      presentation: crewProjectPresentation,
      bundles: crewSignatureBundles
    },
    {
      id: 'project.crew_signatures',
      terminologyKey: 'signatures.crew_project_tab',
      package: 'signatures',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_222066ef57ae0e","Work") ?? "Work"),
      icon: 'fa-diagram-project',
      kind: 'project_modal_app',
      surfaces: ['project_modal'],
      requiresContext: ['project'],
      order: 70,
      visible: true,
      presentation: crewProjectPresentation,
      bundles: crewSignatureBundles
    },
    {
      id: 'billing',
      package: 'billing',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_831d8d28763333","Billing") ?? "Billing"),
      kind: 'modal_app',
      surfaces: ['modal', 'service'],
      bundles: [versionedBundle('billing/app.js', '20261201-gp440')]
    },
    {
      id: 'help',
      package: 'help',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_67b289b34e4ca4","Help") ?? "Help"),
      kind: 'ambient_app',
      surfaces: ['ambient', 'service'],
      bundles: [versionedBundle('help/app.js', '20261026-support-entry-v1')]
    },
    {
      id: 'onboarding.wizard',
      package: 'onboarding',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_c1ae5cde2c02d6","Onboarding Wizard") ?? "Onboarding Wizard"),
      kind: 'modal_app',
      surfaces: ['modal'],
      bundles: [versionedBundle('onboarding/wizard.js', '20261124-gp170')]
    },
    {
      id: 'promo.bonus_upfront_match',
      package: 'promo-inject',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_cb6d983a4aeec4","Credit Bonus Promotion") ?? "Credit Bonus Promotion"),
      kind: 'ambient_app',
      surfaces: ['ambient', 'modal'],
      bundles: [bundle('promo-inject/app.js')]
    },
    {
      id: 'referrals',
      package: 'referrals',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_e6531c84500a50","Referrals") ?? "Referrals"),
      kind: 'ambient_app',
      surfaces: ['ambient', 'modal'],
      bundles: [bundle('referrals/app.js')]
    },
    {
      id: 'pricebook.bridge',
      package: 'pricebook',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_e0ddf988d08b23","Pricebook Bridge") ?? "Pricebook Bridge"),
      kind: 'service',
      surfaces: ['service'],
      bundles: [bundle('pricebook/bridge.js')]
    },
    {
      id: 'tutorial',
      package: 'tutorial',
      title: (globalThis.PlatformLanguage?.text("firstmate-apps-manifest","m_f0cd67d228d884","Tutorial") ?? "Tutorial"),
      kind: 'ambient_app',
      surfaces: ['ambient'],
      bundles: [bundle('tutorial/app.js')],
      enabled: false
    }
  ];

  const noopHandle = { destroy(){} };
  const moduleMount = (moduleName, openMethod = 'open') => (context = {}) => {
    const module = window.Portal?.modules?.[moduleName];
    if (module && typeof module[openMethod] === 'function') {
      module[openMethod](context.params || context);
    }
    return {
      destroy(){
        if (module && typeof module.close === 'function') module.close();
      }
    };
  };

  const initialAppDefinitions = {
    'portal.partners': { visible:true, icon:'fa-handshake', order:12 },
    'portal.feedback': { visible:true, fullBleed:true },
    'portal.photos_feed': { visible:true, fullBleed:true, icon:'fa-images', order:12 },
    // GP-642: listed (and offered) before its files load; canvassing/app.js registers the same definition with its mount.
    'portal.canvassing': { visible:true, fullBleed:true, icon:'fa-map-location-dot', order:55 },
    'project.feedback': { visible:true },
    'project.overview': { visible:true, icon:'fa-gauge-high', order:10 },
    // Listed before its bundle loads; the bundle loads when the tab first opens.
    'portal.crm': { visible:true, fullBleed:true },
    'portal.app_studio': { visible:true, fullBleed:true },
    'portal.pricebook': { visible:true, fullBleed:true },
    'portal.automations_hub': { visible:true, fullBleed:true },
    'portal.documents': { visible:true, fullBleed:true },
    // Apps whose files wait until they are opened (libraries/app-runtime/lazy-files.json): what the shell shows of
    // them before that is declared here, exactly as their own file registers it.
    'documents.studio': { visible:true, fullBleed:true, order:58 },
    'portal.stats': { visible:true, fullBleed:true },
    'portal.training': { visible:undefined, fullBleed:true, tabId:'training' },
    'portal.training_studio': { visible:undefined, fullBleed:true, tabId:'training_studio' },
    'portal.equipment': { visible:undefined, fullBleed:true, tabId:'equipment' },
    'project.documents': { order:26, panelHtml:'<div data-fmdx-panel style="height:100%"></div>' },
    'portal.assistant': {
      visible:true,
      mount(context){
        const panel = context.roots?.main || context.root;
        if (panel) panel.innerHTML = '';
        return { destroy(){} };
      },
      onShow(){ window.PlatformAssistant?.openFull?.(); },
      onHide(){ window.PlatformAssistant?.dockIfFull?.(); }
    },
    'project.request': { mount: moduleMount('request') },
    billing: { mount: moduleMount('billing') },
    'onboarding.wizard': { mount: moduleMount('onboarding_wizard', 'show') },
    help: { mount: () => noopHandle },
    'promo.bonus_upfront_match': { mount: () => noopHandle },
    referrals: { mount: () => noopHandle },
    'pricebook.bridge': { mount: () => noopHandle }
  };

  // A parameter with `about` is a place the assistant can take someone to (docs/architecture/agent-navigation.md
  // "Places inside an app"): what it opens and what its value is, in plain words.
  const nestedRouteParams = {
    projects: {
      projectView:{ default:'stages', values:['stages','tiles','list','map','drafts'], history:'push' },
      projectBoard:{ history:'push' }
    },
    contacts: { contact:{ history:'push' }, contactView:{ default:'list', values:['tiles','list'], history:'replace' }, contactsWorkspace:{ values:['import','settings'], history:'push' }, contactsSettingsView:{ values:['import','history','settings','tags','preferences'], history:'push' } },
    photos: { photo:{ history:'push' }, photoScope:{ history:'replace' }, photosView:{ history:'push', apps:['portal.photos_feed'], about:'the view: photos, activity (what happened) or team (posts), or a saved view of them by its view_id' }, user:{ history:'push', apps:['portal.photos_feed'], who:'user', about:'only this person: their photos, or with photosView activity what they did; their name or user id' }, photosFind:{ history:'push', apps:['portal.photos_feed'], about:'only what its search finds: a job, a customer, a tag or what is in the picture' }, photosWhen:{ history:'push', apps:['portal.photos_feed'], values:['day','week','month','quarter'], about:'only the last day, 7 days, 30 days or 90 days' }, photosKind:{ history:'push', apps:['portal.photos_feed'], values:['photo','video'], about:'only photos or only videos' }, feedPost:{ history:'push', apps:['portal.photos_feed'] } },
    proposals: { proposal:{ history:'push' }, proposalProject:{ history:'push', apps:['portal.proposals'] }, proposalMode:{ default:'list', values:['list','builder','edit','send'], history:'push' } },
    scheduling: { scheduleView:{ default:'week', values:['day','4day','week','month','team','jobs','calendar','appointment_schedule','gantt'], history:'push', about:'how the schedule is shown: day, 4day, week and month are the calendar, team has a row per person or crew, jobs is the Timeline with a row per job (the other values are old names)' }, date:{ history:'replace', about:'the day it is on, YYYY-MM-DD' }, day:{ history:'push' }, scheduleType:{ history:'push' }, scheduleGroup:{ history:'replace' }, scheduleResource:{ history:'replace' } },
    // GP-564: Crew's Schedule tab is the Scheduling calendar in its crew mode and routes like it (no Routing, Timeline or filters).
    // One schema per parameter name: it lists every tab's values (the Crew tab itself offers only the calendar ones).
    crew: { scheduleView:{ default:'week', values:['day','4day','week','month','team','jobs','calendar','appointment_schedule','gantt'], history:'push', apps:['portal.crew_schedule'] }, date:{ history:'replace', apps:['portal.crew_schedule'] }, day:{ history:'push', apps:['portal.crew_schedule'] } },
    sales: { salesScheduleView:{ default:'week', values:['list','day','4day','week','month'], history:'push', apps:['portal.sales_schedule'] }, salesScheduleDate:{ history:'replace', apps:['portal.sales_schedule'] } },
    training: { trainingTab:{ default:'home', values:['home','decks','quizzes'], history:'push', apps:['portal.training'] }, course:{ history:'push', apps:['portal.training'] }, lesson:{ history:'push', apps:['portal.training'] } },
    equipment: { equipmentView:{ default:'fleet', values:['fleet','timeline','maintenance','utilization','settings'], history:'push' }, equipmentItem:{ history:'push' }, equipmentType:{ history:'replace' }, equipmentCategory:{ history:'replace' }, equipmentStatus:{ history:'replace' } },
    payroll: { payrollView:{ default:'upcoming', values:['upcoming','review','timesheets','payees','history','exports','approvals','mine','settings'], history:'push', about:'the part of Payroll: upcoming is Pay runs, payees is People, timesheets, mine is My pay, review is Needs attention, exports is Export, settings is Payroll settings (say what to open there with settingsEntity)' }, payrollRun:{ history:'push', about:'a pay run, under upcoming: its pay date (YYYY-MM-DD), its id, or <schedule id>~<pay date> when two are paid that day' }, payrollWhy:{ history:'push', who:'payee', about:'one person, why they are paid what they are: their name, or <payee type>:<payee id>, under payees' }, payrollWhyTab:{ history:'replace' }, payrollPeriod:{ history:'replace', about:'the days People is about (what each person earned and was paid then), under payees: a month 2026-12, a quarter 2026-Q4, a year 2026, or a first and last day 2026-12-21~2026-12-27; left out it is this month' }, payrollWeek:{ history:'replace', about:'the week Timesheets shows: the date of its Monday' }, payrollPerson:{ history:'push', who:'user', about:'whose hours are open in Timesheets: their name or user id, then ~<date> for one day' }, settingsEntity:{ history:'push', about:'what Payroll settings opens at, with payrollView settings: who (who is paid what), plans (pay plans, rules, how groups share), days (pay schedules, and whether pay runs need approval), hours (overtime, forgotten clock-outs), or one thing: pay:<payee or role type>:<id>, plan:<id>, rule:<id>, split:<id>, schedule:<id>' } },
    // The same places in the Timesheets app (payroll/app.js).
    timesheets: { payrollWhy:{ history:'push' }, payrollWhyTab:{ history:'replace' }, payrollWeek:{ history:'replace', about:'the week it shows: the date of its Monday' }, payrollPerson:{ history:'push', who:'user', about:'whose hours are open: their name or user id, then ~<date> for one day' } },
    chat: { callQueue:{ history:'push' },callIndex:{ history:'replace' },callStep:{ history:'replace' },chatConversation:{ history:'push', about:'one conversation, by its conversation_id' },chatFilter:{history:'replace',about:'which conversations: a comms_view entry of the config library',values:['inbox','needs_reply','mine','unassigned','missed_calls','calls','upcoming','snoozed','closed','open','unclaimed']},chatChannel:{history:'replace',values:['all','email','sms','call','webchat']} },
    channels: { channel:{ history:'push' }, channelThread:{ history:'replace' }, channelMessage:{ history:'replace' }, channelsView:{ default:'channel', values:['channel','saved','search'], history:'replace' } },
    canvassing: { door:{ history:'push' }, door_list:{ history:'push' }, storm:{ history:'replace', about:'a storm by its day (YYYY-MM-DD): its hail on the map and the doors it hit' } },
    settings: { sub:{ history:'push' }, settingsView:{ history:'push' }, settingsEntity:{ history:'push' }, scopeTemplateView:{ default:'details', values:['details','boards','scheduling','developer','automations','todos','checklists','documents','materials','events','notifications','communications','resources','fields','calls','transitions','workflows','portal','payments','other','assistant'], history:'push' }, scopeArtifact:{ history:'replace' }, scopeArtifactFilter:{ default:'all', values:['all','conditional','inactive'], history:'replace' }, scopeAutomation:{ history:'push' }, scopeEventFocus:{ history:'push' }, scopeEventFilter:{ default:'all', values:['all','connected','unused','actions','documents','todos','events','materials','checklists','notifications'], history:'replace' }, previewMode:{ history:'replace' }, terminologyQuery:{ history:'replace' }, terminologySection:{ history:'replace' }, terminologyStatus:{ history:'replace' }, workflow:{ history:'push' }, workflow_step:{ history:'push' } },
    // Financials in a project (GP-750). moneyView and receipt are links made before it: read once and rewritten (finance/app.js).
    money: { financeList:{ history:'push', about:'the list: all, in or out' }, financeRecord:{ history:'push', about:'one record: its type and id, like invoice:inv_1' }, financeNew:{ history:'push', values:financeForms, about:'a form to fill in. payment, invoice, statement, bill, expense and receipt make a new record; the others are about the record in financeRecord' }, moneyView:{ history:'replace' }, receipt:{ history:'replace' } },
    documents: { doc:{ history:'push' }, documentsKind:{ values:['proposal','report'], history:'push' } },
    financials: {
      financeView:{ default:'overview', values:['overview','in','out','jobs'], history:'push', about:'the part of Financials: overview, in is Money in, out is Money out, jobs is profit per project' },
      financeList:{ history:'push', about:'the list in it: open, overdue, to_invoice, financing, payments, payouts, disputes or all in Money in; to_pay, receipts, expenses or all in Money out; open, loss, closed or all in Jobs, where loss is the jobs losing money' },
      financeRecord:{ history:'push', about:'one record: its type and id, like invoice:inv_1' }, financeNew:{ history:'push', values:financeForms, about:'a form to fill in. payment, invoice, statement, bill, expense and receipt make a new record; the others are about the record in financeRecord' },
      financeFind:{ history:'replace', about:'words the list is searched for' }, financePeriod:{ history:'replace', about:'the days the list covers: month, last_month, quarter, year, last_year, or two dates as 2026-11-01..2026-11-30' }, financeSort:{ history:'replace', about:'the order of the list, when it is not its own' },
      financialView:{ history:'replace' }, invoice:{ history:'replace' }, receipt:{ history:'replace' }
    },
    docs: { document:{ history:'push' }, documentView:{ default:'tiles', values:['tiles','list'], history:'replace' }, documentFolder:{ history:'push' } },
    materials: { materialList:{ history:'push' }, materialSection:{ default:'all', history:'replace' } },
    measurements: { reportView:{ default:'model', history:'push' } },
    checklists: { checklistView:{ history:'push' } },
    'customer-portal': { customerPortalView:{ default:'overview', values:['overview','media'], history:'push' } },
    comms: { commsView:{ history:'replace', about:'which conversations: a channel (email, sms, chat) or a comms_view entry of the config library', values:['inbox','email','sms','chat','calls','needs_reply','mine','missed_calls','upcoming','snoozed','closed','overview'] }, commsConversation:{ history:'replace' } },
    'project-schedule': { projectScheduleView:{ default:'month', history:'push' }, projectScheduleTarget:{ default:'production', history:'push' } }
  };

  function routeDefinition(app){
    const params = {};
    Object.entries(nestedRouteParams[app.package] || {}).forEach(([key, definition]) => {
      const allowedApps = Array.isArray(definition?.apps) ? definition.apps : [];
      if (allowedApps.length && !allowedApps.includes(app.id)) return;
      const { apps: _apps, ...schema } = definition || {};
      params[key] = schema;
    });
    // A few app definitions keep their route schemas beside mount params. Only
    // schema-shaped entries participate; ordinary values such as mode do not.
    Object.entries(app.params || {}).forEach(([key, definition]) => {
      if (!definition || typeof definition !== 'object' || !definition.history) return;
      params[key] = { ...definition };
    });
    if (app.kind === 'portal_tab') params.tab = { default:app.portalTabId, history:'push' };
    if (app.kind === 'project_modal_app') {
      params.project = { history:'push' };
      params.projectTab = { default:String(app.id || '').replace(/^project\./, ''), history:'push' };
    }
    if (app.kind === 'modal_app') params.modal = { default:app.id, history:'push' };
    return { parent:app.kind === 'project_modal_app' ? 'project' : (app.kind === 'portal_tab' ? 'portal' : ''), params };
  }

  // Org-level capability gating: each app id maps to the capability-registry
  // node that turns it off (public/v1/platform/capability_defs.ts). The
  // runtime hides the app when the capability resolves off; unmapped apps
  // (shell, help, onboarding) are ungated. Add a mapping here when you add a
  // manifest entry that belongs to a flaggable app.
  const appCapabilities = {
    'portal.partners': 'platform.collaboration',
    'portal.viewer': 'apps.projects',
    'portal.contacts': 'platform.contacts',
    'portal.photos_feed': 'platform.photos_feed',
    'portal.proposals': 'platform.proposals',
    'project.photos': 'platform.project_photos',
    'project.proposal': 'platform.proposals',
    // project.docs is the consolidated documents tab: it shows when EITHER
    // platform.project_docs OR platform.documents is on, so its gate lives in
    // the app's own enabled predicate (apps/docs/project.js) instead of a
    // single capability key here.
    'project.documents': 'platform.documents',
    'documents.studio': 'documents.templates_studio',
    'project.materials': 'platform.materials',
    'project.money': 'platform.money',
    'project.map': 'apps.project_map',
    'project.overview': 'apps.project_map',
    'project.customer_portal': 'platform.customer_portal',
    'project.schedule': 'platform.scheduling',
    'project.comms': 'apps.comms',
    'project.measurements': 'apps.firstmeasure',
    'project.checklists': 'apps.checklists',
    'firstmeasure.order': 'firstmeasure.report_orders',
    'portal.scheduling': 'platform.scheduling',
    'portal.training': 'apps.training',
    'portal.training_studio': 'training.studio',
    'portal.app_studio': 'apps.studio',
    'portal.equipment': 'apps.equipment',
    'portal.financials': 'money.profitability',
    'portal.documents': 'platform.documents',
    'portal.stats': 'apps.stats',
    'portal.payroll': 'apps.payroll',
    'portal.feedback': 'apps.feedback',
    'portal.pricebook': 'platform.pricebook',
    'portal.automations_hub': 'apps.automations_hub',
    'portal.crm': 'apps.crm',
    // The one inbox: shown when the comms hub is on, or website chat alone (alsoShownBy below).
    'portal.chat': 'apps.comms',
    'portal.channels': 'apps.channels',
    'portal.assistant': 'apps.assistant',
    'portal.canvassing': 'canvassing.app',
    'portal.sales_overview': 'apps.sales',
    'portal.sales_schedule': 'apps.sales',
    'portal.sales_earnings': 'payroll.self_service_earnings',
    'project.sales_overview': 'apps.sales',
    'portal.crew_overview': 'apps.crew',
    'portal.crew_schedule': 'apps.crew',
    'portal.crew_receipts': 'crew.receipts',
    'portal.crew_timesheets': 'crew.time_clock',
    'portal.crew_payouts': 'payroll.self_service_earnings',
    'project.crew_overview': 'apps.crew',
    'project.crew_materials': 'platform.materials',
    'project.crew_payouts': 'payroll.self_service_earnings',
    'project.crew_payments': 'crew.field_payments',
    'project.crew_change_orders': 'crew.change_orders',
    'project.crew_checklists': 'apps.checklists',
    billing: 'apps.billing',
    'promo.bonus_upfront_match': 'firstmeasure.bonus_upfront_match',
    referrals: 'apps.referrals'
  };

  // Another switch that shows the app by itself.
  const alsoShownBy = { 'portal.chat': ['apps.live_chat'] };

  apps.forEach((app) => {
    app.bundles = [versionedBundle('../app-runtime/app-chrome.js', '20261229-gp745'), ...(app.bundles || [])];
    // Slots (docs/architecture/slots.md): the condition contract, resolveSlot and AppSlots load before app bundles.
    app.bundles = [versionedBundle('../conditions/conditions.js', '20261127-slots'), versionedBundle('../app-runtime/slot-resolve.js', '20261127-slots'), versionedBundle('../app-runtime/app-slots.js', '20261229-gp746g'), ...(app.bundles || [])];
    app.bundles = [versionedBundle('../date-time-picker/date-time-picker.js', '20260930-scheduling-qa-v2'), ...(app.bundles || [])];
    const capability = appCapabilities[app.id];
    if (capability) app.access = { ...(app.access || {}), capability, ...(alsoShownBy[app.id] ? { capability_any: alsoShownBy[app.id] } : {}) };
    app.route = app.route || routeDefinition(app);
    runtime.registerManifest(app);
    runtime.registerApp({
      ...app,
      visible: false,
      ...(initialAppDefinitions[app.id] || {})
    });
  });

  window.FirstMateAppsManifest = {
    version: 1,
    apps: apps.map((app) => ({ ...app, bundles: [...(app.bundles || [])] }))
  };
})();
