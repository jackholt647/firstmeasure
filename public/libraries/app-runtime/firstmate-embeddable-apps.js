/* public/libraries/app-runtime/firstmate-embeddable-apps.js
 * Runtime for registering, discovering, mounting, and extending reusable
 * FirstMate embeddable apps.
 */
(function(){
  const root = window;
  const runtimeScriptUrl = document.currentScript?.src || new URL('/libraries/app-runtime/firstmate-embeddable-apps.js', location.href).href;
  const apps = new Map();
  const manifests = new Map();
  const extensions = new Map();
  const stores = new Map();
  const mounted = new WeakMap();
  const mounting = new WeakMap();
  const loadedBundles = new Set();
  const preparingApps = new Map();
  let instanceCounter = 0;

  const noop = () => {};
  const cleanText = (value) => String(value ?? '').trim();
  const clone = (value) => {
    if (value == null || typeof value !== 'object') return value;
    try {
      if (typeof structuredClone === 'function') return structuredClone(value);
    } catch (_) {}
    try { return JSON.parse(JSON.stringify(value)); } catch (_) { return Array.isArray(value) ? value.slice() : { ...value }; }
  };
  const escapeHtml = (value) => cleanText(value).replace(/[&<>"']/g, (match) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[match]));

  const objectValue = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arrayValue = (value) => Array.isArray(value) ? value : (value == null || value === '' ? [] : [value]);
  const uniqueText = (value) => [...new Set(arrayValue(value).map((item) => cleanText(item?.id || item)).filter(Boolean))];
  const mergeObjects = (...values) => values.reduce((result, value) => ({ ...result, ...objectValue(value) }), {});

  // Device types are data from the server (docs/architecture/app-experience.md).
  // This copy is only used before the session has loaded.
  const FALLBACK_DEVICE_TYPES = {
    classify: ['mobile', 'desktop'],
    types: [
      { id: 'desktop', label: 'Desktop', icon: 'fa-desktop', match: {} },
      { id: 'mobile', label: 'Phone', icon: 'fa-mobile-screen-button', match: { max_width: 820 } }
    ]
  };

  function appExperience(){
    const source = objectValue(root.Portal?.appExperience || root.FirstMateAppExperience);
    const deviceTypes = objectValue(source.device_types);
    return {
      device_types: Array.isArray(deviceTypes.types) && deviceTypes.types.length ? deviceTypes : FALLBACK_DEVICE_TYPES,
      app_ids: arrayValue(source.app_ids).map(cleanText).filter(Boolean)
    };
  }

  function deviceMatches(match = {}, environment = {}){
    const rules = objectValue(match);
    if (rules.max_width != null && !(environment.width <= Number(rules.max_width))) return false;
    if (rules.min_width != null && !(environment.width >= Number(rules.min_width))) return false;
    if (rules.pointer === 'coarse' && !environment.coarse) return false;
    if (rules.pointer === 'fine' && environment.coarse) return false;
    return true;
  }

  /** The one device type this browser is: the first type whose rules all pass, else the type with none. */
  function classifyDevice(environment = {}){
    const { types, classify } = appExperience().device_types;
    const byId = new Map(types.map((type) => [cleanText(type.id), type]));
    for (const id of arrayValue(classify)) {
      const type = byId.get(cleanText(id));
      if (type && Object.keys(objectValue(type.match)).length && deviceMatches(type.match, environment)) return type.id;
    }
    return cleanText(types.find((type) => !Object.keys(objectValue(type.match)).length)?.id) || 'desktop';
  }

  function normalizedDevice(value = {}){
    const explicit = objectValue(value);
    const width = Number(explicit.width || root.innerWidth || root.document?.documentElement?.clientWidth || 0) || 0;
    const coarse = explicit.coarse == null
      ? !!root.matchMedia?.('(pointer: coarse)')?.matches
      : explicit.coarse === true;
    const standalone = explicit.standalone == null
      ? !!root.matchMedia?.('(display-mode: standalone)')?.matches
      : explicit.standalone === true;
    const type = cleanText(explicit.type || explicit.class || explicit.deviceClass) || classifyDevice({ width, coarse });
    return {
      ...explicit,
      type,
      class: type,
      width,
      mobile: type === 'mobile',
      desktop: type === 'desktop',
      coarse,
      standalone
    };
  }



  function entitlementContainers(value = {}){
    const source = objectValue(value);
    const tabs = objectValue(source.tabs);
    return [
      source,
      objectValue(source.apps),
      objectValue(source.items),
      objectValue(source.app_access),
      objectValue(source.app_entitlements),
      tabs,
      objectValue(source.portal),
      objectValue(source.project),
      objectValue(tabs.global),
      objectValue(tabs.portal),
      objectValue(tabs.project)
    ];
  }

  function entitlementFor(definition = {}, context = {}, access = {}){
    const source = context.entitlements;
    if (!source) return { found: false, key: '', value: null };
    const keys = uniqueText([
      access.entitlementKey,
      access.entitlement_key,
      access.appKey,
      access.app_key,
      definition.entitlementKey,
      definition.appKey,
      definition.id,
      definition.portalTabId,
      definition.tabId
    ]);
    for (const container of entitlementContainers(source)) {
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(container, key)) return { found: true, key, value: container[key] };
      }
    }
    const entries = Array.isArray(source)
      ? source
      : (Array.isArray(source?.entries) ? source.entries : (Array.isArray(source?.apps) ? source.apps : []));
    for (const entry of entries) {
      const id = cleanText(entry?.id || entry?.app_id || entry?.appId || entry?.key);
      if (id && keys.includes(id)) return { found: true, key: id, value: entry };
    }
    return { found: false, key: keys[0] || definition.id || '', value: null };
  }

  function permissionEnabled(permissions, key){
    const items = objectValue(permissions);
    return cleanText(key).split('|').map((item) => item.trim()).filter(Boolean).some((item) => (
      items[item] === true || (items[item] !== false && items['*'] === true)
    ));
  }

  function flagValue(context, requirement){
    if (typeof requirement === 'string') {
      const [group, flag] = requirement.includes('.') ? requirement.split('.', 2) : ['', requirement];
      requirement = { group, flag };
    }
    const rule = objectValue(requirement);
    const group = cleanText(rule.group);
    const flag = cleanText(rule.flag || rule.key);
    if (!flag) return true;
    const flags = context.flags || root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    if (flags?.current?.()) {
      if (flags.has?.(group, flag)) return true;
      const value = flags.value?.(group, flag, undefined);
      if (value !== undefined) return value !== false && value !== 0 && value !== '0' && value !== 'false';
    }
    const featureFlags = objectValue(context.featureFlags);
    const value = group ? objectValue(featureFlags[group])[flag] : featureFlags[flag];
    if (value === undefined) return rule.default === true || rule.fallback === true;
    return value !== false && value !== 0 && value !== '0' && value !== 'false';
  }

  function resolvePresentation(definition = {}, context = {}, entitlement = null){
    const source = typeof definition.presentation === 'function'
      ? definition.presentation(context)
      : definition.presentation;
    const base = objectValue(source);
    const deviceType = context.device?.mobile ? 'mobile' : 'desktop';
    const deviceOverrides = objectValue(base.byDevice || base.devices);
    const resolved = mergeObjects(
      objectValue(base.default),
      base,
      objectValue(deviceOverrides[deviceType]),
      objectValue(base[deviceType])
    );
    delete resolved.default;
    delete resolved.byDevice;
    delete resolved.devices;
    const entitlementRecord = objectValue(entitlement);
    const entitlementPresentation = objectValue(entitlementRecord.presentation);
    const merged = mergeObjects(resolved, entitlementPresentation);
    const projectModal = mergeObjects(
      resolved.projectModal || resolved.project_modal,
      entitlementPresentation.projectModal || entitlementPresentation.project_modal
    );
    if (Object.keys(projectModal).length) merged.projectModal = projectModal;
    return merged;
  }

  function defaultHomeValue(definition = {}, presentation = {}, entitlement = null, context = {}){
    const entitlementRecord = objectValue(entitlement);
    let value = entitlementRecord.defaultHome ?? entitlementRecord.default_home ?? entitlementRecord.home;
    if (value == null) value = presentation.defaultHome ?? presentation.default_home;
    if (value == null) value = definition.defaultHome ?? definition.default_home;
    if (typeof value === 'function') value = value(context);
    if (typeof value === 'boolean') return value;
    const candidates = uniqueText(value);
    if (!candidates.length) {
      const defaults = uniqueText(presentation.defaultFor || presentation.default_for);
      if (!defaults.length) return false;
      return defaults.some((item) => {
        return context.device?.type === item || context.roleIds?.includes(item);
      });
    }
    return candidates.some((item) => context.device?.type === item || context.roleIds?.includes(item));
  }

  function stableSort(items = []){
    return [...items].sort((a, b) => {
      const order = (Number(a.order) || 1000) - (Number(b.order) || 1000);
      if (order) return order;
      return cleanText(a.id).localeCompare(cleanText(b.id));
    });
  }

  function dispatch(name, detail = {}){
    try { root.dispatchEvent(new CustomEvent(name, { detail })); } catch (_) {}
  }

  function currentOrgId(){
    return cleanText(root.__APP?.userOrgId || root.__APP?.orgId);
  }

  function currentBranchId(){
    return cleanText(root.Portal?.branchModules?.currentBranchId?.() || root.__APP?.userBranchId || root.__APP?.branchId || 'default') || 'default';
  }

  function normalizeRoots(target){
    if (!target) return {};
    if (target.nodeType === 1) return { main: target };
    return {
      main: target.main || target.mainRoot || target.root || null,
      left: target.left || target.leftRoot || null,
      toolbar: target.toolbar || target.toolbarRoot || null,
      overlay: target.overlay || target.overlayRoot || null,
      status: target.status || target.statusRoot || null
    };
  }

  function contextKey(options = {}){
    const entityType = cleanText(options.entityType || (options.project || options.projectId ? 'project' : (options.customer || options.customerId ? 'customer' : 'standalone')));
    const entityId = cleanText(options.entityId || options.projectId || options.project?.id || options.customerId || options.customer?.id || options.id || 'default');
    return [
      cleanText(options.orgId || currentOrgId()),
      cleanText(options.branchId || currentBranchId()),
      entityType,
      entityId,
      cleanText(options.scope || options.storeScope || '')
    ].join('::');
  }

  function createStore(options = {}){
    const key = cleanText(options.key) || contextKey(options);
    if (stores.has(key)) return stores.get(key);
    const normalize = typeof options.normalize === 'function' ? options.normalize : ((value) => value && typeof value === 'object' ? value : {});
    let loaded = false;
    let loadingPromise = null;
    let persisted = normalize(options.initial || {});
    let draft = clone(persisted);
    let dirty = false;
    const listeners = new Set();

    const snapshot = () => clone(draft);
    const notify = (meta = {}) => {
      const current = snapshot();
      listeners.forEach((listener) => {
        try { listener(current, meta); } catch (error) { console.warn('Embeddable app store listener failed', error); }
      });
      dispatch('fm:embeddable-apps:context-updated', {
        key,
        appId: options.appId || '',
        entityType: options.entityType || '',
        entityId: options.entityId || options.projectId || options.customerId || '',
        value: current,
        meta
      });
    };

    const load = async ({ force = false } = {}) => {
      if (loaded && !force) return snapshot();
      if (loadingPromise && !force) return loadingPromise;
      loadingPromise = (async () => {
        if (typeof options.load === 'function') {
          persisted = normalize(await options.load({ force, store }));
        }
        loaded = true;
        if (!dirty) draft = clone(persisted);
        notify({ type: 'load', source: options.source || 'embeddable_apps' });
        return snapshot();
      })();
      try { return await loadingPromise; }
      finally { loadingPromise = null; }
    };

    const setDraft = (next, meta = {}) => {
      draft = normalize(next);
      dirty = true;
      notify({ type: 'draft', ...meta });
      return snapshot();
    };
    const patchDraft = (updater, meta = {}) => {
      const base = snapshot();
      const next = typeof updater === 'function' ? updater(base) : { ...base, ...(updater || {}) };
      return setDraft(next, meta);
    };
    const save = async (next = draft, meta = {}) => {
      const normalized = normalize(next);
      if (typeof options.save === 'function') await options.save(normalized, { ...meta, store });
      persisted = clone(normalized);
      draft = clone(normalized);
      dirty = false;
      loaded = true;
      notify({ type: 'save', ...meta });
      return snapshot();
    };
    const subscribe = (listener) => {
      if (typeof listener !== 'function') return noop;
      listeners.add(listener);
      return () => listeners.delete(listener);
    };

    const store = {
      key,
      load,
      get: snapshot,
      setDraft,
      patchDraft,
      patch: patchDraft,
      save,
      refresh: (meta = {}) => load({ force: true }).then((value) => { notify({ type: 'refresh', ...meta }); return value; }),
      subscribe
    };
    stores.set(key, store);
    return store;
  }

  function createContext(options = {}, app = null, target = null){
    const roots = { ...(options.roots || {}), ...normalizeRoots(target || options.target || options.root) };
    const entity = options.entity || options.project || options.customer || null;
    const entityType = cleanText(options.entityType || (options.project || options.projectId ? 'project' : (options.customer || options.customerId ? 'customer' : (entity ? 'entity' : 'standalone'))));
    const entityId = cleanText(options.entityId || options.projectId || options.project?.id || options.customerId || options.customer?.id || entity?.id || '');
    const host = options.host || createHostBridge(options);
    const project = options.project || (entityType === 'project' ? entity : null);
    const customer = options.customer || (entityType === 'customer' ? entity : null);
    const portalCurrentUser = objectValue(root.Portal?.currentUser);
    const currentUser = mergeObjects(portalCurrentUser, options.currentUser);
    const user = options.user || currentUser.user || currentUser;
    const accessProfile = options.accessProfile || options.access_profile || currentUser.accessProfile || currentUser.access_profile || user?.access_profile || {};
    const permissions = options.permissions
      ?? currentUser.permissions
      ?? user?.permissions
      ?? user?.org_permissions?.items
      ?? root.Portal?.permissions
      ?? {};
    const roleIds = uniqueText([
      ...arrayValue(options.roleIds || options.role_ids),
      ...arrayValue(currentUser.roleIds || currentUser.role_ids),
      ...arrayValue(accessProfile.access_role_ids || accessProfile.role_ids),
      ...arrayValue(user?.roles || user?.role_ids),
      currentUser.role,
      user?.role,
      user?.org_permissions?.level
    ]);
    const entitlements = options.entitlements
      ?? options.appEntitlements
      ?? currentUser.entitlements
      ?? currentUser.appEntitlements
      ?? currentUser.app_entitlements
      ?? accessProfile.app_entitlements
      ?? accessProfile.entitlements
      ?? user?.entitlements
      ?? user?.app_entitlements
      ?? user?.app_access
      ?? {};
    const device = normalizedDevice(options.device || {});
    const context = {
      ...options,
      app,
      appId: app?.id || options.appId || '',
      instanceId: options.instanceId || `embeddable_app_${++instanceCounter}`,
      surface: options.surface || 'embedded',
      source: options.source || 'embeddable_apps',
      chrome: options.chrome || 'embedded',
      active: options.active !== false,
      roots,
      root: options.root || roots.main || null,
      panelRoot: options.panelRoot || roots.main || null,
      mainRoot: options.mainRoot || roots.main || null,
      leftRoot: options.leftRoot || roots.left || null,
      toolbarRoot: options.toolbarRoot || roots.toolbar || null,
      overlayRoot: options.overlayRoot || roots.overlay || null,
      statusRoot: options.statusRoot || roots.status || null,
      previewRoot: options.previewRoot || options.panelRoot || roots.main || null,
      entity,
      entityType,
      entityId,
      project,
      activeProject: options.activeProject || project,
      projectId: cleanText(options.projectId || (entityType === 'project' ? entityId : '')),
      customer,
      customerId: cleanText(options.customerId || (entityType === 'customer' ? entityId : '')),
      orgId: cleanText(options.orgId || currentOrgId()),
      branchId: cleanText(options.branchId || currentBranchId()),
      route: options.route || {},
      params: options.params || {},
      activeTab: options.activeTab || options.route?.tab || '',
      model: options.model || options.projectModel || null,
      projectModel: options.projectModel || options.model || null,
      mode: options.mode || '',
      vertical: options.vertical || '',
      capabilities: options.capabilities || root.Portal?.capabilities || {},
      language: options.language || root.PlatformLanguage?.forApp?.(app?.package || app?.id?.split(".")[1] || "platform"),
      featureFlags: options.featureFlags || root.Portal?.appFlags?.current?.() || {},
      flags: options.flags || root.Portal?.appFlags || null,
      currentUser,
      user,
      accessProfile,
      actor: options.actor || currentUser.actor || user,
      userId: cleanText(options.userId || currentUser.id || currentUser.user_id || user?.id),
      roleIds,
      roles: roleIds,
      entitlements,
      appExperience: options.appExperience || appExperience(),
      appEntitlements: entitlements,
      permissions,
      device,
      deviceClass: device.type,
      isMobile: device.mobile,
      isDesktop: device.desktop,
      host,
      projectWorkspace: options.projectWorkspace || host?.projectWorkspace || host,
      store: options.store || createStore({ ...options, appId: app?.id || options.appId || '' }),
      events: options.events || root,
      services: options.services || {},
      ui: options.ui || root.Portal?.ui || {},
      util: {
        clone,
        escapeHtml,
        cleanText,
        ...(root.Portal?.util || {}),
        ...(options.util || {})
      },
      extensions: []
    };
    context.extensions = getExtensionsFor(app?.id || options.appId || '', context);
    return context;
  }

  function createProjectContext(options = {}){
    const project = options.project || null;
    return createContext({
      ...options,
      entity: options.entity || project,
      entityType: 'project',
      entityId: options.entityId || options.projectId || project?.id || '',
      project,
      projectId: options.projectId || project?.id || ''
    });
  }

  function createHostBridge(options = {}){
    return {
      surface: options.surface || '',
      setActiveApp(appId, params){ options.onSetActiveApp?.(appId, params); },
      setRoute(routePatch, routeOptions = {}){
        if (typeof options.onSetRoute === 'function') return options.onSetRoute(routePatch, routeOptions);
        return root.Portal?.navigation?.write?.(routePatch, routeOptions) || root.Portal?.routeState?.set?.(routePatch, routeOptions);
      },
      pushRoute(routePatch, routeOptions = {}){
        return root.Portal?.navigation?.push?.(routePatch, routeOptions) || root.Portal?.routeState?.set?.(routePatch, { ...routeOptions, push:true });
      },
      replaceRoute(routePatch, routeOptions = {}){
        return root.Portal?.navigation?.replace?.(routePatch, routeOptions) || root.Portal?.routeState?.set?.(routePatch, routeOptions);
      },
      close(reason){ options.onClose?.(reason); },
      requestSave(reason){ return options.onRequestSave?.(reason); },
      autosaveSoon(reason){ return options.onAutosaveSoon?.(reason); },
      showDefaultLeft(){ options.onShowDefaultLeft?.(); },
      hideDefaultLeft(){ options.onHideDefaultLeft?.(); },
      setLeftMode(mode){ options.onSetLeftMode?.(mode); },
      setToolbar(items){ options.onSetToolbar?.(items || []); },
      setTitle(title, subtitle){ options.onSetTitle?.(title, subtitle); },
      showToast(title, message, ok){ return (options.showToast || root.Portal?.ui?.showToast || noop)(title, message, ok); },
      openOverlay(definition){ return options.onOpenOverlay?.(definition); },
      closeOverlay(id){ return options.onCloseOverlay?.(id); }
    };
  }

  function normalizeDependencyList(value){
    return Array.isArray(value) ? value.map(cleanText).filter(Boolean) : [];
  }

  function normalizeBundleList(definition = {}){
    const bundles = Array.isArray(definition.bundles) ? definition.bundles : [];
    return [...(definition.bundle ? [definition.bundle] : []), ...bundles]
      .map(cleanText)
      .filter(Boolean);
  }

  function normalizeApp(definition = {}){
    const id = cleanText(definition.id);
    if (!id) throw new Error('Embeddable app registration requires an id.');
    return {
      ...definition,
      id,
      title: cleanText(definition.title || definition.label || id),
      label: cleanText(definition.label || definition.title || id),
      surfaces: Array.isArray(definition.surfaces) ? definition.surfaces : ['embedded'],
      regions: Array.isArray(definition.regions) ? definition.regions : ['main'],
      dependencies: normalizeDependencyList(definition.dependencies),
      optionalDependencies: normalizeDependencyList(definition.optionalDependencies),
      order: Number.isFinite(definition.order) ? definition.order : 1000
    };
  }

  function registerApp(registered = {}){
    const appId = cleanText(registered.id);
    // A version of an app with split-test versions (below) is kept aside; the picked one is the app. A version is
    // the control's app (who has it, when it is on, its name and place) with its own code. A registration without
    // code or a version (the manifest's placeholder, an update of its details) is not a version: it applies to
    // whichever is installed.
    const hasCode = typeof registered.mount === 'function' || typeof registered.render === 'function';
    const variant = cleanText(registered.variant) || (declaredVariants(appId).length && hasCode ? controlVariantId(appId) : '');
    const control = variant && variant !== controlVariantId(appId) ? variantDefs.get(appId)?.get(controlVariantId(appId)) : null;
    const definition = control
      ? { ...Object.fromEntries(VARIANT_INHERITED.filter((key) => control[key] !== undefined).map((key) => [key, control[key]])), ...registered }
      : registered;
    const app = normalizeApp(definition);
    if (variant) {
      if (!variantDefs.has(app.id)) variantDefs.set(app.id, new Map());
      variantDefs.get(app.id).set(variant, registered);
      app.variant = variant;
      // A version that is not the pick waits, unless what is installed has no code yet: then it is the app until the
      // pick loads (the tab is listed from it: whether it is on, its placeholder), as the Original does at page start.
      const current = apps.get(app.id);
      if (current && (current.mount || current.render) && variant !== pickedVariant(app.id)) return current;
    }
    const installed = apps.get(app.id);
    const previous = (installed && (!variant || installed.variant === variant) ? installed : null) || {};
    const manifest = manifests.get(app.id) || {};
    const merged = {
      ...manifest,
      ...previous,
      ...app,
      order: Number.isFinite(definition.order)
        ? app.order
        : (Number.isFinite(previous.order) ? previous.order : (Number.isFinite(manifest.order) ? manifest.order : app.order)),
      surfaces: Array.isArray(definition.surfaces)
        ? app.surfaces
        : (Array.isArray(previous.surfaces) ? previous.surfaces : (Array.isArray(manifest.surfaces) ? manifest.surfaces : app.surfaces)),
      regions: Array.isArray(definition.regions)
        ? app.regions
        : (Array.isArray(previous.regions) ? previous.regions : (Array.isArray(manifest.regions) ? manifest.regions : app.regions)),
      dependencies: app.dependencies.length ? app.dependencies : normalizeDependencyList(previous.dependencies || manifest.dependencies),
      optionalDependencies: app.optionalDependencies.length ? app.optionalDependencies : normalizeDependencyList(previous.optionalDependencies || manifest.optionalDependencies)
    };
    apps.set(app.id, merged);
    root.Portal?.navigation?.registerApp?.(merged);
    dispatch('fm:embeddable-apps:app-registered', { appId: app.id, app: merged });
    return merged;
  }

  function unregisterApp(id){
    const appId = cleanText(id);
    if (!appId || !apps.has(appId)) return false;
    apps.delete(appId);
    dispatch('fm:embeddable-apps:app-unregistered', { appId });
    return true;
  }

  function getApp(id){
    return apps.get(cleanText(id)) || null;
  }

  function registerManifest(manifest = {}){
    const id = cleanText(manifest.id);
    if (!id) throw new Error('Embeddable app manifest requires an id.');
    manifests.set(id, {
      ...manifest,
      id,
      languageNamespaces: manifest.languageNamespaces || [manifest.package || id.split(".")[1] || "platform"],
      bundles: normalizeBundleList(manifest),
      dependencies: normalizeDependencyList(manifest.dependencies),
      optionalDependencies: normalizeDependencyList(manifest.optionalDependencies)
    });
    root.Portal?.navigation?.registerApp?.(manifest);
    return manifests.get(id);
  }

  function registerExtension(definition = {}){
    const id = cleanText(definition.id);
    if (!id) throw new Error('Embeddable app extension requires an id.');
    const extension = {
      ...definition,
      id,
      targets: Array.isArray(definition.targets) ? definition.targets.map(cleanText).filter(Boolean) : [],
      dependencies: Array.isArray(definition.dependencies) ? definition.dependencies.map(cleanText).filter(Boolean) : [],
      order: Number.isFinite(definition.order) ? definition.order : 1000,
      hooks: definition.hooks && typeof definition.hooks === 'object' ? definition.hooks : {}
    };
    extensions.set(id, extension);
    dispatch('fm:embeddable-apps:extension-registered', { extensionId: id, extension });
    return extension;
  }

  let capabilityAppIndex = null;
  let capabilityAppIndexStamp = '';
  /**
   * Org-level capability gate for embeddable apps. Registry-driven: any
   * capability node whose runtime_app_id matches this app id gates it; apps
   * may also name a capability key explicitly via access.capability. Apps
   * with no matching capability node are unaffected.
   */
  function capabilityAllowsApp(definition = {}, access = {}){
    const capabilitiesApi = root.Portal?.capabilities || root.PlatformAPI?.capabilities;
    const state = capabilitiesApi?.current?.();
    // App bundles re-register their definitions and may drop the manifest's
    // access object, so the manifest registry is checked too — it keeps the
    // capability tag assigned at manifest load.
    const manifestAccess = objectValue(manifests.get(cleanText(definition.id))?.access);
    const explicit = cleanText(access.capability || access.capability_key || definition.capability || manifestAccess.capability);
    // Capability-gated apps fail closed during startup. Until the org's
    // capability state resolves, rendering or mounting one would briefly show
    // disabled products and may run lifecycle work that should never start.
    // Ungated shell apps remain available while capability state is loading.
    if (!state?.definitions_by_key) return !explicit;
    // `capability_any`: other switches that show the app too (Communications with website chat alone).
    if (explicit) return [explicit, ...[].concat(access.capability_any || manifestAccess.capability_any || [])].some((key) => state.effective_by_key?.[key] === true);
    const stamp = cleanText(state.loaded_at) + ':' + cleanText(state.org_id);
    if (!capabilityAppIndex || capabilityAppIndexStamp !== stamp) {
      capabilityAppIndex = {};
      (state.definitions || []).forEach((node) => {
        const runtimeId = cleanText(node?.runtime_app_id);
        if (runtimeId) capabilityAppIndex[runtimeId] = node.key;
      });
      capabilityAppIndexStamp = stamp;
    }
    const key = capabilityAppIndex[cleanText(definition.id)];
    if (!key) return true;
    return state.effective_by_key?.[key] === true;
  }

  function evaluateDefinition(definition = {}, context = {}){
    const reasons = [];
    const rawAccess = typeof definition.access === 'function' ? definition.access(context) : definition.access;
    if (rawAccess === false) reasons.push('access_policy');
    const access = objectValue(rawAccess);
    const entitlement = entitlementFor(definition, context, access);
    const entitlementValue = entitlement.value;
    const entitlementRecord = objectValue(entitlementValue);
    const offered = entitlementRecord.offered === true && !!entitlementRecord.welcome;
    const entitlementState = cleanText(entitlementRecord.state || entitlementRecord.access || entitlementRecord.visibility).toLowerCase();

    const surface = cleanText(context.surface);
    if (Array.isArray(definition.surfaces) && definition.surfaces.length && surface && !definition.surfaces.includes(surface)) reasons.push('surface');

    const required = Array.isArray(definition.requiresContext) ? definition.requiresContext : [];
    const missingContext = required.filter((item) => {
      const key = cleanText(item);
      if (key === 'project') return !(context.project || context.projectId || context.entityType === 'project');
      if (key === 'customer') return !(context.customer || context.customerId || context.entityType === 'customer');
      if (key === 'org') return !context.orgId;
      if (key === 'branch') return !context.branchId;
      return !context[key];
    });
    if (missingContext.length) reasons.push(`context:${missingContext.join(',')}`);

    if (entitlement.found) {
      if (entitlementValue === false) reasons.push('entitlement');
      if (typeof entitlementValue === 'string' && ['deny', 'denied', 'hide', 'hidden', 'disabled', 'off', 'none'].includes(entitlementValue.toLowerCase())) reasons.push('entitlement');
      if (
        entitlementRecord.enabled === false
        || entitlementRecord.allowed === false
        || entitlementRecord.visible === false
        || entitlementRecord.injected === false
        || ['deny', 'denied', 'hide', 'hidden', 'disabled', 'off', 'none'].includes(entitlementState)
      ) reasons.push('entitlement');
      // App experience: shown only on the devices this person has it on.
      const visible = entitlementRecord.visible;
      if (visible && typeof visible === 'object' && visible[context.device?.type] !== true) reasons.push('device');
    } else if (arrayValue(objectValue(context.appExperience).app_ids).includes(definition.id)) {
      // An app the platform declares has no entitlement only when the organization has it off.
      reasons.push('organization_app_off');
    } else if (access.default === false || access.defaultVisible === false || access.default_visible === false) {
      reasons.push('entitlement_missing');
    }

    const permissionsAny = uniqueText(access.permissionsAny || access.permissions_any);
    const permissionsAll = uniqueText(access.permissionsAll || access.permissions_all || access.permissions || access.permission);
    const hasPermission = (key) => permissionEnabled(context.permissions, key);
    if (permissionsAny.length && !permissionsAny.some(hasPermission)) reasons.push('permission');
    if (permissionsAll.length && !permissionsAll.every(hasPermission)) reasons.push('permission');

    const rolesAny = uniqueText(access.rolesAny || access.roles_any || access.roles || access.role);
    const rolesAll = uniqueText(access.rolesAll || access.roles_all);
    if (rolesAny.length && !rolesAny.some((id) => context.roleIds?.includes(id))) reasons.push('role');
    if (rolesAll.length && !rolesAll.every((id) => context.roleIds?.includes(id))) reasons.push('role');


    const featureFlags = arrayValue(access.featureFlags || access.feature_flags || access.flags);
    const featureFlagsAny = arrayValue(access.featureFlagsAny || access.feature_flags_any || access.flagsAny);
    if (!offered && featureFlags.length && !featureFlags.every((rule) => flagValue(context, rule))) reasons.push('feature_flag');
    if (!offered && featureFlagsAny.length && !featureFlagsAny.some((rule) => flagValue(context, rule))) reasons.push('feature_flag');

    if (!offered && !capabilityAllowsApp(definition, access)) reasons.push('capability');

    if (typeof access.when === 'function' && !access.when(context)) reasons.push('access_condition');
    if (!offered && typeof definition.enabled === 'function' && !definition.enabled(context)) reasons.push('enabled');
    if (!offered && definition.enabled === false) reasons.push('enabled');

    const presentation = resolvePresentation(definition, context, entitlementValue);
    const definitionParams = typeof definition.params === 'function' ? definition.params(context) : definition.params;
    const params = mergeObjects(definitionParams, presentation.params, entitlementRecord.params);
    const definitionLayout = objectValue(definition.layout);
    const presentationLayout = objectValue(presentation.layout);
    const entitlementLayout = objectValue(entitlementRecord.layout);
    const layout = mergeObjects(definitionLayout, presentationLayout, entitlementLayout);
    const projectModalPresentation = presentation.projectModal || presentation.project_modal;
    const entitlementProjectModal = entitlementRecord.projectModal || entitlementRecord.project_modal;
    const projectModalLayout = mergeObjects(
      definitionLayout.projectModal || definitionLayout.project_modal,
      presentationLayout.projectModal || presentationLayout.project_modal,
      entitlementLayout.projectModal || entitlementLayout.project_modal,
      projectModalPresentation,
      entitlementProjectModal
    );
    if (Object.keys(projectModalLayout).length) {
      layout.projectModal = projectModalLayout;
    }
    const defaultHome = defaultHomeValue(definition, presentation, entitlementValue, context);
    return {
      allowed: reasons.length === 0,
      reasons: [...new Set(reasons)],
      access,
      entitlementKey: entitlement.key,
      entitlement: entitlementValue,
      presentation,
      params,
      layout,
      defaultHome
    };
  }

  function contextAllowed(definition = {}, context = {}){
    return evaluateDefinition(definition, context).allowed;
  }

  function metadataFor(app, context){
    const policy = evaluateDefinition(app, context);
    const resolvedParams = mergeObjects(context.params, policy.params);
    const resolvedLayout = mergeObjects(context.layout, policy.layout);
    const resolvedPresentation = mergeObjects(context.presentation, policy.presentation);
    const policyContext = { ...context, params: resolvedParams, layout: resolvedLayout, presentation: resolvedPresentation, entitlement: policy.entitlement };
    const visible = typeof app.visible === 'function' ? app.visible(policyContext) : app.visible !== false;
    const disabled = typeof app.disabled === 'function' ? app.disabled(context) : !!app.disabled;
    const pending = typeof app.pending === 'function' ? app.pending(context) : !!app.pending;
    const badge = typeof app.badge === 'function' ? app.badge(context) : app.badge;
    return {
      id: app.id,
      title: app.title || app.label || app.id,
      label: app.label || app.title || app.id,
      icon: app.icon || '',
      order: app.order,
      enabled: policy.allowed,
      eligible: policy.allowed,
      visible,
      disabled,
      pending,
      badge,
      reasons: policy.reasons,
      access: policy.access,
      entitlementKey: policy.entitlementKey,
      entitlement: policy.entitlement,
      params: resolvedParams,
      layout: resolvedLayout,
      presentation: resolvedPresentation,
      defaultHome: policy.defaultHome,
      regions: app.regions || ['main'],
      surfaces: app.surfaces || ['embedded'],
      app
    };
  }

  function listApps(filter = {}){
    const context = createContext(filter);
    return stableSort([...apps.values()]
      .map((app) => metadataFor(app, context))
      .filter((meta) => meta.enabled && meta.visible !== false));
  }

  function extensionDependenciesMet(extension){
    return (extension.dependencies || []).every((id) => extensions.has(id) || apps.has(id));
  }

  function getExtensionsFor(appId, context = {}){
    const id = cleanText(appId);
    return stableSort([...extensions.values()].filter((extension) => {
      if (extension.targets.length && !extension.targets.includes(id)) return false;
      if (!extensionDependenciesMet(extension)) return false;
      if (!contextAllowed(extension, context)) return false;
      return true;
    }));
  }

  function runHook(appId, hookName, payload, context = {}){
    return getExtensionsFor(appId, context).reduce((current, extension) => {
      const hook = extension.hooks?.[hookName];
      if (typeof hook !== 'function') return current;
      try {
        const next = hook(current, { ...context, extension });
        return next === undefined ? current : next;
      } catch (error) {
        console.warn(`Embeddable app extension hook failed: ${extension.id}.${hookName}`, error);
        dispatch('fm:embeddable-apps:extension-error', { appId, extensionId: extension.id, hookName, error });
        return current;
      }
    }, payload);
  }

  // A script is one file whatever its ?v=: index.php versions by content hash, the apps manifest by a release tag,
  // so comparing full URLs ran every library the page already had a second time (GP-449). Only `v` is ignored;
  // any other query parameter still makes a different script.
  function bundleKey(src){
    try {
      const url = new URL(src, document.baseURI);
      url.searchParams.delete('v');
      url.hash = '';
      return url.href;
    } catch (_) {
      return String(src || '').replace(/([?&])v=[^&#]*&?/, '$1').replace(/[?&#]$/, '');
    }
  }

  function presentScript(key){
    return Array.from(document.querySelectorAll('script[src]')).find((script) => bundleKey(script.src) === key) || null;
  }

  async function ensureBundle(src){
    const bundle = cleanText(src);
    if (!bundle) return true;
    const key = bundleKey(bundle);
    if (loadedBundles.has(key)) return true;
    const existing = presentScript(key);
    if (existing && existing.dataset.embeddableAppBundle == null) {
      // The page's own tag: parser-inserted scripts (defer included) have all run by DOMContentLoaded.
      if (document.readyState === 'loading') await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
      loadedBundles.add(key);
      return true;
    }
    await new Promise((resolve, reject) => {
      if (existing) {
        existing.addEventListener('load', resolve, { once: true });
        existing.addEventListener('error', reject, { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = bundle;
      script.async = false;
      script.dataset.embeddableAppBundle = key;
      script.onload = resolve;
      script.onerror = (error) => { script.remove(); reject(error); };
      document.head.appendChild(script);
    });
    loadedBundles.add(key);
    return true;
  }

  // Files the page left for later (portal/lazy-files.php, docs/architecture/lazy-apps.md):
  //   lazy      path -> the address its script tag had, in the order the page runs them
  //   needs     path -> waiting files that file refers to
  //   provides  global name -> the waiting file that defines it (for need())
  //   versions  path -> content version of every other file an app declares
  // A page without it (anything but the portal) loads bundles exactly as the manifest writes them.
  const appFiles = root.__FM_APP_FILES && typeof root.__FM_APP_FILES === 'object' ? root.__FM_APP_FILES : null;
  const waitingOrder = new Map(Object.keys(appFiles?.lazy || {}).map((file, index) => [file, index]));

  function bundlePath(src){
    try { return decodeURIComponent(new URL(src, document.baseURI).pathname).replace(/^\/+/, ''); }
    catch (_) { return ''; }
  }

  /** The address to load a file from: its tag's own for a waiting file, else the given one at its content version. */
  function bundleUrl(path, declared){
    if (appFiles?.lazy?.[path]) return appFiles.lazy[path];
    const version = appFiles?.versions?.[path];
    if (!version || !declared) return declared || '';
    try { const url = new URL(declared, document.baseURI); url.searchParams.set('v', version); return url.href; }
    catch (_) { return declared; }
  }

  /**
   * What to load for a list of bundles: first every waiting file they lead to, in the order the page runs them
   * (as when the page loaded them all at start), then the rest in the order given.
   */
  function expandBundles(bundles = []){
    if (!appFiles) return bundles;
    const paths = bundles.map(bundlePath);
    const seen = new Set();
    const waiting = [];
    const visit = (path) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      if (waitingOrder.has(path)) waiting.push(path);
      (appFiles.needs?.[path] || []).forEach(visit);
    };
    paths.forEach(visit);
    waiting.sort((a, b) => waitingOrder.get(a) - waitingOrder.get(b));
    return [
      ...waiting.map((path) => bundleUrl(path)),
      ...bundles.map((bundle, index) => (waitingOrder.has(paths[index]) ? '' : bundleUrl(paths[index], bundle))).filter(Boolean)
    ];
  }

  async function ensureBundles(definition = {}){
    const bundles = expandBundles(normalizeBundleList(definition));
    const namespaces = bundles.map(bundle => String(bundle).match(/\/libraries\/apps\/([^/]+)/)?.[1]).filter(Boolean);
    await root.PlatformLanguage?.ensure?.(namespaces);
    for (const bundle of bundles) await ensureBundle(bundle);
    return true;
  }

  // Loads of the same files asked for at once are one load; a failed one is forgotten so the next ask tries again.
  const fileLoads = new Map();
  function ensureFiles(files = []){
    const bundles = [].concat(files).map(cleanText).filter(Boolean);
    const key = bundles.join('\n');
    if (!fileLoads.has(key)) {
      const load = ensureBundles({ bundles }).finally(() => { if (fileLoads.get(key) === load) fileLoads.delete(key); });
      fileLoads.set(key, load);
    }
    return fileLoads.get(key);
  }

  /**
   * Something a waiting file defines, loaded first if it is not there yet: `await need('FirstMateX')` in code that
   * runs at page start and may only reach a waiting file through here (lazy-files.json "routed"). Resolves with the
   * global (a dotted name reads through, `Portal.modules.x`), or undefined when nothing provides it.
   */
  async function need(name){
    const read = () => String(name || '').split('.').reduce((value, key) => (value == null ? undefined : value[key]), root);
    const present = read();
    if (present !== undefined) return present;
    const file = appFiles?.provides?.[name];
    if (!file) return undefined;
    await ensureFiles(['/' + file]);
    return read();
  }

  // Fetching ahead: the files of apps the person is likely to open are put in the browser's cache while the page is
  // idle, without running them, so opening the app does not wait for the network.
  const fetchedAhead = new Set();
  function fetchAhead(appIds = []){
    if (!appFiles || !document.head) return 0;
    let added = 0;
    const seenApps = new Set();
    const collect = (id) => {
      if (seenApps.has(id)) return [];
      seenApps.add(id);
      const manifest = manifests.get(id);
      if (!manifest || apps.get(id)?.mount || apps.get(id)?.render) return [];
      return [...normalizeDependencyList(manifest.dependencies).flatMap(collect), ...expandBundles(normalizeBundleList(manifest))];
    };
    for (const url of [].concat(appIds).map(cleanText).flatMap(collect)) {
      const key = bundleKey(url);
      if (fetchedAhead.has(key) || loadedBundles.has(key) || presentScript(key)) continue;
      fetchedAhead.add(key);
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.as = 'script';
      link.href = url;
      document.head.appendChild(link);
      added += 1;
    }
    return added;
  }

  async function ensureAppReady(appId, seen = new Set()){
    const id = cleanText(appId);
    if (!id || seen.has(id)) return apps.get(id) || null;
    seen.add(id);
    const manifest = manifests.get(id);
    await root.PlatformLanguage?.ensure?.(manifest?.languageNamespaces || [manifest?.package || id.split(".")[1] || "platform"]);
    let app = apps.get(id) || null;
    const dependencies = [
      ...normalizeDependencyList(manifest?.dependencies),
      ...normalizeDependencyList(app?.dependencies)
    ].filter((dep, index, list) => list.indexOf(dep) === index);
    for (const dependencyId of dependencies) await ensureAppReady(dependencyId, seen);
    if (manifest && (!app || (!app.mount && !app.render))) {
      await ensureBundles(manifest);
      app = apps.get(id) || app;
    }
    if (cleanText(app?.variant) && app.variant !== pickedVariant(id)) app = await installVariant(id) || app;
    return app;
  }

  // ---- Split-test versions (GP-607, docs/architecture/dev-console.md "App versions") ----------------------------
  // A manifest entry may list `variants: [{ id, label, bundles }]`, the first being the control (what the entry's own
  // bundles load); a version's file registers the app with `variant: '<id>'`. Which one opens is the person's pick,
  // `app_variants` in their preferences, followed only for the development tools audience (the dev console's: never
  // in demo mode or production). Everyone else always gets the control.
  const variantDefs = new Map();
  // This browser tab's own picks (sessionStorage, shared by the tab's frames): two tabs can show two versions side by
  // side. A pick is also saved to the person's preferences, which is where a new tab starts.
  const VARIANT_TAB_KEY = 'fm-app-variants';
  function tabVariantPicks(){
    try { const value = JSON.parse(root.sessionStorage?.getItem(VARIANT_TAB_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; }
    catch (_) { return {}; }
  }
  function setTabVariantPick(id, variant){
    try { root.sessionStorage?.setItem(VARIANT_TAB_KEY, JSON.stringify({ ...tabVariantPicks(), [id]:variant })); } catch (_) {}
  }
  const VARIANT_INHERITED = ['enabled', 'visible', 'order', 'title', 'label', 'terminologyKey', 'icon', 'access', 'capability', 'surfaces', 'regions', 'requiresContext'];
  function declaredVariants(id){
    const list = manifests.get(cleanText(id))?.variants;
    return Array.isArray(list) ? list.filter((entry) => cleanText(entry?.id)) : [];
  }
  function controlVariantId(id){ return cleanText(declaredVariants(id)[0]?.id) || 'control'; }
  function frameWindows(){
    const list = [root];
    try { if (root.top && root.top !== root) list.push(root.top); } catch (_) {}
    return list;
  }
  function variantsOn(){
    return frameWindows().some((win) => { try { return !!win.FirstMateDevConsole; } catch (_) { return false; } });
  }
  function storedVariantPick(id){
    for (const win of frameWindows()) {
      try {
        const picks = win.Portal?.currentUser?.identity?.preferences?.app_variants;
        if (picks && typeof picks === 'object' && cleanText(picks[id])) return cleanText(picks[id]);
      } catch (_) {}
    }
    return '';
  }
  function pickedVariant(appId){
    const id = cleanText(appId);
    const list = declaredVariants(id);
    if (list.length < 2 || !variantsOn()) return controlVariantId(id);
    const tabPick = cleanText(tabVariantPicks()[id]);
    const pick = tabPick || storedVariantPick(id);
    return list.some((entry) => cleanText(entry.id) === pick) ? pick : controlVariantId(id);
  }
  /** Loads the picked version's files if needed and makes it the app. Resolves with the app, or null. */
  async function installVariant(appId){
    const id = cleanText(appId);
    const pick = pickedVariant(id);
    if (!variantDefs.get(id)?.has(pick)) {
      const declared = declaredVariants(id).find((entry) => cleanText(entry.id) === pick);
      const bundles = normalizeBundleList(declared || {});
      await ensureBundles(bundles.length ? { bundles } : (manifests.get(id) || {}));
    }
    const definition = variantDefs.get(id)?.get(pick);
    if (!definition || pickedVariant(id) !== pick) return null;
    return apps.get(id)?.variant === pick ? apps.get(id) : registerApp({ ...definition, variant:pick });
  }
  /** Puts every app whose installed version is not the picked one right, and tells the hosts to open it again. */
  async function reconcileVariants(){
    for (const id of [...variantDefs.keys()]) {
      const installed = cleanText(apps.get(id)?.variant);
      if (!installed || installed === pickedVariant(id)) continue;
      const app = await installVariant(id).catch((error) => { console.warn(`App version failed to load: ${id}`, error); return null; });
      if (app) dispatch('fm:embeddable-apps:variant-changed', { appId:id, variant:app.variant });
    }
  }
  const variants = {
    /** [{ id, label, control, active }] for an app with more than one version, for the dev audience; else []. */
    list(appId){
      const id = cleanText(appId);
      const list = declaredVariants(id);
      if (list.length < 2 || !variantsOn()) return [];
      const picked = pickedVariant(id);
      return list.map((entry, index) => ({ id:cleanText(entry.id), label:cleanText(entry.label || entry.id), control:index === 0, active:cleanText(entry.id) === picked }));
    },
    picked: pickedVariant,
    enabled: variantsOn,
    reconcile: reconcileVariants,
    /** Picks the version this person opens: shown at once here, saved to their preferences for every page. */
    async pick(appId, variantId){
      const id = cleanText(appId);
      const next = cleanText(variantId);
      if (!variantsOn() || !declaredVariants(id).some((entry) => cleanText(entry.id) === next)) return false;
      setTabVariantPick(id, next);
      await reconcileVariants();
      const app = await installVariant(id);
      // The other frames of this tab (the portal, project windows) follow; other tabs keep their own.
      for (const win of tabFrames()) {
        if (win === root) continue;
        try { void win.FirstMateEmbeddableApps?.variants?.reconcile?.(); } catch (_) {}
      }
      const prefs = root.PlatformAPI?.preferences;
      if (typeof prefs?.patch === 'function') {
        const control = next === controlVariantId(id);
        const result = await prefs.patch({ app_variants:{ [id]:control ? null : next } }).catch((error) => { console.warn('App version pick was not saved', error); return null; });
        const saved = result?.preferences?.app_variants;
        const identity = root.Portal?.currentUser?.identity;
        if (identity && saved && typeof saved === 'object') identity.preferences = { ...(identity.preferences || {}), app_variants:saved };
      }
      return !!app;
    },
    /**
     * The development marker for a tile in More apps (the portal's and a window's Edit view): the open version's name,
     * a tap opens the list of versions. '' for an app with one version and for anyone outside the dev audience.
     */
    marker(appId){
      const list = variants.list(appId);
      if (!list.length) return '';
      const active = list.find((entry) => entry.active) || list[0];
      const words = `Version: ${active.label}. Pick a version`;
      return `<button type="button" class="fm-app-variant-marker" data-fm-app-variant="${escapeHtml(appId)}" aria-haspopup="menu" aria-label="${escapeHtml(words)}" data-fm-tooltip="${escapeHtml(words)}"><i class="fas fa-code-branch" aria-hidden="true"></i>${escapeHtml(active.label)}</button>`;
    },
    /** Wires the markers inside `container`: picking a version saves it and calls `onPicked(appId, variantId)`. */
    bind(container, { onPicked, signal } = {}){
      if (!container?.querySelectorAll) return;
      variantStyles(container.ownerDocument || document);
      container.querySelectorAll('[data-fm-app-variant]').forEach((button) => {
        const open = (event) => { event.preventDefault(); event.stopPropagation(); openVariantMenu(button, onPicked); };
        button.addEventListener('click', open, signal ? { signal } : undefined);
        // A tile that is dragged or that opens its app on pointerdown must not see the marker's press.
        button.addEventListener('pointerdown', (event) => event.stopPropagation(), signal ? { signal } : undefined);
      });
    }
  };
  function variantStyles(doc){
    if (doc.getElementById('fmAppVariantCss')) return;
    const style = doc.createElement('style');
    style.id = 'fmAppVariantCss';
    style.textContent = `
.fm-app-variant-marker{position:absolute;z-index:3;top:8px;right:8px;display:inline-flex;align-items:center;gap:4px;max-width:calc(100% - 44px);height:18px;padding:0 6px;border:1px dashed #7a5af8;border-radius:99px;background:#f4f3ff;color:#5925dc;font-family:inherit;font-size:9px;font-weight:800;line-height:1;letter-spacing:.02em;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
:is(.fm-wve-pill,.fm-advanced-app-status-pills)~.fm-app-variant-marker{top:30px}
.fm-app-variant-marker i{font-size:8px}.fm-app-variant-marker:hover,.fm-app-variant-marker:focus-visible,.fm-app-variant-marker[aria-expanded=true]{background:#7a5af8;color:#fff;border-style:solid;outline:none}
.fm-app-variant-menu{position:fixed;z-index:2147483600;min-width:150px;padding:4px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);box-shadow:0 12px 32px rgba(16,24,40,.22);font-family:inherit;font-size:12px;font-weight:600;line-height:1.3;color:var(--fm-text,#1d2939)}
.fm-app-variant-menu header{padding:6px 8px 4px;color:#7a5af8;font-size:9px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}
.fm-app-variant-menu button{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:7px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.fm-app-variant-menu button:hover,.fm-app-variant-menu button:focus-visible{background:var(--fm-surface-hover,#f2f4f7);outline:none}
.fm-app-variant-menu button i{width:12px;color:#7a5af8;font-size:10px}.fm-app-variant-menu small{margin-left:auto;color:var(--fm-text-muted,#98a2b3);font-size:10px;font-weight:700}`;
    (doc.head || doc.documentElement).append(style);
  }
  let variantMenu = null;
  function closeVariantMenu(){
    if (!variantMenu) return;
    variantMenu.dispose();
    variantMenu = null;
  }
  function openVariantMenu(button, onPicked){
    const reopen = variantMenu?.button === button;
    closeVariantMenu();
    if (reopen) return;
    const appId = cleanText(button.dataset.fmAppVariant);
    const list = variants.list(appId);
    if (!list.length) return;
    const doc = button.ownerDocument;
    const menu = doc.createElement('div');
    menu.className = 'fm-app-variant-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `<header>Dev · versions</header>${list.map((entry) => `<button type="button" role="menuitemradio" aria-checked="${entry.active ? 'true' : 'false'}" data-variant="${escapeHtml(entry.id)}"><i class="fas ${entry.active ? 'fa-check' : ''}" aria-hidden="true"></i>${escapeHtml(entry.label)}${entry.control ? '<small>control</small>' : ''}</button>`).join('')}`;
    (doc.body || doc.documentElement).append(menu);
    const rect = button.getBoundingClientRect();
    const view = doc.defaultView || root;
    const width = menu.offsetWidth, height = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(rect.left, view.innerWidth - width - 8))}px`;
    menu.style.top = `${rect.bottom + 6 + height > view.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : rect.bottom + 6}px`;
    button.setAttribute('aria-expanded', 'true');
    const outside = (event) => { if (!menu.contains(event.target) && event.target !== button && !button.contains(event.target)) closeVariantMenu(); };
    const keys = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeVariantMenu(); button.focus?.({ preventScroll:true }); } };
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('keydown', keys, true);
    variantMenu = { button, dispose(){ menu.remove(); button.setAttribute('aria-expanded', 'false'); doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', keys, true); } };
    menu.querySelectorAll('[data-variant]').forEach((option) => option.addEventListener('click', async (event) => {
      event.stopPropagation();
      const variantId = option.dataset.variant;
      closeVariantMenu();
      await variants.pick(appId, variantId);
      onPicked?.(appId, variantId);
    }));
    menu.querySelector('[aria-checked=true]')?.focus?.({ preventScroll:true });
  }
  function tabFrames(){
    const out = [];
    const visit = (win, depth) => {
      if (!win || depth > 4 || out.includes(win)) return;
      out.push(win);
      try { for (let i = 0; i < win.frames.length; i += 1) visit(win.frames[i], depth + 1); } catch (_) {}
    };
    try { visit(root.top || root, 0); } catch (_) { visit(root, 0); }
    return out;
  }
  // The dev console answers who is in the audience after the page starts: picks made earlier take effect then.
  for (const win of frameWindows()) {
    try { win.addEventListener('fm:dev-console:ready', () => { void reconcileVariants(); }); } catch (_) {}
  }
  root.addEventListener?.('fm:user-preferences:updated', () => { void reconcileVariants(); });

  function prepareApp(appId){
    if (!preparingApps.has(appId)) {
      const promise = ensureAppReady(appId).finally(() => preparingApps.delete(appId));
      preparingApps.set(appId, promise);
    }
    return preparingApps.get(appId);
  }

  // ---------------------------------------------------------------- stylesheets (GP-675)
  // An app that brings its stylesheet as a <link> (Doc Studio's documents.css, the CRM's crm.css, ...) draws at once,
  // and until the file arrives the page shows its raw HTML. While an app mounts, any of this site's stylesheets still
  // on its way (added before the mount or during it) keeps the app's root covered by a spinner: the app draws
  // underneath, unseen, and shows once every one of them has loaded or failed, or after STYLE_WAIT_MS at the most, so a
  // stylesheet that never comes never leaves a blank app. Apps need do nothing; code outside a mount that adds a
  // stylesheet can wait for it with FirstMateEmbeddableApps.stylesheet(href, { id }).
  const STYLE_WAIT_MS = 10000;
  const settledSheets = new WeakSet();
  const sheetWaits = new WeakMap();
  const styleGates = new WeakMap();
  const markSettled = (event) => { if (event.target?.localName === 'link') settledSheets.add(event.target); };
  document.addEventListener?.('load', markSettled, true);
  document.addEventListener?.('error', markSettled, true);
  // The page's own stylesheets have all loaded or failed before a script that follows them runs; one that failed
  // must not hold every mount for STYLE_WAIT_MS.
  document.querySelectorAll?.('link[rel~="stylesheet" i]').forEach((link) => settledSheets.add(link));

  function stylesheetPending(link){
    if (link?.localName !== 'link' || !link.isConnected || link.sheet || link.disabled || settledSheets.has(link)) return false;
    const rel = ` ${String(link.rel || '').toLowerCase()} `;
    if (!rel.includes(' stylesheet ') || rel.includes(' alternate ')) return false;
    // Only this site's files: a font sheet from another origin draws nothing of the app's own.
    try { return new URL(link.href, document.baseURI).origin === location.origin; } catch (_) { return false; }
  }

  /** Settles once the stylesheet has loaded or failed (true), or after STYLE_WAIT_MS (false). */
  function stylesheetSettled(link){
    if (!stylesheetPending(link)) return Promise.resolve(true);
    if (!sheetWaits.has(link)) {
      sheetWaits.set(link, new Promise((resolve) => {
        const done = (loaded) => {
          clearTimeout(timer);
          link.removeEventListener('load', onEvent);
          link.removeEventListener('error', onEvent);
          settledSheets.add(link);
          sheetWaits.delete(link);
          resolve(loaded);
        };
        const onEvent = () => done(true);
        const timer = setTimeout(() => done(false), STYLE_WAIT_MS);
        link.addEventListener('load', onEvent);
        link.addEventListener('error', onEvent);
      }));
    }
    return sheetWaits.get(link);
  }

  const pendingStylesheets = () => [...document.querySelectorAll('link[rel~="stylesheet" i]')].filter(stylesheetPending);

  /**
   * Adds a stylesheet once (found again by id, or by address without its ?v=) and resolves when it has loaded or
   * failed, or after STYLE_WAIT_MS: `await FirstMateEmbeddableApps.stylesheet(url, { id })` before drawing with it.
   */
  function stylesheet(href, options = {}){
    const id = cleanText(options.id);
    const key = bundleKey(href);
    let link = (id && document.getElementById(id))
      || [...document.querySelectorAll('link[rel~="stylesheet" i]')].find((node) => bundleKey(node.href) === key);
    if (!link) {
      link = document.createElement('link');
      link.rel = 'stylesheet';
      if (id) link.id = id;
      link.href = new URL(href, document.baseURI).href;
      document.head.appendChild(link);
    }
    return stylesheetSettled(link);
  }

  function ensureStyleGateCss(){
    if (document.getElementById('fm-styles-wait-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-styles-wait-css';
    style.textContent = `
[data-fm-styles-pending]>:not(.fm-styles-wait){opacity:0!important;pointer-events:none!important}
.fm-styles-wait{position:absolute;inset:0;z-index:2147483000;display:flex;align-items:flex-start;justify-content:center;padding:72px 24px;box-sizing:border-box;pointer-events:none;animation:fm-styles-wait-in .2s .15s both}
.fm-styles-wait>span:first-child{width:20px;height:20px;flex:none;border:2px solid var(--fm-border-strong,#d0d5dd);border-top-color:var(--primary,#d93025);border-radius:50%;animation:fm-styles-wait-spin .8s linear infinite}
@keyframes fm-styles-wait-spin{to{transform:rotate(360deg)}}@keyframes fm-styles-wait-in{from{opacity:0}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.fm-styles-wait,.fm-styles-wait>span:first-child{animation:none}}`;
    document.head.appendChild(style);
  }

  /**
   * Watches the head while an app mounts on rootEl. Returns { mounted(), release() }: mounted() stops watching and
   * uncovers the root once what it waits for has settled; release() uncovers it now (the mount failed or was replaced).
   */
  function gateStyles(rootEl){
    styleGates.get(rootEl)?.release();
    if (typeof MutationObserver !== 'function' || !document.head) return { mounted: noop, release: noop };
    const waits = new Set();
    let covered = false, released = false, previousPosition = null, ownsBusy = false, wait = null;
    const cover = () => {
      if (released || !rootEl.isConnected) return;
      if (!covered) {
        covered = true;
        ensureStyleGateCss();
        rootEl.setAttribute('data-fm-styles-pending', '');
        ownsBusy = !rootEl.hasAttribute('aria-busy');
        if (ownsBusy) rootEl.setAttribute('aria-busy', 'true');
        if (getComputedStyle(rootEl).position === 'static') { previousPosition = rootEl.style.position; rootEl.style.position = 'relative'; }
      }
      // The app may have replaced the root's children since: the message goes back in.
      if (wait?.parentNode === rootEl) return;
      // A spinner only (no copy of its own); the root says it is busy.
      wait = document.createElement('div');
      wait.className = 'fm-styles-wait';
      wait.setAttribute('aria-hidden', 'true');
      wait.appendChild(document.createElement('span'));
      rootEl.appendChild(wait);
    };
    const watch = (link) => {
      if (!stylesheetPending(link)) return;
      waits.add(stylesheetSettled(link));
      cover();
    };
    pendingStylesheets().forEach(watch);
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node.localName === 'link') watch(node);
    });
    observer.observe(document.head, { childList: true });
    const gate = {
      release(){
        if (released) return;
        released = true;
        observer.disconnect();
        if (styleGates.get(rootEl) === gate) styleGates.delete(rootEl);
        wait?.remove();
        if (!covered) return;
        rootEl.removeAttribute('data-fm-styles-pending');
        if (ownsBusy) rootEl.removeAttribute('aria-busy');
        if (previousPosition !== null) rootEl.style.position = previousPosition;
      },
      mounted(){
        if (released) return;
        // Links the app added in its last synchronous step have not been reported to the observer yet.
        observer.takeRecords().forEach((record) => record.addedNodes.forEach((node) => { if (node.localName === 'link') watch(node); }));
        observer.disconnect();
        if (!covered) { gate.release(); return; }
        cover();
        void Promise.all([...waits]).then(() => gate.release());
      }
    };
    styleGates.set(rootEl, gate);
    return gate;
  }

  /** Whether a root already shows a loading message of its own: a status the host or the app's panelHtml drew. */
  function ownLoadingState(rootEl){
    return [...rootEl.querySelectorAll('[role="status"]')].some(node=>!node.matches('.fm-opening-status') && !node.closest('[hidden]') && !!node.textContent.trim());
  }

  async function mount(target, appId, options = {}){
    const id = cleanText(appId);
    const roots = normalizeRoots(target);
    const rootEl = roots.main || target;
    if (!rootEl) throw new Error(`Embeddable app "${id}" mount requires a root.`);
    const previous = mounted.get(rootEl);
    if (previous?.destroy) {
      try { previous.destroy(); } catch (error) { console.warn('Embeddable app destroy failed', error); }
    }
    mounting.get(rootEl)?.cancel();
    const opening=root.FirstMateWindows?.opening;
    const connectedAtStart=!!rootEl.isConnected;
    const loading=connectedAtStart?opening?.begin(rootEl):null;
    // A tab whose placeholder already says it is loading (Finance's "Loading Finance…", a portal tab's loader) keeps
    // that one message: the opening's own "Loading…" stays hidden unless the mount fails (GP-9).
    const openingStatus=loading&&ownLoadingState(rootEl)?rootEl.querySelector(':scope > .fm-opening-status:last-child'):null;
    if(openingStatus)openingStatus.style.display='none';
    const abort=new AbortController();
    const request={cancel(){abort.abort();loading?.cancel();}};
    mounting.set(rootEl,request);
    const isCurrent=()=>!abort.signal.aborted && (!connectedAtStart || rootEl.isConnected) && mounting.get(rootEl)===request;
    let styleGate=null;
    try {
    if(loading)await opening.wait(loading.painted,loading.signal);
    if(!isCurrent())return null;
    const manifest = manifests.get(id);
    const candidate = apps.get(id) || manifest;
    const candidateContext = createContext({ ...options, appId: id }, candidate, roots);
    const candidatePolicy = candidate && evaluateDefinition(candidate, candidateContext);
    // Offered apps may prepare code, but never mount or fetch operational data before activation.
    const ready = candidatePolicy?.entitlement?.offered ? Promise.resolve(candidate) : prepareApp(id);
    const app = await (loading?opening.wait(ready,loading.signal):ready) || apps.get(id);
    if(!isCurrent())return null;
    if (!app) {
      rootEl.innerHTML = `<div class="fm-app-unavailable">${((v0) => globalThis.PlatformLanguage?.htmlText("app-runtime","m_51b27800c625b8",`App "${v0}" is unavailable.`,{v0}) ?? `App "${v0}" is unavailable.`)(escapeHtml(id))}</div>`;
      const missing = { appId: id, destroy(){ rootEl.innerHTML = ''; } };
      mounted.set(rootEl, missing);
      return missing;
    }
    const context = createContext({ ...options, appId: id, roots: { ...roots, ...(options.roots || {}) } }, app, roots);
    context.signal=loading?.signal || abort.signal;
    context.isCurrent=isCurrent;
    const policy = evaluateDefinition(app, context);
    context.params = mergeObjects(context.params, policy.params);
    context.layout = mergeObjects(context.layout, policy.layout);
    context.presentation = mergeObjects(context.presentation, policy.presentation);
    context.entitlement = policy.entitlement;
    context.entitlementKey = policy.entitlementKey;
    context.defaultHome = policy.defaultHome;
    context.accessDecision = policy;
    if (!policy.allowed) {
      rootEl.innerHTML = '';
      const denied = {
        appId: id,
        denied: true,
        reasons: policy.reasons,
        context,
        setActive: noop,
        update: noop,
        beforeLeave: noop,
        destroy(){ if (mounted.get(rootEl) === denied) mounted.delete(rootEl); }
      };
      mounted.set(rootEl, denied);
      dispatch('fm:embeddable-apps:app-denied', { appId: id, context, reasons: policy.reasons });
      return denied;
    }
    if (policy.entitlement?.offered) context.preload = () => prepareApp(id);
    // The real app never shares its root with an advertisement left by a host that did not destroy the welcome.
    else if (rootEl.classList?.contains('fm-app-welcome-host')) {
      rootEl.querySelectorAll(':scope > .fm-app-welcome').forEach((node) => node.remove());
      rootEl.classList.remove('fm-app-welcome-host');
    }
    // GP-675: the app's own stylesheets are on the page before anyone sees it.
    styleGate=gateStyles(rootEl);
    const handle = policy.entitlement?.offered
      ? await (await import(new URL('./app-welcome.js?v=20261119-gp87', runtimeScriptUrl).href)).mountWelcome(context)
      : await (typeof app.mount === 'function'
      ? app.mount(context)
      : (typeof app.render === 'function' ? app.render(context) : null)) || {};
    if(!isCurrent()){styleGate.release();handle.destroy?.();return null;}
    styleGate.mounted();
    // An app that adds its page beside the host's "Loading…" placeholder instead of replacing the root (Feedback,
    // Pricebook) would sit under it: a blank screen above the app, or no app at all in a full-bleed tab (FM-481).
    const children=[...(rootEl.children||[])].filter(node=>!node.matches?.('.fm-styles-wait'));
    const placeholders=children.filter(node=>node.matches?.('.fm-tab-loading:not(.is-overlay)'));
    if(placeholders.length&&children.length>placeholders.length)placeholders.forEach(node=>node.remove());
    const destroySource = typeof handle.destroy === 'function'
      ? handle.destroy
      : (typeof handle.unmount === 'function' ? handle.unmount : noop);
    const setActiveSource = typeof handle.setActive === 'function'
      ? handle.setActive
      : ((active) => {
        if (active && typeof handle.activate === 'function') return handle.activate(context);
        if (!active && typeof handle.deactivate === 'function') return handle.deactivate(context);
        return undefined;
      });
    const updateSource = typeof handle.update === 'function'
      ? handle.update
      : ((nextContext = {}) => {
        if (typeof handle.render === 'function') return handle.render({ ...context, ...nextContext });
        return undefined;
      });
    const beforeLeaveSource = typeof handle.beforeLeave === 'function' ? handle.beforeLeave : noop;
    const destroy = destroySource.bind(handle);
    const wrapped = {
      ...handle,
      appId: id,
      context,
      setActive: setActiveSource.bind(handle),
      update: updateSource.bind(handle),
      beforeLeave: beforeLeaveSource.bind(handle),
      destroy(){
        request.cancel();
        styleGate?.release();
        if(mounting.get(rootEl)===request)mounting.delete(rootEl);
        try { destroy(); }
        finally {
          if (mounted.get(rootEl) === wrapped) mounted.delete(rootEl);
          dispatch('fm:embeddable-apps:app-destroyed', { appId: id, context });
        }
      }
    };
    mounted.set(rootEl, wrapped);
    dispatch('fm:embeddable-apps:app-mounted', { appId: id, context });
    return wrapped;
    }catch(error){
      styleGate?.release();
      if(!isCurrent())return null;
      openingStatus?.style.removeProperty('display');
      loading?.fail({retry:()=>{void mount(target,appId,options).catch(noop);}});
      throw error;
    }finally{
      loading?.complete();
      if(mounting.get(rootEl)===request && !mounted.has(rootEl))mounting.delete(rootEl);
    }
  }

  function unmount(target){
    const roots = normalizeRoots(target);
    const rootEl = roots.main || target;
    if(rootEl){mounting.get(rootEl)?.cancel();mounting.delete(rootEl);}
    const handle = rootEl ? mounted.get(rootEl) : null;
    if (handle?.destroy) handle.destroy();
  }

  function createAppInstance(context, lifecycle = {}){
    let destroyed = false;
    lifecycle.render?.(context);
    return {
      context,
      setActive(active){ if (!destroyed) lifecycle.setActive?.(active, context); },
      update(nextContext = {}) {
        if (destroyed) return;
        Object.assign(context, nextContext);
        lifecycle.update?.(context);
      },
      beforeLeave(nextAppId){ return destroyed ? undefined : lifecycle.beforeLeave?.(nextAppId, context); },
      destroy(){
        if (destroyed) return;
        destroyed = true;
        lifecycle.destroy?.(context);
      }
    };
  }

  function diagnostics(filter = {}){
    const context = createContext(filter);
    return {
      apps: stableSort([...apps.values()]).map((app) => metadataFor(app, context)),
      manifests: stableSort([...manifests.values()]),
      extensions: stableSort([...extensions.values()]).map((extension) => ({
        id: extension.id,
        targets: extension.targets,
        dependencies: extension.dependencies,
        enabled: contextAllowed(extension, context),
        missingDependencies: (extension.dependencies || []).filter((id) => !extensions.has(id) && !apps.has(id))
      })),
      stores: [...stores.keys()],
      loadedBundles: [...loadedBundles]
    };
  }

  /**
   * Whether App experience shows this app to the person on this device. For
   * views that are not runtime apps, such as a contact window's tabs.
   */
  function appVisibleHere(appId, options = {}){
    const context = createContext(options);
    const entitlement = entitlementFor({ id:appId }, context, {});
    if (entitlement.found) {
      const record = objectValue(entitlement.value);
      return record.allowed !== false && objectValue(record.visible)[context.device?.type] === true;
    }
    return !arrayValue(objectValue(context.appExperience).app_ids).includes(appId);
  }

  function evaluateAccess(appOrId, options = {}){
    const app = typeof appOrId === 'string' ? apps.get(cleanText(appOrId)) : appOrId;
    if (!app) return { allowed: false, reasons: ['missing_app'], params: {}, layout: {}, presentation: {}, defaultHome: false };
    const context = createContext(options, app);
    return evaluateDefinition(app, context);
  }

  root.FirstMateEmbeddableApps = {
    registerApp,
    unregisterApp,
    getApp,
    listApps,
    registerManifest,
    registerExtension,
    getExtensionsFor,
    runHook,
    mount,
    unmount,
    // Loads an app's bundles without mounting it (a pinned view of the CRM, GP-508: left-column-pins.js).
    prepare: prepareApp,
    // Files the page left for later (docs/architecture/lazy-apps.md).
    need,
    ensureFiles,
    fetchAhead,
    // A stylesheet added once and waited for (loaded, failed or timed out): GP-675.
    stylesheet,
    waitingFiles: () => [...waitingOrder.keys()],
    // This page's app-experience device ({type: 'desktop' | 'mobile', ...}): celebrations played only on one device.
    device: () => normalizedDevice(),
    createContext,
    createProjectContext,
    createStore,
    createHostBridge,
    createAppInstance,
    evaluateAccess,
    appVisibleHere,
    variants,
    diagnostics,
    escapeHtml,
    clone
  };

  // Re-sort the browser into a device type whenever the viewport changes type.
  let lastDeviceType = normalizedDevice().type;
  const notifyDeviceChange = () => {
    const device = normalizedDevice();
    if (device.type === lastDeviceType) return;
    lastDeviceType = device.type;
    dispatch('fm:device:updated', { device });
    dispatch('fm:app-entitlements:updated', { source: 'device', device });
  };
  root.addEventListener?.('resize', notifyDeviceChange);
})();
