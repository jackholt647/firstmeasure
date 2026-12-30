/* public/libraries/apps/materials/settings.js
 * The gear on a project's Operations tab: which of the organization's Operations settings a person has, and the window with
 * them (docs/architecture/settings.md). The pages are the settings kit's, read when they are first opened:
 *   settings-pages.js        calculations and resource categories, the same pages as Settings › Material calculations
 *   settings-operations.js   the ones that are a category or an app of their own elsewhere and are together only here: price
 *                            book, suppliers, equipment, crews and subcontractors, each with its setup until that is done
 * These are the Materials app's settings: with the app off (platform.materials) there are none (FM-394). With it on, a page
 * shows only when the organization has its feature on and the person holds the permission its routes require.
 * No configuration is ever checked. The assistant is the page's own; the settings have none (GP-782).
 */
(function(root){
  'use strict';
  const t = (key, fallback) => root.PlatformLanguage?.text?.('materials', key, fallback) ?? fallback;
  const FILES = ['/libraries/apps/materials/settings-pages.js', '/libraries/apps/settings/pricebook.js', '/libraries/apps/materials/settings-operations.js'];

  const perm = (key) => root.Portal?.util?.hasPerm?.(key) === true;
  function flag(group, name, fallback = false){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return fallback;
    return flags.has?.(group, name) === true || flags.value?.(group, name, fallback) === true;
  }

  // The checks of the pages, here because the gear is drawn before their files are read. Each page asks the same one.
  const ALLOWED = {
    // manage_report_settings as in Settings › Reports, and what the measurement-defaults routes require.
    calculations:() => perm('manage_report_settings') && perm('manage_company_settings') && flag('apps', 'firstmeasure'),
    // Resource type writes need manage_projects; a project hands in its own writers, Settings uses the organization's.
    categories:(options) => perm('manage_projects') && flag('materials', 'resource_categories', true) && (options.surface === 'settings' || !!options.categories),
    // Settings › Pricebook; supplier writes need manage_company_settings, and their catalogue is price book items.
    pricebook:() => perm('manage_company_settings') && flag('platform', 'pricebook'),
    suppliers:() => perm('manage_company_settings') && flag('platform', 'pricebook'),
    // The Equipment tab's own: the app on (apps.equipment) and a permission its fleet routes accept.
    equipment:() => flag('apps', 'equipment') && ['equipment.view', 'equipment.manage', 'equipment.service', 'manage_company_settings'].some(perm) && typeof root.FirstMateEmbeddableApps?.mount === 'function',
    // The workforce app is turned on by the setup's start action, which needs a project; without one it shows where it is on.
    workforce:(options) => perm('manage_company_settings') && (flag('apps', 'crew') || !!options.projectId) && !!root.PlatformAPI?.publication?.read
  };
  /** The pages this person has: surface 'settings' is Settings › Material calculations, otherwise the Operations window. */
  function sections(options = {}){
    if (!flag('platform', 'materials')) return [];
    const ids = options.surface === 'settings' ? ['calculations', 'categories'] : Object.keys(ALLOWED);
    return ids.filter((id) => { try { return ALLOWED[id](options); } catch (_) { return false; } });
  }

  let current = null;
  /** Opens the window on options.section and answers at once with { active, select, close }, or null when there is nothing. */
  function open(options = {}){
    if (current) { if (options.section) current.select(options.section); return current; }
    if (!sections(options).length) return null;
    let modal = null, wanted = options.section || '', closed = false;
    const over = () => { if (closed) return; closed = true; if (current === state) current = null; options.onClose?.(); };
    const state = { get active(){ return state.frame?.section || wanted; }, select(id){ wanted = id; state.frame?.go?.(id); }, close(){ if (modal) modal.close(); else over(); }, frame:null };
    current = state;
    const runtime = root.FirstMateEmbeddableApps;
    runtime.ensureFiles(['/libraries/settings-kit/kit.js']).then(() => Promise.all([root.FirstMateSettingsKit.styled(), runtime.ensureFiles(FILES)])).then(() => {
      if (closed) return;
      const orgId = typeof options.orgId === 'function' ? options.orgId() : options.orgId;
      modal = root.FirstMateSettingsKit.app('materials').open(wanted, { orgId, projectId:options.projectId, categories:options.categories, toast:options.toast, operations:true,
        title:t('materials_settings_title_operations', 'Operations settings'), onPages:(frame) => { state.frame = frame; }, onClose:over });
    }).catch((error) => {
      console.error('[operations-settings]', error);
      over();
      (options.toast || root.Portal?.ui?.showToast)?.(t('materials_settings_failed', 'This setting could not load.'), '', false);
    });
    return state;
  }

  // Settings search: Reports › Default materials and labor is found only where it is shown, with the Materials app (company.js
  // canReportDefaults, FM-394).
  root.FirstMateSettingsSearch?.registerExclusion?.((entry) => entry.section === 'reports' && entry.view === 'defaults' && !flag('platform', 'materials'));
  // Settings search reads every page of these files; Settings has only calculations and categories (the price book and
  // suppliers are Settings › Pricebook, equipment the Equipment app, crews People › Groups).
  root.FirstMateSettingsSearch?.registerExclusion?.((entry) => entry.section === 'materials' && String(entry.source || '').endsWith('materials/settings-operations.js'));

  root.FirstMateMaterialsSettings = { sections, open, close:() => current?.close(), isOpen:() => !!current };
})(window);
