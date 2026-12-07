/* public/libraries/apps/materials/settings.js
 * Operations settings (GP-15; it was Materials settings): one set of sub-tabs for the organization-wide Operations
 * settings, shown in two places with one implementation:
 *   open(options)               the gear at the top right of a project's Operations tab: every sub-tab, the one view of
 *                               everything that affects Operations, in the shared settings window (AppChrome.settingsModal,
 *                               GP-624)
 *   mountInline(host, options)  Settings › Material calculations (settings/company.js): only the sub-tabs that have no
 *                               Settings page of their own (GP-73). The price book and its suppliers are Settings ›
 *                               Pricebook, crews are People › Groups, and equipment is the Equipment app.
 * Each sub-tab mounts the panel the Settings app already uses, so there is one editor per setting:
 *   Price book           FirstMatePricebook.mount (material costs and the optional labor prices are price book items)
 *   Suppliers            FirstMateSupplierSettings.mount (settings/suppliers.js): the suppliers as a list, then one
 *                        supplier with its products and costs, ordering and delivery, and details (GP-246)
 *   Calculations         FirstMateMeasurementDefaults.mount (settings/measurement-defaults.js)
 *   Resource categories  the Materials tab's own category writers, handed in by project.js; in Settings, the same
 *                        resource type writers (MaterialsAPI.resourceTypes) for the organization
 *   Equipment            the Equipment tab itself (portal.equipment through FirstMateEmbeddableApps, its route kept
 *                        to itself), while the organization has the Equipment app on and the person may see the fleet
 *   Crews and            who does the work (GP-28): the crews and subcontractors, what each does, who is on a crew and
 *   Subcontractors       how each is paid, as the workforce setup (operations.workforce.setup) saved them
 *                        (workforce-setup.status); its button plays that setup again over this window
 * Suppliers, Equipment and Crews and Subcontractors each have a setup (GP-73). In the modal, until the organization has
 * done it (operations.setup.status, the same checklist as Operations' setup cards), the sub-tab plays its setup the
 * first time it is opened and offers it again after; once it is done the sub-tab is its settings page. The price book
 * plays the price book setup (materials.pricebook_setup.roofing) once, the first time it is opened while that setup is
 * still to do, and is its settings page after, finished or skipped (GP-230: Operations' own setup sets no prices).
 * These are the Materials app's settings: with the app off (platform.materials) there are none, so Settings has no
 * Material calculations section (FM-394: Calculations alone showed it to FirstMeasure organizations without the app;
 * they keep it in Settings › Reports). With the app on, a sub-tab shows only when the organization has its feature on
 * and the person holds the permission its server routes require; the checks match Settings. Resource categories is
 * also an organization switch (materials.resource_categories). No configuration is ever checked.
 * With the assistant (apps.assistant), both places are an agentic flow (GP-375; docs/architecture/flows.md, "Agentic
 * flows"): the one player, libraries/flows/agentic.js, plays `flow_template/operations_settings` (config library, about
 * no record: the organization's conversation), whose one host widget, `settings`, is the sub-tabs and their panes. So
 * the agent and its look are every agentic workflow's: on a desktop the conversation on the right; on a phone one chat
 * with the settings as its one pane (the header's chat / pane toggle, a mini chat under it), the back arrow and title,
 * the keyboard guard, and the project window's footer bar stepping aside. Without the assistant the sub-tabs stand alone.
 */
(function(root){
  'use strict';

  const scriptSrc = document.currentScript?.src || `${location.origin}/libraries/apps/materials/settings.js`;
  const suppliersUrl = new URL('../settings/suppliers.js?v=20261125-gp246', scriptSrc).href;
  const defaultsUrl = new URL('../settings/measurement-defaults.js?v=20261128-gp310', scriptSrc).href;
  // The agentic flow player (GP-375), the version the assistant loads (platform-assistant.js agenticScriptUrl).
  const agenticUrl = new URL('../../flows/agentic.js?v=20261201-gp440', scriptSrc).href;
  const FLOW_ID = 'operations_settings';
  const t = (key, fallback) => root.PlatformLanguage?.text?.('materials', key, fallback) ?? fallback;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const term = (key, fallback) => root.Portal?.terminology?.get?.(key, fallback) || fallback;
  const reducedMotion = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // Permission and organization feature checks, the same ones Settings uses for these panels.
  const perm = (key) => root.Portal?.util?.hasPerm?.(key) === true;
  function flag(group, name, fallback = false){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return fallback;
    return flags.has?.(group, name) === true || flags.value?.(group, name, fallback) === true;
  }

  // `settings`: also a sub-tab of Settings › Material calculations; the others are only in the Operations modal (GP-73).
  // `setup`: the setup the sub-tab plays until it is done (its key in operations.setup.status, the guide that plays);
  // `once`: no key, it plays only while the guide itself is still to do, and the settings page shows after it either way.
  const SECTIONS = [
    { id:'pricebook', icon:'fa-book',
      label:() => term('pricebook.pricebook', t('materials_settings_tab_pricebook', 'Price book')),
      tip:() => t('materials_settings_tip_pricebook', 'Material costs and the optional labor prices, shared by every project'),
      // Settings › Pricebook: manage_company_settings and platform.pricebook.
      allowed:() => perm('manage_company_settings') && flag('platform', 'pricebook'),
      // The price book setup, apart from Operations' scope of work (GP-230): it plays the first time the price book is
      // opened here, and its own progress (finished or skipped) is what makes it the first time.
      setup:{ guide:'materials.pricebook_setup.roofing', once:true },
      mount:mountPricebook },
    { id:'suppliers', icon:'fa-truck',
      label:() => t('materials_settings_tab_suppliers', 'Suppliers'),
      tip:() => t('materials_settings_tip_suppliers', 'Who provides your materials, what each supplier carries and at what price, and their delivery fees'),
      // Settings › Pricebook › Suppliers; supplier writes need manage_company_settings. Its catalogue is price book items.
      allowed:() => perm('manage_company_settings') && flag('platform', 'pricebook'),
      // GP-575: it opens the supplier setup's launch point (the agentic setup by default) in a window of its own.
      setup:{ status:'suppliers', guide:'operations.suppliers.setup', icon:'fa-truck', open:(signal) => root.FirstMateSupplierColumns?.openSetup?.({ signal }) || null,
        title:() => t('materials_settings_setup_suppliers', 'Set up your suppliers'),
        body:() => t('materials_settings_setup_suppliers_body', 'Choose who supplies your materials and add their costs. Once they are set up, this is where you change them.') },
      mount:mountSuppliers },
    { id:'calculations', icon:'fa-calculator',
      label:() => t('materials_settings_tab_calculations', 'Calculations'),
      tip:() => t('materials_settings_tip_calculations', 'How a project’s materials and labor are worked out from its measurement report when no document defines them'),
      // Settings › Reports › Default materials and labor (manage_report_settings, apps.firstmeasure); the
      // measurement-defaults routes also require manage_company_settings.
      allowed:() => perm('manage_report_settings') && perm('manage_company_settings') && flag('apps', 'firstmeasure'),
      settings:true,
      mount:mountDefaults },
    { id:'categories', icon:'fa-layer-group',
      label:() => t('materials_settings_tab_categories', 'Resource categories'),
      tip:() => t('materials_settings_tip_categories', 'The columns on every project’s Materials tab: their names, icons, colors and where their lines come from'),
      // Resource type writes need manage_projects; the Materials app is platform.materials. The organization switch
      // materials.resource_categories (on by default) turns the sub-tab off. A project hands in its own writers; Settings
      // uses the organization's.
      allowed:(options) => perm('manage_projects') && flag('platform', 'materials') && flag('materials', 'resource_categories', true) && (!!options?.categories || options?.surface === 'settings'),
      settings:true,
      mount:mountCategories },
    { id:'equipment', icon:'fa-truck-pickup',
      label:() => term('equipment.portal_tab', t('materials_settings_tab_equipment', 'Equipment')),
      tip:() => t('materials_settings_tip_equipment', 'Your fleet, its types and the facilities it is kept at'),
      // The Equipment tab's own checks: the app on (apps.equipment) and a permission its fleet routes accept.
      allowed:() => flag('apps', 'equipment') && ['equipment.view', 'equipment.manage', 'equipment.service', 'manage_company_settings'].some(perm) && typeof root.FirstMateEmbeddableApps?.mount === 'function',
      // The Operations tab's own equipment setup: it turns the Equipment app on if it was only offered (FM-619).
      setup:{ status:'equipment', guide:'operations.equipment.setup', icon:'fa-truck-pickup',
        title:() => t('materials_settings_setup_equipment', 'Set up your equipment'),
        body:() => t('materials_settings_setup_equipment_body', 'Add the equipment you use and where it is kept. Once it is set up, this is where you manage it.') },
      mount:mountEquipment },
    { id:'workforce', icon:'fa-users',
      // Both kinds of who does the work (GP-73); People › Groups keeps the groups themselves.
      label:() => term('workforce.settings_tab', t('materials_settings_tab_workforce', 'Crews and Subcontractors')),
      tip:() => t('materials_settings_tip_workforce', 'Who does the work: your crews and subcontractors, what each does and how you pay them'),
      // The setup's own checks: company settings and the Materials app; the workforce app is turned on by the setup's
      // start action, which needs a project, so without one it shows only where the app is already on.
      allowed:(options) => perm('manage_company_settings') && flag('platform', 'materials') && (flag('apps', 'crew') || !!options?.projectId) && !!root.PlatformAPI?.publication?.read,
      setup:{ status:'workforce', guide:'operations.workforce.setup', icon:'fa-users', before:startWorkforce,
        title:() => t('materials_settings_workforce_start', 'Set up who does the work'),
        body:() => t('materials_settings_setup_workforce_body', 'Add your crews and subcontractors, what each one does and how you pay them. Once they are set up, this is where you see and change them.') },
      mount:mountWorkforce }
  ];

  function sections(options = {}){
    if (!flag('platform', 'materials')) return [];
    const settings = options.surface === 'settings';
    return SECTIONS.filter((section) => { try { return (!settings || section.settings === true) && section.allowed(options); } catch (error) { return false; } }).map((section) => section.id);
  }

  function loadScript(url, ready){
    if (ready()) return Promise.resolve();
    root.__fmMaterialsSettingsScripts = root.__fmMaterialsSettingsScripts || new Map();
    const scripts = root.__fmMaterialsSettingsScripts;
    if (!scripts.has(url)) {
      scripts.set(url, new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.onload = () => resolve();
        script.onerror = () => { scripts.delete(url); reject(new Error('The script could not load.')); };
        document.head.append(script);
      }));
    }
    return scripts.get(url);
  }

  function injectStyles(){
    if (document.getElementById('fm-materials-settings-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-materials-settings-style';
    style.textContent = `
      .mts-overlay{position:fixed;inset:0;z-index:2147483300;display:flex;padding:20px;box-sizing:border-box;background:rgba(15,23,42,.42);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .22s ease}
      .mts-overlay.is-open{opacity:1}.mts-overlay.is-closing{opacity:0;transition-duration:.18s}
      /* The font is the rest of the portal's (fonts.css on each element): forcing the body's family here gave the
         system font, as the body's Inter is never loaded (GP-15). */
      .mts-overlay,.mts-shell{color:#101828}
      .mts-shell{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;background:#fff;box-sizing:border-box}
      .mts-modal{flex:1;width:100%;height:100%;border:1px solid rgba(15,23,42,.08);border-radius:16px;box-shadow:0 40px 120px rgba(15,23,42,.32),0 2px 6px rgba(15,23,42,.06);overflow:hidden;transform:translateY(10px) scale(.975);opacity:0;transition:transform .32s cubic-bezier(.2,.8,.25,1),opacity .24s ease}
      .mts-overlay.is-open .mts-modal{transform:none;opacity:1}.mts-overlay.is-closing .mts-modal{transform:translateY(6px) scale(.98);opacity:0;transition-duration:.18s}
      .mts-shell.is-inline{border:1px solid #e4e7ec;border-radius:14px;overflow:hidden;height:calc(var(--fm-visual-vh,100vh) - 150px);min-height:600px}
      .mts-head{flex:0 0 auto;display:flex;align-items:center;gap:12px;min-height:58px;padding:10px 12px 10px 16px;border-bottom:1px solid #eaecf0;background:linear-gradient(180deg,#fff,#fbfcfd);box-sizing:border-box}
      .mts-mark{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025))}
      .mts-head h2{flex:none;margin:0;font-size:15px;font-weight:700;letter-spacing:-.01em;color:#101828;white-space:nowrap}
      .mts-tabs{position:relative;flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:2px;padding:3px;margin-left:6px;border-radius:12px;background:#f2f4f7;overflow-x:auto;scrollbar-width:none}.mts-tabs::-webkit-scrollbar{display:none}
      .mts-shell.is-inline .mts-tabs{margin-left:0}
      /* In the shared settings window (GP-624): the body is the sub-tabs (and the agent) edge to edge. */
      .fm-settings-modal-body.mts-window{display:flex;flex-direction:column;padding:0;overflow:hidden}
      .mts-shell.is-framed{flex:1;min-height:0}.mts-shell.is-framed .mts-tabs{margin-left:0}
      .mts-host.is-framed{flex:1;height:auto;min-height:0;border:0;border-radius:0}
      .mts-tab{position:relative;z-index:1;flex:none;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 14px;border:0;border-radius:9px;background:transparent;color:#475467;font-size:12.5px;font-weight:600;white-space:nowrap;cursor:pointer;transition:color .2s ease}
      .mts-shell.is-inline .mts-tab{height:34px;font-size:13px;padding:0 16px}
      .mts-tab:hover{color:#101828}.mts-tab[aria-selected="true"]{color:#101828}.mts-tab i{font-size:12px;width:14px;text-align:center;color:#98a2b3;transition:color .2s ease}.mts-tab[aria-selected="true"] i{color:var(--primary-readable,var(--primary,#d93025))}
      .mts-tab:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      .mts-ink{position:absolute;z-index:0;top:3px;left:0;height:calc(100% - 6px);width:0;border-radius:9px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.1),0 1px 2px rgba(16,24,40,.06);transition:transform .32s cubic-bezier(.2,.8,.25,1),width .32s cubic-bezier(.2,.8,.25,1);pointer-events:none}
      .mts-head-end{margin-left:auto;display:flex;align-items:center;gap:8px}
      .mts-close{flex:none;width:34px;height:34px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#475467;cursor:pointer;transition:background .15s ease,transform .15s ease}.mts-close:hover{background:#f2f4f7}.mts-close:active{transform:scale(.94)}
      .mts-body{position:relative;flex:1;min-height:0;display:flex;background:#f8fafc}
      .mts-panes{position:relative;flex:1;min-width:0;min-height:0;height:100%}
      /* With the agent (GP-375): the sub-tabs are the agentic flow's settings widget, filling its side as a card (on a
         phone, the whole pane); the player draws the header, the conversation and the phone layout. */
      .mts-shell.is-widget{position:absolute;inset:0 0 16px 24px;border:1px solid #eaecf0;border-radius:14px;overflow:hidden}
      .mts-shell.is-widget .mts-head{min-height:52px;padding:8px 10px}
      .mts-shell.is-widget .mts-tabs{margin-left:0}
      .fmaf[data-flow="${FLOW_ID}"] .fmaf-pane[data-fmaf-pane="settings"]{padding:0;overflow:hidden}
      .fmaf[data-flow="${FLOW_ID}"] .fmaf-chips{display:none}
      .fmaf.is-phone[data-flow="${FLOW_ID}"] .mts-shell.is-widget{inset:0;border:0;border-radius:0}
      /* On a phone the settings open as the pane at once, over a conversation too short to scroll: it sits at the bottom,
         so the mini chat under the pane shows the newest reply and its answers, not the empty top. */
      .fmaf.is-phone[data-flow="${FLOW_ID}"][data-view=pane] [data-fma="msgs"]>:first-child{margin-top:auto}
      /* Settings › Material calculations: the flow in the page, under the page's own heading, so no title or close. */
      .mts-host{border:1px solid #e4e7ec;border-radius:14px;overflow:hidden;display:flex;height:calc(var(--fm-visual-vh,100vh) - 150px);min-height:600px}
      .mts-host .fmaf:not(.is-phone) .fmaf-head{display:none}
      .mts-host .fmaf:not(.is-phone) .fmaf-body{padding-top:16px}
      .mts-host :is(.fmaf-close,.fmaf-back){display:none!important}
      .mts-pane{position:absolute;inset:0;display:flex;flex-direction:column;min-height:0;overflow:auto}
      .mts-pane[hidden]{display:none}.mts-pane.is-entering{animation:mts-pane-in .28s cubic-bezier(.2,.8,.25,1) both}
      @keyframes mts-pane-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
      .mts-pane-fill{flex:1;min-height:0;display:flex;flex-direction:column}
      .mts-pane[data-mts-pane="pricebook"]{overflow:hidden;background:#fff}.mts-pane[data-mts-pane="pricebook"] .pb-embed>.pb-win{min-height:0;height:100%}
      /* Suppliers (GP-246): the supplier editor fills the pane, a list and then one supplier with tabs; it scrolls itself. */
      .mts-pane[data-mts-pane="suppliers"]{overflow:hidden;background:#fff}
      .mts-suppliers{flex:1;min-height:0;display:flex;flex-direction:column}.mts-suppliers>.sup{flex:1;min-height:0}
      .mts-suppliers .sup-listview{overflow:auto}
      .mts-pane[data-mts-pane="calculations"]>.mts-pane-fill{padding:16px}
      /* The Equipment tab fills its pane as it fills a portal tab, and scrolls itself. */
      .mts-pane[data-mts-pane="equipment"]{overflow:hidden;background:#fff}.mts-equipment{position:relative;overflow:auto}
      .mts-state{margin:auto;display:flex;flex-direction:column;align-items:center;gap:10px;padding:40px;color:#667085;font-size:13px;font-weight:600}.mts-state i{font-size:20px;color:#98a2b3}
      .mts-spin{animation:mts-spin 1s linear infinite}@keyframes mts-spin{to{transform:rotate(360deg)}}
      .mts-wf-row{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #eaecf0;border-radius:12px;background:#fff}
      .mts-wf-icon{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025)}
      .mts-wf-text{flex:1 1 auto;min-width:0}.mts-wf-text strong{display:block;font-size:14px;color:#101828}.mts-wf-text small{display:block;margin-top:2px;font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .mts-wf-pay{flex:none;font-size:12.5px;font-weight:650;color:#344054}.mts-wf-empty{margin:8px 0;color:#667085;font-size:13px}.mts-wf-actions{display:flex;justify-content:flex-end;padding-top:6px}
      /* A sub-tab whose setup is not done yet (GP-73): what the setup does and its start button, in the middle of the pane. */
      .mts-setup{margin:auto;width:min(440px,100%);padding:32px 24px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center}
      .mts-setup-mark{width:52px;height:52px;border-radius:15px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));font-size:21px}
      .mts-setup h3{margin:6px 0 0;font-size:17px;font-weight:700;letter-spacing:-.01em;color:#101828}.mts-setup p{margin:0 0 8px;color:#475467;font-size:13.5px;line-height:1.55}
      .mts-setup .mts-setup-start{height:40px;padding:0 18px;border-radius:10px;font-size:13px}
      @media(max-width:560px){.mts-wf-row{flex-wrap:wrap}.mts-wf-pay{width:100%;padding-left:48px}}
      .mts-cats{width:min(760px,100%);margin:0 auto;padding:18px 16px 28px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px}
      .mts-cat{display:grid;grid-template-columns:38px minmax(0,1fr) auto 34px;align-items:center;gap:10px;padding:10px 12px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04);animation:mts-pane-in .26s cubic-bezier(.2,.8,.25,1) both;transition:border-color .15s ease,box-shadow .15s ease}
      .mts-cat:hover{border-color:#d0d5dd;box-shadow:0 4px 14px rgba(16,24,40,.06)}
      .mts-cat-icon{width:38px;height:38px;border:0;border-radius:10px;display:grid;place-items:center;cursor:pointer;background:color-mix(in srgb,var(--cat,#667085) 13%,#fff);color:var(--cat,#667085);font-size:15px;transition:transform .15s ease}.mts-cat-icon:hover{transform:scale(1.06)}.mts-cat-icon:disabled{cursor:default;transform:none}
      .mts-cat-name{min-width:0;height:34px;padding:0 10px;border:1px solid transparent;border-radius:8px;background:transparent;font-size:14px;font-weight:650;color:#101828;transition:border-color .15s ease,background .15s ease}.mts-cat-name:hover{background:#f9fafb}.mts-cat-name:focus{outline:none;border-color:#d0d5dd;background:#fff}
      .mts-cat-sources{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:6px}
      .mts-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;font-size:11px;font-weight:600;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
      .mts-chip i{font-size:10px;opacity:0;width:0;transition:opacity .15s ease,width .15s ease}.mts-chip[aria-pressed="true"]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary-readable,var(--primary,#d93025))}.mts-chip[aria-pressed="true"] i{opacity:1;width:10px}
      .mts-chip-check{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;color:#475467;cursor:pointer}
      .mts-cat-remove{width:34px;height:34px;border:0;border-radius:9px;background:transparent;color:#98a2b3;cursor:pointer;transition:background .15s ease,color .15s ease}.mts-cat-remove:hover{background:#fef3f2;color:#d92d20}
      .mts-cat-add{display:flex;gap:8px;margin-top:6px;padding:10px 12px;border:1px dashed #d0d5dd;border-radius:12px;background:rgba(255,255,255,.6)}
      .mts-cat-add input{flex:1;min-width:0;height:34px;padding:0 10px;border:1px solid #d0d5dd;border-radius:8px;font-size:13px}
      .mts-btn{height:34px;padding:0 14px;border:1px solid var(--primary,#d93025);border-radius:8px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:12px;font-weight:650;cursor:pointer;display:inline-flex;align-items:center;gap:6px}.mts-btn:disabled{opacity:.5;cursor:default}
      .mts-shell{container-type:inline-size;container-name:mts}
      @container mts (max-width:820px){.mts-tab{padding:0 10px}}
      @media(max-width:760px){.mts-overlay{padding:0}.mts-modal{border-radius:0}.mts-head h2{display:none}.mts-tabs{margin-left:0}.mts-tab span{display:none}.mts-cat{grid-template-columns:38px minmax(0,1fr) 34px}.mts-cat-sources{grid-column:2 / -1;justify-content:flex-start}}
      @media(prefers-reduced-motion:reduce){.mts-overlay,.mts-modal,.mts-ink,.mts-tab,.mts-body{transition:none!important}.mts-pane.is-entering,.mts-cat{animation:none!important}}
      /* A setup with its own agent playing in the shown sub-tab (the price book setup, GP-230): one agent, the setup's. The
         flow's conversation steps aside: on a desktop the settings take its width, on a phone the pane the whole screen. */
      .fmaf-ws:has(.mts-pane:not([hidden]) .gxs-embedded[data-kind="agentic"]){grid-template-columns:minmax(0,1fr) 0 0!important}
      .fmaf-ws:has(.mts-pane:not([hidden]) .gxs-embedded[data-kind="agentic"])>:is(.fma-ws-chat,.fma-split){visibility:hidden}
      .fmaf.is-phone[data-view=pane]:has(.mts-pane:not([hidden]) .gxs-embedded[data-kind="agentic"]) .fmaf-content{height:100%}
      .fmaf.is-phone[data-view=pane]:has(.mts-pane:not([hidden]) .gxs-embedded[data-kind="agentic"]) .fma-ws-compose{visibility:hidden}
    `;
    document.head.append(style);
  }

  // ---- Sub-tab panels. Each returns a handle with destroy() and, where it can, reload().
  function pricebookLibrary(){ return root.FirstMatePricebook || root.Portal?.modules?.pricebook || null; }
  function stateMarkup(icon, text, spin = false){ return `<div class="mts-state" role="status"><i class="fas ${icon}${spin ? ' mts-spin' : ''}" aria-hidden="true"></i><span>${esc(text)}</span></div>`; }

  // ctx.orgId is a function (the organization can change while a panel is open); ctx.orgIdText() is its current value.
  // The price book, supplier editor and calculations editor take either; the supplier columns take only a string.
  function mountPricebook(host, ctx){
    const pricebook = pricebookLibrary();
    if (!pricebook?.mount) { host.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_pricebook_unavailable', 'The price book could not be loaded.')); return {}; }
    pricebook.configure?.({ currentOrganizationId:ctx.orgId });
    const handle = pricebook.mount(host, { title:term('pricebook.pricebook', t('materials_settings_tab_pricebook', 'Price book')) });
    return { reload(){ return Promise.resolve(pricebook.loadState?.()).catch(() => null); }, destroy(){ try { handle?.destroy?.(); } catch (error) {} } };
  }

  function mountSuppliers(host, ctx){
    let handle = null, destroyed = false;
    host.innerHTML = `<div class="mts-suppliers" data-mts-supplier-panel>${stateMarkup('fa-circle-notch', t('materials_settings_loading_suppliers', 'Loading suppliers…'), true)}</div>`;
    const panel = host.querySelector('[data-mts-supplier-panel]');
    const pricebook = pricebookLibrary();
    pricebook?.configure?.({ currentOrganizationId:ctx.orgId });
    Promise.all([loadScript(suppliersUrl, () => !!root.FirstMateSupplierSettings), Promise.resolve(pricebook?.loadState?.()).catch(() => null)]).then(() => {
      if (destroyed) return;
      panel.innerHTML = '';
      handle = root.FirstMateSupplierSettings.mount(panel, { orgId:ctx.orgId, pricebook, toast:ctx.toast });
    }).catch(() => { if (!destroyed) panel.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_suppliers_failed', 'The supplier editor could not load.')); });
    return {
      reload(){ try { handle?.reload?.(); } catch (error) {} },
      destroy(){ destroyed = true; try { handle?.destroy?.(); } catch (error) {} }
    };
  }

  function mountDefaults(host, ctx){
    let handle = null, destroyed = false;
    host.innerHTML = `<div class="mts-pane-fill">${stateMarkup('fa-circle-notch', t('materials_settings_loading_calculations', 'Loading calculations…'), true)}</div>`;
    const fill = host.firstElementChild;
    loadScript(defaultsUrl, () => !!root.FirstMateMeasurementDefaults).then(() => {
      if (destroyed) return;
      fill.innerHTML = '';
      handle = root.FirstMateMeasurementDefaults.mount(fill, { orgId:ctx.orgId, toast:ctx.toast, surface:'materials_settings' });
    }).catch(() => { if (!destroyed) fill.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_calculations_failed', 'Calculations could not load.')); });
    return { reload(){ return handle?.reload?.(); }, destroy(){ destroyed = true; try { handle?.destroy?.(); } catch (error) {} } };
  }

  // The Equipment tab itself, mounted the way a portal tab is; its view stays its own (params.routed false).
  function mountEquipment(host, ctx){
    let child = null, destroyed = false;
    host.innerHTML = `<div class="mts-pane-fill mts-equipment">${stateMarkup('fa-circle-notch', t('materials_settings_loading_equipment', 'Loading equipment…'), true)}</div>`;
    const fill = host.firstElementChild;
    Promise.resolve(root.FirstMateEmbeddableApps.mount(fill, 'portal.equipment', { orgId:ctx.orgIdText(), surface:'portal_tab', active:true, params:{ routed:false } })).then((handle) => {
      if (destroyed) { try { handle?.destroy?.(); } catch (error) {} return; }
      child = handle;
    }).catch(() => { if (!destroyed) fill.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_equipment_failed', 'Equipment could not load.')); });
    return { destroy(){ destroyed = true; try { child?.destroy?.(); } catch (error) {} } };
  }

  /**
   * Who does the work, as the workforce setup saved it: one row per crew and subcontractor with what it does, who is on
   * it and how it is paid. Changing it plays the setup again, in this pane (playSetup).
   */
  function mountWorkforce(host, ctx){
    let destroyed = false, playing = null;
    const orgId = () => ctx.orgIdText();
    const target = () => ({ scope:'organization', organizationId:orgId() });
    const crew = term('workforce.resource_group_singular', 'Crew'), sub = term('workforce.organization_connection_singular', 'Subcontractor');
    const money = (rate) => `$${Number(rate).toLocaleString(undefined, { maximumFractionDigits:2 })}`;
    const unit = (pay) => pay.method === 'hourly' ? t('materials_settings_workforce_per_hour', 'per hour') : pay.method === 'per_job' ? t('materials_settings_workforce_per_job', 'per job') : String(pay.measurement || '').startsWith('roof.squares') || pay.measurement === 'roof.flat_squares' ? t('materials_settings_workforce_per_square', 'per square') : t('materials_settings_workforce_per_foot', 'per foot');
    const payText = (entry) => !entry.pay ? t('materials_settings_workforce_no_pay', 'Pay not set') : entry.pay.simple && Number(entry.pay.simple.rate) > 0 ? `${money(entry.pay.simple.rate)} ${unit(entry.pay.simple)}` : entry.pay.simple ? t('materials_settings_workforce_no_pay', 'Pay not set') : `${t('materials_settings_workforce_sheet', 'Own pay sheet')} (${entry.pay.lines} ${entry.pay.lines === 1 ? t('materials_settings_workforce_line', 'line') : t('materials_settings_workforce_lines', 'lines')})`;
    async function load(){
      host.innerHTML = `<div class="mts-pane-fill">${stateMarkup('fa-circle-notch', t('materials_settings_loading_workforce', 'Loading who does the work…'), true)}</div>`;
      try {
        const result = await root.PlatformAPI.publication.read(orgId(), { provider:'workforce-setup', export:'status', target:target() });
        if (destroyed) return;
        const value = result?.result?.value ?? result?.value ?? {};
        draw(value);
      } catch (error) { if (!destroyed) host.innerHTML = `<div class="mts-pane-fill">${stateMarkup('fa-triangle-exclamation', t('materials_settings_workforce_failed', 'Who does the work could not load.'))}</div>`; }
    }
    function draw(value){
      const services = new Map((value.profile?.services || []).map((entry) => [entry.id, entry.label]));
      // Who does the work: the ones given work or pay (a sales team the organization also has is not listed).
      const rows = (value.assignees || []).filter((entry) => (entry.service_ids || []).length || entry.pay);
      host.innerHTML = `<div class="mts-cats mts-wf" data-mts-workforce>
        ${rows.length ? rows.map((entry) => `<div class="mts-wf-row" data-mts-wf="${esc(entry.kind)}:${esc(entry.ref?.id)}">
          <span class="mts-wf-icon" aria-hidden="true"><i class="fas ${entry.kind === 'resource_group' ? 'fa-users' : 'fa-handshake'}"></i></span>
          <div class="mts-wf-text"><strong>${esc(entry.name)}</strong><small>${esc([entry.kind === 'resource_group' ? crew : sub, (entry.service_ids || []).map((id) => services.get(id) || id).join(', '), entry.kind === 'resource_group' && entry.members ? `${entry.members} ${entry.members === 1 ? t('materials_settings_workforce_person', 'person') : t('materials_settings_workforce_people', 'people')}` : ''].filter(Boolean).join(' · '))}</small></div>
          <span class="mts-wf-pay">${esc(payText(entry))}</span>
        </div>`).join('') : `<p class="mts-wf-empty">${esc(t('materials_settings_workforce_empty', 'Nobody is set up to do the work yet.'))}</p>`}
        <div class="mts-wf-actions"><button type="button" class="mts-btn" data-mts-wf-setup><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(rows.length ? t('materials_settings_workforce_change', 'Change in the setup') : t('materials_settings_workforce_start', 'Set up who does the work'))}</button></div>
      </div>`;
      host.querySelector('[data-mts-wf-setup]').addEventListener('click', () => play());
    }
    async function play(){
      const guides = guidesLibrary();
      if (!guides?.play) { ctx.toast(t('materials_settings_workforce_unavailable', 'The setup is not available here.'), 'error'); return; }
      // Never disabled (GP-254): a second press while it plays is ignored.
      if (playing) return;
      playing = new AbortController();
      try {
        await startWorkforce(ctx);
        const outcome = await playSetup(guides, 'operations.workforce.setup', host, playing.signal);
        if (outcome?.status === 'unavailable') ctx.toast(t('materials_settings_workforce_unavailable', 'The setup is not available here.'), 'error');
      } catch (error) { ctx.toast(error?.message || t('materials_settings_workforce_unavailable', 'The setup is not available here.'), 'error'); }
      finally { playing = null; ctx.setupStatus = null; if (!destroyed) load(); }
    }
    load();
    return { reload(){ if (!playing) load(); }, leave(){ playing?.abort(); }, destroy(){ destroyed = true; playing?.abort(); } };
  }

  // In a project, the workforce setup's start turns the workforce app on first (as Operations' Workforce card does), with
  // a key of its own each time (a receipt holds the backend release and the person, FM-619).
  async function startWorkforce(ctx){
    if (!ctx.projectId) return;
    const orgId = ctx.orgIdText();
    await root.PlatformAPI.publication.invoke(orgId, 'operations.workforce.setup.start', { scope:'project', organizationId:orgId, projectId:ctx.projectId }, {}, { idempotencyKey:`operations.workforce.start:${orgId}:${crypto.randomUUID()}` });
    await Promise.all([root.PlatformAPI.capabilities?.load?.(orgId, { refresh:true }), root.PlatformAPI.appFlags?.load?.(orgId, { refresh:true })]).catch(() => null);
    await root.Portal?.auth?.syncPlatformSession?.()?.catch?.(() => null);
  }

  /**
   * Plays a setup started from a sub-tab. With this frame's own player it plays inside the sub-tab's pane (GP-78): the
   * settings stay where they are and the setup is their content until it ends; `signal` (the settings closing) ends it.
   * Only the portal's player around this frame is left (it cannot draw into this frame): it plays over the window, which
   * is hidden while it does.
   */
  async function playSetup(guides, id, pane, signal, once = false){
    // `once`: only while it is still to do (a finished or skipped setup answers `done` at once).
    const again = once ? {} : { replay:true, force:true };
    if (guides === root.FirstMateGuides) return guides.play(id, { ...again, container:pane, signal });
    const overlay = pane.closest('.mts-overlay, .fmaf-overlay');
    if (overlay) overlay.style.visibility = 'hidden';
    try { return await guides.play(id, again); }
    finally { if (overlay) overlay.style.visibility = ''; }
  }

  // The guide player of this frame, else of the portal around it (the project window is a frame).
  function guidesLibrary(){
    if (root.FirstMateGuides?.play) return root.FirstMateGuides;
    try { return root.top?.FirstMateGuides || null; } catch (error) { return null; }
  }

  // ---- Setups (GP-73). What the organization has set up is Operations' setup checklist (operations.setup.status: a
  // supplier saved, a unit in the fleet, the workforce setup finished or a pay sheet), read once per window and again
  // after a setup plays. It is per project (manage_projects); where it cannot be read, every sub-tab is its settings.
  function setupStatus(ctx, force = false){
    if (!force && ctx.setupStatus) return ctx.setupStatus;
    const orgId = ctx.orgIdText();
    if (!ctx.projectId || !orgId || !perm('manage_projects') || typeof root.PlatformAPI?.publication?.invoke !== 'function') return Promise.resolve(null);
    ctx.setupStatus = Promise.resolve(root.PlatformAPI.publication.invoke(orgId, 'operations.setup.status', { scope:'project', organizationId:orgId, projectId:ctx.projectId }, {}))
      .then((result) => { const value = result?.value ?? result?.result ?? result; return value?.setup && typeof value.setup === 'object' ? value.setup : null; }, () => null);
    return ctx.setupStatus;
  }
  const isSetUp = (value) => value === true || value?.complete === true || value?.completed === true;

  /**
   * A sub-tab with a setup, in the modal: until it is done, opening it plays the setup in its pane (playSetup) and the
   * pane offers it again; once it is done (or finished here) the pane is the sub-tab's settings page.
   * Start setup is never disabled (GP-254). Only one guide plays in the page at a time, so a setup still playing in a
   * sub-tab the person left (the price book's, which plays when the window opens) held every other sub-tab's setup
   * back for good: leaving a sub-tab ends the setup playing in it (`leave`), neither done nor dismissed.
   */
  function mountSetupGate(section, host, ctx){
    const setup = section.setup;
    let inner = null, destroyed = false, playing = null, played = false;
    const stop = new AbortController();
    const settingsPage = () => {
      if (destroyed || inner) return;
      host.innerHTML = '';
      try { inner = section.mount(host, ctx) || {}; } catch (error) { inner = {}; host.innerHTML = stateMarkup('fa-triangle-exclamation', error?.message || t('materials_settings_failed', 'This setting could not load.')); }
    };
    const offer = () => {
      host.innerHTML = `<div class="mts-pane-fill"><div class="mts-setup" data-mts-setup="${esc(section.id)}">
        <span class="mts-setup-mark" aria-hidden="true"><i class="fas ${setup.icon}"></i></span>
        <h3>${esc(setup.title())}</h3>
        <p>${esc(setup.body())}</p>
        <button type="button" class="mts-btn mts-setup-start" data-mts-setup-start><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('materials_settings_setup_start', 'Start setup'))}</button>
      </div></div>`;
      host.querySelector('[data-mts-setup-start]').addEventListener('click', () => play());
    };
    const check = (force) => {
      if (setup.once) { if (played) settingsPage(); else play(); return Promise.resolve(); }
      host.innerHTML = `<div class="mts-pane-fill">${stateMarkup('fa-circle-notch', t('materials_settings_setup_checking', 'Checking your setup…'), true)}</div>`;
      return setupStatus(ctx, force).then((status) => {
        if (destroyed) return;
        if (!status || isSetUp(status[setup.status])) { settingsPage(); return; }
        offer();
        // The first time the sub-tab is opened it goes straight into its setup.
        if (!played) play();
      });
    };
    async function play(){
      // Pressed again while its setup is already on its way (waiting for its prerequisites' answers or its turn).
      if (playing || destroyed) return;
      const guides = guidesLibrary();
      if (!guides?.play) { settingsPage(); return; }
      const run = new AbortController();
      const end = () => run.abort();
      stop.signal.addEventListener('abort', end, { once:true });
      playing = run; played = true;
      let outcome = null;
      if (setup.once) host.innerHTML = `<div class="mts-pane-fill">${stateMarkup('fa-circle-notch', t('materials_settings_setup_checking', 'Checking your setup…'), true)}</div>`;
      try {
        await setup.before?.(ctx);
        if (destroyed || run.signal.aborted) return;
        const opened = setup.open?.(run.signal);
        outcome = opened ? await opened : await playSetup(guides, setup.guide, host, run.signal, setup.once);
      } catch (error) { outcome = { status:'failed', error }; }
      finally { playing = null; stop.signal.removeEventListener('abort', end); }
      if (destroyed) return;
      ctx.setupStatus = null;
      // A setup this person cannot play here leaves the settings page.
      if (outcome?.status === 'unavailable' && !setup.once) { ctx.toast(t('materials_settings_setup_unavailable', 'The setup is not available here.'), 'error'); settingsPage(); return; }
      if (outcome?.status === 'failed') ctx.toast(outcome.error?.message || t('materials_settings_setup_unavailable', 'The setup is not available here.'), 'error');
      // Whether it is set up now is read again, not taken from how the setup ended: Operations' equipment setup finishes
      // when its inner setup is closed early (FM-619), with nothing saved.
      check(true);
    }
    check(false);
    return {
      reload(){ if (inner) return inner.reload?.(); },
      // The person went to another sub-tab: its setup ends there, so the one they went to can play.
      leave(){ playing?.abort(); try { inner?.leave?.(); } catch (error) {} },
      destroy(){ destroyed = true; stop.abort(); try { inner?.destroy?.(); } catch (error) {} }
    };
  }

  // In Settings there is no project: the organization's resource types, written through the same routes project.js uses.
  const LINE_ITEM_SOURCES = () => [
    { id:'pricebook', label:t('materials_settings_source_pricebook', 'Price Book'), detail:t('materials_settings_source_pricebook_tip', 'Items and variants from the price book') },
    { id:'equipment', label:t('materials_settings_source_equipment', 'Equipment'), detail:t('materials_settings_source_equipment_tip', 'Units and their daily rates from the Equipment app') }
  ];
  function organizationCategories(ctx){
    const api = () => root.MaterialsAPI?.resourceTypes;
    let rows = [];
    const find = (id) => rows.find((row) => row.id === id);
    const known = () => LINE_ITEM_SOURCES().map((source) => source.id);
    const sourcesOf = (row) => (Array.isArray(row?.line_item_sources) ? row.line_item_sources : (({ material:['pricebook'], equipment:['equipment'] })[row?.id] || [])).filter((id) => known().includes(id));
    const skuOnlyOf = (row) => typeof row?.pricebook_sku_only === 'boolean' ? row.pricebook_sku_only : row?.id === 'material';
    const queue = new Map();
    const save = (row, create = false) => {
      const next = (queue.get(row.id) || Promise.resolve()).catch(() => {}).then(async () => {
        const input = { id:row.id, name:row.name || '', icon:row.icon, color:row.color, ...(Array.isArray(row.line_item_sources) ? { line_item_sources:row.line_item_sources } : {}), ...(typeof row.pricebook_sku_only === 'boolean' ? { pricebook_sku_only:row.pricebook_sku_only } : {}), ...(!create ? { expected_revision:row.revision || 0 } : {}) };
        const result = await api()[create ? 'create' : 'patch'](ctx.orgIdText(), ...(create ? [input] : [row.id, input]));
        row.revision = result?.resource_type?.revision ?? row.revision;
        return result;
      });
      queue.set(row.id, next);
      next.catch((error) => { if (create) rows = rows.filter((entry) => entry !== row); ctx.toast(t('materials_settings_cat_save_failed', 'Could not save the category'), error?.message || '', false); });
      return next;
    };
    return {
      ready:Promise.resolve(api()?.list?.(ctx.orgIdText())).then((result) => { rows = Array.isArray(result?.resource_types) ? result.resource_types : []; }),
      list:() => rows.map((row) => ({ id:row.id, name:row.name || '', icon:row.icon, color:row.color, sources:sourcesOf(row), skuOnly:skuOnlyOf(row) })),
      sourceDefs:() => LINE_ITEM_SOURCES().filter((source) => source.id !== 'equipment' || rows.some((row) => row.id === 'equipment')),
      add:(name) => { const row = { id:'resource_' + crypto.randomUUID().replaceAll('-', ''), name:clean(name), icon:'fa-layer-group', color:getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#d93025', revision:0 }; rows.push(row); return save(row, true); },
      rename:(id, name) => { const row = find(id); if (!row) return; row.name = clean(name); return save(row); },
      appearance:(id, done) => {
        const row = find(id);
        if (!row || !root.FirstMateWidgets?.mount) return;
        const dialog = document.createElement('dialog');
        // The picker's card is the dialog's surface; the close button sits in its corner (phones have no Escape key).
        dialog.className = 'mts-icon-dialog'; dialog.style.cssText = 'width:min(440px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 24px);box-sizing:border-box;padding:0;border:0;border-radius:12px;background:transparent;overflow:auto';
        const close = document.createElement('button');
        close.type = 'button'; close.title = t('materials_settings_close', 'Close'); close.setAttribute('aria-label', close.title);
        close.style.cssText = 'position:absolute;top:8px;right:8px;z-index:1;display:grid;place-items:center;width:34px;height:34px;padding:0;border:0;border-radius:8px;background:transparent;color:#667085;font-size:17px;cursor:pointer';
        close.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>'; close.onclick = () => dialog.close();
        const stage = document.createElement('div');
        dialog.append(close, stage); document.body.append(dialog);
        // Widgets declare the surfaces they run on (catalog.json); an organization page is 'dashboard'. There is no 'settings' surface.
        const widget = root.FirstMateWidgets.mount(stage, { id:'icon.picker', version:'1', config:{ prompt:t('materials_settings_cat_icon', 'Icon and color'), includeColor:true, value:row.icon, color:row.color } }, { surface:'dashboard', onSelect:(selection, detail) => { if (!detail?.confirmed) return; row.icon = selection.value; row.color = selection.color; save(row); dialog.close(); done?.(); } });
        dialog.onclose = () => { try { widget?.destroy?.(); } catch (error) {} dialog.remove(); };
        dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
        dialog.showModal();
      },
      toggleSource:(id, sourceId) => { const row = find(id); if (!row) return; const current = sourcesOf(row); row.line_item_sources = known().filter((key) => (key === sourceId ? !current.includes(key) : current.includes(key))); return save(row); },
      setSkuOnly:(id, on) => { const row = find(id); if (!row) return; row.pricebook_sku_only = !!on; if (!Array.isArray(row.line_item_sources)) row.line_item_sources = sourcesOf(row); return save(row); },
      remove:async (id) => {
        const row = find(id); if (!row) return;
        const ok = await Promise.resolve(root.confirm?.(t('materials_settings_cat_remove_confirm', 'Remove this category? It is removed for every project in this company.')));
        if (!ok) return;
        try { await (queue.get(id) || Promise.resolve()).catch(() => {}); await api().archive(ctx.orgIdText(), id, { expected_revision:row.revision || 0 }); rows = rows.filter((entry) => entry.id !== id); }
        catch (error) { ctx.toast(t('materials_settings_cat_remove_failed', 'Could not remove the category'), error?.message || '', false); }
      }
    };
  }

  // Resource categories are the Materials tab's columns. project.js owns their writers in a project; this only draws them.
  function mountCategories(host, ctx){
    const api = ctx.categories || organizationCategories(ctx);
    const builtIn = (id) => ['material', 'labor', 'equipment'].includes(id);
    const draw = () => {
      const rows = api.list?.() || [], defs = api.sourceDefs?.() || [];
      host.innerHTML = `<div class="mts-cats" data-mts-cats>${rows.map((row) => `
        <div class="mts-cat" data-mts-cat="${esc(row.id)}" style="--cat:${esc(row.color || '#667085')}">
          <button type="button" class="mts-cat-icon" data-mts-cat-icon data-fm-tooltip="${esc(t('materials_settings_cat_icon', 'Icon and color'))}" aria-label="${esc(t('materials_settings_cat_icon', 'Icon and color'))}"><i class="fas ${esc(row.icon || 'fa-layer-group')}" aria-hidden="true"></i></button>
          <input class="mts-cat-name" data-mts-cat-name value="${esc(row.name)}" placeholder="${esc(t('materials_settings_cat_untitled', 'Untitled'))}" aria-label="${esc(t('materials_settings_cat_name', 'Category name'))}">
          <div class="mts-cat-sources" role="group" aria-label="${esc(t('materials_settings_cat_sources', 'Line item sources'))}" data-fm-tooltip="${esc(t('materials_settings_cat_sources_tip', 'Where this column’s suggested lines come from'))}">${defs.map((source) => {
            const on = (row.sources || []).includes(source.id);
            return `<button type="button" class="mts-chip" data-mts-cat-source="${esc(source.id)}" aria-pressed="${on}" data-fm-tooltip="${esc(source.detail || source.label)}"><i class="fas fa-check" aria-hidden="true"></i>${esc(source.label)}</button>${source.id === 'pricebook' && on && flag('materials', 'skus') ? `<label class="mts-chip-check" data-fm-tooltip="${esc(t('materials_settings_cat_sku_tip', 'Leave out price book items kept only for estimating, which have no SKU to order.'))}"><input type="checkbox" data-mts-cat-sku ${row.skuOnly ? 'checked' : ''}>${esc(t('materials_settings_cat_sku', 'SKU only'))}</label>` : ''}`;
          }).join('')}</div>
          ${builtIn(row.id) ? '<span></span>' : `<button type="button" class="mts-cat-remove" data-mts-cat-remove data-fm-tooltip="${esc(t('materials_settings_cat_remove', 'Remove from every project'))}" aria-label="${esc(t('materials_settings_cat_remove', 'Remove from every project'))}"><i class="fas fa-trash" aria-hidden="true"></i></button>`}
        </div>`).join('')}
        <form class="mts-cat-add" data-mts-cat-add><input name="name" placeholder="${esc(t('materials_settings_cat_new_placeholder', 'New category name'))}" aria-label="${esc(t('materials_settings_cat_new', 'New category'))}" autocomplete="off"><button type="submit" class="mts-btn"><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_settings_cat_add', 'Add'))}</button></form>
      </div>`;
    };
    const rowId = (node) => node.closest('[data-mts-cat]')?.dataset.mtsCat || '';
    const settle = (result) => Promise.resolve(result).catch(() => null).then(() => { if (host.isConnected) draw(); });
    host.addEventListener('click', (event) => {
      const icon = event.target.closest('[data-mts-cat-icon]'), source = event.target.closest('[data-mts-cat-source]'), remove = event.target.closest('[data-mts-cat-remove]');
      if (icon) api.appearance?.(rowId(icon), () => draw());
      else if (source) { api.toggleSource?.(rowId(source), source.dataset.mtsCatSource); draw(); }
      else if (remove) settle(api.remove?.(rowId(remove)));
    });
    host.addEventListener('change', (event) => {
      const name = event.target.closest('[data-mts-cat-name]'), sku = event.target.closest('[data-mts-cat-sku]');
      if (name) api.rename?.(rowId(name), name.value);
      else if (sku) api.setSkuOnly?.(rowId(sku), sku.checked);
    });
    host.addEventListener('submit', (event) => {
      if (!event.target.matches('[data-mts-cat-add]')) return;
      event.preventDefault();
      const input = event.target.elements.name, name = String(input.value || '').trim();
      if (!name) { input.focus(); return; }
      settle(api.add?.(name));
      draw();
      host.querySelector('[data-mts-cat-add] input')?.focus();
    });
    if (api.ready) { host.innerHTML = stateMarkup('fa-circle-notch', t('materials_settings_loading_categories', 'Loading categories…'), true); api.ready.then(() => { if (host.isConnected) draw(); }, () => { host.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_categories_failed', 'Categories could not load.')); }); }
    else draw();
    return { refresh:draw, destroy(){ host.innerHTML = ''; } };
  }

  // ---- The agent (GP-375): the agentic flow player plays flow_template/operations_settings with the sub-tabs as its one
  // host widget. The organization's conversation about these settings is the flow's (subject none, GP-331).
  function agentAvailable(){ return flag('apps', 'assistant') && typeof root.PlatformAssistant?.mountSurface === 'function'; }
  function agenticPlayer(){
    if (root.FirstMateAgenticFlow?.open) return Promise.resolve(root.FirstMateAgenticFlow);
    return loadScript(agenticUrl, () => !!root.FirstMateAgenticFlow?.open).then(() => root.FirstMateAgenticFlow);
  }
  /**
   * Opens the flow in `container` (null: in a window over the page) with `shellState` as its `settings` widget. Answers
   * a handle at once; the player opens when its file is in (`onOpen(flow)`). `onGone` runs once it has closed (the person,
   * or close()).
   * Without the player (it did not load) the sub-tabs open on their own, in the window, through `fallback`.
   */
  function playAgentic(container, options, shellState, { onOpen, onGone, fallback }){
    let flow = null, closed = false;
    const handle = {
      shellState,
      get flow(){ return flow; },
      back:() => !!flow?.back?.(),
      close(){ if (closed) return; closed = true; if (flow) flow.close(); else { shellState.destroy(); onGone?.(); } }
    };
    const failed = (error) => {
      console.warn('[materials-settings] the agent could not open', error);
      if (!closed) { closed = true; fallback?.(); }
    };
    agenticPlayer().then((player) => {
      if (closed) return;
      try { flow = player.open(container, {
        orgId:shellState.ctx.orgIdText,
        flowId:FLOW_ID,
        title:t('materials_settings_title_operations', 'Operations settings'),
        // The agent on the right of the settings, as it was docked before the player (GP-311).
        style:{ chat_side:'right', chat_width:28 },
        widgets:{
          settings:{
            phone:'pane',
            files:[{ label:'Operations settings', path:'public/libraries/apps/materials/settings.js' }],
            mount(el){
              el.append(shellState.shell);
              shellState.start(options.section);
              requestAnimationFrame(() => shellState.placeInk(false));
              // The agent changed something: every mounted sub-tab reads it again.
              return { refresh:() => shellState.reloadPanels(), destroy:() => shellState.destroy() };
            }
          }
        },
        // `settings_tab`: the sub-tab the person is on, which requests are about (the flow's instructions).
        getContext:() => ({ settings_tab:shellState.active, ...(shellState.ctx.projectId ? { projectId:shellState.ctx.projectId } : {}) }),
        // After each of the agent's replies, what it changed is read again.
        onReply:() => shellState.reloadPanels(),
        onClose:() => { closed = true; shellState.destroy(); onGone?.(); }
      }); } catch (error) { failed(error); return; }
      try { onOpen?.(flow); } catch (error) {}
      // On a phone the settings are what the person came for: their pane shows, the chat one tap away (the toggle).
      if (flow?.element?.classList.contains('is-phone')) {
        let tries = 0;
        const reveal = () => { if (closed || !flow) return; if (flow.flow) { flow.show('settings'); return; } if (++tries < 80) setTimeout(reveal, 100); };
        reveal();
      }
    }, failed);
    return handle;
  }

  // ---- The shell: header with the sub-tabs and the panes. Used by the modal and by Settings, on their own (no agent) or
  // as the agentic flow's settings widget (`widget`: the sub-tabs only; the player has the title, close and agent).
  function createShell(options, { inline, widget = false, framed = false }){
    injectStyles();
    const allowed = SECTIONS.filter((section) => sections(options).includes(section.id));
    if (!allowed.length) return null;
    const orgIdFn = typeof options.orgId === 'function' ? options.orgId : () => options.orgId;
    const ctx = { orgId:() => clean(orgIdFn()), orgIdText:() => clean(orgIdFn()), toast:options.toast || root.Portal?.ui?.showToast || (() => {}), categories:options.categories || null, projectId:clean(options.projectId) };
    const shell = document.createElement('section');
    shell.className = `mts-shell ${widget ? 'is-widget' : inline ? 'is-inline' : framed ? 'is-framed' : 'mts-modal'}`;
    shell.dataset.mtsShell = widget ? 'widget' : inline ? 'settings' : framed ? 'window' : 'modal';
    // `framed`: in the shared settings window (GP-624), whose bar has the title and the X.
    const own = !inline && !widget && !framed;
    if (own) { shell.setAttribute('role', 'dialog'); shell.setAttribute('aria-modal', 'true'); shell.setAttribute('aria-labelledby', 'mtsTitle'); }
    const title = t('materials_settings_title_operations', 'Operations settings');
    shell.innerHTML = `
      <header class="mts-head">
        ${own ? `<span class="mts-mark" aria-hidden="true"><i class="fas fa-sliders"></i></span><h2 id="mtsTitle">${esc(title)}</h2>` : ''}
        <nav class="mts-tabs" role="tablist" aria-label="${esc(title)}"><span class="mts-ink" aria-hidden="true"></span>${allowed.map((section) => `<button type="button" class="mts-tab" role="tab" id="mtsTab-${section.id}" aria-controls="mtsPane-${section.id}" aria-selected="false" tabindex="-1" data-mts-tab="${section.id}" data-fm-tooltip="${esc(section.tip())}"><i class="fas ${section.icon}" aria-hidden="true"></i><span>${esc(section.label())}</span></button>`).join('')}</nav>
        ${own ? `<div class="mts-head-end"><button type="button" class="mts-close" data-mts-close data-fm-tooltip="${esc(t('materials_settings_close', 'Close'))}" aria-label="${esc(t('materials_settings_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>` : ''}
      </header>
      <div class="mts-body">
        <div class="mts-panes">${allowed.map((section) => `<div class="mts-pane" role="tabpanel" id="mtsPane-${section.id}" aria-labelledby="mtsTab-${section.id}" data-mts-pane="${section.id}" hidden></div>`).join('')}</div>
      </div>`;
    const ink = shell.querySelector('.mts-ink');
    const handles = new Map();
    // The tabs change width as the fonts come in and with the room (their padding, the container query below): the
    // indicator follows the selected one.
    const tabsWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => placeInk(false)) : null;
    const placeInk = (animate = true) => {
      const tab = shell.querySelector('.mts-tab[aria-selected="true"]');
      if (!tab) return;
      if (!animate) ink.style.transition = 'none';
      ink.style.width = `${tab.offsetWidth}px`;
      ink.style.transform = `translateX(${tab.offsetLeft - 3}px)`;
      if (!animate) { void ink.offsetWidth; ink.style.transition = ''; }
    };
    const state = {
      active:'',
      shell,
      ctx,
      select(id, { focus = false } = {}){
        const section = allowed.find((row) => row.id === id) || allowed[0];
        if (state.active === section.id) return;
        const first = !state.active;
        // A setup playing in the sub-tab being left ends (GP-254): one guide plays at a time, and it is hidden now.
        try { handles.get(state.active)?.leave?.(); } catch (error) {}
        state.active = section.id;
        shell.querySelectorAll('[data-mts-tab]').forEach((tab) => { const on = tab.dataset.mtsTab === section.id; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; if (on && focus) tab.focus(); if (on) tab.scrollIntoView?.({ block:'nearest', inline:'nearest' }); });
        shell.querySelectorAll('[data-mts-pane]').forEach((pane) => {
          const on = pane.dataset.mtsPane === section.id;
          pane.hidden = !on;
          pane.classList.remove('is-entering');
          if (on && !reducedMotion()) { void pane.offsetWidth; pane.classList.add('is-entering'); }
        });
        placeInk(!first);
        // Each panel mounts the first time its sub-tab is shown and stays mounted, so switching keeps edits.
        if (!handles.has(section.id)) {
          const pane = shell.querySelector(`[data-mts-pane="${section.id}"]`);
          let handle = {};
          try { handle = (section.setup && !inline ? mountSetupGate(section, pane, ctx) : section.mount(pane, ctx)) || {}; } catch (error) { pane.innerHTML = stateMarkup('fa-triangle-exclamation', error?.message || t('materials_settings_failed', 'This setting could not load.')); }
          handles.set(section.id, handle);
        }
        shell.dispatchEvent(new CustomEvent('mts:section', { detail:{ section:section.id } }));
        options.onSection?.(section.id);
      },
      reloadPanels(){ handles.forEach((handle) => { try { handle.reload?.(); } catch (error) {} }); },
      placeInk,
      destroy(){
        tabsWatch?.disconnect();
        handles.forEach((handle) => { try { handle.destroy?.(); } catch (error) {} });
        handles.clear();
      }
    };
    shell.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-mts-tab]');
      if (tab) state.select(tab.dataset.mtsTab);
    });
    shell.querySelector('.mts-tabs').addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const ids = allowed.map((row) => row.id), index = ids.indexOf(state.active);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length;
      state.select(ids[next], { focus:true });
    });
    state.start = (section) => { state.select(section || allowed[0].id); shell.querySelectorAll('.mts-tab').forEach((tab) => tabsWatch?.observe(tab, { box:'border-box' })); };
    return state;
  }

  // ---- The modal (a project's Operations tab).
  let current = null;

  function open(options = {}){
    injectStyles();
    if (current) { current.select(options.section || current.active); return current; }
    if (typeof root.AppChrome?.settingsModal === 'function') return openInWindow(options);
    return agentAvailable() ? openAgentic(options) : openAlone(options);
  }

  // The gear on a project's Operations tab opens these settings in the one shared settings window over the tab
  // (AppChrome.settingsModal, GP-624): the title and the X in its bar, the sub-tabs (and with the assistant, the agent
  // beside them) filling its body. Closing it leaves the tab as it was. openAgentic and openAlone, their own windows,
  // are only for a page without AppChrome.
  function openInWindow(options){
    if (!sections(options).length) return null;
    let mounted = null;
    const state = { get active(){ return mounted?.active || ''; }, select:(id) => mounted?.select(id), close:() => modal.close() };
    current = state;
    const modal = root.AppChrome.settingsModal({
      id:'materials-settings',
      title:t('materials_settings_title_operations', 'Operations settings'),
      render:(body) => {
        body.classList.add('mts-window');
        mounted = mountFramed(body, options);
        if (!mounted) body.innerHTML = stateMarkup('fa-triangle-exclamation', t('materials_settings_failed', 'This setting could not load.'));
        return { destroy(){ try { mounted?.destroy(); } catch (error) {} mounted = null; } };
      },
      // Escape in a calculation's dropdown closes the dropdown; on a phone it first steps the agent back, as the phone's
      // back does.
      canClose:(reason) => reason !== 'escape' || !(document.querySelector('.md-dd-pop') || mounted?.back?.()),
      onClose:() => { if (current === state) current = null; options.onClose?.(); }
    });
    return state;
  }

  // The sub-tabs in the window's body: with the agent, the flow in the body with the sub-tabs as its settings widget (no
  // header of its own on a desktop: the window has the title); without it, the sub-tabs alone.
  function mountFramed(host, options){
    if (!agentAvailable()) return mountFramedAlone(host, options);
    const shellState = createShell(options, { inline:false, widget:true });
    if (!shellState) return null;
    const box = document.createElement('div');
    box.className = 'mts-host is-framed';
    box.dataset.mtsShell = 'window';
    host.replaceChildren(box);
    const onResize = () => shellState.placeInk(false);
    root.addEventListener('resize', onResize);
    let alone = null;
    const played = playAgentic(box, options, shellState, { fallback:() => { alone = mountFramedAlone(host, options); } });
    return {
      get active(){ return alone ? alone.active : shellState.active; },
      select:(id) => (alone ? alone.select(id) : shellState.select(id)),
      back:() => !alone && played.back(),
      destroy(){ root.removeEventListener('resize', onResize); if (alone) { alone.destroy(); return; } played.close(); host.replaceChildren(); }
    };
  }

  function mountFramedAlone(host, options){
    const shellState = createShell(options, { inline:false, framed:true });
    if (!shellState) return null;
    host.replaceChildren(shellState.shell);
    const onResize = () => shellState.placeInk(false);
    root.addEventListener('resize', onResize);
    shellState.start(options.section);
    requestAnimationFrame(() => shellState.placeInk(false));
    return {
      get active(){ return shellState.active; },
      select:shellState.select,
      destroy(){ root.removeEventListener('resize', onResize); shellState.destroy(); host.replaceChildren(); }
    };
  }

  // With the agent: the flow in the player's window over the page, stacked with the platform's other windows (Escape on
  // a phone first steps back as the phone's back does; without the manager the player closes on Escape and the backdrop).
  function openAgentic(options){
    const shellState = createShell(options, { inline:false, widget:true });
    if (!shellState) return null;
    const trigger = document.activeElement;
    let modalHandle = null;
    const onResize = () => shellState.placeInk(false);
    root.addEventListener('resize', onResize);
    const leave = () => { if (current === state) current = null; root.removeEventListener('resize', onResize); try { modalHandle?.unregister?.(); } catch (error) {} };
    const played = playAgentic(null, options, shellState, {
      onOpen:(flow) => {
        const overlay = flow.element?.closest?.('.fmaf-overlay');
        modalHandle = overlay && root.Portal?.modals?.register?.(overlay, { id:'materials-settings', closeOnEscape:true, closePredicate:(reason) => !(reason === 'escape' && played.back()), onClose:() => played.close() }) || null;
        modalHandle?.bringToFront?.();
      },
      onGone:() => { leave(); try { trigger?.focus?.({ preventScroll:true }); } catch (error) {} options.onClose?.(); },
      fallback:() => { leave(); openAlone(options); }
    });
    const state = { get active(){ return shellState.active; }, select:(id) => { shellState.select(id); played.flow?.show?.('settings'); }, close:() => played.close() };
    current = state;
    return state;
  }

  // Without the agent: the sub-tabs alone in their own window.
  function openAlone(options){
    const shellState = createShell(options, { inline:false });
    if (!shellState) return null;
    const trigger = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'mts-overlay';
    overlay.dataset.mtsOverlay = '';
    overlay.append(shellState.shell);
    const modal = shellState.shell;
    // Grow from the gear that opened it.
    const origin = options.originRect || trigger?.getBoundingClientRect?.();
    document.body.append(overlay);
    if (origin) {
      const box = modal.getBoundingClientRect();
      modal.style.transformOrigin = `${Math.round(origin.left + origin.width / 2 - box.left)}px ${Math.round(origin.top + origin.height / 2 - box.top)}px`;
    }
    overlay.addEventListener('click', (event) => { if (event.target.closest('[data-mts-close]')) close(); });
    const onResize = () => shellState.placeInk(false);
    root.addEventListener('resize', onResize);
    // Stack with the platform's other windows; without the manager it closes on Escape and a backdrop click itself.
    const modals = root.Portal?.modals;
    const modalHandle = modals?.register?.(overlay, { id:'materials-settings', closeOnEscape:true, closeOnBackdrop:true, onClose:() => close() }) || null;
    modalHandle?.bringToFront?.();
    const onKey = (event) => { if (event.key === 'Escape' && !modalHandle && !event.target?.closest?.('.md-dd-pop')) { event.stopPropagation(); close(); } };
    const onBackdrop = (event) => { if (!modalHandle && event.target === overlay) close(); };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('mousedown', onBackdrop);
    let closing = false;
    function close(){
      if (closing) return;
      closing = true;
      if (current === state) current = null;
      root.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKey, true);
      try { modalHandle?.unregister?.(); } catch (error) {}
      overlay.classList.remove('is-open');
      overlay.classList.add('is-closing');
      const finish = () => {
        shellState.destroy();
        overlay.remove();
        try { trigger?.focus?.({ preventScroll:true }); } catch (error) {}
        options.onClose?.();
      };
      if (reducedMotion()) finish(); else setTimeout(finish, 200);
    }
    const state = { get active(){ return shellState.active; }, overlay, select:shellState.select, close };
    current = state;
    shellState.start(options.section);
    requestAnimationFrame(() => { overlay.classList.add('is-open'); shellState.placeInk(false); shellState.shell.querySelector('.mts-tab[aria-selected="true"]')?.focus({ preventScroll:true }); });
    return state;
  }

  function close(){ current?.close(); }

  // ---- Settings › Materials: the same shell inside a Settings page, a little larger, with no close button. With the agent,
  // the flow fills a box there (no title or close: the page has its heading).
  function mountInline(host, options = {}){
    const settingsOptions = { ...options, surface:'settings' };
    if (!agentAvailable()) return mountInlineAlone(host, settingsOptions);
    const shellState = createShell(settingsOptions, { inline:true, widget:true });
    if (!shellState) { host.innerHTML = ''; return null; }
    injectStyles();
    const box = document.createElement('div');
    box.className = 'mts-host';
    box.dataset.mtsShell = 'settings';
    host.replaceChildren(box);
    const fit = () => {
      const top = box.getBoundingClientRect().top;
      if (top > 0) box.style.height = `${Math.max(600, Math.round(root.innerHeight - top - 20))}px`;
      shellState.placeInk(false);
    };
    root.addEventListener('resize', fit);
    let alone = null;
    const played = playAgentic(box, settingsOptions, shellState, { fallback:() => { root.removeEventListener('resize', fit); alone = mountInlineAlone(host, settingsOptions); } });
    fit();
    requestAnimationFrame(fit);
    return {
      get active(){ return alone ? alone.active : shellState.active; },
      select:(id) => (alone ? alone.select(id) : shellState.select(id)),
      refit:() => (alone ? alone.refit() : requestAnimationFrame(fit)),
      destroy(){ root.removeEventListener('resize', fit); if (alone) { alone.destroy(); return; } played.close(); host.replaceChildren(); }
    };
  }

  function mountInlineAlone(host, options){
    const shellState = createShell(options, { inline:true });
    if (!shellState) { host.innerHTML = ''; return null; }
    host.replaceChildren(shellState.shell);
    // The page below the Settings heading: fill the window's height from where the shell starts.
    const fit = () => {
      const top = shellState.shell.getBoundingClientRect().top;
      if (top > 0) shellState.shell.style.height = `${Math.max(600, Math.round(root.innerHeight - top - 20))}px`;
      shellState.placeInk(false);
    };
    root.addEventListener('resize', fit);
    shellState.start(options.section);
    fit();
    requestAnimationFrame(fit);
    return {
      get active(){ return shellState.active; },
      select:shellState.select,
      refit:() => requestAnimationFrame(fit),
      destroy(){ root.removeEventListener('resize', fit); shellState.destroy(); host.replaceChildren(); }
    };
  }

  // Settings search: the Calculations editor (Reports › Default materials and labor) is found only where it is shown,
  // with the Materials app (company.js canReportDefaults, FM-394).
  const DEFAULTS_SOURCE = 'libraries/apps/settings/measurement-defaults.js';
  root.FirstMateSettingsSearch?.registerExclusion?.((entry) => !flag('platform', 'materials')
    && (entry.source === DEFAULTS_SOURCE || (entry.section === 'reports' && entry.view === 'defaults')));

  // Settings search: Settings › Material calculations has only Calculations and Resource categories (GP-73). The index
  // reads every sub-tab from this file, so the ones only a project's Operations settings show (the price book and
  // suppliers are Settings › Pricebook, equipment the Equipment app, crews People › Groups) are left out of it.
  const SOURCE = 'libraries/apps/materials/settings.js';
  const OPERATIONS_ONLY = new Set(['Price book', 'Suppliers', 'Suppliers, locations and delivery', 'Equipment', 'Crews and Subcontractors', 'Workforce', 'Operations settings']);
  root.FirstMateSettingsSearch?.registerExclusion?.((entry) => entry.section === 'materials' && entry.source === SOURCE
    && (OPERATIONS_ONLY.has(entry.title) || entry.terminology === 'pricebook.pricebook'));

  root.FirstMateMaterialsSettings = { sections, open, close, mountInline, isOpen:() => !!current };
})(window);
