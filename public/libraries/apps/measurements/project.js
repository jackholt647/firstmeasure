/* public/libraries/apps/measurements/project.js
 * Embeddable project measurements/report-results pane.
 */
window.PlatformCommerce.onReady(function(){
  const runtime = window.FirstMateEmbeddableApps;
  const Portal = window.Portal;
  // index.php and the apps runtime can both load this file (under different ?v= keys). A second copy
  // would keep its own report-tab state and repaint the shared tab strip from it, so the highlighted tab
  // stopped following the open report (1M8-205). Every later copy defers to the first.
  const loadedMeasurementsApp = Portal?.modules?.projectMeasurements;
  if (loadedMeasurementsApp?.singleton) {
    if (loadedMeasurementsApp.definition) runtime?.registerApp?.(loadedMeasurementsApp.definition);
    return;
  }
  const util = Portal?.util || {};
  const cfg = Portal?.cfg || window.__APP || {};
  const $ = util.$ || ((sel, root = document) => root.querySelector(sel));
  const injectCSS = util.injectCSS || (() => {});
  const postAction = util.postAction || (async () => ({ data: { success: false } }));
  const formatDate = util.formatDate || ((value) => String(value || ''));
  const fmUrl = util.fmUrl || ((path) => String(path || ''));
  const fmJson = util.fmJson || null;
  const fmPost = util.fmPost || null;
  const platformJson = util.platformJson || null;
  const currentActor = util.currentActor || (() => ({}));
  const escapeHtml = util.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[match])));
  const showToast = Portal?.ui?.showToast || window.showToast || (() => {});
  const PRICE_RESIDENTIAL = window.PlatformCommerce.price('residential');
  const PRICE_COMMERCIAL = window.PlatformCommerce.price('commercial');
  const PRICE_MULTIFAMILY = window.PlatformCommerce.price('multifamily');
  const GUTTER_REPORT_ADDON = window.PlatformCommerce.price('gutters');
  const WEATHER_REPORT_ADDON = window.PlatformCommerce.price('weather');
  const PDF_PREVIEW_QUERY_FLAGS = ['disablePdfPreview', 'mobileDebug', 'noPdfPreview'];
  const TYPE_META = {
    residential: { get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_aaf397f737f7b1","Residential") ?? "Residential"); }, icon: 'fa-house', price: PRICE_RESIDENTIAL },
    commercial: { get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_84e41491611ca9","Commercial") ?? "Commercial"); }, icon: 'fa-building', price: PRICE_COMMERCIAL },
    multifamily: { get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_fcd3013fb39a97","Multifamily") ?? "Multifamily"); }, icon: 'fa-city', price: PRICE_MULTIFAMILY },
  };

  function queryFlagEnabled(names){
    try {
      const params = new URLSearchParams(window.location.search || '');
      return names.some((name) => {
        if (!params.has(name)) return false;
        const value = String(params.get(name) || '').trim().toLowerCase();
        return !['0', 'false', 'off', 'no'].includes(value);
      });
    } catch (error) {
      return false;
    }
  }

  const pdfPreviewDisabled = !!cfg.pdfPreviewDisabled || queryFlagEnabled(PDF_PREVIEW_QUERY_FLAGS);

  let cancellationCountdownTimer = null;
  let pendingExpediteSelection = '';
  // A Full Exterior order's faster deliveries come from the exterior quote, priced as the difference in delivery fees.
  let exteriorExpediteQuote = null, exteriorExpediteQuoteFor = '', exteriorExpediteQuoteLoading = false;
  let activeMeasurementTab = 'summary';
  let userMeasurementTab = '';
  let userMeasurementTabProject = '';
  let roofViewer = null;
  let roofViewerKey = '';
  let holidayLights = null;
  let holidayLightsKey = '';
  // The route's report view as last applied or as it read after a chosen tab was pushed.
  let appliedRouteView = '';
  let activeInstantMountKey = '';
  // A project window leaves the portal's project board out (GP-442, portal/project-document.php); the instant
  // report viewer is part of it, so a window loads it, with the 3D libraries it needs, when an instant report shows.
  const INSTANT_VIEWER_SCRIPTS = ['https://cdn.jsdelivr.net/npm/geotiff', 'three.min.js', 'OrbitControls.js', 'libraries/apps/projects/map-view.js', 'libraries/apps/projects/viewer.js'];
  let instantViewerLoad = null;
  let reportRequestModalState = null;
  const measurementAssetCache = new Map();
  const measurementAssetLoads = new Set();
  const measurementSummaryMetricCache = new Map();
  const measurementSummaryMetricLoads = new Set();
  let weatherReportPollTimer = null;
  let weatherReportPollAttempt = 0;

  const state = {
    mounted: false,
    active: false,
    host: null,
    model: null,
    panelRoot: null
  };

  function hostFor(context = {}){
    return context.projectWorkspace || context.host?.projectWorkspace || context.host || state.host || {};
  }

  function callHost(name, ...args){
    const fn = state.host && state.host[name];
    return typeof fn === 'function' ? fn(...args) : undefined;
  }

  function modelFromContext(context = {}){
    return context.projectModel || context.model || window.FirstMateAppContext?.modelFromContext?.(context) || state.model || null;
  }

  function defineHostAccessor(name, get, set = null){
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        get,
        set: set || (() => {})
      });
    } catch (_) {}
  }

  function installHostGlobals(){
    defineHostAccessor('activeBaseProject', () => callHost('getProject') || state.model?.state?.activeBaseProject || null, (value) => {
      if (state.model?.state) state.model.state.activeBaseProject = value || null;
      callHost('setProject', value || null);
    });
    defineHostAccessor('reportOrderState', () => callHost('getReportOrderState') || state.model?.state?.reportOrderState || null, (value) => {
      if (state.model?.state) state.model.state.reportOrderState = value || null;
      callHost('setReportOrderState', value || null);
    });
    defineHostAccessor('selectedType', () => callHost('getSelectedType') || 'residential', (value) => callHost('setSelectedType', value));
    defineHostAccessor('activePreviewTab', () => callHost('getActivePreviewTab') || 'map', (value) => callHost('setActivePreviewTab', value));
    defineHostAccessor('reportExpediteOptions', () => callHost('getReportExpediteOptions') || [], (value) => callHost('setReportExpediteOptions', value));
    defineHostAccessor('reorderMeasurementProjectId', () => callHost('getReorderMeasurementProjectId') || '', (value) => callHost('setReorderMeasurementProjectId', value));
    defineHostAccessor('reorderSourceCanReopenInPlace', () => !!callHost('getReorderSourceCanReopenInPlace'), (value) => callHost('setReorderSourceCanReopenInPlace', !!value));
    defineHostAccessor('reportSelection', () => callHost('getReportSelection') || null, (value) => callHost('setReportSelection', value));
    defineHostAccessor('includeGutterMeasurements', () => !!callHost('getIncludeGutterMeasurements'), (value) => callHost('setIncludeGutterMeasurements', !!value));
    defineHostAccessor('includeWeatherReport', () => !!callHost('getIncludeWeatherReport'), (value) => callHost('setIncludeWeatherReport', !!value));
    defineHostAccessor('includeInstantPreview', () => !!callHost('getIncludeInstantPreview'), (value) => callHost('setIncludeInstantPreview', !!value));
    defineHostAccessor('selectedReportExpedite', () => callHost('getSelectedReportExpedite') || null, (value) => callHost('setSelectedReportExpedite', value));
  }

  function panelHtml(){
    return `
      <div class="r-measure-tabs" id="rMeasureTabs"></div>
      <div class="r-measure-body">
        <div class="r-measure-pane" data-measure-pane="model"><div id="rMeasurementModel" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="lights"><div id="rMeasurementLights" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="map"><div id="rMeasurementMap" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="summary"><div id="rMeasurementSummary" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="instant"><div id="rMeasurementInstant" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="standard"><div id="rMeasurementStandard" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="customer"><div id="rMeasurementCustomer" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="xml"><div id="rMeasurementXml" style="height:100%"></div></div>
        <div class="r-measure-pane" data-measure-pane="weather"><div id="rMeasurementWeather" style="height:100%"></div></div>
      </div>
    `;
  }

  function resolveRoot(context = {}){
    const root = context.panelRoot || context.roots?.main || state.panelRoot || document.querySelector('#rOverlay .r-preview-panel[data-panel="measurements"]');
    if (!root) return null;
    // The project modal mounts with its outer panel and the runtime with the panel's main region. Both
    // resolve to the element holding the report body, so every render finds the same tab strip and panes.
    const body = root.querySelector?.('.r-measure-body');
    if (body?.parentElement) return body.parentElement;
    root.innerHTML = panelHtml();
    return root;
  }

  function currentPanelRoot(){
    if (state.panelRoot?.isConnected) return state.panelRoot;
    state.panelRoot = document.querySelector('#rOverlay .r-preview-panel[data-panel="measurements"]');
    return state.panelRoot || null;
  }

  function measureBody(){
    return currentPanelRoot()?.querySelector?.('.r-measure-body') || null;
  }

  function cssEscape(value){
    if (window.CSS?.escape) return window.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function selectedReportMode(){ return callHost('selectedReportMode') || 'full'; }
  function reportModeLabel(){ return callHost('reportModeLabel') || (globalThis.PlatformLanguage?.text("measurements","m_00f3e8b60aebc9","Standard") ?? "Standard"); }
  function reportExpediteOption(...args){ return callHost('reportExpediteOption', ...args) || null; }
  function defaultReportExpediteOption(...args){ return callHost('defaultReportExpediteOption', ...args) || reportExpediteOption('standard_3_6') || null; }
  function normalizeReportExpediteKey(value){ return callHost('normalizeReportExpediteKey', value) || String(value || '').trim(); }
  function reportExpediteOptionsEnabled(){ return !!callHost('reportExpediteOptionsEnabled'); }
  function reportExpeditePricingReady(){
    const hosted = callHost('reportExpeditePricingReady');
    if (hosted === true || hosted === false) return hosted;
    return reportExpediteOptions.length > 0 && reportExpediteOptions.every((option) => option?._pricingAuthoritative === true);
  }
  function reportExpeditePricingLoading(){
    return callHost('reportExpeditePricingLoading') === true;
  }
  function reportOrderingClosed(){ return !!callHost('reportOrderingClosed'); }
  function reportCancellationsEnabled(){ return callHost('reportCancellationsEnabled') !== false; }
  function reportFollowupEnabled(){ return !!callHost('reportFollowupEnabled'); }
  function weatherReportsEnabled(){ return !!callHost('weatherReportsEnabled'); }
  function instantReportsEnabled(){ return !!callHost('instantReportsEnabled'); }
  function inlineProjectMapWithReports(){ return !!callHost('inlineProjectMapWithReports'); }
  function firstMeasureFlagEnabled(flag, fallback = false){
    const appFlags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (appFlags?.current?.()) {
      if (appFlags.has?.('firstmeasure', flag)) return true;
      const value = appFlags.value?.('firstmeasure', flag, undefined);
      return value === undefined ? fallback : value !== false;
    }
    return fallback;
  }
  function measurementReportSummaryEnabled(){
    return firstMeasureFlagEnabled('measurement_report_summary', false);
  }
  // Every finished report has Reports › 3D Model, the full-size view of the model the details tray shows small
  // (Jack, 2026-11-03); roof_model_viewer no longer gates it.
  function reportModelViewerEnabled(){
    return true;
  }
  // Free add-on, off by default and chosen per order: the roof at night with lights along its edges (holiday-lights.js).
  function holidayLightsEnabled(){
    return firstMeasureFlagEnabled('holiday_lights', false) && reportOrderIncludesHolidayLights();
  }
  const fmtCredit = value => window.PlatformCommerce.credit(value);
  function fmtMoney(value){ return callHost('fmtMoney', value) || String(Math.round((Number(value) || 0) * 100) / 100); }
  function addMinutes(date, minutes){ return new Date(date.getTime() + (Number(minutes) || 0) * 60000); }
  function isPerStructureType(type){ return !!callHost('isPerStructureType', type); }
  function pinCount(){ return Number(callHost('pinCount') || 0); }
  function freeExpediteUses(){ return Number(callHost('freeExpediteUses') || 0); }
  function reportExpediteCouponDiscount(...args){ return Number(callHost('reportExpediteCouponDiscount', ...args) || 0); }
  function reportExpeditePriceHtml(...args){ return callHost('reportExpeditePriceHtml', ...args) || ''; }
  function reportExpediteDeltaLabel(option, type = selectedType){
    const hosted = callHost('reportExpediteDeltaLabel', option, type);
    if (hosted) return hosted;
    const base = TYPE_META[type]?.price ?? PRICE_RESIDENTIAL;
    const unit = Number(option?.unit_price ?? reportExpediteUnitPrice(option, type || 'residential'));
    const delta = Math.max(0, Math.round((unit - base) * 100) / 100);
    return delta > 0 ? `+${fmtCredit(delta)}` : '+' + fmtCredit(0);
  }
  function formatTurnaroundTime(date){
    return date.toLocaleTimeString(globalThis.PlatformLanguage?.companyContext?.().locale || 'en-US', { hour: 'numeric', minute: '2-digit' });
  }
  function reportCustomerPromiseLabelFromDate(date){
    return date && !Number.isNaN(date.getTime()) ? (globalThis.PlatformLanguage?.text("measurements","delivery_by",`By ${formatTurnaroundTime(date)}`,{time:formatTurnaroundTime(date)}) ?? `By ${formatTurnaroundTime(date)}`) : '';
  }
  function reportCustomerPromiseLabelFromWindow(windowLabel){
    const text = String(windowLabel || '').trim();
    if (!text) return '';
    const parts = text.split(/\s+-\s+/);
    return parts.length > 1 && parts[parts.length - 1] ? (globalThis.PlatformLanguage?.text("measurements","delivery_by",`By ${parts[parts.length - 1]}`,{time:parts[parts.length - 1]}) ?? `By ${parts[parts.length - 1]}`) : text;
  }
  function localReportExpediteWindowLabel(option, now = new Date()){
    if (!option) return '';
    const dueStart = option.due_window_start ? new Date(option.due_window_start) : null;
    const dueEnd = option.due_window_end ? new Date(option.due_window_end) : null;
    if (dueStart && dueEnd && !Number.isNaN(dueStart.getTime()) && !Number.isNaN(dueEnd.getTime())) {
      return `${formatTurnaroundTime(dueStart)} - ${formatTurnaroundTime(dueEnd)}`;
    }
    if (option.window_label) return option.window_label;
    return `${formatTurnaroundTime(addMinutes(now, option.startMinutes))} - ${formatTurnaroundTime(addMinutes(now, option.endMinutes))}`;
  }
  function reportExpediteCustomerPromiseLabel(option, now = new Date()){
    const hosted = callHost('reportExpediteCustomerPromiseLabel', option, now);
    if (hosted) return hosted;
    if (!option) return '';
    const dueEnd = option.due_window_end ? new Date(option.due_window_end) : null;
    if (dueEnd && !Number.isNaN(dueEnd.getTime())) return reportCustomerPromiseLabelFromDate(dueEnd);
    const endMinutes = Number(option.endMinutes ?? option.end_minutes);
    if (Number.isFinite(endMinutes)) return reportCustomerPromiseLabelFromDate(addMinutes(now, endMinutes));
    return reportCustomerPromiseLabelFromWindow(option.window_label || '');
  }
  function reportExpediteWindowLabel(option, now = new Date()){
    return callHost('reportExpediteWindowLabel', option, now) || localReportExpediteWindowLabel(option, now);
  }
  function reportExpediteDurationLabel(option){
    const end = Number(option?.endMinutes);
    if (!Number.isFinite(end)) return option?.label || '';
    const formatHours = (minutes) => {
      const hours = Math.ceil(Math.max(1, Number(minutes) || 0) / 60);
      return Number.isInteger(hours) ? String(hours) : String(hours).replace(/0+$/, '').replace(/\.$/, '');
    };
    const hours = formatHours(end);
    return Number(hours) === 1 ? (globalThis.PlatformLanguage?.text('project-request','under_one_hour','Less than 1 hour') ?? 'Less than 1 hour') : (globalThis.PlatformLanguage?.text("measurements","under_hours",`Less than ${hours} hours`,{hours:Number(hours)}) ?? `Less than ${hours} hours`);
  }
  function reportExpediteNetTotalPrice(...args){ return Number(callHost('reportExpediteNetTotalPrice', ...args) || 0); }
  function reportExpediteTotalPrice(...args){ return Number(callHost('reportExpediteTotalPrice', ...args) || 0); }
  function reportExpediteUnitPrice(...args){ return Number(callHost('reportExpediteUnitPrice', ...args) || 0); }
  function buildLocalReportExpediteOptions(...args){ return callHost('buildLocalReportExpediteOptions', ...args) || []; }
  function loadReportExpediteOptions(...args){ return callHost('loadReportExpediteOptions', ...args); }
  function hasReportOrdered(){
    const hosted = callHost('hasReportOrdered');
    if (hosted === true) return true;
    if (reorderMeasurementProjectId) return false;
    if (reportOrderState?.ordered || activeBaseProject?.workflow_state === 'measurement_ordered') return true;
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    if (activeMeasurementProjectId()) return true;
    return [
      activeBaseProject?.has_report,
      activeBaseProject?.report_url,
      activeBaseProject?.pdf_url,
      activeBaseProject?.summary_url,
      activeBaseProject?.xml_url,
      measurement.id,
      measurement.project_id,
      measurement.folder,
      raw.id,
      raw.project_id,
      raw.folder,
      manifest.project_id,
      manifest.folder
    ].some((value) => !!String(value ?? '').trim());
  }
  function shouldAutoOpenInstantFromMode(...args){ return !!callHost('shouldAutoOpenInstantFromMode', ...args); }
  function setProjectionMode(...args){ return callHost('setProjectionMode', ...args); }
  function renderRoofChoice(){ return callHost('renderRoofChoice'); }
  function finiteCoord(value){
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  async function ensureCreditsForPurchase(...args){ return (await callHost('ensureCreditsForPurchase', ...args)) !== false; }
  function openCreditTopupForPurchase(...args){ return callHost('openCreditTopupForPurchase', ...args); }
  function creditErrorDetails(error){ return callHost('creditErrorDetails', error) || { isCreditError: false }; }
  function syncProjectViewerTabs(){ return callHost('syncProjectViewerTabs'); }
  function renderWorkflowState(){ return callHost('renderWorkflowState'); }
  function persistActiveBaseProject(){ return callHost('persistProject'); }
  function close(){ return callHost('closeProjectWorkspace'); }
  function open(...args){ return callHost('openProjectWorkspace', ...args); }
  function setActivePreviewTab(...args){ return callHost('setActivePreviewTab', ...args); }
  function projectDefaultPreviewTab(){ return callHost('projectDefaultPreviewTab') || 'map'; }
  function projectOrgId(){ return callHost('projectOrgId') || ''; }
  function getMarkersData(){ return callHost('getMarkersData') || []; }
  function normalizeProjectPins(...args){ return callHost('normalizeProjectPins', ...args) || []; }
  function buildPinIcon(...args){ return callHost('buildPinIcon', ...args) || ''; }
  function focusMapOnProject(...args){ return callHost('focusMapOnProject', ...args); }
  function renderPinInfo(){ return callHost('renderPinInfo'); }
  function renderConfirm(){ return callHost('renderConfirm'); }
  function renderAfterHoursNotice(){ return callHost('renderAfterHoursNotice'); }
  function syncReportExpediteMinuteRefresh(){ return callHost('syncReportExpediteMinuteRefresh'); }
  function stopReportExpediteMinuteRefresh(){ return callHost('stopReportExpediteMinuteRefresh'); }
  function currentPrice(){ return Number(callHost('currentPrice') || 0); }
  function currentPriceQuote(){ return callHost('currentPriceQuote') || { final_amount: currentPrice() }; }
  function reportBaseUnitPrice(...args){ return Number(callHost('reportBaseUnitPrice', ...args) || 0); }
  function activeSubmitButton(){ return callHost('activeSubmitButton') || null; }
  function setSubmitBusyLabel(...args){ return callHost('setSubmitBusyLabel', ...args); }
  function updateSubmitLabel(){ return callHost('updateSubmitLabel'); }
  function queueAutosaveNotice(){ return callHost('autosaveSoon'); }

  function measurementTabs(){
    const tabs = [];
    const cancelled = reportOrderIsCancelled();
    const rejected = reportOrderIsRejected();
    const pending = reportOrderIsActivelyPending();
    const ready = !cancelled && !rejected && !reportOrderReleaseHoldIsActive() && (!!reportOrderState?.hasReadyReport || reportOrderIsCompleteLike());
    const projectId = activeMeasurementProjectId();
    const cachedAssets = projectId ? primeMeasurementAssetCacheFromKnownUrls(projectId) : null;
    const hasXml = ready && !!cachedAssets?.xmlUrl;
    // Order: Summary, Model, Holiday Lights, then the PDFs (Standard, Customer) and XML.
    if (measurementReportSummaryEnabled()) {
      tabs.push({
        id: 'summary',
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_9b03ccb29ba168","Summary") ?? "Summary"); },
        icon: 'fa-clipboard-list',
        active: activeMeasurementTab === 'summary',
        disabled: false,
        pending
      });
    }
    // Reports › 3D Model: the full-size viewer of the model the project details tray shows small; its lightbulb toggle
    // (roof-viewer.js) shows the lights over the model when reportModelData says this report has them.
    if(ready && reportModelViewerEnabled()) tabs.push({id:'model',get label(){ return (globalThis.PlatformLanguage?.text("measurements","report_model_3d_tab","3D Model") ?? "3D Model"); },icon:'fa-cube',active:activeMeasurementTab==='model',disabled:false,pending:false});
    // Reports › Holiday Lights (FM-400): the full lights view, roof and counts side by side (holiday-lights.js).
    if(hasXml && holidayLightsEnabled()) tabs.push({id:'lights',get label(){ return (globalThis.PlatformLanguage?.text("measurements","hl_tab","Holiday Lights") ?? "Holiday Lights"); },icon:'fa-lightbulb',active:activeMeasurementTab==='lights',disabled:false,pending:false});
    const changes = reportFollowupEnabled() ? reportChangeRequests() : [];
    const supportView = !changes.length || reportRequestsAreSupportOnly(changes);
    if (inlineProjectMapWithReports()) {
      tabs.push({
        id: 'map',
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_9afd0eccc8e530","Map") ?? "Map"); },
        icon: 'fa-map-location-dot',
        active: activeMeasurementTab === 'map',
        disabled: false,
        pending: false
      });
    }
    if (reportOrderState?.includeInspection) {
      tabs.push({
        id: 'instant',
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_b347d50e8516d3","Instant") ?? "Instant"); },
        icon: 'fa-bolt',
        active: activeMeasurementTab === 'instant',
        pending
      });
    }
    tabs.push({
      id: 'standard',
      label: window.Portal?.terminology?.get?.('reports.standard_view', (globalThis.PlatformLanguage?.text("measurements","m_00f3e8b60aebc9","Standard") ?? "Standard")) || (globalThis.PlatformLanguage?.text("measurements","m_00f3e8b60aebc9","Standard") ?? "Standard"),
      icon: cancelled ? 'fa-ban' : (rejected ? 'fa-circle-exclamation' : (pending ? 'fa-circle-notch fa-spin' : 'fa-file-pdf')),
      active: activeMeasurementTab === 'standard',
      disabled: false,
      pending
    });
    tabs.push({
      id: 'customer',
      label: window.Portal?.terminology?.get?.('reports.customer_view', (globalThis.PlatformLanguage?.text("measurements","m_ae8e4953e07d70","Customer") ?? "Customer")) || (globalThis.PlatformLanguage?.text("measurements","m_ae8e4953e07d70","Customer") ?? "Customer"),
      icon: cancelled ? 'fa-ban' : (rejected ? 'fa-circle-exclamation' : (pending ? 'fa-circle-notch fa-spin' : 'fa-file-lines')),
      active: activeMeasurementTab === 'customer',
      disabled: cancelled || rejected,
      pending
    });
    if (hasXml) {
      tabs.push({
        id: 'xml',
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_8efb983a491620","XML") ?? "XML"); },
        icon: 'fa-code',
        active: activeMeasurementTab === 'xml',
        disabled: cancelled || rejected || !ready,
        pending: false
      });
    }
    if (weatherReportsEnabled()) {
      const weather = weatherReportInfo();
      tabs.push({
        id: 'weather',
        label: window.Portal?.terminology?.get?.('reports.weather_view', (globalThis.PlatformLanguage?.text("measurements","m_425f6b598f6417","Weather") ?? "Weather")) || (globalThis.PlatformLanguage?.text("measurements","m_425f6b598f6417","Weather") ?? "Weather"),
        icon: 'fa-cloud-bolt',
        active: activeMeasurementTab === 'weather',
        disabled: cancelled || rejected,
        pending: weather.ordered && !weather.url
      });
    }
    if (reportFollowupEnabled()) {
      tabs.push({
        id: 'changes',
        label: supportView
          ? (window.Portal?.terminology?.get?.('reports.support_view', (globalThis.PlatformLanguage?.text("measurements","m_dbb3d23d1471ce","Support") ?? "Support")) || (globalThis.PlatformLanguage?.text("measurements","m_dbb3d23d1471ce","Support") ?? "Support"))
          : (window.Portal?.terminology?.get?.('reports.changes_pending_view', (globalThis.PlatformLanguage?.text("measurements","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending")) || (globalThis.PlatformLanguage?.text("measurements","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending")),
        icon: supportView ? 'fa-headset' : 'fa-list-check',
        active: activeMeasurementTab === 'changes',
        disabled: false,
        pending: changes.some((request) => String(request.status || '').toLowerCase() === 'pending_review')
      });
    }
    return tabs;
  }

  function isPlatformProjectId(value){
    return /^(project|base|__optimistic)_/i.test(String(value || '').trim());
  }

  function isFirstMeasureCompleteStatus(...values){
    return values
      .map((value) => String(value ?? '').trim().toLowerCase())
      .some((status) => status === 'completed' || status === 'complete');
  }

  function isFirstMeasureReturnedReportStatus(...values){
    return values
      .map((value) => String(value ?? '').trim().toLowerCase())
      .some((status) => status === 'completed' || status === 'complete' || status === 'rework_requested' || status === 'reworking' || status === 'customer_rework_requested');
  }

  function isCancelledStatus(...values){
    return values
      .map((value) => String(value ?? '').trim().toLowerCase())
      .some((status) => status === 'cancelled' || status === 'canceled');
  }

  function isRejectedStatus(...values){
    return values
      .map((value) => String(value ?? '').trim().toLowerCase())
      .some((status) => status === 'rejected' || status === 'rejected_no_coverage');
  }

  function reportOrderStatus(){
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    return String(reportOrderState?.status || measurement.status || raw.status || manifest.status || '').trim().toLowerCase();
  }

  function reportOrderIsCancelled(){
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    return isCancelledStatus(
      reportOrderState?.status,
      measurement.status,
      raw.status,
      manifest.status
    );
  }

  function reportOrderIsRejected(){
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    return isRejectedStatus(
      reportOrderState?.status,
      measurement.status,
      raw.status,
      manifest.status
    );
  }

  function reportOrderKnownAssetUrls(){
    const releaseHeld = reportOrderReleaseHoldIsActive();
    const terminalWithoutReport = releaseHeld || reportOrderIsRejected() || reportOrderIsCancelled();
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const data = reportOrderState?.data && typeof reportOrderState.data === 'object' ? reportOrderState.data : {};
    const dataProject = data.project && typeof data.project === 'object' ? data.project : {};
    const dataManifest = data.manifest && typeof data.manifest === 'object' ? data.manifest : {};
    return {
      reportUrl: terminalWithoutReport ? '' : String(
        reportOrderState?.reportUrl
        || measurement.report_url
        || measurement.pdf_url
        || raw.report_url
        || raw.pdf_url
        || manifest.report_url
        || manifest.pdf_url
        || activeBaseProject?.report_url
        || activeBaseProject?.pdf_url
        || dataProject.report_url
        || dataProject.pdf_url
        || dataManifest.report_url
        || dataManifest.pdf_url
        || ''
      ).trim(),
      summaryUrl: terminalWithoutReport ? '' : String(
        reportOrderState?.summaryUrl
        || measurement.summary_url
        || raw.summary_url
        || manifest.summary_url
        || activeBaseProject?.summary_url
        || dataProject.summary_url
        || dataManifest.summary_url
        || ''
      ).trim(),
      xmlUrl: terminalWithoutReport ? '' : String(
        reportOrderState?.xmlUrl
        || measurement.xml_url
        || raw.xml_url
        || manifest.xml_url
        || activeBaseProject?.xml_url
        || dataProject.xml_url
        || dataManifest.xml_url
        || ''
      ).trim(),
      instantPdfUrl: String(
        reportOrderState?.instantPdfUrl
        || measurement.instant_pdf_url
        || raw.instant_pdf_url
        || raw.instant_url
        || manifest.instant_pdf_url
        || activeBaseProject?.instant_pdf_url
        || activeBaseProject?.instant_url
        || dataProject.instant_pdf_url
        || dataProject.instant_url
        || dataManifest.instant_pdf_url
        || ''
      ).trim()
    };
  }

  function primeMeasurementAssetCacheFromKnownUrls(projectId = activeMeasurementProjectId()){
    if (!projectId) return null;
    const releaseHeld = reportOrderReleaseHoldIsActive();
    const terminalWithoutReport = releaseHeld || reportOrderIsRejected() || reportOrderIsCancelled();
    const known = reportOrderKnownAssetUrls();
    const cached = measurementAssetCache.get(projectId) || {};
    const next = {
      ...cached,
      reportUrl: terminalWithoutReport ? '' : (cached.reportUrl || known.reportUrl || ''),
      summaryUrl: terminalWithoutReport ? '' : (cached.summaryUrl || known.summaryUrl || ''),
      xmlUrl: terminalWithoutReport ? '' : (cached.xmlUrl || known.xmlUrl || ''),
      instantPdfUrl: cached.instantPdfUrl || known.instantPdfUrl || '',
      hasCheckedArtifacts: !!cached.hasCheckedArtifacts,
    };
    if (terminalWithoutReport) {
      measurementAssetCache.set(projectId, next);
      return next;
    }
    if (next.reportUrl || next.summaryUrl || next.xmlUrl || next.instantPdfUrl) {
      measurementAssetCache.set(projectId, next);
      return next;
    }
    return cached || null;
  }

  function reportOrderHasReadyAssets(){
    if (reportOrderReleaseHoldIsActive()) return false;
    if (reportOrderIsRejected() || reportOrderIsCancelled()) return false;
    const projectId = activeMeasurementProjectId();
    const cachedAssets = projectId ? primeMeasurementAssetCacheFromKnownUrls(projectId) : null;
    if (cachedAssets?.reportUrl || cachedAssets?.summaryUrl) return true;
    const measurement = reportOrderMeasurement();
    const reportMode = String(reportOrderState?.data?.report_mode || measurement.report_mode || activeBaseProject?.report_mode || '').trim().toLowerCase();
    const instantOrdered = !!(
      reportOrderState?.includeInspection
      || measurement.include_instant
      || measurement.instant_only
      || reportMode === 'instant'
      || reportMode === 'both'
    );
    return !!(instantOrdered && cachedAssets?.instantPdfUrl);
  }

  function reportOrderIsCompleteLike(){
    if (reportOrderReleaseHoldIsActive()) return false;
    if (reportOrderIsRejected() || reportOrderIsCancelled()) return false;
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    if (reportOrderState?.hasReadyReport) return true;
    if (isFirstMeasureCompleteStatus(reportOrderState?.status, measurement.status, raw.status, manifest.status)) return true;
    if (!reportOrderHasReadyAssets()) return false;
    return !!reportOrderState?.hasReadyReport
      || isFirstMeasureCompleteStatus(
        reportOrderState?.status,
        measurement.status
      )
      || (reportOrderStatus() === 'ready' && reportOrderHasReadyAssets());
  }

  function reportOrderIsActivelyPending(){
    if (!hasReportOrdered()) return false;
    if (reportOrderIsCancelled() || reportOrderIsRejected()) return false;
    if (reportOrderIsCompleteLike()) return false;
    const status = reportOrderStatus();
    if (status === 'submitted') return !reportOrderIsStaleSubmitted();
    if (['completed', 'complete', 'ready'].includes(status)) return !reportOrderIsCompleteLike();
    if ([
      'queued',
      'processing',
      'in_progress',
      'awaiting_review',
      'awaiting_manager_review',
      'pending_rejection',
      'measurement_ordered'
    ].includes(status)) return true;
    return !status;
  }

  function reportOrderPendingStage(){
    // A report is held for release only once QA has approved it: it keeps the review stage it had (FM-383).
    if (reportOrderReleaseHoldIsActive()) return 'review';
    const status = reportOrderStatus();
    if (['submitted', 'queued', 'ready', 'measurement_ordered'].includes(status)) return 'processing';
    if (['awaiting_review', 'awaiting_manager_review', 'pending_rejection'].includes(status)) return 'review';
    if (['processing', 'in_progress'].includes(status)) return 'processing';
    return 'pending';
  }

  function firstMeasurementId(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text && !isPlatformProjectId(text)) return text;
    }
    return '';
  }
  function measurementIdFromAssetUrl(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (!text) continue;
      const match = text.match(/\/projects\/([^/?#]+)/i);
      const id = match ? firstMeasurementId(decodeURIComponent(match[1] || '')) : '';
      if (id) return id;
    }
    return '';
  }

  function activeMeasurementProjectId(){
    const measurement = activeBaseProject?.measurement_project || activeBaseProject?.measurement || {};
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    return firstMeasurementId(
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      raw.folder,
      raw.id,
      raw.project_id,
      reportOrderState?.data?.folder,
      reportOrderState?.data?.project?.id,
      reportOrderState?.data?.project?.project_id,
      measurementIdFromAssetUrl(
        activeBaseProject?.report_url,
        activeBaseProject?.pdf_url,
        activeBaseProject?.summary_url,
        activeBaseProject?.xml_url,
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        raw.report_url,
        raw.pdf_url,
        raw.summary_url,
        raw.xml_url,
        reportOrderState?.reportUrl,
        reportOrderState?.summaryUrl,
        reportOrderState?.xmlUrl
      )
    );
  }

  function contextMeasurementProjectId(context = {}){
    const project = context.project || context.activeProject || context.entity || {};
    const measurement = project?.measurement_project || project?.measurement || {};
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    return firstMeasurementId(
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      raw.folder,
      raw.id,
      raw.project_id,
      context.reportOrderState?.data?.folder,
      context.reportOrderState?.data?.project?.id,
      context.reportOrderState?.data?.project?.project_id,
      project.measurement_project_id,
      project.folder,
      measurementIdFromAssetUrl(
        project.report_url,
        project.pdf_url,
        project.summary_url,
        project.xml_url,
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        raw.report_url,
        raw.pdf_url,
        raw.summary_url,
        raw.xml_url,
        context.reportOrderState?.reportUrl,
        context.reportOrderState?.summaryUrl,
        context.reportOrderState?.xmlUrl
      )
    );
  }

  function measurementsVisible(context = {}){
    if (context.hasReportOrdered || context.reorderMeasurementProjectId) return true;
    const project = context.project || context.activeProject || context.entity || {};
    const state = context.reportOrderState || {};
    if (state.ordered && (state.hasReadyReport || state.reportUrl || state.summaryUrl || state.xmlUrl)) return true;
    if (project.has_report || project.report_url || project.pdf_url || project.summary_url || project.xml_url) return true;
    return !!contextMeasurementProjectId(context);
  }

  function parseReportDate(value){
    const text = String(value || '').trim();
    if (!text) return null;
    const hasExplicitZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text);
    const isoish = text.includes('T') ? text : text.replace(' ', 'T');
    if (hasExplicitZone) {
      const direct = Date.parse(isoish);
      if (Number.isFinite(direct)) return new Date(direct);
    }
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text)) {
      const utc = Date.parse(`${isoish}Z`);
      if (Number.isFinite(utc)) return new Date(utc);
    }
    const direct = Date.parse(text);
    if (Number.isFinite(direct)) return new Date(direct);
    const zoned = Date.parse(`${isoish}Z`);
    return Number.isFinite(zoned) ? new Date(zoned) : null;
  }

  const SUBMITTED_REPORT_STALE_MS = 2 * 60 * 1000;
  function reportOrderSubmittedAt(){
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const timestamps = manifest.timestamps && typeof manifest.timestamps === 'object' ? manifest.timestamps : {};
    return parseReportDate(
      reportOrderState?.submittedAt
      || measurement.submitted_at
      || measurement.queued_at
      || measurement.created_at
      || manifest.submitted_at
      || manifest.queued_at
      || manifest.created_at
      || timestamps.submitted_at
      || timestamps.queued_at
      || timestamps.created_at
      || activeBaseProject?.created_at
      || activeBaseProject?.updated_at
    );
  }

  function reportOrderIsStaleSubmitted(){
    if (reportOrderStatus() !== 'submitted') return false;
    const submittedAt = reportOrderSubmittedAt();
    if (!submittedAt) return true;
    return Date.now() - submittedAt.getTime() > SUBMITTED_REPORT_STALE_MS;
  }

  function reportReleaseHoldIsActive(manifest){
    if (!manifest || typeof manifest !== 'object') return false;
    const raw = manifest.raw && typeof manifest.raw === 'object' ? manifest.raw : {};
    manifest = manifest.manifest && typeof manifest.manifest === 'object'
      ? manifest.manifest
      : (raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : manifest);
    const delivery = manifest.delivery && typeof manifest.delivery === 'object' ? manifest.delivery : {};
    const hold = manifest.delivery_release_hold && typeof manifest.delivery_release_hold === 'object'
      ? manifest.delivery_release_hold
      : (delivery.release_hold && typeof delivery.release_hold === 'object' ? delivery.release_hold : {});
    const status = String(manifest.delivery_hold_status || hold.status || '').trim().toLowerCase();
    if (status !== 'holding') return false;
    const scheduled = parseReportDate(manifest.delivery_hold_scheduled_release_at || hold.scheduled_release_at || '');
    return !!scheduled && scheduled.getTime() > Date.now();
  }

  function reportOrderReleaseHoldIsActive(){
    const measurement = reportOrderMeasurement();
    const raw = measurement?.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    return reportReleaseHoldIsActive(manifest)
      || reportReleaseHoldIsActive(raw)
      || reportReleaseHoldIsActive(measurement)
      || reportReleaseHoldIsActive(activeBaseProject || {});
  }

  function reportOrderMeasurement(){
    return activeBaseProject?.measurement_project || activeBaseProject?.measurement || {};
  }

  function truthyOrderFlag(value){
    if (value === true || value === 1 || value === '1') return true;
    const text = String(value ?? '').trim().toLowerCase();
    return text === 'true' || text === 'yes' || text === 'on';
  }

  function reportOrderManifest(){
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    if (raw.manifest && typeof raw.manifest === 'object') return raw.manifest;
    return activeBaseProject?.manifest && typeof activeBaseProject.manifest === 'object' ? activeBaseProject.manifest : {};
  }

  function reportOrderBillingProjectType(){
    return normalizeOrderProjectType(selectedType || activeBaseProject?.project_type || reportOrderManifest().project_type) || 'residential';
  }

  function reportOrderBillingPinCount(){
    const normalizedPins = normalizeProjectPins(activeBaseProject || {});
    if (normalizedPins.length) return normalizedPins.length;
    const manifestPins = reportOrderManifest().pins;
    if (Array.isArray(manifestPins) && manifestPins.length) return manifestPins.length;
    return Math.max(1, pinCount() || 1);
  }

  function reportOrderIncludesInstant(){
    const measurement = reportOrderMeasurement();
    const manifest = reportOrderManifest();
    const mode = String(
      reportOrderState?.payload?.report_mode
      || reportOrderState?.data?.report_mode
      || measurement.report_mode
      || manifest.report_mode
      || activeBaseProject?.report_mode
      || ''
    ).trim().toLowerCase();
    return !!(reportOrderState?.includeInspection || measurement.include_instant || manifest.instant_enabled || mode === 'instant' || mode === 'both');
  }

  function reportOrderIncludesHolidayLights(){
    const measurement = reportOrderMeasurement();
    const manifest = reportOrderManifest();
    return [reportOrderState?.includeHolidayLights, activeBaseProject?.include_holiday_lights, measurement.include_holiday_lights, manifest.include_holiday_lights].some(truthyOrderFlag);
  }

  function reportOrderIncludesGutters(){
    const measurement = reportOrderMeasurement();
    const manifest = reportOrderManifest();
    return truthyOrderFlag(
      reportOrderState?.includeGutters
      ?? activeBaseProject?.include_gutter_measurements
      ?? measurement.include_gutters
      ?? measurement.include_gutter_measurements
      ?? manifest.include_gutter_measurements
      ?? false
    );
  }

  function reportOrderIncludesWeather(){
    const measurement = reportOrderMeasurement();
    const manifest = reportOrderManifest();
    return truthyOrderFlag(
      reportOrderState?.includeWeather
      ?? measurement.include_weather_report
      ?? manifest.include_weather_report
      ?? activeBaseProject?.include_weather_report
      ?? false
    );
  }

  function reportOrderExpediteUpgradeBaseline(){
    const type = reportOrderBillingProjectType();
    const count = reportOrderBillingPinCount();
    const currentOption = reportExpediteOption(reportOrderExpediteKey()) || defaultReportExpediteOption();
    const reportUnit = Number(currentOption?.unit_price ?? reportExpediteUnitPrice(currentOption, type)) || TYPE_META[type]?.price || PRICE_RESIDENTIAL;
    const instant = reportOrderIncludesInstant() ? (isPerStructureType(type) ? 4 : 2) : 0;
    const unit = reportUnit + instant;
    const report = isPerStructureType(type) ? unit * count : unit;
    return Math.round(report * 100) / 100;
  }

  function reportOrderAmountCharged(){
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = reportOrderManifest();
    const candidates = [
      reportOrderState?.amountCharged,
      reportOrderState?.amount_charged,
      measurement.amount_charged,
      activeBaseProject?.amount_charged,
      manifest.amount_charged,
      raw.amount_charged,
      activeBaseProject?.measurement_project?.amount_charged,
      activeBaseProject?.measurement?.amount_charged
    ];
    for (const value of candidates) {
      const amount = Number(value);
      if (Number.isFinite(amount) && amount > 0) return amount;
    }
    return 0;
  }

  function reportOrderCreditedAmountForExpediteUpgrade(){
    const currentCharged = reportOrderAmountCharged();
    const baseline = reportOrderExpediteUpgradeBaseline();
    if (currentCharged > 0 && baseline > 0) return Math.min(currentCharged, baseline);
    if (baseline > 0 && hasReportOrdered() && !reportOrderIsExpedited()) return baseline;
    return currentCharged;
  }

  function reportOrderExpediteUpgradeTotal(option){
    const type = reportOrderBillingProjectType();
    const count = reportOrderBillingPinCount();
    const reportUnit = Number(option?.unit_price ?? reportExpediteUnitPrice(option, type)) || TYPE_META[type]?.price || PRICE_RESIDENTIAL;
    const instant = reportOrderIncludesInstant() ? (isPerStructureType(type) ? 4 : 2) : 0;
    const unit = reportUnit + instant;
    const report = isPerStructureType(type) ? unit * count : unit;
    const gutters = type === 'residential' && reportOrderIncludesGutters() ? GUTTER_REPORT_ADDON : 0;
    const weather = reportOrderIncludesWeather() ? WEATHER_REPORT_ADDON * count : 0;
    const gross = Math.round((report + gutters + weather) * 100) / 100;
    const discount = reportExpediteCouponDiscount(option, type);
    return Math.round(Math.max(0.01, gross - discount) * 100) / 100;
  }

  function reportOrderExpediteUpgradeDelta(option){
    return Math.max(0, Math.round((reportOrderExpediteUpgradeTotal(option) - reportOrderCreditedAmountForExpediteUpgrade()) * 100) / 100);
  }

  function reportOrderExpediteKey(){
    return normalizeReportExpediteKey(reportOrderState?.reportExpediteOption || reportOrderMeasurement().report_expedite_option || 'standard_3_6');
  }

  function reportOrderIsExpedited(){
    const key = reportOrderExpediteKey();
    return !!(reportOrderState?.isExpedited || reportOrderMeasurement().is_expedited || ['rush_1_3','rush_under_1'].includes(key));
  }

  function reportExpediteRefundInfo(){
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const delivery = manifest.delivery && typeof manifest.delivery === 'object' ? manifest.delivery : {};
    const deliveryRefund = delivery.expedite_refund && typeof delivery.expedite_refund === 'object' ? delivery.expedite_refund : {};
    const status = String(
      reportOrderState?.expediteRefundStatus
      || measurement.report_expedite_refund_status
      || activeBaseProject?.report_expedite_refund_status
      || manifest.report_expedite_refund_status
      || deliveryRefund.status
      || ''
    ).trim().toLowerCase();
    const amount = Number(
      reportOrderState?.expediteRefundAmount
      ?? measurement.report_expedite_refund_amount
      ?? activeBaseProject?.report_expedite_refund_amount
      ?? manifest.report_expedite_refund_amount
      ?? deliveryRefund.amount
      ?? 0
    ) || 0;
    const refundedAt = reportOrderState?.expediteRefundAt
      || measurement.report_expedite_refund_at
      || activeBaseProject?.report_expedite_refund_at
      || manifest.report_expedite_refund_at
      || deliveryRefund.refunded_at
      || '';
    const message = reportOrderState?.expediteRefundMessage
      || measurement.report_expedite_refund_message
      || activeBaseProject?.report_expedite_refund_message
      || manifest.report_expedite_refund_message
      || '';
    return { active: status === 'refunded' || status === 'no_charge', status, amount, refundedAt, message };
  }

  function reportExpediteRefundNoticeHtml(){
    const info = reportExpediteRefundInfo();
    if (!info.active) return '';
    const amountText = info.amount > 0
      ? `${fmtCredit(info.amount)} in expedite fees was refunded to your credits.`
      : (globalThis.PlatformLanguage?.text("measurements","m_3a57f052b36fc1","The expedited delivery charge was removed for this order.") ?? "The expedited delivery charge was removed for this order.");
    const at = info.refundedAt ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_521a97de945f87",` Refunded ${v0}.`,{v0}) ?? ` Refunded ${v0}.`)(escapeHtml(formatDate(info.refundedAt))) : '';
    return `
      <div class="r-report-refund-note">
        <i class="fas fa-circle-info"></i>
        <div>
          <strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_3dca766d8d4a3f","Expedite refund applied") ?? "Expedite refund applied")}</strong>
          <span>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("measurements","m_38f7ce984e43b2",`${v0} We missed the expedited delivery window, but your report is still being completed as quickly as possible.${v1}`,{v0,v1}) ?? `${v0} We missed the expedited delivery window, but your report is still being completed as quickly as possible.${v1}`)(escapeHtml(amountText),at)}</span>
        </div>
      </div>`;
  }

  function reportOrderDueEnd(){
    const measurement = reportOrderMeasurement();
    const explicit = parseReportDate(reportOrderState?.reportDueWindowEnd || measurement.report_due_window_end || activeBaseProject?.report_due_window_end);
    if (explicit) return explicit;
    const submitted = parseReportDate(reportOrderState?.submittedAt || measurement.submitted_at || activeBaseProject?.created_at || activeBaseProject?.updated_at);
    if (!submitted) return null;
    const option = reportExpediteOption(reportOrderExpediteKey()) || defaultReportExpediteOption();
    return addMinutes(submitted, Number(option?.endMinutes) || 360);
  }

  function reportOrderCustomerDeliveryText(){
    const dueEnd = reportOrderDueEnd();
    if (dueEnd) return reportCustomerPromiseLabelFromDate(dueEnd);
    const measurement = reportOrderMeasurement();
    const windowLabel = reportOrderState?.reportDueWindowLabel
      || measurement.report_due_window_label
      || activeBaseProject?.report_due_window_label
      || '';
    return reportCustomerPromiseLabelFromWindow(windowLabel);
  }

  function formatMinutesDuration(minutes){
    const rounded = Math.max(0, Math.round(Number(minutes) || 0));
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    if (hours && mins) return ((v0,v1) => globalThis.PlatformLanguage?.text("measurements","m_1c10582071b5c0",`${v0} hr ${v1} min`,{v0,v1}) ?? `${v0} hr ${v1} min`)(hours,mins);
    if (hours) return (globalThis.PlatformLanguage?.text('measurements','duration_hours',`${hours} hr${hours === 1 ? '' : 's'}`,{hours}) ?? `${hours} hr${hours === 1 ? '' : 's'}`);
    return ((v0) => globalThis.PlatformLanguage?.text("measurements","m_211a1b1f7fc0ab",`${v0} min`,{v0}) ?? `${v0} min`)(mins);
  }

  function formatCancelRemaining(seconds){
    const remaining = Math.max(0, Math.ceil(Number(seconds) || 0));
    if (remaining > 300) return formatMinutesDuration(Math.ceil(remaining / 60));
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    if (mins > 0) return ((v0,v1) => globalThis.PlatformLanguage?.text("measurements","m_5c48fb09a35192",`${v0} min ${v1} sec`,{v0,v1}) ?? `${v0} min ${v1} sec`)(mins,String(secs).padStart(2, '0'));
    return ((v0) => globalThis.PlatformLanguage?.text("measurements","m_ca1219f6f0fd36",`${v0} sec`,{v0}) ?? `${v0} sec`)(secs);
  }

  function reportOrderRemainingMinutes(){
    const dueEnd = reportOrderDueEnd();
    if (!dueEnd) return null;
    return Math.max(0, Math.ceil((dueEnd.getTime() - Date.now()) / 60000));
  }

  function reportOrderCancelState(){
    const expedited = reportOrderIsExpedited();
    const submitted = parseReportDate(reportOrderState?.submittedAt || reportOrderMeasurement().submitted_at || activeBaseProject?.created_at || activeBaseProject?.updated_at);
    const graceMinutes = expedited ? 1 : 15;
    const now = Date.now();
    const deadline = submitted ? submitted.getTime() + (graceMinutes * 60000) : 0;
    const elapsed = submitted ? Math.max(0, (now - submitted.getTime()) / 60000) : Infinity;
    const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
    return {
      expedited,
      allowed: elapsed <= graceMinutes,
      graceMinutes,
      deadline,
      remainingSeconds: remaining,
      message: expedited
        ? (globalThis.PlatformLanguage?.text("measurements","m_ee8cd441a3c740","Expedited reports begin work immediately and cannot be cancelled after 1 minute.") ?? "Expedited reports begin work immediately and cannot be cancelled after 1 minute.")
        : (globalThis.PlatformLanguage?.text("measurements","m_7ab36b45fa8644","Standard reports can be cancelled within 15 minutes of ordering.") ?? "Standard reports can be cancelled within 15 minutes of ordering.")
    };
  }

  function clearCancellationCountdown(){
    if (!cancellationCountdownTimer) return;
    clearTimeout(cancellationCountdownTimer);
    cancellationCountdownTimer = null;
  }

  function scheduleCancellationCountdown(cancelState = reportOrderCancelState()){
    clearCancellationCountdown();
    if (!reportCancellationsEnabled() || !cancelState.allowed || cancelState.remainingSeconds <= 0) return;
    const remainingMs = Math.max(0, Number(cancelState.deadline || 0) - Date.now());
    if (remainingMs <= 0) {
      cancellationCountdownTimer = setTimeout(() => {
        cancellationCountdownTimer = null;
        if (activePreviewTab === 'measurements') renderMeasurementsPanel();
      }, 250);
      return;
    }
    const remainingSeconds = Math.ceil(remainingMs / 1000);
    let delay;
    if (remainingSeconds <= 300) {
      delay = (remainingMs % 1000) + 80;
      if (delay < 120) delay += 1000;
    } else {
      const currentDisplayedMinutes = Math.ceil(remainingSeconds / 60);
      const nextDisplayedMinuteBoundaryMs = Math.max(0, remainingMs - ((currentDisplayedMinutes - 1) * 60000));
      delay = Math.max(250, nextDisplayedMinuteBoundaryMs + 80);
    }
    cancellationCountdownTimer = setTimeout(() => {
      cancellationCountdownTimer = null;
      refreshCancellationCountdown();
    }, Math.min(delay, 60000));
  }

  function refreshCancellationCountdown(){
    if (activePreviewTab !== 'measurements' || !reportOrderState?.ordered) {
      clearCancellationCountdown();
      return;
    }
    const cancelState = reportOrderCancelState();
    if (!cancelState.allowed || cancelState.remainingSeconds <= 0) {
      renderMeasurementsPanel();
      return;
    }
    const button = document.querySelector('[data-cancel-report-order]');
    if (!button) {
      clearCancellationCountdown();
      return;
    }
    button.textContent = ((v0) => globalThis.PlatformLanguage?.text("measurements","m_d1d17f20f6639c",`Cancel report (${v0} left)`,{v0}) ?? `Cancel report (${v0} left)`)(formatCancelRemaining(cancelState.remainingSeconds));
    scheduleCancellationCountdown(cancelState);
  }

  function reportOrderIsExterior(){
    const measurement = reportOrderMeasurement();
    return [reportOrderManifest().measurement_scope, measurement.measurement_scope, measurement.raw?.measurement_scope, activeBaseProject?.measurement_scope].includes('full_house')
      || reportOrderExpediteKey().startsWith('exteriors_');
  }

  function loadExteriorExpediteQuote(){
    const projectId = activeMeasurementProjectId();
    if (!projectId || exteriorExpediteQuoteLoading || exteriorExpediteQuoteFor === projectId) return;
    exteriorExpediteQuoteLoading = true; exteriorExpediteQuoteFor = projectId; exteriorExpediteQuote = null;
    const manifest = reportOrderManifest();
    postAction('exteriors_quote', {project_type:'residential', structure_count:reportOrderBillingPinCount(), address:manifest.address || activeBaseProject?.address || '', pins:JSON.stringify(Array.isArray(manifest.pins) ? manifest.pins : [])})
      .then(({ data }) => { if (exteriorExpediteQuoteFor === projectId && data?.success) exteriorExpediteQuote = data; })
      .catch(() => null)
      .finally(() => { exteriorExpediteQuoteLoading = false; if (exteriorExpediteQuoteFor === projectId) { renderMeasurementsPanel(); document.dispatchEvent(new CustomEvent('fm:measure-order-status')); } });
  }

  function exteriorExpediteOptions(){
    const options = Array.isArray(exteriorExpediteQuote?.options) ? exteriorExpediteQuote.options : [];
    const current = options.find((option) => option.key === reportOrderExpediteKey()) || options.find((option) => option.key === 'exteriors_standard');
    const remaining = reportOrderRemainingMinutes();
    return options.filter((option) => option.key !== 'exteriors_standard').map((option) => {
      const delta = current ? Math.round((Number(option.amount) - Number(current.amount)) * 100) / 100 : 0;
      const faster = !!current && option.minutes < current.minutes && (remaining == null || option.minutes < remaining);
      return { option: {...option, exterior:true, endMinutes:option.minutes, pricing_revision:exteriorExpediteQuote.pricing_revision}, disabled:!faster || !(delta > 0), availableWhenPriced:faster, priceLoading:false, delta };
    });
  }

  // The exterior quote's labels are English; a known delivery is drawn in the person's language by its key.
  function exteriorDeliveryLabel(key, fallback = ''){
    if (key === 'exteriors_standard') return globalThis.PlatformLanguage?.text("measurements","exteriors_standard_label","Standard · 12 hours") ?? "Standard · 12 hours";
    if (key === 'exteriors_same_day') return globalThis.PlatformLanguage?.text("measurements","exteriors_under_6h_label","Under 6 hours") ?? "Under 6 hours";
    if (key === 'exteriors_priority') return globalThis.PlatformLanguage?.text("measurements","exteriors_under_3h_label","Under 3 hours") ?? "Under 3 hours";
    return fallback || '';
  }

  // What was ordered: the kind of report, and for a Full Exterior its delivery.
  function reportOrderKindHtml(){
    const exterior = reportOrderIsExterior();
    const kind = exterior ? (globalThis.PlatformLanguage?.text("measurements","report_kind_full_exterior","Full Exterior") ?? "Full Exterior") : (reportOrderIncludesGutters() ? (globalThis.PlatformLanguage?.text("measurements","report_kind_roof_and_gutters","Roof & Gutters") ?? "Roof & Gutters") : (globalThis.PlatformLanguage?.text("measurements","report_kind_roof","Roof") ?? "Roof"));
    const delivery = exterior ? exteriorDeliveryLabel(reportOrderExpediteKey(), (exteriorExpediteQuote?.options || []).find((option) => option.key === reportOrderExpediteKey())?.label || reportOrderMeasurement().report_expedite_label || reportOrderMeasurement().raw?.report_expedite_label || reportOrderManifest().report_expedite_label || '') : '';
    const structures = reportOrderBillingPinCount();
    const value = [kind, delivery, exterior && structures > 1 ? (globalThis.PlatformLanguage?.text("measurements","report_kind_structures",`${structures} structures`,{structures}) ?? `${structures} structures`) : ''].filter(Boolean).join(' \u00b7 ');
    return `<div class="r-pending-detail"><strong>${(globalThis.PlatformLanguage?.htmlText("measurements","report_kind_ordered","Ordered") ?? "Ordered")}</strong><span>${escapeHtml(value)}</span>${exterior ? `<span class="r-pending-detail-note">${escapeHtml((globalThis.PlatformLanguage?.text("measurements","report_kind_full_exterior_includes","Roof, walls, windows, doors and gutters included.") ?? "Roof, walls, windows, doors and gutters included."))}</span>` : ''}</div>`;
  }

  function pendingExpediteOptions(){
    if (reportOrderIsExterior()) return exteriorExpediteOptions();
    const remaining = reportOrderRemainingMinutes();
    const currentKey = reportOrderExpediteKey();
    const currentOption = reportExpediteOption(currentKey) || defaultReportExpediteOption();
    const currentStart = Number(currentOption?.startMinutes) || 180;
    const closed = reportOrderingClosed();
    const pricingReady = reportExpeditePricingReady();
    return reportExpediteOptions
      .filter((option) => option.expedited)
      .map((option) => {
        const end = Number(option.endMinutes) || 0;
        const start = Number(option.startMinutes) || 0;
        const alreadyAsFast = currentKey === option.key || (reportOrderIsExpedited() && start >= currentStart);
        const notFaster = remaining != null && end >= remaining;
        const availableWhenPriced = !(closed || alreadyAsFast || notFaster);
        const delta = pricingReady ? reportOrderExpediteUpgradeDelta(option) : 0;
        return {
          option,
          disabled: !availableWhenPriced || !pricingReady || delta <= 0,
          availableWhenPriced,
          priceLoading: availableWhenPriced && !pricingReady,
          delta
        };
      });
  }

  function pendingExpeditePriceHtml(delta, loading = false){
    if (loading) return ("<span class=\"r-pending-action-price is-loading\" aria-label=\"" + (globalThis.PlatformLanguage?.text("measurements","m_4345f5c42b261f","Loading current price") ?? "Loading current price") + "\"></span>");
    return `<span class="r-pending-action-price">+${escapeHtml(fmtCredit(delta))}</span>`;
  }

  function selectPendingReportExpedite(optionKey){
    const upgrade = pendingExpediteOptions().find((entry) => entry.option?.key === optionKey && !entry.disabled);
    pendingExpediteSelection = upgrade ? optionKey : '';
    renderMeasurementsPanel();
  }

  function pendingReportHtml(kind){
    const stage = reportOrderPendingStage();
    const title = kind === 'instant'
      ? (globalThis.PlatformLanguage?.text("measurements","m_0ca6847627b5d8","Instant Report Generating") ?? "Instant Report Generating")
      : (kind === 'customer'
        ? (globalThis.PlatformLanguage?.text("measurements","m_4f9decb4fef708","Customer Report Processing") ?? "Customer Report Processing")
        : (reportOrderIsExterior()
          ? (stage === 'processing' ? (globalThis.PlatformLanguage?.text("measurements","full_exterior_report_processing","Full Exterior Report Processing") ?? "Full Exterior Report Processing") : (globalThis.PlatformLanguage?.text("measurements","full_exterior_report_pending","Full Exterior Report Pending") ?? "Full Exterior Report Pending"))
          : (stage === 'processing' ? (globalThis.PlatformLanguage?.text("measurements","m_cb27e9cd4b71dc","Standard Report Processing") ?? "Standard Report Processing") : (globalThis.PlatformLanguage?.text("measurements","m_b754ff36345be0","Standard Report Pending") ?? "Standard Report Pending"))));
    if (reportOrderIsRejected()) return rejectedReportHtml();
    if (reportOrderIsCancelled()) return cancelledReportHtml();
    if (reportOrderIsStaleSubmitted()) return staleSubmittedReportHtml();
    if (!reportOrderIsActivelyPending()) return reportCompletePlaceholderHtml(kind);
    if (kind !== 'standard') return `<div class="r-report-pending"><div class="r-report-pending-card"><i class="fas fa-circle-notch fa-spin"></i><h3>${title}</h3></div></div>`;
    const expedited = reportOrderIsExpedited();
    const due = reportOrderCustomerDeliveryText();
    const cancelState = reportOrderCancelState();
    const closed = reportOrderingClosed();
    const exterior = reportOrderIsExterior();
    if (exterior) loadExteriorExpediteQuote();
    const showExpediteUpgrade = exterior
      ? exteriorExpediteOptions().some((entry) => entry.availableWhenPriced)
      : reportExpediteOptionsEnabled();
    if (showExpediteUpgrade && !exterior && !closed && !reportExpeditePricingReady() && !reportExpeditePricingLoading()) {
      loadReportExpediteOptions();
    }
    const showCancellation = reportCancellationsEnabled();
    const options = showExpediteUpgrade ? pendingExpediteOptions() : [];
    const pricingReady = exterior || reportExpeditePricingReady();
    const hasFasterOption = pricingReady
      ? options.some((entry) => !entry.disabled)
      : options.some((entry) => entry.availableWhenPriced);
    const selectedUpgrade = options.find((entry) => entry.option?.key === pendingExpediteSelection && !entry.disabled) || null;
    const selectedUpgradeLabel = selectedUpgrade
      ? (selectedUpgrade.option.exterior ? exteriorDeliveryLabel(selectedUpgrade.option.key, selectedUpgrade.option.label) : reportExpediteDurationLabel(selectedUpgrade.option))
      : '';
    const deliveryText = reportExpediteOptionsEnabled() ? (due || (globalThis.PlatformLanguage?.text("measurements","m_6c2b94bfbe7de4","Estimating delivery window") ?? "Estimating delivery window")) : '';
    const statusLabel = stage === 'processing' ? (globalThis.PlatformLanguage?.text("measurements","m_813568092a909a","In progress") ?? "In progress") : (stage === 'review' ? (globalThis.PlatformLanguage?.text("measurements","m_a5adb64bece6bf","In review") ?? "In review") : (globalThis.PlatformLanguage?.text("measurements","m_2175240180a38e","Pending") ?? "Pending"));
    const cancelLabel = cancelState.allowed
      ? (cancelState.remainingSeconds ? (globalThis.PlatformLanguage?.text("measurements","cancel_remaining",`Cancel report (${formatCancelRemaining(cancelState.remainingSeconds)} left)`,{time:formatCancelRemaining(cancelState.remainingSeconds)}) ?? `Cancel report (${formatCancelRemaining(cancelState.remainingSeconds)} left)`) : (globalThis.PlatformLanguage?.text('measurements','m_afb31b9209687b','Cancel report') ?? 'Cancel report'))
      : (globalThis.PlatformLanguage?.text("measurements","m_afb31b9209687b","Cancel report") ?? "Cancel report");
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card${String(expedited ? ' is-expedited' : '')}">
          ${String(expedited ? `<h3 class="r-pending-title is-expedited"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_54ba2332f79022"," Expedited") ?? " Expedited")}</h3>` : `<i class="fas fa-circle-notch fa-spin"></i><h3>${title}</h3>`)}
          ${String(reportExpediteRefundNoticeHtml())}
          ${String(reportOrderKindHtml())}
          <div class="r-pending-detail"><strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_1352cafa75b8da","Status") ?? "Status")}</strong><span>${String(escapeHtml(statusLabel))}</span></div>
          ${String(deliveryText ? `<div class="r-pending-detail"><strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_c486a31c8bace9","Estimated delivery") ?? "Estimated delivery")}</strong><span>${escapeHtml(deliveryText)}</span></div>` : '')}
          ${String(expedited && !(exterior && showExpediteUpgrade) ? `<p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_73f0c7891fb978","Expedited reports begin work immediately.") ?? "Expedited reports begin work immediately.")}</p>` : (showExpediteUpgrade ? `
            <div class="r-pending-actions">
              ${closed ? `<p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_a224df77674f7b","Expediting is unavailable while we are closed.") ?? "Expediting is unavailable while we are closed.")}</p>` : (!pricingReady && hasFasterOption ? `<p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_9fa315d0910b1c","Checking current expedite pricing...") ?? "Checking current expedite pricing...")}</p>` : (hasFasterOption ? `<p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_c188f7f88aef46","Need it sooner? Expedite this order from now.") ?? "Need it sooner? Expedite this order from now.")}</p>` : `<p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_03fb30e02367e6","This project is already being worked on, so expediting is too late.") ?? "This project is already being worked on, so expediting is too late.")}</p>`))}
              <div class="r-pending-action-row">
                ${options.map(({ option, disabled, delta, priceLoading }) => {
                  const selected = option.key === pendingExpediteSelection && !disabled;
                  return `<button type="button" class="r-pending-action${selected ? ' selected' : ''}" data-select-upgrade-expedite="${escapeHtml(option.key)}" aria-pressed="${selected ? 'true' : 'false'}" ${disabled ? 'disabled' : ''}><span class="r-pending-action-copy"><strong>${escapeHtml(option.exterior ? exteriorDeliveryLabel(option.key, option.label) : reportExpediteDurationLabel(option))}</strong><span>${escapeHtml(reportExpediteCustomerPromiseLabel(option))}</span></span>${pendingExpeditePriceHtml(delta, priceLoading)}</button>`;
                }).join('')}
              </div>
              ${selectedUpgrade ? `<button type="button" class="r-pending-expedite-confirm" data-confirm-upgrade-expedite="${escapeHtml(selectedUpgrade.option.key)}">${((v1) => globalThis.PlatformLanguage?.htmlText("measurements","m_83fc76d4bd7a18",`Expedite Report${v1}`,{v1}) ?? `Expedite Report${v1}`)(selectedUpgradeLabel ? ` - ${escapeHtml(selectedUpgradeLabel)}` : '')}</button>` : ''}
            </div>` : ''))}
          ${String(showCancellation ? `
          <div class="r-pending-actions">
            <button type="button" class="r-pending-cancel" data-cancel-report-order ${cancelState.allowed ? '' : 'disabled'}>${escapeHtml(cancelLabel)}</button>
            <div class="r-pending-note">${escapeHtml(cancelState.allowed ? cancelState.message : (cancelState.expedited ? (globalThis.PlatformLanguage?.text("measurements","m_0dcf5f39373245","The 1-minute cancellation grace period for this expedited report has ended.") ?? "The 1-minute cancellation grace period for this expedited report has ended.") : (globalThis.PlatformLanguage?.text("measurements","m_5a195b5dbc85fc","The cancellation grace period for this project has ended.") ?? "The cancellation grace period for this project has ended.")))}</div>
          </div>` : '')}
        </div>
      </div>`;
  }

  function reportCompletePlaceholderHtml(kind){
    const projectId = activeMeasurementProjectId();
    const checked = projectId ? measurementAssetCache.get(projectId) : null;
    // Starts the check, or repeats one that found nothing a minute ago; a no-op otherwise.
    if (projectId) ensureReportAssets(projectId);
    if (checked?.hasCheckedArtifacts && !(kind === 'customer' ? checked.summaryUrl : checked.reportUrl)) return reportFileUnavailableHtml(kind);
    const title = kind === 'customer' ? (globalThis.PlatformLanguage?.text("measurements","m_4f9decb4fef708","Customer Report Processing") ?? "Customer Report Processing") : (kind === 'instant' ? (globalThis.PlatformLanguage?.text("measurements","m_4d7c3696ea7819","Instant Report Pending") ?? "Instant Report Pending") : (globalThis.PlatformLanguage?.text("measurements","m_b754ff36345be0","Standard Report Pending") ?? "Standard Report Pending"));
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card">
          <i class="fas fa-circle-notch fa-spin"></i>
          <h3>${String(escapeHtml(title))}</h3>
          <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_1562c7e202c869","We are checking for the report file. It will appear here as soon as it is available.") ?? "We are checking for the report file. It will appear here as soon as it is available.")}</p>
        </div>
      </div>`;
  }

  function reportFileUnavailableHtml(kind){
    const title = kind === 'customer'
      ? (globalThis.PlatformLanguage?.text("measurements","report_file_unavailable_customer_title","Customer report not available") ?? "Customer report not available")
      : (globalThis.PlatformLanguage?.text("measurements","report_file_unavailable_title","Report file not available") ?? "Report file not available");
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card" data-report-file-unavailable>
          <i class="fas fa-circle-exclamation" aria-hidden="true"></i>
          <h3>${String(escapeHtml(title))}</h3>
          <p>${(globalThis.PlatformLanguage?.htmlText("measurements","report_file_unavailable_body","This order has no report file we can show yet. We check again every minute; if it does not appear, contact support.") ?? "This order has no report file we can show yet. We check again every minute; if it does not appear, contact support.")}</p>
        </div>
      </div>`;
  }

  function cancelledReportHtml(){
    const refunded = Number(reportOrderState?.refundedAmount ?? reportOrderMeasurement().cancellation_refund_amount ?? activeBaseProject?.cancellation_refund_amount ?? 0) || 0;
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card is-cancelled">
          <i class="fas fa-ban"></i>
          <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_54d5979c45b1b7","Report Canceled") ?? "Report Canceled")}</h3>
          <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_33644b43620c6e","This report order was canceled and is no longer being processed.") ?? "This report order was canceled and is no longer being processed.")}</p>
          ${String(refunded > 0 ? `<div class="r-pending-detail"><strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_5b10b90b175d30","Refunded") ?? "Refunded")}</strong><span>${((v0) => globalThis.PlatformLanguage?.htmlText("measurements","m_ef6b67b1fdf6fa",`${v0} returned to credits`,{v0}) ?? `${v0} returned to credits`)(escapeHtml(fmtCredit(refunded)))}</span></div>` : '')}
          <div class="r-pending-actions">
            <button type="button" class="r-pending-reorder" data-reorder-report-order>${(globalThis.PlatformLanguage?.htmlText("measurements","m_3280c01ce70efa","Order this report again") ?? "Order this report again")}</button>
            <div class="r-pending-note">${(globalThis.PlatformLanguage?.htmlText("measurements","m_8d314bb37e9478","This starts a new report order for this same project and replaces the canceled order in this workflow.") ?? "This starts a new report order for this same project and replaces the canceled order in this workflow.")}</div>
          </div>
        </div>
      </div>`;
  }

  function staleSubmittedReportHtml(){
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card is-cancelled">
          <i class="fas fa-ban"></i>
          <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_c0ac8e9dcbb76e","Report Not Active") ?? "Report Not Active")}</h3>
          <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_0b59c6485f1f46","This report stayed in submitted state and is no longer being processed.") ?? "This report stayed in submitted state and is no longer being processed.")}</p>
          <div class="r-pending-actions">
            <button type="button" class="r-pending-reorder" data-reorder-report-order>${(globalThis.PlatformLanguage?.htmlText("measurements","m_3280c01ce70efa","Order this report again") ?? "Order this report again")}</button>
            <div class="r-pending-note">${(globalThis.PlatformLanguage?.htmlText("measurements","m_8f93537ac57dc8","This starts a new report order for this same project and replaces the stalled order in this workflow.") ?? "This starts a new report order for this same project and replaces the stalled order in this workflow.")}</div>
          </div>
        </div>
      </div>`;
  }

  function normalizeProjectTypeLabel(value){
    const key = String(value || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (key === 'multi-family' || key === 'multifamily') return 'multi-family';
    if (key === 'commercial') return 'commercial';
    return 'residential';
  }

  function reportOrderReorderType(){
    const measurement = reportOrderMeasurement();
    const reorder = (activeBaseProject?.rejection_reorder && typeof activeBaseProject.rejection_reorder === 'object')
      ? activeBaseProject.rejection_reorder
      : ((measurement?.rejection_reorder && typeof measurement.rejection_reorder === 'object') ? measurement.rejection_reorder : {});
    const type = activeBaseProject?.correct_project_type
      || activeBaseProject?.rejection_correct_project_type
      || measurement?.correct_project_type
      || measurement?.rejection_correct_project_type
      || reorder.project_type
      || activeBaseProject?.reorder_project_type
      || measurement?.reorder_project_type
      || '';
    const normalized = String(type || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (normalized === 'multi-family' || normalized === 'multifamily') return 'multifamily';
    if (normalized === 'commercial') return 'commercial';
    return '';
  }

  function customerRejectionCopy(value = ''){
    return String(value || '')
      // Full Exterior coverage copy stored before FM-532's review dropped this sentence.
      .replace(/\s*A Full Exterior report measures the roof from aerial imagery, so it needs coverage of the house as well as your footage\./gi, '')
      .replace(/,\s*and the reorder link opens the same order with [^.]+ selected\./gi, '.')
      .replace(/\s+and the reorder link opens the same order with [^.]+ selected\./gi, '.')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fallbackCustomerRejectionCopy(reason, details = {}){
    const key = String(reason || '').trim().toLowerCase();
    const rejectionMessage = customerRejectionCopy(details.rejection_message || '');
    if (key === 'insufficient_footage') {
      return (globalThis.PlatformLanguage?.text("measurements","m_242477ea5edf74","We were not able to complete this Full Exterior report because the photos and video do not show enough of the house for us to draw every wall, window and door. We have reimbursed the original report.") ?? "We were not able to complete this Full Exterior report because the photos and video do not show enough of the house for us to draw every wall, window and door. We have reimbursed the original report.");
    }
    if (key === 'incorrect_footage') {
      return (globalThis.PlatformLanguage?.text("measurements","m_3c747882dbf3aa","The uploaded footage doesn't seem to match the provided address. We have reimbursed the original report.") ?? "The uploaded footage doesn't seem to match the provided address. We have reimbursed the original report.");
    }
    if (key === 'obscured_visibility') {
      return (globalThis.PlatformLanguage?.text("measurements","m_20daf0329c6bb5","This report was rejected because the structure is too obscured in the available imagery. This can happen when trees, shadows, image quality, or other visual obstructions prevent us from confidently identifying and measuring the roof. We have reimbursed the original report.") ?? "This report was rejected because the structure is too obscured in the available imagery. This can happen when trees, shadows, image quality, or other visual obstructions prevent us from confidently identifying and measuring the roof. We have reimbursed the original report.");
    }
    if (key === 'invalid_pin_placement') {
      return (globalThis.PlatformLanguage?.text("measurements","m_8a0434dcd5f44a","This report was rejected because the selected pin does not appear to be placed on a structure we can measure. This can happen if the pin is on a yard, driveway, nearby object, or a structure that does not have enough usable imagery for accurate measurement. We have reimbursed the original report.") ?? "This report was rejected because the selected pin does not appear to be placed on a structure we can measure. This can happen if the pin is on a yard, driveway, nearby object, or a structure that does not have enough usable imagery for accurate measurement. We have reimbursed the original report.");
    }
    if (key === 'incorrect_structure_type') {
      const reorderLabel = normalizeProjectTypeLabel(details.reorder_type || details.project_type || 'commercial');
      return ((v0) => globalThis.PlatformLanguage?.text("measurements","m_37847f1bfb33b1",`This report was rejected because it appears to require a ${v0} report. We have reimbursed the original report.`,{v0}) ?? `This report was rejected because it appears to require a ${v0} report. We have reimbursed the original report.`)(reorderLabel);
    }
    if (key === 'api_insufficient_credits') {
      return rejectionMessage || (globalThis.PlatformLanguage?.text("measurements","m_fdbdd395519610","This report was rejected because the organization did not have enough credits for the additional structures. No additional structure-pin billing was kept for this rejected report.") ?? "This report was rejected because the organization did not have enough credits for the additional structures. No additional structure-pin billing was kept for this rejected report.");
    }
    return (globalThis.PlatformLanguage?.text("measurements","m_a88169ad51b679","This report was rejected. We have reimbursed the original report.") ?? "This report was rejected. We have reimbursed the original report.");
  }

  function normalizeOrderProjectType(value){
    const key = String(value || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (key === 'multi-family' || key === 'multifamily') return 'multifamily';
    return TYPE_META[key] ? key : '';
  }

  function reorderSourceProjectId(baseProject = {}){
    return String(
      baseProject.reorder_source_project_id
      || baseProject.source_project_id
      || baseProject.rejection_reorder?.source_project_id
      || baseProject.measurement_project?.id
      || baseProject.measurement_project?.folder
      || baseProject.measurement_project?.project_id
      || baseProject.measurement_project?.measurement_project_id
      || baseProject.measurement?.id
      || baseProject.measurement?.folder
      || baseProject.measurement?.project_id
      || baseProject.measurement?.measurement_project_id
      || ''
    ).trim();
  }

  function applyReorderPrefillState(baseProject = {}){
    const measurement = (baseProject.measurement_project && typeof baseProject.measurement_project === 'object')
      ? baseProject.measurement_project
      : ((baseProject.measurement && typeof baseProject.measurement === 'object') ? baseProject.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const manifest = (raw.manifest && typeof raw.manifest === 'object') ? raw.manifest : {};
    const reorder = (baseProject.rejection_reorder && typeof baseProject.rejection_reorder === 'object') ? baseProject.rejection_reorder : {};
    const correctedType = normalizeOrderProjectType(
      baseProject.correct_project_type
      || baseProject.rejection_correct_project_type
      || reorder.project_type
      || measurement.correct_project_type
      || measurement.rejection_correct_project_type
      || baseProject.project_type
    );
    reorderMeasurementProjectId = reorderSourceProjectId(baseProject);
    reorderSourceCanReopenInPlace = isRejectedStatus(
      baseProject.status,
      baseProject.workflow_state,
      measurement.status,
      raw.status,
      manifest.status
    );
    reportOrderState = null;
    reportSelection = 'roof';
    if (correctedType) selectedType = correctedType;
    callHost('setTypePickerExpanded', false);
    includeGutterMeasurements = selectedType === 'residential' && !!(baseProject.include_gutter_measurements || measurement.include_gutters);
    includeWeatherReport = !!(baseProject.include_weather_report || baseProject.weather_report_id || measurement.include_weather_report || measurement.weather_report_id);
    const previousMode = String(baseProject.report_mode || measurement.report_mode || '').trim().toLowerCase();
    includeInstantPreview = shouldAutoOpenInstantFromMode(previousMode);
    selectedReportExpedite = baseProject.report_expedite_option || measurement.report_expedite_option || selectedReportExpedite || null;
    activeMeasurementTab = 'standard';
    const pins = normalizeProjectPins(baseProject);
    if (baseProject.address) callHost('setAddressSelected', true);
    if (pins.length) {
      callHost('setLocationConfirmed', true);
      if ($('#rCustom')) $('#rCustom').value = '1';
      callHost('setCoords', pins[0].lat, pins[0].lng, true);
    }
    callHost('setMobileOrderPage', callHost('mobileOrderUsesFinalPage') ? 'final' : 'details');
    setProjectionMode(false);
    setActivePreviewTab('map');
  }

  // The reason a report was rejected, in the customer's words. Every rejection reaches FirstMeasure as
  // rejected_no_coverage, so only the reason tells a coverage gap from footage, a pin or the project type.
  function rejectionReasonLabel(reason){
    if (reason === 'insufficient_footage') return (globalThis.PlatformLanguage?.text("measurements","m_9e8786e455a382","Not enough footage of the house") ?? "Not enough footage of the house");
    if (reason === 'incorrect_footage') return (globalThis.PlatformLanguage?.text("measurements","m_1079f5ae806b32","Incorrect footage uploaded") ?? "Incorrect footage uploaded");
    if (reason === 'obscured_visibility') return (globalThis.PlatformLanguage?.text("measurements","m_afb458b5fb6b21","The structure is hidden in the imagery") ?? "The structure is hidden in the imagery");
    if (reason === 'invalid_pin_placement') return (globalThis.PlatformLanguage?.text("measurements","m_e61de280fd24e7","The pin is not on a structure we can measure") ?? "The pin is not on a structure we can measure");
    if (reason === 'incorrect_structure_type') return (globalThis.PlatformLanguage?.text("measurements","m_b77e788dcf9d7d","It needs a different project type") ?? "It needs a different project type");
    if (['no_height_map', 'no_satellite_image', 'no_coverage'].includes(reason)) return (globalThis.PlatformLanguage?.text("measurements","m_60adf9494a259c","No imagery coverage for this structure yet") ?? "No imagery coverage for this structure yet");
    if (reason === 'api_insufficient_credits') return (globalThis.PlatformLanguage?.text("measurements","m_38db6e7fef541e","Not enough credits") ?? "Not enough credits");
    return '';
  }

  // A Full Exterior rejected as the wrong project type, when no Full Exterior can be ordered for the right one
  // (only residential can, exteriors.js and the server): the type it should have been, or '' (FM-532).
  function rejectedExteriorUnofferedType(reason){
    if (reason !== 'incorrect_structure_type' || !reportOrderIsExterior()) return '';
    const type = reportOrderReorderType() || 'commercial';
    return window.Portal?.ExteriorOrder?.offersChoice?.(type) ? '' : type;
  }

  // What a rejected order's card and its summary say: the reason, why (copy and refund) and what can be done.
  function rejectionDetails(){
    const measurement = reportOrderMeasurement();
    const refundAmount = Number(activeBaseProject?.refund_amount ?? measurement?.refund_amount ?? 0) || 0;
    const reorderType = reportOrderReorderType();
    const reorderLabel = normalizeProjectTypeLabel(reorderType || activeBaseProject?.project_type || selectedType || 'commercial');
    const reason = String(activeBaseProject?.rejection_reason || measurement?.rejection_reason || '').trim().toLowerCase();
    const exterior = reportOrderIsExterior();
    // A Full Exterior turned down for its footage can be tried again with more of it, or ordered as the roof alone.
    // No other reason offers these: a coverage gap, a hidden structure or a wrong pin would fail the roof too.
    // Footage of the wrong house can be replaced the same way: a new order with footage of this one (FM-532).
    const footage = exterior && ['insufficient_footage', 'incorrect_footage'].includes(reason);
    const wrongHouse = reason === 'incorrect_footage';
    const retryExterior = footage && !!window.Portal?.ExteriorOrder?.offersChoice?.('residential');
    // A Full Exterior of a building we don't offer them for is not reordered as that type, whatever the record says.
    const unofferedType = rejectedExteriorUnofferedType(reason);
    const reasonLabel = rejectionReasonLabel(reason);
    const copy = unofferedType
      ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_a1c5e34ccfaeef",`It seems to be a ${v0} building and we currently don't offer exterior reports for ${v0} buildings.`,{v0}) ?? `It seems to be a ${v0} building and we currently don't offer exterior reports for ${v0} buildings.`)(normalizeProjectTypeLabel(unofferedType))
      : (customerRejectionCopy(activeBaseProject?.customer_rejection_message)
        || customerRejectionCopy(measurement?.customer_rejection_message)
        || fallbackCustomerRejectionCopy(reason, {
          reorder_type: reorderType,
          project_type: activeBaseProject?.project_type || selectedType,
          rejection_message: activeBaseProject?.rejection_message || measurement?.rejection_message || ''
        }));
    const refund = refundAmount > 0 ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_ef6b67b1fdf6fa",`${v0} returned to credits`,{v0}) ?? `${v0} returned to credits`)(fmtCredit(refundAmount)) : '';
    const why = [copy, refund].filter(Boolean).join('\n\n');
    const tip = (text) => `data-fm-tooltip="${escapeHtml(text)}"`;
    const action = (attrs, icon, label, help, secondary = false) => `<button type="button" class="r-pending-reorder${secondary ? ' is-secondary' : ''}" ${attrs} ${tip(help)}><span class="fas ${icon}" aria-hidden="true"></span><span>${escapeHtml(label)}</span></button>`;
    const actions = footage
      ? [retryExterior ? (wrongHouse
          ? action('data-reorder-rejected-exterior="full_house"', 'fa-upload', (globalThis.PlatformLanguage?.text("measurements","m_5da395be24d920","Upload the correct footage") ?? "Upload the correct footage"), (globalThis.PlatformLanguage?.text("measurements","m_48e31022ec1dd5","Starts a new Full Exterior order for this address. Record or upload footage of this house.") ?? "Starts a new Full Exterior order for this address. Record or upload footage of this house."))
          : action('data-reorder-rejected-exterior="full_house"', 'fa-video', (globalThis.PlatformLanguage?.text("measurements","m_61916e37809bd1","Try again with more footage") ?? "Try again with more footage"), (globalThis.PlatformLanguage?.text("measurements","m_c04a8c55885f01","Step back to get the whole house in view, and add photos of every side so we can draw all of it.") ?? "Step back to get the whole house in view, and add photos of every side so we can draw all of it."))) : '',
        action('data-reorder-rejected-exterior="roof"', 'fa-house-chimney', (globalThis.PlatformLanguage?.text("measurements","m_2a8fbfcefaed16","Order just the roof") ?? "Order just the roof"), (globalThis.PlatformLanguage?.text("measurements","m_b688bd49aa30b3","A roof report is measured from aerial imagery and needs no photos.") ?? "A roof report is measured from aerial imagery and needs no photos."), retryExterior)].join('')
      : (reorderType && !unofferedType ? action('data-reorder-rejected-report', 'fa-rotate-right', ((v0) => globalThis.PlatformLanguage?.text("measurements","m_a76ca37eaaae8e",`Reorder as ${v0}`,{v0}) ?? `Reorder as ${v0}`)(reorderLabel.charAt(0).toUpperCase() + reorderLabel.slice(1)), (globalThis.PlatformLanguage?.text("measurements","m_1b6fb2f8bf15dc","Starts a new order for this project as the right project type.") ?? "Starts a new order for this project as the right project type.")) : '');
    return {exterior, reasonLabel, copy, refund, why, tip, actions};
  }

  // The card is the title, the reason and what can be done; the explanation is in tooltips (the reason's (i) also
  // opens on a tap, for phones), never loose paragraphs.
  function rejectedReportHtml(){
    const {exterior, reasonLabel, why, tip, actions} = rejectionDetails();
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card is-rejected">
          <i class="fas fa-circle-exclamation"></i>
          <h3>${exterior ? (globalThis.PlatformLanguage?.htmlText("measurements","m_861f518127ff5b","Full Exterior report rejected") ?? "Full Exterior report rejected") : (globalThis.PlatformLanguage?.htmlText("measurements","m_279b64bc569e57","Report rejected") ?? "Report rejected")}</h3>
          ${reasonLabel ? `<div class="r-pending-detail r-rejection-reason"><strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_6480ed19528b5a","Reason") ?? "Reason")}</strong><span class="r-rejection-reason-text"><span>${escapeHtml(reasonLabel)}</span><button type="button" class="r-rejection-why" data-rejection-why ${tip(why)} aria-label="${(globalThis.PlatformLanguage?.htmlText("measurements","m_6396ccf961d884","Why it was rejected") ?? "Why it was rejected")}"><span class="fas fa-circle-info" aria-hidden="true"></span></button></span></div>` : `<p>${escapeHtml(why)}</p>`}
          ${actions ? `<div class="r-pending-actions r-rejection-actions">${actions}</div>` : ''}
        </div>
      </div>`;
  }

  // The summary of a rejected order (the first thing a phone shows under Reports) spells out the reason and why,
  // with the card's actions: on a phone the card itself is a tab further on (FM-532).
  function rejectionSummarySectionHtml(){
    if (!reportOrderIsRejected()) return '';
    const {reasonLabel, copy, refund, actions} = rejectionDetails();
    return `
      <section class="r-report-summary-section r-report-summary-rejection" style="grid-column:1 / -1">
        <h4><i class="fas fa-circle-exclamation"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_6396ccf961d884","Why it was rejected") ?? "Why it was rejected")}</h4>
        <div class="r-report-summary-delivery">
          ${reasonLabel ? `<div class="r-report-summary-field"><span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_6480ed19528b5a","Reason") ?? "Reason")}</span><strong>${escapeHtml(reasonLabel)}</strong></div>` : ''}
          ${copy ? `<p class="r-report-summary-rejection-copy">${escapeHtml(copy)}</p>` : ''}
          ${refund ? `<p class="r-report-summary-rejection-refund">${escapeHtml(refund)}</p>` : ''}
          ${actions ? `<div class="r-pending-actions r-rejection-actions">${actions}</div>` : ''}
        </div>
      </section>`;
  }

  function reorderCurrentReportOrder(correctedType = ''){
    if (!activeBaseProject) return;
    const measurement = reportOrderMeasurement();
    applyReorderPrefillState({
      ...activeBaseProject,
      correct_project_type: correctedType || activeBaseProject.correct_project_type || measurement?.correct_project_type || activeBaseProject.project_type,
      reorder_source_project_id: activeMeasurementProjectId(),
      measurement: {
        ...(activeBaseProject.measurement || {}),
        ...(measurement || {})
      },
      measurement_project: {
        ...(activeBaseProject.measurement_project || {}),
        ...(measurement || {})
      }
    });
    // A rejected Full Exterior is never reopened in place (its exteriors_ id and references belong to that order):
    // any reorder of it, a retry, the roof alone or another project type, is a new order on this project.
    if (reportOrderIsExterior()) reorderSourceCanReopenInPlace = false;
    renderRoofChoice();
    renderWorkflowState();
    syncProjectViewerTabs();
    setActivePreviewTab('map');
    if (inlineProjectMapWithReports()) setActiveMeasurementTab('map');
  }

  function reorderCancelledReportOrder(){
    reorderCurrentReportOrder('');
  }

  function reorderRejectedReportOrder(){
    reorderCurrentReportOrder(reportOrderReorderType());
  }

  function showRejectionWhy(button){
    window.PlatformUI?.showTooltip?.(button.querySelector('.fas') || button, { text: button.dataset.fmTooltip || '' });
  }

  // Trying a rejected Full Exterior again, or ordering only its roof, starts a new order with that scope chosen.
  function reorderRejectedExteriorReport(scope){
    reorderCurrentReportOrder('');
    window.Portal?.ExteriorOrder?.prefer?.(scope === 'full_house' ? 'full_house' : 'roof');
    callHost('orderMeasurements');
  }

  // Offline (docs/architecture/offline.md, "Report files"). A report is shown in a frame, and a frame's own page
  // is not the offline worker's to answer, so: with a connection the files of a project that is kept on this
  // device are named for the worker to keep with it; without one the device's copy is fetched and shown from memory.
  let reportFilesKeptFor = '';
  function keepReportFilesOnDevice(assets){
    const offline = window.PlatformOffline;
    const project = String(activeBaseProject?.id || '').trim();
    if (!offline?.keepFiles || !project) return;
    let state = null;
    try { state = offline.state?.(); } catch (_) { state = null; }
    if (!state?.controlled || state.online === false) return;
    const urls = [assets?.reportUrl, assets?.summaryUrl, assets?.xmlUrl].map((value) => String(value || '').trim()).filter(Boolean);
    const key = `${project}|${urls.join('|')}`;
    if (!urls.length || key === reportFilesKeptFor) return;
    reportFilesKeptFor = key;
    // (false: the project is not kept on this device yet; the next render asks again.)
    Promise.resolve(offline.keepFiles(projectOrgId(), project, urls)).then((kept) => { if (kept === false && reportFilesKeptFor === key) reportFilesKeptFor = ''; }, () => { if (reportFilesKeptFor === key) reportFilesKeptFor = ''; });
  }
  function reportShownFromDevice(){
    try { const state = window.PlatformOffline?.state?.(); return !!state && state.controlled === true && state.online === false; } catch (_) { return false; }
  }
  // GP-300: a browser with no PDF viewer of its own (the Android app's WebView, Chrome on Android) does not show a
  // PDF in a frame: it downloads it, and the app answers every download with Android's "Save or share" sheet, so
  // each render of the report tabs opened that sheet by itself. There the report is drawn by FirstMate's PDF viewer
  // (libraries/pdf-viewer, docs/architecture/pdf-viewer.md) and a report file never goes into a frame.
  const PDF_VIEWER_SRC = '/libraries/pdf-viewer/firstmate-pdf-viewer.js?v=20261124-gp214';
  function framesShowPdf(){
    try {
      if (window.FirstMeasureNative || window.webkit?.messageHandlers?.firstmeasure || document.documentElement.dataset.nativeApp) return false;
      return navigator.pdfViewerEnabled !== false;
    } catch (_) { return true; }
  }
  let pdfViewerLoad = null;
  function loadPdfViewer(){
    if (window.FirstMatePdf?.mount) return Promise.resolve(window.FirstMatePdf);
    if (!pdfViewerLoad) {
      pdfViewerLoad = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = PDF_VIEWER_SRC;
        script.async = true;
        script.onload = () => (window.FirstMatePdf?.mount ? resolve(window.FirstMatePdf) : reject(new Error('PDF viewer unavailable')));
        script.onerror = () => { script.remove(); reject(new Error('PDF viewer unavailable')); };
        document.head.appendChild(script);
      }).catch((error) => { pdfViewerLoad = null; throw error; });
    }
    return pdfViewerLoad;
  }
  const reportPdfViewers = new Set();
  function releaseDetachedReportPdfs(){
    for (const entry of reportPdfViewers) {
      if (entry.host.isConnected) continue;
      reportPdfViewers.delete(entry);
      try { entry.handle?.destroy?.(); } catch (_) {}
    }
  }
  async function showReportPdf(marker, url, fromDevice){
    releaseDetachedReportPdfs();
    const host = document.querySelector(`[data-report-pdf="${marker}"]`);
    if (!host) return;
    const notShown = (title, body) => {
      const note = document.createElement('div');
      note.className = 'r-report-debug-disabled';
      note.innerHTML = `<div class="r-report-debug-card"><i class="fas fa-file-pdf"></i><h3>${escapeHtml(title)}</h3>${body ? `<p>${escapeHtml(body)}</p>` : ''}</div>`;
      (host.closest('.r-report-frame') || host).replaceWith(note);
    };
    let source = { url };
    try {
      if (fromDevice) {
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) throw new Error('not on this device');
        source = { data: new Uint8Array(await response.arrayBuffer()) };
      }
    } catch (_) {
      if (host.isConnected) notShown((globalThis.PlatformLanguage?.text("measurements","offline_report_not_saved_title","Not saved on this device") ?? "Not saved on this device"), (globalThis.PlatformLanguage?.text("measurements","offline_report_not_saved_body","This report was not saved on this device. Connect to the internet to open it.") ?? "This report was not saved on this device. Connect to the internet to open it."));
      return;
    }
    let lib = null;
    try { lib = await loadPdfViewer(); } catch (_) { lib = null; }
    if (!host.isConnected) return;
    if (!lib) {
      // Never the frame here: that is the download this replaces.
      notShown((globalThis.PlatformLanguage?.text("measurements","m_7e9fab72578933","This media could not load.") ?? "This media could not load."));
      return;
    }
    const fileName = (() => { try { return decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'report.pdf'); } catch (_) { return 'report.pdf'; } })();
    try {
      const handle = lib.mount(host, { ...source, fileName, title: fileName, zoom: 'fit-width', thumbnails: false });
      reportPdfViewers.add({ host, handle });
    } catch (error) {
      console.warn('Report PDF viewer failed', error);
    }
  }

  async function showReportFileFromDevice(marker, url){
    const frame = document.querySelector(`iframe[data-report-from-device="${marker}"]`);
    if (!frame) return;
    try {
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) throw new Error('not on this device');
      const file = await response.blob();
      // (A stored file may have lost its type; a report shown here is a PDF.)
      const objectUrl = URL.createObjectURL(/pdf/i.test(file.type) ? file : new Blob([file], { type: 'application/pdf' }));
      frame.addEventListener('load', () => setTimeout(() => URL.revokeObjectURL(objectUrl), 60000), { once: true });
      frame.src = `${objectUrl}#view=Fit`;
    } catch (_) {
      const note = document.createElement('div');
      note.className = 'r-report-debug-disabled';
      note.innerHTML = `<div class="r-report-debug-card"><i class="fas fa-cloud-arrow-down"></i><h3>${(globalThis.PlatformLanguage?.htmlText("measurements","offline_report_not_saved_title","Not saved on this device") ?? "Not saved on this device")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("measurements","offline_report_not_saved_body","This report was not saved on this device. Connect to the internet to open it.") ?? "This report was not saved on this device. Connect to the internet to open it.")}</p></div>`;
      (frame.closest('.r-report-frame') || frame).replaceWith(note);
    }
  }

  // Without a connection a report cannot open in a new tab either (that tab's page is not the offline worker's to
  // answer). The summary's Open then shows the device's copy in this window's own report tab; a file that has no
  // tab here (the XML model) is saved from the device's copy.
  let offlineReportLinksBound = false;
  function bindOfflineReportLinks(){
    if (offlineReportLinksBound) return;
    offlineReportLinksBound = true;
    document.addEventListener('click', (event) => {
      const link = event.target?.closest?.('a.r-report-summary-link[href]');
      if (!link || !reportShownFromDevice()) return;
      event.preventDefault();
      const same = (a, b) => { try { const x = new URL(a, location.href), y = new URL(b, location.href); return x.pathname + x.search === y.pathname + y.search; } catch (_) { return false; } };
      const assets = primeMeasurementAssetCacheFromKnownUrls(activeMeasurementProjectId()) || {};
      // (The tab's own button, where the header has one: it also brings the report views to the front.)
      const show = (tab, buttonId) => { const button = document.getElementById(buttonId); if (button) button.click(); else setActiveMeasurementTab(tab, { user: true }); };
      if (assets.reportUrl && same(link.href, assets.reportUrl)) { show('standard', 'rSubTabStandard'); return; }
      if (assets.summaryUrl && same(link.href, assets.summaryUrl)) { show('customer', 'rSubTabCustomer'); return; }
      saveReportFileFromDevice(link);
    }, true);
  }
  async function saveReportFileFromDevice(link){
    try {
      const response = await fetch(link.href, { credentials: 'include' });
      if (!response.ok) throw new Error('not on this device');
      const objectUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = decodeURIComponent(new URL(link.href, location.href).pathname.split('/').pop() || 'file');
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (_) {
      link.insertAdjacentText('afterend', ` ${(globalThis.PlatformLanguage?.text("measurements","offline_report_not_saved_title","Not saved on this device") ?? "Not saved on this device")}`);
    }
  }

  function reportFrameHtml(url){
    const safeUrl = escapeHtml(url || '');
    if (pdfPreviewDisabled) {
      return `
        <div class="r-report-debug-disabled">
          <div class="r-report-debug-card">
            <i class="fas fa-file-pdf"></i>
            <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_142f468bf7b0e6","PDF preview disabled") ?? "PDF preview disabled")}</h3>
            <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_2e4271049dbb8a","The embedded PDF viewer is disabled by the current debug flag so Chrome mobile tools can stay open.") ?? "The embedded PDF viewer is disabled by the current debug flag so Chrome mobile tools can stay open.")}</p>
            ${String(url ? `<a href="${safeUrl}" target="_blank" rel="noopener"><i class="fas fa-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_39f4f4e9015b56"," Open PDF") ?? " Open PDF")}</a>` : '')}
          </div>
        </div>`;
    }
    if (url && !framesShowPdf()) {
      const marker = `rp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const fromDevice = reportShownFromDevice();
      setTimeout(() => { showReportPdf(marker, url, fromDevice); }, 0);
      return `
      <div class="r-report-frame">
        <div class="r-report-pdf" data-report-pdf="${marker}" style="flex:1;min-height:0;position:relative;background:#eef0f3"></div>
      </div>
    `;
    }
    if (url && reportShownFromDevice()) {
      const marker = `rf${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      setTimeout(() => { showReportFileFromDevice(marker, url); }, 0);
      return `
      <div class="r-report-frame">
        <iframe class="r-report-iframe" data-report-from-device="${marker}"></iframe>
      </div>
    `;
    }
    return `
      <div class="r-report-frame">
        <iframe class="r-report-iframe" src="${safeUrl}#view=Fit"></iframe>
      </div>
    `;
  }

  function ensureMeasurementSummaryCss(){
    injectCSS('measurement_report_summary', `
      .r-report-summary{height:100%;overflow:auto;background:#f8fafc;padding:22px;box-sizing:border-box;color:#18222d}
      .r-report-summary-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:16px}
      .r-report-summary-title h3{margin:0;font-size:22px;line-height:1.15;color:#101828;font-weight:1000}
      .r-report-summary-title p{margin:6px 0 0;font-size:12px;line-height:1.45;color:#667085;font-weight:850}
      .r-report-summary-status{display:inline-flex;align-items:center;gap:7px;padding:7px 10px;border:1px solid rgba(15,23,42,.08);border-radius:999px;background:#fff;color:#344054;font-size:11px;font-weight:1000;text-transform:uppercase;white-space:nowrap}
      .r-report-summary-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(300px,.9fr);gap:14px;align-items:start}
      .r-report-summary-section{border:1px solid rgba(15,23,42,.08);border-radius:8px;background:#fff;box-shadow:0 10px 24px rgba(15,23,42,.05);overflow:hidden}
      .r-report-summary-section h4{margin:0;padding:13px 15px;border-bottom:1px solid rgba(15,23,42,.07);display:flex;align-items:center;gap:8px;font-size:13px;font-weight:1000;color:#101828}
      .r-report-summary-section h4 i{color:var(--primary-readable,var(--primary,#d93025))}
      .r-report-summary-section h4 .r-report-summary-heading{display:inline-flex;align-items:center;gap:8px;min-width:0}
      .r-report-summary-section h4 .r-report-summary-heading-spacer{flex:1}
      .r-report-summary-download{appearance:none;border:1px solid rgba(15,23,42,.10);border-radius:7px;background:#fff;color:#344054;display:inline-flex;align-items:center;gap:6px;padding:6px 9px;font:inherit;font-size:11px;font-weight:1000;line-height:1;cursor:pointer;transition:.16s ease}
      .r-report-summary-download:hover{border-color:rgba(var(--primary-rgb,217,48,37),.30);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.04)}
      .r-report-summary-download i{color:currentColor}
      .r-report-summary-phone-icon{display:none}
      /* Phone: Refresh reads as a button (icon, centred, tinted), not a text field. */
      .r-overlay.window-managed.window-mobile .r-report-summary-download[data-import-project-measurements]{justify-content:center;gap:8px;min-height:40px;padding:8px 14px;border-radius:10px;border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary-readable,var(--primary,#d93025));font-size:13px}
      .r-overlay.window-managed.window-mobile .r-report-summary-download[data-import-project-measurements] .r-report-summary-phone-icon{display:inline-block}
      .r-report-summary-list{display:grid}
      .r-report-summary-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;padding:12px 15px;border-top:1px solid rgba(15,23,42,.06)}
      .r-report-summary-row:first-child{border-top:0}
      .r-report-summary-row strong{display:block;font-size:13px;font-weight:1000;color:#18222d}
      .r-report-summary-row span{display:block;margin-top:3px;font-size:11px;font-weight:850;color:#667085;line-height:1.35}
      .r-report-summary-pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:5px 8px;background:#eef2f7;color:#475467;font-size:10px;font-weight:1000;text-transform:uppercase;white-space:nowrap}
      .r-report-summary-pill.ready{background:#ecfdf3;color:#067647}
      .r-report-summary-pill.pending{background:#fff8db;color:#7a5b00}
      .r-report-summary-link{display:inline-flex;align-items:center;gap:6px;color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:1000;text-decoration:none}
      .r-report-summary-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;padding:14px}
      .r-report-summary-metric{border:1px solid rgba(15,23,42,.07);border-radius:8px;background:#f8fafc;padding:12px;min-height:78px;box-sizing:border-box}
      .r-report-summary-metric span{display:block;font-size:10px;font-weight:1000;text-transform:uppercase;color:#667085}
      .r-report-summary-metric strong{display:block;margin-top:8px;font-size:21px;line-height:1.05;font-weight:1000;color:#101828}
      .r-report-summary-metric em{font-style:normal;font-size:11px;font-weight:850;color:#667085}
      .r-report-summary-delivery{padding:14px 15px;display:grid;gap:12px}
      .r-report-summary-field{display:grid;gap:4px}
      .r-report-summary-field span{font-size:10px;font-weight:1000;text-transform:uppercase;color:#667085}
      .r-report-summary-field strong,.r-report-summary-field div{font-size:13px;font-weight:900;line-height:1.45;color:#18222d}
      .r-report-summary-cc{display:flex;flex-wrap:wrap;gap:6px}
      .r-report-summary-cc b{display:inline-flex;border-radius:6px;background:#eef2f7;padding:4px 7px;font-size:11px;font-weight:900;color:#344054}
      .r-report-summary-notes{white-space:pre-wrap;border:1px solid rgba(15,23,42,.07);border-radius:8px;background:#f8fafc;padding:10px}
      .r-report-summary-rejection h4 i{color:#b42318}
      .r-report-summary-rejection-copy{margin:0;font-size:13px;font-weight:700;line-height:1.5;color:#344054;white-space:pre-line}
      .r-report-summary-rejection-refund{margin:0;font-size:12px;font-weight:900;color:#067647}
      .r-report-summary-rejection .r-rejection-actions{flex-direction:row;flex-wrap:wrap;margin-top:0}
      .r-report-summary-empty{padding:18px 15px;color:#667085;font-size:12px;font-weight:850;line-height:1.45}
      @media (max-width: 820px){
        .r-report-summary{padding:14px}
        .r-report-summary-head{flex-direction:column;align-items:stretch}
        .r-report-summary-grid{grid-template-columns:1fr}
        .r-report-summary-row{grid-template-columns:1fr}
        .r-report-summary-rejection .r-rejection-actions{flex-direction:column}
      }
    `);
  }

  function csvCell(value){
    const text = String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function csvNumericCell(value){
    const text = String(value ?? '').trim();
    return /^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?$/.test(text) ? text.replace(/,/g, '') : text;
  }

  function summaryMetricLabel(label){
    const key = {"Roof squares":"m_35205e970a2cdd","Roof area":"m_b4a198f9d6044c","Facets":"m_23c27ba7741b73","Main pitch":"m_fffeb2d8c3e57d","Suggested waste":"m_f77370bf46dd5a","Squares with waste":"m_f6ea64a8f11eca","Eaves":"m_f2baa3de1eb35b","Valleys":"m_230a183ddb6e96","Rakes":"m_48029c2aaa37c6","Ridges":"m_217bf30b990d24","Hips":"m_baa2f693c3883e","Headwall flashing":"m_3bcef36c5987a6","Sidewall flashing":"m_58ab5ba41ae1c9","Step flashing":"m_06fc435805a90a","Transitions":"m_8ba24778829c38","Parapet wall":"m_4d80da8e9e6ebe","Counter flashing":"m_7aeda3ce508c46","Sidewalls":"m_46afa7474f4ef1","Headwalls":"m_10e472dc761ed6","Net wall area":"m_af73cd065f186c","Gross wall area":"m_a2bda2f3e4fe6f","Opening area":"m_e298acc48ec650","Opening perimeter":"m_741ae5de637276","Horizontal returns":"m_5539539c66159b","Top of walls":"m_1dd2d42e99988b","Bottom of walls":"m_8ff9f220c726ca","Inside corners":"m_5b932b3e2e6690","Outside corners":"m_201ef65f894b3a","Material transitions":"m_b165057c48d339","Exposed vertical terminations":"m_960d3089f4438b"}[label];
    return key ? (globalThis.PlatformLanguage?.text('measurements',key,label) ?? label) : label;
  }
  function summaryMetricNumber(value){
    const number = Number(String(value).replaceAll(',', ''));
    return Number.isFinite(number) ? new Intl.NumberFormat(globalThis.PlatformLanguage?.companyContext?.().locale || 'en-US', {maximumFractionDigits:2}).format(number) : value;
  }

  function reportSummaryMeasurementsCsv(metrics = []){
    return [
      [(globalThis.PlatformLanguage?.text("measurements","m_85b7e99a08fa9a","Measurement") ?? "Measurement"), (globalThis.PlatformLanguage?.text("measurements","m_ec6b76d100b0ec","Value") ?? "Value"), (globalThis.PlatformLanguage?.text("measurements","m_4b91b73dae1ff3","Unit") ?? "Unit")].map(csvCell).join(','),
      ...metrics.flatMap((metric) => (metric.pitch != null && Number.isFinite(metric.pitch)
        // Pitch keeps its rise-over-12 row for integrations and adds degrees (1M8-255), whatever the notation shown.
        ? [[summaryMetricLabel(metric.label), csvNumericCell(formatSummaryNumber(metric.pitch, 1)), '/12'],
           [(globalThis.PlatformLanguage?.text('measurements', 'main_pitch_degrees', 'Main pitch (degrees)') ?? 'Main pitch (degrees)'), csvNumericCell(formatSummaryNumber(summaryPitchDegrees(metric.pitch), 1)), '°']]
        : [[summaryMetricLabel(metric.label), csvNumericCell(metric.value), metric.unit || '']]
      ).map(row => row.map(csvCell).join(',')))
    ].join('\r\n');
  }

  function reportSummaryCsvFileName(projectId = activeMeasurementProjectId()){
    return `measurements_${String(projectId || activeBaseProject?.id || '').slice(0, 12) || 'summary'}.csv`;
  }

  function downloadTextFile(text, fileName, contentType){
    const blob = new Blob([text], { type: contentType });
    const objUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      URL.revokeObjectURL(objUrl);
      link.remove();
    }, 1000);
  }

  function plainObject(value){
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function reportSummarySources(){
    const measurement = reportOrderMeasurement();
    const raw = plainObject(measurement.raw);
    const manifest = plainObject(raw.manifest || measurement.manifest);
    const data = plainObject(reportOrderState?.data);
    return {
      measurement,
      raw,
      manifest,
      data,
      delivery: plainObject(manifest.delivery || raw.delivery || measurement.delivery || activeBaseProject?.delivery),
      emailState: plainObject(manifest.email_state || raw.email_state || measurement.email_state || activeBaseProject?.email_state)
    };
  }

  function readPath(source, path){
    return String(path || '').split('.').reduce((value, key) => (
      value && typeof value === 'object' ? value[key] : undefined
    ), source);
  }

  function numericValue(value){
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const match = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
      if (match) {
        const number = Number(match[0]);
        if (Number.isFinite(number)) return number;
      }
    }
    return null;
  }

  function firstFinitePath(sources, paths){
    for (const source of sources) {
      for (const path of paths) {
        const value = numericValue(readPath(source, path));
        if (value != null) return value;
      }
    }
    return null;
  }

  function firstCleanText(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }

  function normalizeEmailList(...values){
    const emails = [];
    const addEmail = (item) => {
      if (Array.isArray(item)) {
        item.forEach(addEmail);
        return;
      }
      if (item && typeof item === 'object') {
        addEmail(item.email);
        return;
      }
      const text = String(item ?? '').trim();
      if (!text) return;
      if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
        try {
          addEmail(JSON.parse(text));
          return;
        } catch (error) {}
      }
      text.split(/[,\n;]/).forEach((part) => {
        const email = part.trim().replace(/^['"]+|['"]+$/g, '');
        if (email && !emails.some((existing) => existing.toLowerCase() === email.toLowerCase())) emails.push(email);
      });
    };
    values.forEach((value) => {
      addEmail(value);
    });
    return emails;
  }

  function reportLineType(value){
    const key = String(value || '').trim().toLowerCase().replace(/[_\s-]+/g, '');
    if (key.includes('ridge')) return 'ridge';
    if (key.includes('valley')) return 'valley';
    if (key.includes('rake') || key.includes('gable')) return 'rake';
    if (key.includes('eave') || key.includes('eve')) return 'eave';
    if (key.includes('hip')) return 'hip';
    if (key.includes('headwall') || key === 'headwall' || key === 'head') return 'headWall';
    if (key.includes('sidewall') || key === 'sidewall' || key === 'side') return 'sideWall';
    if (key.includes('stepflash') || key.includes('stepflashing')) return 'stepFlashing';
    if (key.includes('transition') || key === 'trans' || key.includes('flashing')) return 'transition';
    if (key.includes('parapet')) return 'parapet';
    if (key.includes('chimney')) return 'counterFlashing';
    return '';
  }

  function reportLineMetricLabel(type){
    return ({
      eave: "Eaves",
      valley: "Valleys",
      rake: "Rakes",
      ridge: "Ridges",
      hip: "Hips",
      headWall: "Headwall flashing",
      sideWall: "Sidewall flashing",
      stepFlashing: "Step flashing",
      transition: "Transitions",
      parapet: "Parapet wall",
      counterFlashing: "Counter flashing"
    })[type] || '';
  }

  function reportLineLength(value){
    return numericValue(
      value?.length_ft
      ?? value?.lengthFt
      ?? value?.total_length_ft
      ?? value?.totalLengthFt
      ?? value?.line_length_ft
      ?? value?.lineLengthFt
      ?? value?.feet
      ?? value?.ft
      ?? value?.length
    );
  }

  function reportObstacleType(value){
    const key = String(value || '').trim().toLowerCase().replace(/[_\s-]+/g, '');
    if (key.includes('skylight')) return 'skylight';
    if (key.includes('chimney')) return 'chimney';
    return '';
  }

  function reportObstacleLabel(type){
    return type === 'chimney' ? 'chimney' : (type === 'skylight' ? 'skylight' : '');
  }

  function reportPointKey(point){
    if (!point || typeof point !== 'object') return '';
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return '';
    return `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
  }

  function reportLinePoints(line){
    if (Array.isArray(line?.points) && line.points.length >= 2) return [line.points[0], line.points[1]];
    if (line?.start && line?.end) return [line.start, line.end];
    if (line?.from && line?.to) return [line.from, line.to];
    return [null, null];
  }

  function reportDimensionLabel(value){
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return '';
    const rounded = Math.round(number * 2) / 2;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.0$/, '');
  }

  function reportObstacleDimension(lengths){
    const sorted = (Array.isArray(lengths) ? lengths : [])
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((a, b) => a - b);
    if (!sorted.length) return '';
    const clusters = [];
    sorted.forEach((length) => {
      const cluster = clusters.find((item) => Math.abs(item.avg - length) <= 0.75);
      if (cluster) {
        cluster.values.push(length);
        cluster.avg = cluster.values.reduce((sum, value) => sum + value, 0) / cluster.values.length;
      } else {
        clusters.push({ avg: length, values: [length] });
      }
    });
    const dims = clusters
      .sort((a, b) => b.values.length - a.values.length || a.avg - b.avg)
      .slice(0, 2)
      .map((cluster) => cluster.avg)
      .sort((a, b) => a - b);
    if (!dims.length) return '';
    if (dims.length === 1) dims.push(dims[0]);
    // A metric report gives the size in metres (FM-574), the feet labels converted as the PDF converts its own.
    const metric = reportSummaryIsMetric();
    const first = reportDimensionLabel(dims[0]);
    const second = reportDimensionLabel(dims[1]);
    if (!first || !second) return '';
    return metric ? `${formatSummaryNumber(Number(first) * 0.3048, 2)} x ${formatSummaryNumber(Number(second) * 0.3048, 2)} m` : `${first} x ${second}`;
  }

  function collectReportObstacleRows(){
    const { measurement, raw, manifest, data } = reportSummarySources();
    const sources = [activeBaseProject, measurement, raw, manifest, data].filter(Boolean);
    const candidates = [];
    const candidateKeys = new Set();
    const seen = new Set();
    const visit = (value, depth = 0) => {
      if (!value || depth > 5) return;
      if (typeof value === 'object') {
        if (seen.has(value)) return;
        seen.add(value);
      }
      if (Array.isArray(value)) {
        value.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const type = reportObstacleType(item.type || item.line_type || item.label || item.name);
          const length = reportLineLength(item);
          const [start, end] = reportLinePoints(item);
          if (type && length != null) {
            const startKey = reportPointKey(start);
            const endKey = reportPointKey(end);
            const dedupeKey = [type, Math.round(Number(length) * 10) / 10, startKey, endKey].join('|');
            if (!candidateKeys.has(dedupeKey)) {
              candidateKeys.add(dedupeKey);
              candidates.push({ type, length, startKey, endKey });
            }
          }
          visit(item, depth + 1);
        });
        return;
      }
      if (typeof value !== 'object') return;
      Object.entries(value).forEach(([key, child]) => {
        if (!REPORT_SUMMARY_NON_MEASUREMENT_KEYS.has(key)) visit(child, depth + 1);
      });
    };
    sources.forEach((source) => visit(source));

    const rows = [];
    ['skylight', 'chimney'].forEach((type) => {
      const lines = candidates.filter((line) => line.type === type);
      const linesWithKeys = lines.filter((line) => line.startKey || line.endKey);
      const linesWithoutKeys = lines.filter((line) => !line.startKey && !line.endKey);
      const unused = new Set(linesWithKeys.map((_, index) => index));
      const groups = new Map();
      while (unused.size) {
        const firstIndex = unused.values().next().value;
        unused.delete(firstIndex);
        const queue = [firstIndex];
        const component = [];
        const keys = new Set([linesWithKeys[firstIndex].startKey, linesWithKeys[firstIndex].endKey].filter(Boolean));
        while (queue.length) {
          const index = queue.shift();
          component.push(linesWithKeys[index]);
          Array.from(unused).forEach((candidateIndex) => {
            const candidate = linesWithKeys[candidateIndex];
            if ((candidate.startKey && keys.has(candidate.startKey)) || (candidate.endKey && keys.has(candidate.endKey))) {
              unused.delete(candidateIndex);
              queue.push(candidateIndex);
              if (candidate.startKey) keys.add(candidate.startKey);
              if (candidate.endKey) keys.add(candidate.endKey);
            }
          });
        }
        const dimension = reportObstacleDimension(component.map((line) => line.length)) || (globalThis.PlatformLanguage?.text("measurements","m_0cbf0780118eed","Unknown size") ?? "Unknown size");
        const label = `${dimension} ${reportObstacleLabel(type)}`;
        groups.set(label, (groups.get(label) || 0) + 1);
      }
      for (let index = 0; index < linesWithoutKeys.length; index += 4) {
        const component = linesWithoutKeys.slice(index, index + 4);
        const dimension = reportObstacleDimension(component.map((line) => line.length)) || (globalThis.PlatformLanguage?.text("measurements","m_0cbf0780118eed","Unknown size") ?? "Unknown size");
        const label = `${dimension} ${reportObstacleLabel(type)}`;
        groups.set(label, (groups.get(label) || 0) + 1);
      }
      groups.forEach((count, label) => {
        rows.push({ label, value: formatSummaryNumber(count), unit: 'count' });
      });
    });
    return rows;
  }

  function xmlAttr(node, name){
    return node?.getAttribute?.(name) ?? '';
  }

  function xmlPointCoordinates(node){
    const data = xmlAttr(node, 'data');
    if (data) {
      const parts = data.split(',').map((part) => numericValue(part));
      return parts.length >= 3 ? { x: parts[0] || 0, y: parts[1] || 0, z: parts[2] || 0 } : null;
    }
    const x = numericValue(xmlAttr(node, 'x'));
    const y = numericValue(xmlAttr(node, 'y'));
    const z = numericValue(xmlAttr(node, 'z'));
    return x == null || y == null ? null : { x, y, z: z || 0 };
  }

  function distanceBetweenPoints(a, b){
    if (!a || !b) return null;
    const dx = (Number(a.x) || 0) - (Number(b.x) || 0);
    const dy = (Number(a.y) || 0) - (Number(b.y) || 0);
    const dz = (Number(a.z) || 0) - (Number(b.z) || 0);
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return Number.isFinite(distance) ? distance : null;
  }

  function reportSummaryMetricsFromXml(xmlText){
    const parser = new DOMParser();
    const xml = parser.parseFromString(xmlText, 'application/xml');
    if (xml.querySelector('parsererror')) return [];
    const pointById = new Map();
    const pointByIndex = new Map();
    Array.from(xml.querySelectorAll('POINT')).forEach((node, index) => {
      const point = xmlPointCoordinates(node);
      if (!point) return;
      const id = xmlAttr(node, 'id') || String(index + 1);
      const explicitIndex = xmlAttr(node, 'index') || String(index + 1);
      pointById.set(id, point);
      pointByIndex.set(String(explicitIndex), point);
      pointByIndex.set(String(index + 1), point);
    });

    const lineTotals = {
      ridge: 0,
      hip: 0,
      valley: 0,
      rake: 0,
      eave: 0,
      headWall: 0,
      sideWall: 0,
      stepFlashing: 0,
      transition: 0,
      parapet: 0,
      counterFlashing: 0
    };
    Array.from(xml.querySelectorAll('LINE')).forEach((node) => {
      const type = reportLineType(xmlAttr(node, 'type'));
      if (!type) return;
      let length = numericValue(xmlAttr(node, 'length')) ?? numericValue(xmlAttr(node, 'length_ft'));
      if (length == null) {
        const path = xmlAttr(node, 'path').split(',').map((part) => part.trim()).filter(Boolean);
        const start = xmlAttr(node, 'start') || path[0] || '';
        const end = xmlAttr(node, 'end') || path[path.length - 1] || '';
        length = distanceBetweenPoints(pointById.get(start) || pointByIndex.get(start), pointById.get(end) || pointByIndex.get(end));
      }
      if (length != null) lineTotals[type] += length;
    });

    const faces = Array.from(xml.querySelectorAll('SURFACE, FACE'));
    const surfaceAreas = [];
    const pitches = [];
    faces.forEach((node) => {
      const polygon = node.matches('FACE') ? node.querySelector('POLYGON') : null;
      const area = numericValue(xmlAttr(node, 'area')) ?? numericValue(xmlAttr(polygon, 'size')) ?? numericValue(xmlAttr(polygon, 'area'));
      if (area != null && area > 0) surfaceAreas.push(area);
      const pitch = numericValue(xmlAttr(node, 'pitch')) ?? numericValue(xmlAttr(polygon, 'pitch'));
      if (pitch != null && pitch > 0) pitches.push({ pitch, area: area || 1 });
    });

    const totalArea = surfaceAreas.reduce((sum, area) => sum + area, 0);
    const dominantPitch = pitches.length
      ? pitches.sort((a, b) => b.area - a.area)[0].pitch
      : null;
    const rows = [];
    if (totalArea > 0) {
      rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_35205e970a2cdd","Roof squares") ?? "Roof squares"), value: formatSummaryNumber(totalArea / 100, 1), unit: 'sq', amount: totalArea / 100, squares: 'total' });
      rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_b4a198f9d6044c","Roof area") ?? "Roof area"), value: formatSummaryNumber(totalArea), unit: 'sq ft', amount: totalArea });
    }
    Object.entries(lineTotals).forEach(([type, total]) => {
      const label = reportLineMetricLabel(type);
      if (label && total > 0) rows.push({ label, value: formatSummaryNumber(total), unit: 'ft', amount: total });
    });
    if (faces.length) rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_23c27ba7741b73","Facets") ?? "Facets"), value: formatSummaryNumber(faces.length), unit: '' });
    if (dominantPitch != null) rows.push(summaryPitchRow(dominantPitch));
    return rows;
  }

  /* Roof pitch (1M8-255) in the notation the report was ordered with: rise over 12 (6/12), or degrees (26.6°) for
     roofers outside the US; reports without one use degrees when metric (as ReportUnits does for the PDF). The row
     keeps the rise so the CSV can carry both. */
  function summaryPitchNotation(){
    const manifest = reportOrderManifest();
    if (manifest.pitch_notation === 'degrees' || manifest.pitch_notation === 'rise_12') return manifest.pitch_notation;
    return manifest.measurement_system === 'metric' ? 'degrees' : 'rise_12';
  }
  function summaryPitchDegrees(rise){
    return Math.atan(Math.abs(Number(rise)) / 12) * 180 / Math.PI;
  }
  function summaryPitchRow(rise){
    const label = (globalThis.PlatformLanguage?.text("measurements","m_fffeb2d8c3e57d","Main pitch") ?? "Main pitch");
    return summaryPitchNotation() === 'degrees'
      ? { label, value: formatSummaryNumber(summaryPitchDegrees(rise), 1), unit: '°', pitch: Number(rise) }
      : { label, value: formatSummaryNumber(rise, 1), unit: '/12', pitch: Number(rise) };
  }

  function reportSummaryMetricCacheKey(projectId, xmlUrl){
    return String(projectId || xmlUrl || '').trim();
  }

  function reportSummaryRowsFromRoofMeasurements(measurements = {}){
    const rows = [];
    const add = (label, value, unit, decimals = 0) => {
      if (Number(value || 0) > 0) rows.push({ label, value: formatSummaryNumber(value, decimals), unit, amount: Number(value), ...(label === "Roof squares" ? { squares: 'total' } : {}) });
    };
    add("Roof squares", measurements.roofSquares, 'sq', 1);
    add("Roof area", Number(measurements.roofSquares || 0) * 100, 'sq ft');
    add("Ridges", measurements.ridgesLf, 'ft', 1);
    add("Hips", measurements.hipsLf, 'ft', 1);
    add("Valleys", measurements.valleyLf, 'ft', 1);
    add("Rakes", measurements.rakesLf, 'ft', 1);
    add("Eaves", measurements.eavesLf, 'ft', 1);
    add("Sidewalls", measurements.sideWallLf, 'ft', 1);
    add("Headwalls", measurements.headWallLf, 'ft', 1);
    // The PDF, the model key and the XML all carry parapet; the summary and its CSV left it out (FM-629).
    add("Parapet wall", measurements.parapetLf, 'ft', 1);
    return rows;
  }

  // Dictionary entries ({ value, unit }) to the shared roof shape; only feet and roofing squares are summary rows.
  function reportMeasurementValues(measurements = {}){
    const values = {};
    Object.entries(measurements && typeof measurements === 'object' ? measurements : {}).forEach(([key, entry]) => {
      const value = Number(entry?.value);
      if (!Number.isFinite(value)) return;
      if ((/Lf$/.test(key) && entry.unit === 'ft') || (/Squares$/.test(key) && entry.unit === 'roofing_square')) values[key] = value;
    });
    return values;
  }

  function reportSummaryIsFullHouse(){
    return reportOrderManifest().measurement_scope === 'full_house';
  }

  // The Report.pdf Exterior Summary and Exterior Quantities, read from the published measurement dataset
  // (dictionary keys with explicit units; the exterior report stores feet). Only full-house reports ask for these.
  function reportSummaryWallRows(measurements = {}){
    const rows = [];
    const add = (label, key, unit, expected) => {
      const entry = measurements && measurements[key];
      const value = Number(entry?.value);
      if (!entry || entry.value == null || entry.unit !== expected || !Number.isFinite(value) || value < 0) return;
      rows.push({ label, value: formatSummaryNumber(value, 1), unit, amount: value, wall: true });
    };
    add("Net wall area", 'wallNetArea', 'sq ft', 'ft2');
    add("Gross wall area", 'wallGrossArea', 'sq ft', 'ft2');
    add("Opening area", 'wallOpeningArea', 'sq ft', 'ft2');
    add("Opening perimeter", 'wallOpeningPerimeter', 'ft', 'ft');
    add("Horizontal returns", 'wallReturnsArea', 'sq ft', 'ft2');
    add("Top of walls", 'wallTopLf', 'ft', 'ft');
    add("Bottom of walls", 'wallBottomLf', 'ft', 'ft');
    add("Inside corners", 'insideCornersLf', 'ft', 'ft');
    add("Outside corners", 'outsideCornersLf', 'ft', 'ft');
    add("Material transitions", 'wallTransitionsLf', 'ft', 'ft');
    add("Exposed vertical terminations", 'wallTerminationsLf', 'ft', 'ft');
    return rows;
  }

  // Exterior wall rows follow every roof row, so a roof-only report's rows and order are unchanged.
  function reportSummaryWithWallRows(rows, loadedRows = []){
    return rows.concat((Array.isArray(loadedRows) ? loadedRows : []).filter((row) => row?.wall));
  }

  function reportSummaryStandardDetail(fullHouse, guttersOrdered){
    if (fullHouse) return (globalThis.PlatformLanguage?.text("measurements","m_e5eb5b7b856321","Full house PDF with roof, gutter and exterior wall measurements") ?? "Full house PDF with roof, gutter and exterior wall measurements");
    return guttersOrdered ? (globalThis.PlatformLanguage?.text("measurements","m_1313f5db221c3d","Main roof measurement PDF with gutter measurements") ?? "Main roof measurement PDF with gutter measurements") : (globalThis.PlatformLanguage?.text("measurements","m_9898713daf99e1","Main roof measurement PDF") ?? "Main roof measurement PDF");
  }

  function loadReportSummaryMetricsFromXml(xmlUrl, projectId){
    const key = reportSummaryMetricCacheKey(projectId, xmlUrl);
    if (!xmlUrl || !key || measurementSummaryMetricCache.has(key) || measurementSummaryMetricLoads.has(key)) return;
    measurementSummaryMetricLoads.add(key);
    const sharedMeasurements = window.FirstMeasureAPI?.roofMeasurements;
    const xmlLoad = () => fetch(xmlUrl, { credentials: 'include' })
      .then((response) => {
        if (!response.ok) throw new Error(((v0) => globalThis.PlatformLanguage?.text("measurements","m_fc55e992b0fa41",`Measurement XML unavailable (${v0})`,{v0}) ?? `Measurement XML unavailable (${v0})`)(response.status));
        return response.text();
      })
      .then((text) => reportSummaryMetricsFromXml(text));
    // A customer cannot read the project measurement dataset (403), so the shared load fails for them. Their line rows
    // then come from the report's own line totals (roof-lines: what the PDF and the model key print); the XML keeps the
    // area, facet and pitch rows. The XML's line types are the export's and can predate a correction, so they are used
    // for lines only when the report has none.
    // roof-lines also carries the waste the report prints (its saved waste, GP-423), which the Ops material lists use too.
    const roofLines = projectId
      ? fetch(fmUrl(`projects/${encodeURIComponent(projectId)}/roof-lines`), { credentials: 'include' })
        .then((response) => (response.ok ? response.json() : {}))
        .catch(() => ({}))
      : Promise.resolve({});
    const roofLinesLoad = () => roofLines
      .then((data) => reportSummaryRowsFromRoofMeasurements(reportMeasurementValues(data?.measurements)))
      .catch(() => []);
    const wasteLoad = roofLines.then((data) => {
      const waste = numericValue(data?.waste_percent);
      return waste != null && waste >= 0 ? [{ reportWaste: waste }] : [];
    }, () => []);
    const reportLoad = () => Promise.all([xmlLoad().catch(() => []), roofLinesLoad()]).then(([xmlRows, lineRows]) => {
      if (!lineRows.length) return xmlRows;
      const areaRows = xmlRows.filter((row) => row.unit === 'sq' || row.unit === 'sq ft');
      const otherRows = xmlRows.filter((row) => !['ft', 'sq', 'sq ft'].includes(row.unit));
      return areaRows.concat(lineRows, otherRows);
    });
    const sourceLoad = sharedMeasurements?.load
      ? sharedMeasurements.load(activeBaseProject || {}, { reportOrderState: window.reportOrderState || {} })
        .then((result) => {
          const rows = reportSummaryRowsFromRoofMeasurements(result?.measurements || {});
          return rows.length ? rows : reportLoad();
        }, () => reportLoad())
      : reportLoad();
    // Wall rows load on their own: a customer cannot read the measurement dataset, so the roof load may fail.
    const wallLoad = reportSummaryIsFullHouse() && projectId
      ? fetch(fmUrl(`projects/${encodeURIComponent(projectId)}/exterior-measurements`), { credentials: 'include' })
        .then((response) => (response.ok ? response.json() : {}))
        .then((data) => reportSummaryWallRows(data?.measurements))
        .catch(() => [])
      : Promise.resolve([]);
    Promise.all([sourceLoad.catch(() => []), wallLoad, wasteLoad]).then(([rows, walls, waste]) => {
        measurementSummaryMetricCache.set(key, rows.concat(walls, waste));
      })
      .catch(() => {
        measurementSummaryMetricCache.set(key, []);
      })
      .finally(() => {
        measurementSummaryMetricLoads.delete(key);
        if (activePreviewTab === 'measurements' && activeMeasurementTab === 'summary') renderMeasurementsPanel();
      });
  }

  // Parts of an order's record that are never measurements (1M8-254). language_snapshot.report_dictionary holds report
  // labels such as "Eave Drip Edge (10 ft)", which were read as 10 ft of eave on every order since October 20.
  const REPORT_SUMMARY_NON_MEASUREMENT_KEYS = new Set(['language_snapshot', 'report_dictionary', 'terminology', 'catalog_versions',
    'audit', 'timestamps', 'work_history', 'history', 'qa_history', 'qa_threads', 'qa_thread_drafts', 'email_events', 'email_state',
    'editor_presence', 'workflow', 'public_api', 'pdf_sync', 'delivery', 'issuer', 'resident', 'owner_ref', 'team_ref', 'organization_ref']);

  // A length given directly under a line-type key: a number, or a string that is only a number with an optional unit.
  function reportDirectLength(value){
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !/^\s*-?\d[\d,]*(?:\.\d+)?\s*(?:ft|feet|lf|')?\s*$/i.test(value)) return null;
    return numericValue(value);
  }

  function collectReportLineTotals(){
    const { measurement, raw, manifest, data } = reportSummarySources();
    const totals = {
      ridge: 0,
      hip: 0,
      valley: 0,
      rake: 0,
      eave: 0,
      headWall: 0,
      sideWall: 0,
      stepFlashing: 0,
      transition: 0,
      parapet: 0,
      counterFlashing: 0
    };
    const seen = new Set();
    const visit = (value, depth = 0) => {
      if (!value || depth > 5) return;
      if (typeof value === 'object') {
        if (seen.has(value)) return;
        seen.add(value);
      }
      if (Array.isArray(value)) {
        value.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const type = reportLineType(item.type || item.line_type || item.label || item.name);
          const length = reportLineLength(item);
          if (type && length != null) totals[type] += length;
          visit(item, depth + 1);
        });
        return;
      }
      if (typeof value !== 'object') return;
      Object.entries(value).forEach(([key, child]) => {
        if (REPORT_SUMMARY_NON_MEASUREMENT_KEYS.has(key)) return;
        const type = reportLineType(key);
        const directLength = type ? reportDirectLength(child) : null;
        if (type && directLength != null) {
          totals[type] += directLength;
          return;
        }
        visit(child, depth + 1);
      });
    };
    [activeBaseProject, measurement, raw, manifest, data].forEach((source) => visit(source));
    Object.keys(totals).forEach((key) => {
      totals[key] = Math.round(totals[key] * 10) / 10;
    });
    return totals;
  }

  function formatSummaryNumber(value, decimals = 0){
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    const rounded = decimals > 0 ? Math.round(number * (10 ** decimals)) / (10 ** decimals) : Math.round(number);
    return rounded.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals
    });
  }

  function calculateReportSummarySuggestedWaste(facetCount, hipsFt = 0){
    const facets = Math.max(0, Math.round(Number(facetCount) || 0));
    const hasHips = Number(hipsFt) > 0;
    const base = Math.floor((facets + 1) / 3) + 5;
    return Math.min(25, base + (hasHips ? 3 : 0));
  }

  function finiteMetricValue(rows, label){
    const row = Array.isArray(rows) ? rows.find((item) => item?.label === label) : null;
    return row ? numericValue(row.value) : null;
  }

  function reportSummaryWastePercent(sources, facetCount, hipsFt, reportWaste = null){
    if (reportWaste != null) return Math.max(0, Math.min(60, Math.round(reportWaste)));
    const waste = firstFinitePath(sources, [
      'manualWastePct',
      'manual_waste_pct',
      'wastePct',
      'waste_percent',
      'wastePercent',
      'suggestedWaste',
      'suggested_waste',
      'suggestedWastePct',
      'suggested_waste_pct',
      'materials.wastePercent',
      'materials.waste_pct',
      'summary.wastePercent',
      'summary.waste_pct',
      'measurements.wastePercent',
      'measurements.waste_pct',
      'pdf_state.manualWastePct',
      'pdfState.manualWastePct',
      'settings.manualWastePct'
    ]);
    if (waste != null) return Math.max(0, Math.min(60, Math.round(waste)));
    if (facetCount != null) return calculateReportSummarySuggestedWaste(facetCount, hipsFt);
    return 10;
  }

  function reportSummaryMetricRows(xmlRows = []){
    const { measurement, raw, manifest, data } = reportSummarySources();
    const sources = [
      measurement,
      raw,
      manifest,
      plainObject(manifest.components),
      plainObject(raw.components),
      plainObject(data.project),
      data,
      activeBaseProject || {}
    ];
    const squares = firstFinitePath(sources, [
      'materials.totalSquares',
      'report.materials.totalSquares',
      'measurements.total_squares',
      'measurements.totalSquares',
      'summary.total_squares',
      'summary.totalSquares',
      'roof.total_squares',
      'roof.squares',
      'total_squares',
      'totalSquares',
      'roof_squares',
      'squares'
    ]);
    const roofAreaSqFt = firstFinitePath(sources, [
      'materials.totalRoofAreaSqFt',
      'materials.total_area_sqft',
      'report.materials.totalRoofAreaSqFt',
      'measurements.roof_area_sqft',
      'measurements.total_roof_area_sqft',
      'summary.roof_area_sqft',
      'roof.total_area_sqft',
      'roof_area_sqft',
      'total_roof_area_sqft',
      'roofAreaSqFt'
    ]) || (squares != null ? squares * 100 : null);
    const facets = firstFinitePath(sources, [
      'total_facets',
      'facet_count',
      'facets',
      'measurements.facet_count',
      'materials.totalFacets',
      'report.total_facets'
    ]);
    const pitch = firstFinitePath(sources, [
      'predominant_pitch',
      'dominant_pitch',
      'pitch',
      'measurements.predominant_pitch',
      'summary.predominant_pitch'
    ]);
    const lineTotals = collectReportLineTotals();
    const rows = [];
    if (squares != null) rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_35205e970a2cdd","Roof squares") ?? "Roof squares"), value: formatSummaryNumber(squares, 1), unit: 'sq', amount: squares, squares: 'total' });
    if (roofAreaSqFt != null) rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_b4a198f9d6044c","Roof area") ?? "Roof area"), value: formatSummaryNumber(roofAreaSqFt), unit: 'sq ft', amount: roofAreaSqFt });
    Object.entries(lineTotals).forEach(([type, total]) => {
      const label = reportLineMetricLabel(type);
      if (label && total > 0) rows.push({ label, value: formatSummaryNumber(total), unit: 'ft', amount: total });
    });
    if (facets != null) rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_23c27ba7741b73","Facets") ?? "Facets"), value: formatSummaryNumber(facets), unit: '' });
    if (pitch != null) rows.push(summaryPitchRow(pitch));
    if (Array.isArray(xmlRows) && xmlRows.length) {
      const labels = new Set(rows.map((row) => row.label));
      xmlRows.forEach((row) => {
        if (!row?.wall && row?.reportWaste == null && !labels.has(row.label)) rows.push(row);
      });
    }
    collectReportObstacleRows().forEach((row) => {
      if (!rows.some((existing) => existing.label === row.label)) rows.push(row);
    });
    const resolvedSquares = squares ?? finiteMetricValue(rows, "Roof squares");
    const resolvedFacets = facets ?? finiteMetricValue(rows, "Facets");
    const resolvedHips = lineTotals.hip > 0 ? lineTotals.hip : (finiteMetricValue(rows, "Hips") || 0);
    if (resolvedSquares != null) {
      const reportWaste = (Array.isArray(xmlRows) ? xmlRows : []).find((row) => row?.reportWaste != null)?.reportWaste ?? null;
      const wastePct = reportSummaryWastePercent(sources, resolvedFacets, resolvedHips, reportWaste);
      if (!rows.some((row) => row.label === "Suggested waste")) {
        rows.push({ label: (globalThis.PlatformLanguage?.text("measurements","m_f77370bf46dd5a","Suggested waste") ?? "Suggested waste"), value: formatSummaryNumber(wastePct), unit: '%' });
      }
      if (!rows.some((row) => row.label === "Squares with waste")) {
        rows.push({
          label: (globalThis.PlatformLanguage?.text("measurements","m_f6ea64a8f11eca","Squares with waste") ?? "Squares with waste"),
          value: formatSummaryNumber(Math.ceil(resolvedSquares * (1 + (wastePct / 100)))),
          unit: 'sq',
          amount: resolvedSquares * (1 + (wastePct / 100)),
          squares: 'waste'
        });
      }
    }
    return reportSummaryDisplayRows(reportSummaryWithWallRows(rows, xmlRows));
  }

  /* Lengths and areas in the measurement system the report was ordered in (FM-574), as its PDF prints them
     (report-units.js: 1 ft = 0.3048 m, up to two decimals). Every row is worked out in feet, square feet and squares,
     and a metric report converts them here, last, from the unrounded amount. Roofing squares are not a metric unit:
     the PDF prints the area instead, so Roof squares (the same figure as Roof area) goes and Squares with waste
     becomes Area with waste. */
  function reportSummaryIsMetric(){
    return reportOrderManifest().measurement_system === 'metric';
  }
  function reportSummaryDisplayRows(rows = [], metric = reportSummaryIsMetric()){
    if (!metric) return rows;
    const metres = { ft: [0.3048, 'm'], 'sq ft': [0.09290304, 'm²'], sq: [9.290304, 'm²'] };
    return rows.flatMap((row) => {
      const conversion = metres[row?.unit];
      if (!conversion) return [row];
      if (row.squares === 'total') return [];
      const amount = Number.isFinite(row.amount) ? row.amount : numericValue(row.value);
      if (amount == null) return [row];
      const label = row.squares === 'waste' ? (globalThis.PlatformLanguage?.text("measurements","m_bcbdcdfb3c0dff","Area with waste") ?? "Area with waste") : row.label;
      return [{ ...row, label, value: formatSummaryNumber(amount * conversion[0], 2), unit: conversion[1], amount: amount * conversion[0] }];
    });
  }

  function reportSummaryStatusLabel(row){
    if (row.cancelled) return (globalThis.PlatformLanguage?.text("measurements","m_9863f11d60b2fa","Cancelled") ?? "Cancelled");
    if (row.processing) return (globalThis.PlatformLanguage?.text("measurements","m_7244c568a68bff","Processing") ?? "Processing");
    if (row.ready) return (globalThis.PlatformLanguage?.text("measurements","m_d0dd61f9c0e1d2","Ready") ?? "Ready");
    if (row.pending) return (globalThis.PlatformLanguage?.text("measurements","m_2175240180a38e","Pending") ?? "Pending");
    return (globalThis.PlatformLanguage?.text("measurements","m_e70e11490d7b0e","Not available") ?? "Not available");
  }

  function reportSummaryStatusClass(row){
    if (row.ready) return 'ready';
    if (row.processing || row.pending) return 'pending';
    return '';
  }

  function reportSummaryReportRows(cachedAssets = {}){
    const documentsUnlocked = reportOrderIsCompleteLike();
    const pending = reportOrderIsActivelyPending();
    const weather = weatherReportInfo();
    const instantOrdered = reportOrderIncludesInstant();
    const guttersOrdered = reportOrderIncludesGutters();
    const cancelled = reportOrderIsCancelled();
    // A release-held order is finished but not yet delivered: the customer still sees it processing (1M8-234).
    const closed = cancelled || reportOrderIsRejected();
    const documentState = (url, pendingWhenUnlocked = false) => ({
      url: documentsUnlocked && !closed ? (url || '') : '',
      ready: documentsUnlocked && !closed && !!url,
      pending: documentsUnlocked && !closed && !!pendingWhenUnlocked,
      processing: !documentsUnlocked && !closed,
      cancelled
    });
    const standardState = documentState(cachedAssets?.reportUrl || '', pending && !cachedAssets?.reportUrl);
    const summaryState = documentState(cachedAssets?.summaryUrl || '', pending && !cachedAssets?.summaryUrl);
    const rows = [
      {
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_555c8c46294794","Standard report") ?? "Standard report"); },
        detail: reportSummaryStandardDetail(reportSummaryIsFullHouse(), guttersOrdered),
        ...standardState
      },
      {
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_d7e9bec617183b","Customer Report") ?? "Customer Report"); },
        detail: (globalThis.PlatformLanguage?.text("measurements","m_39c51745a420e1","Customer-facing summary PDF") ?? "Customer-facing summary PDF"),
        ...summaryState
      }
    ];
    // A held report's model exists, as it did in review: its row stays, still processing (FM-383).
    if (cachedAssets?.xmlUrl || documentsUnlocked || reportOrderReleaseHoldIsActive()) {
      rows.push({
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_2d7f82c5d48d2c","XML model") ?? "XML model"); },
        detail: (globalThis.PlatformLanguage?.text("measurements","m_73340cea156d55","Model data export") ?? "Model data export"),
        ...documentState(cachedAssets?.xmlUrl || '')
      });
    }
    if (instantOrdered) {
      rows.push({
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_8fb9df3711e29f","Instant report") ?? "Instant report"); },
        detail: (globalThis.PlatformLanguage?.text("measurements","m_104300af4d9588","Instant measurement preview") ?? "Instant measurement preview"),
        ...documentState(cachedAssets?.instantPdfUrl || '')
      });
    }
    if (weatherReportsEnabled() || weather.ordered || weather.url) {
      rows.push({
        get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_6d0b5a0edba54b","Weather report") ?? "Weather report"); },
        detail: (globalThis.PlatformLanguage?.text("measurements","m_645ca26abdddb4","Historical severe-weather PDF") ?? "Historical severe-weather PDF"),
        ...documentState(weather.url || '', weather.ordered && !weather.url)
      });
    }
    return rows;
  }

  function reportSummaryDeliveryInfo(){
    const { measurement, raw, manifest, delivery, emailState } = reportSummarySources();
    const reportEmail = plainObject(emailState.report_email);
    const cc = normalizeEmailList(
      reportOrderState?.ccEmails,
      reportOrderState?.payload?.cc_emails,
      activeBaseProject?.cc_emails,
      measurement.cc_emails,
      raw.cc_emails,
      manifest.cc_emails,
      delivery.cc_emails,
      reportEmail.cc,
      reportEmail.last_cc
    );
    const sentAt = firstCleanText(
      reportEmail.sent_at_utc,
      delivery.report_sent_at,
      manifest.report_sent_at,
      raw.report_sent_at,
      measurement.report_sent_at,
      activeBaseProject?.report_sent_at,
      // Completion stands in for an older record's send time, never for a report held for release (FM-383).
      reportOrderReleaseHoldIsActive() ? '' : activeBaseProject?.completed_at
    );
    const notes = firstCleanText(
      reportOrderState?.techNotes,
      reportOrderState?.payload?.tech_notes,
      activeBaseProject?.tech_notes,
      measurement.tech_notes,
      raw.tech_notes,
      manifest.tech_notes
    );
    return {
      sentAt,
      sentAtLabel: sentAt ? formatDate(sentAt) : (globalThis.PlatformLanguage?.text("measurements","m_0d54f0e37800ea","Not sent yet") ?? "Not sent yet"),
      cc,
      notes,
      to: normalizeEmailList(reportEmail.last_to, delivery.to, manifest.issuer?.email, raw.issuer?.email, measurement.issuer?.email)[0] || ''
    };
  }

  function reportSummaryHtml(cachedAssets = {}, projectId = activeMeasurementProjectId()){
    ensureMeasurementSummaryCss();
    const project = activeBaseProject || {};
    const reportComplete = reportOrderIsCompleteLike();
    const status = reportOrderIsRejected()
      ? (globalThis.PlatformLanguage?.text("measurements","m_61023422d0cb5d","Rejected") ?? "Rejected")
      : (reportOrderIsCancelled() ? (globalThis.PlatformLanguage?.text("measurements","m_9863f11d60b2fa","Cancelled") ?? "Cancelled") : (reportOrderIsActivelyPending() ? (globalThis.PlatformLanguage?.text("measurements","m_7244c568a68bff","Processing") ?? "Processing") : (reportComplete ? (globalThis.PlatformLanguage?.text("measurements","m_e8e493437c1a17","Complete") ?? "Complete") : (globalThis.PlatformLanguage?.text("measurements","m_46c14a5ec722c6","Ordered") ?? "Ordered"))));
    const address = firstCleanText(project.address, project.project_address, reportOrderMeasurement().address);
    const reports = reportSummaryReportRows(cachedAssets);
    const metricKey = reportSummaryMetricCacheKey(projectId, cachedAssets?.xmlUrl || '');
    const xmlMetrics = reportComplete && metricKey ? measurementSummaryMetricCache.get(metricKey) : null;
    const metrics = reportComplete ? reportSummaryMetricRows(xmlMetrics || []) : [];
    const delivery = reportSummaryDeliveryInfo();
    const orderedAt = reportOrderState?.submittedAt || reportOrderSubmittedAt()?.toISOString();
    const orderParts = [reportOrderState?.includeInspection ? (globalThis.PlatformLanguage?.text("measurements","m_e2f22061f67c87","Instant + standard") ?? "Instant + standard") : (globalThis.PlatformLanguage?.text("measurements","m_00f3e8b60aebc9","Standard") ?? "Standard")];
    if (weatherReportInfo().ordered) orderParts.push(globalThis.PlatformLanguage?.text('measurements','m_717d08a340c907','Weather') ?? 'Weather');
    const measurementsSection = reportComplete && metrics.length ? `
      <section class="r-report-summary-section" style="grid-column:1 / -1">
        <h4>
          <span class="r-report-summary-heading"><i class="fas fa-ruler"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_ae873abaa56707","Measurements") ?? "Measurements")}</span>
          <span class="r-report-summary-heading-spacer"></span>
          <button type="button" class="r-report-summary-download" data-download-measurements-csv>
            <i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_cbfd4ec6ae463e"," CSV\n          ") ?? " CSV\n          ")}</button>
        </h4>
        <div class="r-report-summary-metrics">
          ${String(metrics.map((metric) => `
            <div class="r-report-summary-metric">
              <span>${escapeHtml(summaryMetricLabel(metric.label))}</span>
              <strong>${escapeHtml(summaryMetricNumber(metric.value))}</strong>
              ${metric.unit ? `<em>${escapeHtml(metric.unit)}</em>` : ''}
            </div>
          `).join(''))}
        </div>
      </section>
    ` : '';
    return `
      <div class="r-report-summary">
        <div class="r-report-summary-head">
          <div class="r-report-summary-title">
            <h3>${String(reportOrderManifest().measurement_scope === 'full_house' ? (globalThis.PlatformLanguage?.htmlText("measurements","full_exterior_report_summary","Full Exterior Report Summary") ?? "Full Exterior Report Summary") : (globalThis.PlatformLanguage?.htmlText("measurements","m_ac57bd5edb01bf","Roof Report Summary") ?? "Roof Report Summary"))}</h3>
            ${String(address ? `<p>${escapeHtml(address)}</p>` : '')}
            <p>${String(escapeHtml(orderParts.join(' + ')))}${String(orderedAt ? ` · ${escapeHtml((globalThis.PlatformLanguage?.text("measurements","ordered_at",`Ordered ${formatDate(orderedAt)}`,{date:formatDate(orderedAt)}) ?? `Ordered ${formatDate(orderedAt)}`))}` : '')}</p>
          </div>
          <div class="r-report-summary-status"><i class="fas fa-ruler-combined"></i>${String(escapeHtml(status))}</div>
          ${reportComplete && window.FirstMeasureAPI?.roofMeasurements?.import ? `<button type="button" class="r-report-summary-download" data-import-project-measurements><i class="fas fa-rotate r-report-summary-phone-icon" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_ac054a09eee4ed","Refresh project measurements") ?? "Refresh project measurements")}</button>` : ''}
        </div>
        <div class="r-report-summary-grid">
          ${rejectionSummarySectionHtml()}
          <section class="r-report-summary-section">
            <h4><i class="fas fa-file-lines"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_fc81637c875032","Reports") ?? "Reports")}</h4>
            <div class="r-report-summary-list">
              ${String(reports.map((row) => `
                <div class="r-report-summary-row">
                  <div>
                    <strong>${escapeHtml(row.label)}</strong>
                    <span>${escapeHtml(row.detail)}${row.url ? ` <a class="r-report-summary-link" href="${escapeHtml(row.url)}" target="_blank" rel="noopener"><i class="fas fa-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_c25cc66b28cc9d","Open") ?? "Open")}</a>` : ''}</span>
                  </div>
                  <div class="r-report-summary-pill ${reportSummaryStatusClass(row)}">${escapeHtml(reportSummaryStatusLabel(row))}</div>
                </div>
              `).join(''))}
            </div>
          </section>
          <section class="r-report-summary-section">
            <h4><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_b73185deef6d79","Delivery") ?? "Delivery")}</h4>
            <div class="r-report-summary-delivery">
              <div class="r-report-summary-field">
                <span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_128a07d5f51b97","Email sent") ?? "Email sent")}</span>
                <strong>${String(escapeHtml(delivery.sentAtLabel))}</strong>
              </div>
              ${String(delivery.to ? `<div class="r-report-summary-field"><span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_830d1a5d8aebbb","Recipient") ?? "Recipient")}</span><strong>${escapeHtml(delivery.to)}</strong></div>` : '')}
              <div class="r-report-summary-field">
                <span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_75c322757c6a34","CC") ?? "CC")}</span>
                <div class="r-report-summary-cc">${String(delivery.cc.length ? delivery.cc.map((email) => `<b>${escapeHtml(email)}</b>`).join('') : `<strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_2d4ff8a83b1b5c","None") ?? "None")}</strong>`)}</div>
              </div>
              <div class="r-report-summary-field">
                <span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_b1c0b8eeaaa582","Technician notes") ?? "Technician notes")}</span>
                ${String(delivery.notes ? `<div class="r-report-summary-notes">${escapeHtml(delivery.notes)}</div>` : `<strong>${(globalThis.PlatformLanguage?.htmlText("measurements","m_2d4ff8a83b1b5c","None") ?? "None")}</strong>`)}
              </div>
            </div>
          </section>
          ${String(measurementsSection)}
        </div>
      </div>
    `;
  }

  function downloadMeasurementsCsv(projectId = activeMeasurementProjectId(), cachedAssets = {}){
    if (!reportOrderIsCompleteLike()) return;
    const metricKey = reportSummaryMetricCacheKey(projectId, cachedAssets?.xmlUrl || '');
    const xmlMetrics = metricKey ? measurementSummaryMetricCache.get(metricKey) : null;
    const metrics = reportSummaryMetricRows(xmlMetrics || []);
    if (!metrics.length) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_d0a2188d5a805e","No measurements to download") ?? "No measurements to download"), (globalThis.PlatformLanguage?.text("measurements","m_4fb0c9f4ec8397","Measurements are not available for this report yet.") ?? "Measurements are not available for this report yet."), false);
      return;
    }
    downloadTextFile(
      reportSummaryMeasurementsCsv(metrics),
      reportSummaryCsvFileName(projectId),
      'text/csv;charset=utf-8'
    );
  }

  function xmlDownloadFileName(projectId = activeMeasurementProjectId()){
    return `model_${String(projectId || activeBaseProject?.id || '').slice(0, 12) || 'data'}.xml`;
  }

  function xmlDownloadPanelHtml(url){
    const disabled = url ? '' : ' disabled';
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card">
          <i class="fas fa-code"></i>
          <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_f6e3ea78764e00","XML Model") ?? "XML Model")}</h3>
          <button type="button" class="r-pending-action" data-download-xml${String(disabled)}>${(globalThis.PlatformLanguage?.htmlText("measurements","m_5dbea2cd894e65","\n            Download XML Model\n            ") ?? "\n            Download XML Model\n            ")}<span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_0d8b06fc130a00","model_data.xml") ?? "model_data.xml")}</span>
          </button>
        </div>
      </div>`;
  }

  async function downloadXmlModel(url, projectId = activeMeasurementProjectId()){
    if (!url) return;
    try {
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) throw new Error(((v0) => globalThis.PlatformLanguage?.text("measurements","m_8996afe2fdfcde",`XML download failed (${v0})`,{v0}) ?? `XML download failed (${v0})`)(response.status));
      const blob = await response.blob();
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objUrl;
      link.download = xmlDownloadFileName(projectId);
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(objUrl);
        link.remove();
      }, 1000);
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_d8181a2f92614c","Could not download XML") ?? "Could not download XML"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_4567836c628fdd","Please try again.") ?? "Please try again."), false);
    }
  }

  function weatherApiUrl(path = ''){
    const text = String(path || '').trim();
    if (/^https?:\/\//i.test(text)) return text;
    const suffix = text.replace(/^\/?v1\/weather\/?/i, '').replace(/^\/+/, '');
    const base = String(window.PlatformAPI?.baseUrl?.() || window.FirstMeasureAPI?.baseUrl?.() || '').replace(/\/+$/, '');
    const root = base
      ? base.replace(/\/v1\/(?:platform|firstmeasure)$/i, '/v1/weather')
      : `${location.origin.replace(/\/+$/, '')}/v1/weather`;
    return `${root.replace(/\/+$/, '')}/${suffix}`;
  }

  function weatherReportInfo(){
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const projectId = activeMeasurementProjectId();
    const id = String(
      reportOrderState?.weatherReportId
      || measurement.weather_report_id
      || manifest.weather_report_id
      || activeBaseProject?.weather_report_id
      || ''
    ).trim();
    const storedUrl = String(
      reportOrderState?.weatherReportPdfUrl
      || measurement.weather_report_pdf_url
      || manifest.weather_report_pdf_url
      || activeBaseProject?.weather_report_pdf_url
      || ''
    ).trim();
    const status = String(
      measurement.weather_report_status
      || manifest.weather_report_status
      || activeBaseProject?.weather_report_status
      || ''
    ).trim().toLowerCase();
    const error = String(
      measurement.weather_report_error
      || manifest.weather_report_error
      || activeBaseProject?.weather_report_error
      || ''
    ).trim();
    const ordered = !!(
      (projectId && (
        reportOrderState?.includeWeather
        || measurement.include_weather_report
        || manifest.include_weather_report
        || activeBaseProject?.include_weather_report
      ))
      || id
      || storedUrl
    );
    const url = storedUrl ? weatherApiUrl(storedUrl) : (id ? weatherApiUrl(`reports/${encodeURIComponent(id)}/pdf`) : '');
    return { ordered, id, url, status, error };
  }

  function weatherReportStructureCount(){
    const count = reportRequestExistingPins().length || pinCount();
    return Math.max(1, Number(count) || 1);
  }

  function weatherReportTotalPrice(){
    return Math.round(WEATHER_REPORT_ADDON * weatherReportStructureCount() * 100) / 100;
  }

  function weatherReportOrderButtonHtml(){
    const total = weatherReportTotalPrice();
    return `Add for ${String(escapeHtml(fmtCredit(total)))}<span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_6a656f97b4af69_currency","Delivered with this project") ?? "Delivered with this project")}</span>`;
  }

  function weatherReportPanelHtml(){
    if (!weatherReportsEnabled()) {
      return pendingReportHtml('weather');
    }
    const info = weatherReportInfo();
    if (info.url) return reportFrameHtml(info.url);
    if (info.status === 'failed') {
      return `
        <div class="r-report-pending">
          <div class="r-report-pending-card">
            <i class="fas fa-circle-exclamation"></i>
            <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_acaf0ab348f166","Weather Report Failed") ?? "Weather Report Failed")}</h3>
            <p>${String(escapeHtml(info.error || (globalThis.PlatformLanguage?.text("measurements","m_59c670bfa95274","The weather report could not be generated. You can try again from here.") ?? "The weather report could not be generated. You can try again from here.")))}</p>
            <div class="r-pending-actions">
              <button type="button" class="r-pending-action" data-order-weather-report>${(globalThis.PlatformLanguage?.htmlText("measurements","m_ef39ad5e614a24","Try again") ?? "Try again")}<span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_c9a1176cf5d932","No additional charge") ?? "No additional charge")}</span></button>
            </div>
          </div>
        </div>`;
    }
    if (info.ordered) {
      const waitingOnReport = !reportOrderIsCompleteLike();
      return `
        <div class="r-report-pending">
          <div class="r-report-pending-card">
            <i class="fas ${String(waitingOnReport ? 'fa-clock' : 'fa-circle-notch fa-spin')}"></i>
            <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_e40941fb0d6e43","Historical Weather Report") ?? "Historical Weather Report")}</h3>
            <p>${String(escapeHtml(waitingOnReport
              ? (globalThis.PlatformLanguage?.text("measurements","m_5414698a7f63e1","The weather report is ordered and will generate after the FirstMeasure report is complete.") ?? "The weather report is ordered and will generate after the FirstMeasure report is complete.")
              : (globalThis.PlatformLanguage?.text("measurements","m_1ef47a07071860","The historical severe-weather report is generating. It will appear here when it is ready.") ?? "The historical severe-weather report is generating. It will appear here when it is ready.")))}</p>
            <div class="r-pending-actions">
              <button type="button" class="r-pending-action" data-check-weather-report>${(globalThis.PlatformLanguage?.htmlText("measurements","m_104c237a5bdb0d","Check status") ?? "Check status")}<span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_4e8d48ff62d170","Refresh this tab") ?? "Refresh this tab")}</span></button>
            </div>
          </div>
        </div>`;
    }
    return `
      <div class="r-report-pending">
        <div class="r-report-pending-card">
          <i class="fas fa-cloud-bolt"></i>
          <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_7a99290177feb6","Add Historical Weather") ?? "Add Historical Weather")}</h3>
          <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_369e85f31b0f37","Add a property-specific history of hail, wind, and tornado events with nearby event records and map-style exhibits.") ?? "Add a property-specific history of hail, wind, and tornado events with nearby event records and map-style exhibits.")}</p>
          <div class="r-pending-actions">
            <button type="button" class="r-pending-action" data-order-weather-report>${String(weatherReportOrderButtonHtml())}</button>
          </div>
        </div>
      </div>`;
  }

  // GP-398 GP-403: the weather poll redraws only the weather pane, and only when what it draws changed; the report
  // panes (and their PDF iframes) are left alone. docs/architecture/incremental-refresh.md
  function weatherPaneKey(){
    const info = weatherReportInfo();
    return JSON.stringify([weatherReportsEnabled(), info.ordered, info.url, info.status, info.error, reportOrderIsCompleteLike(), info.ordered ? '' : weatherReportOrderButtonHtml()]);
  }
  function refreshWeatherPane(){
    const root = currentPanelRoot();
    const weather = root ? $('#rMeasurementWeather', root) : null;
    if (!weather) return;
    const key = weatherPaneKey();
    if (weather.__weatherKey === key) return;
    weather.innerHTML = weatherReportPanelHtml();
    weather.__weatherKey = key;
    weather.querySelectorAll('[data-order-weather-report]').forEach((button) => button.addEventListener('click', () => orderWeatherReport(button)));
    weather.querySelectorAll('[data-check-weather-report]').forEach((button) => button.addEventListener('click', () => checkWeatherReportStatus(button)));
    // The Weather tab shows whether it is still pending.
    renderReportNavigation();
  }

  function clearWeatherReportPoll(){
    if (weatherReportPollTimer) clearTimeout(weatherReportPollTimer);
    weatherReportPollTimer = null;
  }

  function markWeatherReportOrderedLocally(status = 'processing'){
    mergeReportManifestIntoActiveProject({
      include_weather_report: true,
      weather_report_tier: 'history',
      weather_report_status: status,
      weather_report_error: ''
    });
  }

  async function refreshWeatherReportState(projectId){
    if (!projectId || !fmJson) return null;
    const data = await fmJson(`projects/${encodeURIComponent(projectId)}`);
    const manifest = (data?.project?.manifest && typeof data.project.manifest === 'object') ? data.project.manifest : {};
    if (Object.keys(manifest).length && activeMeasurementProjectId() === projectId) {
      mergeReportManifestIntoActiveProject(manifest);
    }
    return manifest;
  }

  function scheduleWeatherReportPoll(projectId = activeMeasurementProjectId(), delay = 3500){
    clearWeatherReportPoll();
    const info = weatherReportInfo();
    if (!projectId || !info.ordered || info.url || info.status === 'failed') return;
    weatherReportPollTimer = setTimeout(async () => {
      weatherReportPollTimer = null;
      try {
        await refreshWeatherReportState(projectId);
        weatherReportPollAttempt += 1;
        if (activePreviewTab === 'measurements') refreshWeatherPane();
      } catch (_) {
        weatherReportPollAttempt += 1;
      }
      const next = weatherReportInfo();
      if (next.ordered && !next.url && next.status !== 'failed') {
        const nextDelay = Math.min(30000, 3500 + weatherReportPollAttempt * 1500);
        scheduleWeatherReportPoll(projectId, nextDelay);
      } else {
        weatherReportPollAttempt = 0;
      }
    }, delay);
  }

  async function checkWeatherReportStatus(button){
    const projectId = activeMeasurementProjectId();
    if (!projectId) return;
    const original = button?.innerHTML || `Check status<span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_4e8d48ff62d170","Refresh this tab") ?? "Refresh this tab")}</span>`;
    if (button) {
      button.disabled = true;
      button.innerHTML = (globalThis.PlatformLanguage?.htmlText("measurements","m_8cde043098ecd9","Checking...") ?? "Checking...");
    }
    try {
      await refreshWeatherReportState(projectId);
      renderMeasurementsPanel();
      const info = weatherReportInfo();
      if (info.url) {
        showToast((globalThis.PlatformLanguage?.text("measurements","m_8c73d1f9c82e35","Weather report ready") ?? "Weather report ready"), (globalThis.PlatformLanguage?.text("measurements","m_19ee58efa9ebbf","The historical weather report is ready.") ?? "The historical weather report is ready."), true);
      } else if (info.status === 'failed') {
        showToast((globalThis.PlatformLanguage?.text("measurements","m_f8b2b8fd521cb3","Weather report failed") ?? "Weather report failed"), info.error || (globalThis.PlatformLanguage?.text("measurements","m_75ee115d9e118f","The weather report could not be generated.") ?? "The weather report could not be generated."), false);
      } else {
        scheduleWeatherReportPoll(projectId, 3500);
      }
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_537a2a50588e36","Could not check weather") ?? "Could not check weather"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_4567836c628fdd","Please try again.") ?? "Please try again."), false);
    } finally {
      if (button && document.body.contains(button)) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  async function orderWeatherReport(button){
    if (!weatherReportsEnabled()) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_f7deca73b59841","Weather reports unavailable") ?? "Weather reports unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_ba03bb1516fb28","Historical weather reports are not enabled for this account.") ?? "Historical weather reports are not enabled for this account."), false);
      return;
    }
    const projectId = activeMeasurementProjectId();
    if (!projectId) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_4ec4fbcc3865fa","Order the roof report first") ?? "Order the roof report first"), (globalThis.PlatformLanguage?.text("measurements","m_d2109fe406c492","Weather can be added after a report order exists.") ?? "Weather can be added after a report order exists."), false);
      return;
    }
    const weatherChargeAmount = weatherReportTotalPrice();
    const creditOk = await ensureCreditsForPurchase(weatherChargeAmount, (globalThis.PlatformLanguage?.text("measurements","m_e65ad2689b9b92","the historical weather report") ?? "the historical weather report"), 'weather_credit_gate');
    if (!creditOk) return;
    const wasOrdered = weatherReportInfo().ordered;
    const original = button?.innerHTML || weatherReportOrderButtonHtml();
    markWeatherReportOrderedLocally('processing');
    activeMeasurementTab = 'weather';
    renderMeasurementsPanel();
    syncProjectViewerTabs();
    scheduleWeatherReportPoll(projectId, 2500);
    try {
      const data = await fmPost(`projects/${encodeURIComponent(projectId)}/weather/order`, { actor: currentActor?.() || {}, structure_count: weatherReportStructureCount() });
      if (!data?.success) throw new Error(data?.error || data?.message || (globalThis.PlatformLanguage?.text("measurements","m_7d48773e58e964","Could not order the weather report.") ?? "Could not order the weather report."));
      if (data.manifest) mergeReportManifestIntoActiveProject(data.manifest);
      if (data.weather_report_id || data.weather_report_pdf_url) {
        const patch = {
          include_weather_report: true,
          weather_report_id: data.weather_report_id || '',
          weather_report_pdf_url: data.weather_report_pdf_url || ''
        };
        mergeReportManifestIntoActiveProject(patch);
      }
      activeMeasurementTab = 'weather';
      showToast((globalThis.PlatformLanguage?.text("measurements","m_a54dfa11060c5d_currency","Weather report ordered") ?? "Weather report ordered"), data.charged_amount ? `${fmtCredit(data.charged_amount)} charged to credits.` : (globalThis.PlatformLanguage?.text("measurements","m_6479e99c256b1d","The weather report is ready.") ?? "The weather report is ready."), true);
      window.Portal.credits.refreshCredits().catch(() => null);
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
      renderMeasurementsPanel();
      syncProjectViewerTabs();
      scheduleWeatherReportPoll(projectId, 2500);
    } catch (error) {
      if (!wasOrdered) {
        mergeReportManifestIntoActiveProject({
          include_weather_report: false,
          weather_report_tier: '',
          weather_report_status: '',
          weather_report_error: '',
          weather_report_id: '',
          weather_report_pdf_url: ''
        });
        renderMeasurementsPanel();
        syncProjectViewerTabs();
      }
      const credit = creditErrorDetails(error);
      if (credit.isCreditError) {
        openCreditTopupForPurchase({
          get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_e65ad2689b9b92","the historical weather report") ?? "the historical weather report"); },
          required: credit.required || weatherChargeAmount,
          balance: credit.balance,
          context: 'weather_credit_reject'
        });
      } else {
        showToast((globalThis.PlatformLanguage?.text("measurements","m_146113394151cf","Could not order weather") ?? "Could not order weather"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_4567836c628fdd","Please try again.") ?? "Please try again."), false);
      }
      if (button && document.body.contains(button)) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  function reportRequestProjectType(){
    return selectedType || activeBaseProject?.project_type || reportOrderMeasurement().project_type || 'residential';
  }

  function reportChangeRequests(){
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const sources = [
      activeBaseProject?.report_change_requests,
      measurement.report_change_requests,
      manifest.report_change_requests
    ];
    const byId = new Map();
    sources.forEach((source) => {
      if (!Array.isArray(source)) return;
      source.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') return;
        const id = String(entry.id || entry.request_id || `idx_${index}`).trim();
        byId.set(id, { ...entry, id });
      });
    });
    return Array.from(byId.values()).sort((a, b) => {
      const at = Date.parse(a.created_at || a.submitted_at || '') || 0;
      const bt = Date.parse(b.created_at || b.submitted_at || '') || 0;
      return bt - at;
    });
  }

  function reportRequestsAreSupportOnly(requests){
    return Array.isArray(requests)
      && requests.length > 0
      && requests.every((request) => String(request?.type || request?.request_type || '').trim().toLowerCase() === 'report_issue');
  }

  function reportChangeRequestLabel(type){
    const normalized = String(type || '').trim().toLowerCase();
    if (normalized === 'report_issue') return (globalThis.PlatformLanguage?.text("measurements","m_65522862812f28","Reported issue") ?? "Reported issue");
    if (normalized === 'additional_structure') return (globalThis.PlatformLanguage?.text("measurements","m_7af9903841fb66","Additional structure") ?? "Additional structure");
    return (globalThis.PlatformLanguage?.text("measurements","m_9816fa5fa0bc00","Change or correction") ?? "Change or correction");
  }

  function reportChangeRequestStatusText(request){
    const type = String(request?.type || request?.request_type || '').trim().toLowerCase();
    const status = String(request?.status || '').trim().toLowerCase();
    if (type === 'report_issue') return (globalThis.PlatformLanguage?.text("measurements","m_1dbe1d8b227b2f","Sent to support") ?? "Sent to support");
    if (status === 'approved') return (globalThis.PlatformLanguage?.text("measurements","m_51be70f25415d9","Approved") ?? "Approved");
    if (status === 'rejected') return (globalThis.PlatformLanguage?.text("measurements","m_61023422d0cb5d","Rejected") ?? "Rejected");
    if (status === 'completed' || status === 'complete') return (globalThis.PlatformLanguage?.text("measurements","m_3c4d2141b2fa1c","Completed") ?? "Completed");
    return (globalThis.PlatformLanguage?.text("measurements","m_070240177031fb","Waiting for review") ?? "Waiting for review");
  }

  function reportChangesPanelHtml(){
    const requests = reportChangeRequests();
    const supportOnly = reportRequestsAreSupportOnly(requests);
    if (!requests.length) {
      return `
        <div class="r-report-changes">
          <div class="r-report-support-empty">
            <div class="r-report-support-empty-card">
              <i class="fas fa-headset"></i>
              <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_dbb3d23d1471ce","Support") ?? "Support")}</h3>
              <p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_19c61a671d3e0c","Need help with this report? Send a support request and attach photos if they help explain the issue.") ?? "Need help with this report? Send a support request and attach photos if they help explain the issue.")}</p>
              <button type="button" class="r-report-support-request" data-open-support-request><i class="fas fa-message"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_4ab569b02a96a5"," Request Support") ?? " Request Support")}</button>
            </div>
          </div>
        </div>`;
    }
    return `
      <div class="r-report-changes">
        <div class="r-report-changes-head">
          <div>
            <h3>${String(supportOnly ? (globalThis.PlatformLanguage?.htmlText("measurements","m_dbb3d23d1471ce","Support") ?? "Support") : (globalThis.PlatformLanguage?.htmlText("measurements","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending"))}</h3>
            <p>${String(supportOnly ? (globalThis.PlatformLanguage?.htmlText("measurements","m_fe9520d635f903","Your support messages for this returned report are listed here.") ?? "Your support messages for this returned report are listed here.") : (globalThis.PlatformLanguage?.htmlText("measurements","m_339395a80e0064","Your returned report stays available while these requests are reviewed.") ?? "Your returned report stays available while these requests are reviewed."))}</p>
          </div>
          <button type="button" class="r-report-support-request" data-open-support-request><i class="fas fa-message"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_4ab569b02a96a5"," Request Support") ?? " Request Support")}</button>
        </div>
        <div class="r-report-change-list">
          ${String(requests.map((request) => {
            const type = String(request.type || request.request_type || '').trim().toLowerCase();
            const isIssue = type === 'report_issue';
            const pins = Array.isArray(request.pins) ? request.pins.length : 0;
            const photos = Array.isArray(request.photos) ? request.photos.length : 0;
            const charge = Number(request.charged_amount || 0) || 0;
            const created = request.created_at ? formatDate(request.created_at) : '';
            const expedite = normalizeReportExpediteKey(request.report_expedite_option || '') !== 'standard_3_6';
            return `
              <div class="r-report-change-card">
                <div class="r-report-change-top">
                  <div>
                    <div class="r-report-change-title">${escapeHtml(request.label || reportChangeRequestLabel(type))}</div>
                    <div class="r-report-change-meta">${created ? ((v0) => globalThis.PlatformLanguage?.htmlText("measurements","m_40790b51a230b1",`Submitted ${v0}`,{v0}) ?? `Submitted ${v0}`)(escapeHtml(created)) : (globalThis.PlatformLanguage?.htmlText("measurements","m_e2b803de55a93e","Submitted") ?? "Submitted")}</div>
                  </div>
                  <span class="r-report-change-status"><i class="fas ${isIssue ? 'fa-envelope' : 'fa-screwdriver-wrench'}"></i>${escapeHtml(reportChangeRequestStatusText(request))}</span>
                </div>
                ${request.notes ? `<div class="r-report-change-notes">${escapeHtml(request.notes)}</div>` : ''}
                <div class="r-report-change-facts">
                  ${isIssue ? `<span><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_26e481284994c4","Support will reach out if needed") ?? "Support will reach out if needed")}</span>` : `<span><i class="fas fa-clock"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_070240177031fb","Waiting for review") ?? "Waiting for review")}</span>`}
                  ${pins ? `<span><i class="fas fa-location-dot"></i>${(globalThis.PlatformLanguage?.htmlText('measurements','pin_count',"{count, plural, one {# pin} other {# pins}}",{count:pins}) ?? String(pins))}</span>` : ''}
                  ${photos ? `<span><i class="fas fa-image"></i>${(globalThis.PlatformLanguage?.htmlText('measurements','photo_count',`${photos} photo${photos === 1 ? '' : 's'}`,{count:photos}) ?? `${photos} photo${photos === 1 ? '' : 's'}`)}</span>` : ''}
                  ${charge > 0 ? `<span><i class="fas fa-credit-card"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("measurements","m_7a3353837db839",`${v0} charged`,{v0}) ?? `${v0} charged`)(escapeHtml(fmtCredit(charge)))}</span>` : `<span><i class="fas fa-dollar-sign"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_09e2ef001aaeed","No charge") ?? "No charge")}</span>`}
                  ${expedite ? `<span><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("measurements","m_e6c18c6b98e998","Rushed") ?? "Rushed")}</span>` : ''}
                </div>
              </div>`;
          }).join(''))}
        </div>
      </div>`;
  }

  function ensureReportSummaryPane(){
    const body = measureBody();
    if (!body) return null;
    let pane = body.querySelector('[data-measure-pane="summary"]');
    if (!measurementReportSummaryEnabled()) {
      pane?.remove();
      return null;
    }
    if (!pane) {
      pane = document.createElement('div');
      pane.className = 'r-measure-pane';
      pane.dataset.measurePane = 'summary';
      pane.innerHTML = '<div id="rMeasurementSummary" style="height:100%"></div>';
      body.insertBefore(pane, body.firstChild);
    }
    return pane.querySelector('#rMeasurementSummary');
  }

  function ensureInlineProjectMapPane(){
    const body = measureBody();
    if (!body) return null;
    let pane = body.querySelector('[data-measure-pane="map"]');
    if (!inlineProjectMapWithReports()) {
      pane?.remove();
      return null;
    }
    if (!pane) {
      pane = document.createElement('div');
      pane.className = 'r-measure-pane';
      pane.dataset.measurePane = 'map';
      pane.innerHTML = '<div id="rMeasurementMap" style="height:100%"></div>';
      body.insertBefore(pane, body.firstChild);
    }
    return pane.querySelector('#rMeasurementMap');
  }

  function ensureReportChangesPane(){
    const body = measureBody();
    if (!body) return null;
    let pane = body.querySelector('[data-measure-pane="changes"]');
    if (!reportFollowupEnabled()) {
      pane?.remove();
      return null;
    }
    if (!pane) {
      pane = document.createElement('div');
      pane.className = 'r-measure-pane';
      pane.dataset.measurePane = 'changes';
      pane.innerHTML = '<div id="rMeasurementChanges" style="height:100%"></div>';
      body.appendChild(pane);
    }
    return pane.querySelector('#rMeasurementChanges');
  }

  function reportHasReturnedAssets(cachedAssets){
    if (reportOrderReleaseHoldIsActive()) return false;
    return !reportOrderIsCancelled() && !reportOrderIsRejected() && !!(cachedAssets?.reportUrl || cachedAssets?.summaryUrl || reportOrderState?.hasReadyReport);
  }

  function renderReportFollowupButton(cachedAssets){
    const body = measureBody();
    if (!body) return;
    const buttons = Array.from(body.querySelectorAll('.r-report-followup-open'));
    let button = buttons[0] || null;
    buttons.slice(1).forEach((duplicate) => duplicate.remove());
    if (!reportFollowupEnabled()) {
      buttons.forEach((node) => node.remove());
      return;
    }
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'r-report-followup-open';
      button.innerHTML = `<i class="fas fa-headset"></i><span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_dbb3d23d1471ce","Support") ?? "Support")}</span>`;
      body.appendChild(button);
    }
    const visible = !!activeMeasurementProjectId() && activeMeasurementTab !== 'model';
    button.classList.toggle('visible', visible);
    button.onclick = visible ? openReportRequestModal : null;
  }

  function reportRequestExistingPins(){
    const basePins = normalizeProjectPins(activeBaseProject || {});
    const measurement = reportOrderMeasurement();
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const manifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    const manifestPins = normalizeProjectPins(manifest);
    const pins = basePins.length ? basePins : manifestPins;
    const seen = new Set();
    return pins.filter((pin) => {
      const key = `${Number(pin.lat).toFixed(7)},${Number(pin.lng).toFixed(7)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function reportRequestNewPins(){
    const pins = Array.isArray(reportRequestModalState?.newPins) ? reportRequestModalState.newPins : [];
    return pins.map((pin) => {
      const lat = finiteCoord(pin?.lat);
      const lng = finiteCoord(pin?.lng);
      return lat != null && lng != null ? { lat, lng } : null;
    }).filter(Boolean);
  }

  function reportRequestStructureCount(){
    return reportRequestNewPins().length;
  }

  function syncReportRequestStructureCount(){
    if (!reportRequestModalState) return;
    reportRequestModalState.structureCount = reportRequestNewPins().length;
  }

  function reportRequestChargeEstimate(){
    if (!reportRequestModalState || reportRequestModalState.type !== 'additional_structure') return 0;
    const type = reportRequestProjectType();
    if (!isPerStructureType(type)) return 0;
    if (reportRequestStructureCount() <= 0) return 0;
    const key = reportExpediteOptionsEnabled()
      ? normalizeReportExpediteKey(reportRequestModalState.expedite || 'standard_3_6')
      : 'standard_3_6';
    const option = reportExpediteOption(key) || defaultReportExpediteOption();
    const unit = Number(option?.unit_price ?? reportExpediteUnitPrice(option, type)) || TYPE_META[type]?.price || PRICE_COMMERCIAL;
    const gross = unit * reportRequestStructureCount();
    if (option?.expedited && freeExpediteUses() > 0) {
      const standard = reportExpediteOption('standard_3_6') || defaultReportExpediteOption();
      const standardUnit = Number(standard?.unit_price ?? reportExpediteUnitPrice(standard, type)) || TYPE_META[type]?.price || PRICE_COMMERCIAL;
      const discount = Math.max(0, unit - standardUnit) * reportRequestStructureCount();
      return Math.round(Math.max(0.01, gross - discount) * 100) / 100;
    }
    return Math.round(gross * 100) / 100;
  }

  function reportRequestExpediteOptions(){
    if (!reportExpediteOptionsEnabled()) {
      return (reportExpediteOptions.length ? reportExpediteOptions : buildLocalReportExpediteOptions(reportRequestProjectType()))
        .filter((option) => option.key === 'standard_3_6');
    }
    const type = reportRequestProjectType();
    return (reportExpediteOptions.length ? reportExpediteOptions : buildLocalReportExpediteOptions(type))
      .filter((option) => option.key === 'standard_3_6' || option.key === 'rush_under_1' || option.key === 'rush_1_3');
  }

  function fitReportRequestMap(requestMap, pins){
    if (!requestMap || !window.google?.maps) return;
    if (pins.length > 1) {
      const bounds = new google.maps.LatLngBounds();
      pins.forEach((pin) => bounds.extend(pin));
      requestMap.fitBounds(bounds, 70);
      return;
    }
    if (pins.length === 1) {
      requestMap.setCenter(pins[0]);
      requestMap.setZoom(20);
      return;
    }
    const lat = finiteCoord(activeBaseProject?.lat ?? activeBaseProject?.latitude ?? $('#rLat')?.value);
    const lng = finiteCoord(activeBaseProject?.lng ?? activeBaseProject?.longitude ?? $('#rLng')?.value);
    if (lat != null && lng != null) {
      requestMap.setCenter({ lat, lng });
      requestMap.setZoom(19);
    }
  }

  function updateReportRequestModalDynamicUi(){
    if (!reportRequestModalState?.overlay) return;
    const overlay = reportRequestModalState.overlay;
    const newPins = reportRequestNewPins();
    syncReportRequestStructureCount();
    const charge = reportRequestChargeEstimate();
    const freeRush = reportRequestModalState.type === 'additional_structure'
      && isPerStructureType(reportRequestProjectType())
      && normalizeReportExpediteKey(reportRequestModalState.expedite) !== 'standard_3_6'
      && freeExpediteUses() > 0;
    const countText = String(reportRequestStructureCount());
    overlay.querySelectorAll('[data-followup-new-count]').forEach((node) => { node.textContent = countText; });
    const countDisplay = overlay.querySelector('[data-followup-count-display]');
    if (countDisplay) countDisplay.textContent = countText;
    const price = overlay.querySelector('[data-followup-price]');
    if (price) price.textContent = charge > 0 ? `${fmtCredit(charge)}` : '';
    const submit = overlay.querySelector('.r-report-followup-submit');
    if (submit && submit.dataset.submitting !== '1') {
      submit.disabled = reportRequestModalState.type === 'additional_structure' && !newPins.length;
      submit.textContent = charge > 0 ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_0bdb714bb5a9a4",`Submit - ${v0}`,{v0}) ?? `Submit - ${v0}`)(fmtCredit(charge)) : (globalThis.PlatformLanguage?.text("measurements","m_5396f76ffb2c65","Submit") ?? "Submit");
    }
    const clear = overlay.querySelector('[data-followup-clear-new-pins]');
    if (clear) clear.disabled = !newPins.length;
    const note = overlay.querySelector('[data-followup-pin-note]');
    if (note) {
      note.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("measurements","m_5be2af39e5e918",`Click the map to place each additional structure. Existing structures are shown in gray and cannot be moved.${v0}${v1}`,{v0,v1}) ?? `Click the map to place each additional structure. Existing structures are shown in gray and cannot be moved.${v0}${v1}`)(newPins.length ? ` ${newPins.length} new pin${newPins.length === 1 ? '' : 's'} will be attached.` : '',freeRush ? ` Free expedite applied. ${freeExpediteUses()} free expedite use${freeExpediteUses() === 1 ? '' : 's'} available.` : '');
    }
  }

  function setupReportRequestMap(){
    const mount = document.getElementById('rReportFollowupMap');
    if (!mount || !reportRequestModalState || reportRequestModalState.type !== 'additional_structure') return;
    if (!window.google?.maps?.Map || !window.google?.maps?.Marker) {
      mount.innerHTML = `<div class="r-report-pending"><div class="r-report-pending-card"><i class="fas fa-location-dot"></i><h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_16323505c5525a","Map unavailable") ?? "Map unavailable")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("measurements","m_5694e9fa5fef44","Google Maps is still loading. Close and reopen this request in a moment.") ?? "Google Maps is still loading. Close and reopen this request in a moment.")}</p></div></div>`;
      return;
    }
    const existingPins = reportRequestExistingPins();
    const newPins = reportRequestNewPins();
    const requestMap = new google.maps.Map(mount, {
      center: existingPins[0] || newPins[0] || { lat: 39.8283, lng: -98.5795 },
      zoom: existingPins.length || newPins.length ? 20 : 4,
      mapTypeId: 'hybrid',
      tilt: 0,
      heading: 0,
      mapTypeControl: false,
      streetViewControl: false,
      rotateControl: false,
      fullscreenControl: false,
      cameraControl: false,
      panControl: false,
      gestureHandling: 'greedy',
    });
    const iconSize = { scaledSize: new google.maps.Size(42, 56), anchor: new google.maps.Point(21, 54) };
    const oldIcon = {
      ...iconSize,
      url: buildPinIcon({ fill: '#64748b', stroke: '#ffffff', glyph: '#ffffff', opacity: .88 })
    };
    const newIcon = {
      ...iconSize,
      url: buildPinIcon({ fill: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#d93025' })
    };
    existingPins.forEach((pin, index) => {
      new google.maps.Marker({
        map: requestMap,
        position: pin,
        draggable: false,
        clickable: false,
        icon: oldIcon,
        title: ((v0) => globalThis.PlatformLanguage?.text("measurements","m_2d29795875e91d",`Existing structure ${v0}`,{v0}) ?? `Existing structure ${v0}`)(index + 1)
      });
    });
    const removeNewMarker = (index) => {
      const marker = reportRequestModalState.requestMapMarkers?.[index];
      if (marker) marker.setMap(null);
      reportRequestModalState.ignoreNextMapClickUntil = Date.now() + 180;
      reportRequestModalState.newPins.splice(index, 1);
      reportRequestModalState.requestMapMarkers = [];
      setupReportRequestMapMarkers(requestMap, newIcon);
      updateReportRequestModalDynamicUi();
    };
    const setupReportRequestMapMarkers = (targetMap, icon) => {
      (reportRequestModalState.requestMapMarkers || []).forEach((marker) => marker.setMap(null));
      reportRequestModalState.requestMapMarkers = reportRequestNewPins().map((pin, index) => {
        const marker = new google.maps.Marker({
          map: targetMap,
          position: pin,
          draggable: true,
          icon,
          title: (globalThis.PlatformLanguage?.text("measurements","m_aa979be792ed2d","New requested structure. Drag to reposition. Click to remove.") ?? "New requested structure. Drag to reposition. Click to remove.")
        });
        marker.addListener('click', (event) => {
          event?.domEvent?.stopPropagation?.();
          removeNewMarker(index);
        });
        marker.addListener('dragend', () => {
          const pos = marker.getPosition();
          if (pos) reportRequestModalState.newPins[index] = { lat: pos.lat(), lng: pos.lng() };
          updateReportRequestModalDynamicUi();
        });
        return marker;
      });
    };
    setupReportRequestMapMarkers(requestMap, newIcon);
    reportRequestModalState.requestMap = requestMap;
    requestMap.addListener('click', (event) => {
      if (!event?.latLng) return;
      if (Date.now() < (Number(reportRequestModalState.ignoreNextMapClickUntil) || 0)) return;
      const index = reportRequestNewPins().length;
      reportRequestModalState.newPins = reportRequestNewPins().concat([{ lat: event.latLng.lat(), lng: event.latLng.lng() }]);
      const marker = new google.maps.Marker({
        map: requestMap,
        position: event.latLng,
        draggable: true,
        icon: newIcon,
        title: (globalThis.PlatformLanguage?.text("measurements","m_aa979be792ed2d","New requested structure. Drag to reposition. Click to remove.") ?? "New requested structure. Drag to reposition. Click to remove.")
      });
      marker.addListener('click', (markerEvent) => {
        markerEvent?.domEvent?.stopPropagation?.();
        removeNewMarker(index);
      });
      marker.addListener('dragend', () => {
        const pos = marker.getPosition();
        if (pos) reportRequestModalState.newPins[index] = { lat: pos.lat(), lng: pos.lng() };
        updateReportRequestModalDynamicUi();
      });
      reportRequestModalState.requestMapMarkers = (reportRequestModalState.requestMapMarkers || []).concat([marker]);
      updateReportRequestModalDynamicUi();
    });
    fitReportRequestMap(requestMap, existingPins.concat(newPins));
    setTimeout(() => {
      try {
        google.maps.event.trigger(requestMap, 'resize');
        fitReportRequestMap(requestMap, reportRequestExistingPins().concat(reportRequestNewPins()));
      } catch (e) {}
    }, 60);
  }

  function closeReportRequestModal(){
    reportRequestModalState?.handle?.unregister?.();
    reportRequestModalState?.overlay?.remove?.();
    reportRequestModalState = null;
  }

  function reportRequestModalTypeMeta(type){
    if (type === 'report_issue') return { title: (globalThis.PlatformLanguage?.text("measurements","m_5460def4910c65","Report an issue") ?? "Report an issue"), icon: 'fa-circle-exclamation', note: (globalThis.PlatformLanguage?.text("measurements","m_a518a4f0e43132","This sends a support message to FirstMeasure.") ?? "This sends a support message to FirstMeasure.") };
    if (type === 'additional_structure') return { title: (globalThis.PlatformLanguage?.text("measurements","m_ca927d2b8006b8","Request an additional structure") ?? "Request an additional structure"), icon: 'fa-location-dot', note: (globalThis.PlatformLanguage?.text("measurements","m_35f94adf3dce96","Place the additional structure on the map. Commercial and multifamily requests are billed per added structure.") ?? "Place the additional structure on the map. Commercial and multifamily requests are billed per added structure.") };
    return { title: (globalThis.PlatformLanguage?.text("measurements","m_53eac7b6fa7c5c","Request a change or correction") ?? "Request a change or correction"), icon: 'fa-pen-to-square', note: (globalThis.PlatformLanguage?.text("measurements","m_bb5684676c9b3b","Add notes and photos for the correction team.") ?? "Add notes and photos for the correction team.") };
  }

  function refreshReportRequestModal(){
    if (!reportRequestModalState?.overlay) return;
    const overlay = reportRequestModalState.overlay;
    const type = reportRequestModalState.type;
    const meta = reportRequestModalTypeMeta(type);
    const projectType = reportRequestProjectType();
    const isAdditional = type === 'additional_structure';
    const charge = reportRequestChargeEstimate();
    const showRush = isAdditional && isPerStructureType(projectType) && reportExpediteOptionsEnabled();
    const existingPins = reportRequestExistingPins();
    const newPins = reportRequestNewPins();
    const freeRush = showRush && normalizeReportExpediteKey(reportRequestModalState.expedite) !== 'standard_3_6' && freeExpediteUses() > 0;
    overlay.innerHTML = `
      <div class="r-report-followup-card${String(isAdditional ? ' is-additional' : '')}" role="dialog" aria-modal="true" aria-label="${(globalThis.PlatformLanguage?.htmlText("measurements","m_dbb3d23d1471ce","Support") ?? "Support")}">
        <div class="r-report-followup-top">
          <div>
            <h3>${(globalThis.PlatformLanguage?.htmlText("measurements","m_dbb3d23d1471ce","Support") ?? "Support")}</h3>
            <p>${String(escapeHtml(meta.note))}</p>
          </div>
          <button type="button" class="r-report-followup-close" data-report-followup-close aria-label="${(globalThis.PlatformLanguage?.htmlText("measurements","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-times"></i></button>
        </div>
        <div class="r-report-followup-types">
          ${String(['change_correction','additional_structure','report_issue'].map((key) => {
            const item = reportRequestModalTypeMeta(key);
            return `
              <button type="button" class="r-report-followup-type${key === type ? ' active' : ''}" data-followup-type="${escapeHtml(key)}">
                <i class="fas ${escapeHtml(item.icon)}"></i>
                <strong>${escapeHtml(item.title)}</strong>
                <span>${key === 'report_issue' ? (globalThis.PlatformLanguage?.htmlText("measurements","m_eba3732c6bff34","Support message") ?? "Support message") : (key === 'additional_structure' ? (globalThis.PlatformLanguage?.htmlText("measurements","m_fd5e1725cedd0d","Adds a rework request") ?? "Adds a rework request") : (globalThis.PlatformLanguage?.htmlText("measurements","m_f945baf54844d9","Free rework request") ?? "Free rework request"))}</span>
              </button>`;
          }).join(''))}
        </div>
        <form class="r-report-followup-form${String(isAdditional ? ' is-additional' : '')}" data-report-followup-form>
          <div class="r-report-followup-field">
            <label for="rReportFollowupNotes">${(globalThis.PlatformLanguage?.htmlText("measurements","m_b3ecc234f63212","Details") ?? "Details")}</label>
            <textarea id="rReportFollowupNotes" rows="6" placeholder="${String(escapeHtml(meta.title))}">${String(escapeHtml(reportRequestModalState.notes || ''))}</textarea>
          </div>
          <div class="r-report-followup-field">
            <label for="rReportFollowupPhotos">${(globalThis.PlatformLanguage?.htmlText("measurements","m_be4cfb58b9c4d7","Photos") ?? "Photos")}</label>
            <input id="rReportFollowupPhotos" type="file" accept="image/*" multiple>
          </div>
          ${String(isAdditional ? `
            <div class="r-report-followup-field r-report-followup-map-field">
              <label>${(globalThis.PlatformLanguage?.htmlText("measurements","m_4169276a19a978","Structures") ?? "Structures")}</label>
              <div class="r-report-followup-map-wrap">
                <div class="r-report-followup-map" id="rReportFollowupMap"></div>
                <div class="r-report-followup-map-foot">
                  <div class="r-report-followup-map-legend">
                    <span class="old"><i></i>${((v0) => globalThis.PlatformLanguage?.htmlText("measurements","m_a393a699069384",`${v0} existing locked`,{v0}) ?? `${v0} existing locked`)(existingPins.length)}</span>
                    <span class="new"><i></i><span data-followup-new-count>${newPins.length}</span>${(globalThis.PlatformLanguage?.htmlText("measurements","m_a6c6b605dd031c"," new requested") ?? " new requested")}</span>
                  </div>
                  <button type="button" class="r-report-followup-map-clear" data-followup-clear-new-pins ${newPins.length ? '' : 'disabled'}>${(globalThis.PlatformLanguage?.htmlText("measurements","m_3bf61c2b260fe3","Clear new pins") ?? "Clear new pins")}</button>
                </div>
              </div>
            </div>
            <div class="r-report-followup-grid">
              <div class="r-report-followup-field">
                <label>${(globalThis.PlatformLanguage?.htmlText("measurements","m_b5d24979f6c9ac","Additional structures") ?? "Additional structures")}</label>
                <div class="r-report-followup-count-display" data-followup-count-display>${escapeHtml(String(reportRequestStructureCount()))}</div>
              </div>
              <div class="r-report-followup-summary">
                <span>${((v4) => globalThis.PlatformLanguage?.htmlText("measurements","m_bc2c6ca75b128e",`${v4} request`,{v4}) ?? `${v4} request`)(escapeHtml(TYPE_META[projectType]?.label || projectType))}</span>
                <strong data-followup-price>${charge > 0 ? `${escapeHtml(fmtCredit(charge))}` : ''}</strong>
              </div>
            </div>
            ${showRush ? `
              <div class="r-report-followup-field">
                <label>${(globalThis.PlatformLanguage?.htmlText("measurements","m_b73185deef6d79","Delivery") ?? "Delivery")}</label>
                <div class="r-report-followup-expedite">
                  ${reportRequestExpediteOptions().map((option) => {
                    const selected = normalizeReportExpediteKey(reportRequestModalState.expedite) === option.key;
                    const window = reportExpediteCustomerPromiseLabel(option);
                    return `<button type="button" class="${selected ? 'active' : ''}" data-followup-expedite="${escapeHtml(option.key)}">${escapeHtml(option.key === 'standard_3_6' ? (globalThis.PlatformLanguage?.text("measurements","m_00f3e8b60aebc9","Standard") ?? "Standard") : reportExpediteDurationLabel(option))}<span>${((v3,v4) => globalThis.PlatformLanguage?.htmlText("measurements","m_c235f24fecb516",`${v3} · ${v4} each`,{v3,v4}) ?? `${v3} · ${v4} each`)(escapeHtml(window),escapeHtml(reportExpediteDeltaLabel(option, projectType)))}</span></button>`;
                  }).join('')}
                </div>
              </div>` : ''}
            <div class="r-report-followup-note" data-followup-pin-note>${((v7,v8) => globalThis.PlatformLanguage?.htmlText("measurements","m_a44d68de40e025",`Click the map to place each additional structure. Existing structures are shown in gray and cannot be moved.${v7}${v8}`,{v7,v8}) ?? `Click the map to place each additional structure. Existing structures are shown in gray and cannot be moved.${v7}${v8}`)(newPins.length ? ` ${newPins.length} new pin${newPins.length === 1 ? '' : 's'} will be attached.` : '',freeRush ? ` Free expedite applied. ${freeExpediteUses()} free expedite use${freeExpediteUses() === 1 ? '' : 's'} available.` : '')}</div>` : '')}
          <div class="r-report-followup-error" id="rReportFollowupError"></div>
          <div class="r-report-followup-actions">
            <button type="button" class="r-report-followup-secondary" data-report-followup-close>${(globalThis.PlatformLanguage?.htmlText("measurements","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
            <button type="submit" class="r-report-followup-submit" ${String(isAdditional && !newPins.length ? 'disabled' : '')}>${String(charge > 0 ? ((v0) => globalThis.PlatformLanguage?.htmlText("measurements","m_0bdb714bb5a9a4",`Submit - ${v0}`,{v0}) ?? `Submit - ${v0}`)(escapeHtml(fmtCredit(charge))) : (globalThis.PlatformLanguage?.htmlText("measurements","m_5396f76ffb2c65","Submit") ?? "Submit"))}</button>
          </div>
        </form>
      </div>`;

    overlay.querySelectorAll('[data-report-followup-close]').forEach((button) => {
      button.addEventListener('click', closeReportRequestModal);
    });
    let downOnBackdrop = false;
    overlay.onmousedown = (event) => {
      downOnBackdrop = event.target === overlay;
    };
    overlay.onmouseup = (event) => {
      if (downOnBackdrop && event.target === overlay) closeReportRequestModal();
      downOnBackdrop = false;
    };
    overlay.querySelectorAll('[data-followup-type]').forEach((button) => {
      button.addEventListener('click', () => {
        reportRequestModalState.notes = overlay.querySelector('#rReportFollowupNotes')?.value || '';
        reportRequestModalState.type = button.dataset.followupType || 'change_correction';
        if (reportRequestModalState.type === 'additional_structure') reportRequestModalState.expedite = 'standard_3_6';
        refreshReportRequestModal();
      });
    });
    overlay.querySelector('[data-followup-clear-new-pins]')?.addEventListener('click', () => {
      (reportRequestModalState.requestMapMarkers || []).forEach((marker) => marker.setMap(null));
      reportRequestModalState.requestMapMarkers = [];
      reportRequestModalState.newPins = [];
      reportRequestModalState.structureCount = 0;
      updateReportRequestModalDynamicUi();
    });
    overlay.querySelectorAll('[data-followup-expedite]').forEach((button) => {
      button.addEventListener('click', () => {
        reportRequestModalState.expedite = button.dataset.followupExpedite || 'standard_3_6';
        refreshReportRequestModal();
      });
    });
    overlay.querySelector('[data-report-followup-form]')?.addEventListener('submit', submitReportRequestModal);
    setupReportRequestMap();
  }

  function openReportRequestModal(){
    if (!reportFollowupEnabled()) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_f715c66337644f","Report follow-up unavailable") ?? "Report follow-up unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_a0ecd9e4e6741e","Report follow-up requests are not enabled for this account.") ?? "Report follow-up requests are not enabled for this account."), false);
      return;
    }
    const projectType = reportRequestProjectType();
    if (reportExpediteOptionsEnabled() && projectType) loadReportExpediteOptions(true);
    const overlay = document.createElement('div');
    overlay.className = 'r-report-followup-modal';
    document.body.appendChild(overlay);
    const handle = window.Portal?.modals?.register?.(overlay, { onClose: closeReportRequestModal });
    reportRequestModalState = {
      overlay,
        handle,
        type: 'change_correction',
        notes: '',
        newPins: [],
        structureCount: 1,
        expedite: 'standard_3_6'
      };
    refreshReportRequestModal();
  }

  function readReportRequestPhotos(input){
    const files = Array.from(input?.files || []).slice(0, 8);
    return Promise.all(files.map((file) => new Promise((resolve, reject) => {
      if (file.size > 3_500_000) {
        reject(new Error(`${file.name} is too large. Please upload photos under 3.5 MB.`));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, type: file.type, data_url: String(reader.result || '') });
      reader.onerror = () => reject(new Error(((v0) => globalThis.PlatformLanguage?.text("measurements","m_417c2d318452c7",`Could not read ${v0}.`,{v0}) ?? `Could not read ${v0}.`)(file.name)));
      reader.readAsDataURL(file);
    })));
  }

  function mergeReportReworkResponse(data){
    if (!activeBaseProject || !data?.request) return;
    const request = data.request;
    const manifest = data.manifest && typeof data.manifest === 'object' ? data.manifest : {};
    const currentRequests = reportChangeRequests().filter((entry) => entry.id !== request.id);
    const nextRequests = Array.isArray(manifest.report_change_requests) ? manifest.report_change_requests : [request, ...currentRequests];
    const measurement = activeBaseProject.measurement_project || activeBaseProject.measurement || {};
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const nextManifest = Object.keys(manifest).length ? manifest : { ...(raw.manifest || {}), report_change_requests: nextRequests };
    activeBaseProject.report_change_requests = nextRequests;
    activeBaseProject.latest_report_change_request = request;
    activeBaseProject.status = nextManifest.status || activeBaseProject.status;
    activeBaseProject.workflow_state = nextManifest.status === 'rework_requested' ? 'measurement_rework_requested' : activeBaseProject.workflow_state;
    const nextMeasurement = {
      ...measurement,
      status: nextManifest.status || measurement.status,
      report_change_requests: nextRequests,
      latest_report_change_request: request,
      raw: {
        ...raw,
        manifest: nextManifest
      }
    };
    activeBaseProject.measurement = nextMeasurement;
    activeBaseProject.measurement_project = nextMeasurement;
    if (reportOrderState) {
      reportOrderState.status = nextMeasurement.status || reportOrderState.status;
      reportOrderState.hasReadyReport = true;
    }
    activeMeasurementTab = 'changes';
    persistActiveBaseProject();
  }

  async function submitReportReworkRequestAction(payload){
    const actor = typeof currentActor === 'function' ? currentActor() : {};
    if (typeof platformJson === 'function') {
      return await platformJson('portal-action', {
        method: 'POST',
        body: {
          ...payload,
          action: 'submit_report_rework_request',
          actor,
          actor_email: actor.email || window.__APP?.userEmail || '',
          actor_name: actor.name || window.__APP?.userName || '',
          actor_org_id: actor.organization_id || window.__APP?.userOrgId || '',
          actor_team_id: actor.team_id || window.__APP?.userTeamId || window.__APP?.userBranchId || ''
        }
      });
    }
    const { data } = await postAction('submit_report_rework_request', payload);
    return data;
  }

  async function submitReportRequestModal(event){
    event.preventDefault();
    if (!reportFollowupEnabled()) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_f715c66337644f","Report follow-up unavailable") ?? "Report follow-up unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_a0ecd9e4e6741e","Report follow-up requests are not enabled for this account.") ?? "Report follow-up requests are not enabled for this account."), false);
      return;
    }
    const state = reportRequestModalState;
    if (!state?.overlay) return;
    const overlay = state.overlay;
    const errorEl = overlay.querySelector('#rReportFollowupError');
    const submit = overlay.querySelector('.r-report-followup-submit');
    let notes = (overlay.querySelector('#rReportFollowupNotes')?.value || '').trim();
    const additionalStructure = state.type === 'additional_structure';
    if (!notes && !additionalStructure) {
      if (errorEl) {
        errorEl.textContent = (globalThis.PlatformLanguage?.text("measurements","m_114d5c8e9e6b70","Please describe what you need.") ?? "Please describe what you need.");
        errorEl.classList.add('visible');
      }
      return;
    }
    const projectId = activeMeasurementProjectId();
    if (!projectId) return;
    if (additionalStructure && !reportRequestNewPins().length) {
      if (errorEl) {
        errorEl.textContent = (globalThis.PlatformLanguage?.text("measurements","m_7ee2c9f6deaff1","Place a pin for the additional structure on the map.") ?? "Place a pin for the additional structure on the map.");
        errorEl.classList.add('visible');
      }
      return;
    }
    if (!notes && additionalStructure) notes = (globalThis.PlatformLanguage?.text("measurements","m_7fcd013c15da70","Additional structure requested by pin.") ?? "Additional structure requested by pin.");
    const chargeEstimate = additionalStructure ? reportRequestChargeEstimate() : 0;
    if (chargeEstimate > 0) {
      const creditOk = await ensureCreditsForPurchase(chargeEstimate, (globalThis.PlatformLanguage?.text("measurements","m_8908e3675653d6","the additional structure request") ?? "the additional structure request"), 'additional_structure_credit_gate');
      if (!creditOk) return;
    }
    const original = submit?.textContent || (globalThis.PlatformLanguage?.text("measurements","m_5396f76ffb2c65","Submit") ?? "Submit");
    if (submit) {
      submit.disabled = true;
      submit.dataset.submitting = '1';
      submit.textContent = (globalThis.PlatformLanguage?.text("measurements","m_d58f8dd1733500","Submitting...") ?? "Submitting...");
    }
    try {
      const photos = await readReportRequestPhotos(overlay.querySelector('#rReportFollowupPhotos'));
      const payload = {
        project_id: projectId,
        request_type: state.type,
        notes,
        photos: JSON.stringify(photos),
        pins: JSON.stringify(state.type === 'additional_structure' ? reportRequestNewPins() : []),
        structure_count: String(state.type === 'additional_structure' ? reportRequestStructureCount() : 0),
        report_expedite_option: state.type === 'additional_structure' && reportExpediteOptionsEnabled() ? normalizeReportExpediteKey(state.expedite || 'standard_3_6') : 'standard_3_6',
        report_pricing_revision: reportExpediteOption(state.expedite || 'standard_3_6')?.pricing_revision ?? 0,
        report_market_revision: reportExpediteOption(state.expedite || 'standard_3_6')?.report_market_revision ?? 0,
        billing_reason: state.type === 'additional_structure' ? 'additional_structure_request' : '',
        billing_label: state.type === 'additional_structure' ? (globalThis.PlatformLanguage?.text("measurements","m_735a0c9b004cb0","Additional structure request") ?? "Additional structure request") : '',
        billing_description: state.type === 'additional_structure' ? (globalThis.PlatformLanguage?.text("measurements","m_136eda8f76021e","Additional structures added to returned report") ?? "Additional structures added to returned report") : ''
      };
      const data = await submitReportReworkRequestAction(payload);
      if (!data?.success) throw new Error(data?.error || data?.message || (globalThis.PlatformLanguage?.text("measurements","m_db80beaa86c589","Could not submit the request.") ?? "Could not submit the request."));
      mergeReportReworkResponse(data);
      closeReportRequestModal();
      showToast((globalThis.PlatformLanguage?.text("measurements","m_bd585f0df980a6_currency","Request submitted") ?? "Request submitted"), data.charged_amount ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_3c366c37d61199",`Charged ${v0} for the additional structure request.`,{v0}) ?? `Charged ${v0} for the additional structure request.`)(fmtCredit(data.charged_amount)) : (globalThis.PlatformLanguage?.text("measurements","m_8e44aec37ccb2b","The report follow-up was saved.") ?? "The report follow-up was saved."), true);
      if (data.charged_amount) window.Portal.credits.refreshCredits().catch(() => null);
      renderMeasurementsPanel();
      syncProjectViewerTabs();
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
    } catch (error) {
      const credit = creditErrorDetails(error);
      if (credit.isCreditError) {
        openCreditTopupForPurchase({
          get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_8908e3675653d6","the additional structure request") ?? "the additional structure request"); },
          required: credit.required || reportRequestChargeEstimate(),
          balance: credit.balance,
          context: 'additional_structure_credit_reject'
        });
      } else if (errorEl) {
        errorEl.textContent = error?.message || (globalThis.PlatformLanguage?.text("measurements","m_db80beaa86c589","Could not submit the request.") ?? "Could not submit the request.");
        errorEl.classList.add('visible');
      }
      if (submit) {
        delete submit.dataset.submitting;
        submit.disabled = false;
        submit.textContent = original;
        updateReportRequestModalDynamicUi();
      }
    }
  }

  function disposeInstantMeasurement(){
    const instantRoot = $('#rMeasurementInstant');
    if (instantRoot) window.Portal?.instantReports?.dispose?.(instantRoot);
    activeInstantMountKey = '';
  }

  function buildInstantMeasurementProject(projectId){
    const base = activeBaseProject || {};
    const measurement = base.measurement && typeof base.measurement === 'object' ? base.measurement : {};
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const primary = primaryContact();
    return {
      ...base,
      id: projectId || base.id || measurement.id || raw.id,
      project_id: projectId || measurement.project_id || raw.project_id || raw.id,
      folder: projectId || measurement.folder || raw.folder,
      address: base.address || reportOrderState?.address || '',
      resident: primary.name || base.resident || '',
      resident_email: primary.email || base.resident_email || '',
      resident_phone: primary.phone || base.resident_phone || '',
      report_mode: 'both',
      instant_enabled: true,
      instant_only: false,
      measurement: {
        ...measurement,
        id: projectId || measurement.id || raw.id,
        project_id: projectId || measurement.project_id || raw.project_id || raw.id,
        folder: projectId || measurement.folder || raw.folder,
        raw
      }
    };
  }

  function renderInstantMeasurement(projectId){
    const instantRoot = $('#rMeasurementInstant');
    if (!instantRoot) return;
    if (!projectId) {
      disposeInstantMeasurement();
      instantRoot.innerHTML = pendingReportHtml('instant');
      return;
    }
    if (!window.Portal?.instantReports?.mount) {
      instantRoot.innerHTML = pendingReportHtml('instant');
      const projectDocument = window.FirstMateProjectDocument;
      if (projectDocument?.frame && !instantViewerLoad) {
        instantViewerLoad = projectDocument.load(INSTANT_VIEWER_SCRIPTS)
          .then(() => { if (instantRoot.isConnected && window.Portal?.instantReports?.mount) renderInstantMeasurement(projectId); })
          .catch((error) => { instantViewerLoad = null; console.warn('The instant report viewer could not load', error); });
      }
      return;
    }
    if (activeInstantMountKey === projectId && instantRoot.querySelector('#vmInstantPane')) return;
    activeInstantMountKey = projectId;
    const instantProject = buildInstantMeasurementProject(projectId);
    window.Portal.instantReports.mount(instantRoot, instantProject, {
      saveCustomer: async () => ({ draft: collectContacts()[0] || {} })
    });
  }

  function reportModelData(projectId,assets){
    const fullHouseModel=reportSummaryIsFullHouse()&&projectId,platformProjectId=activeBaseProject?.id||'',orgId=projectOrgId();
    // The report's own line types and line totals (FM-455): the XML alone has only the export's coarser types.
    return {xmlUrl:assets?.xmlUrl,linesUrl:projectId&&assets?.xmlUrl?fmUrl(`projects/${encodeURIComponent(projectId)}/roof-lines`):'',reportStateUrl:projectId&&assets?.xmlUrl?fmUrl(`projects/${encodeURIComponent(projectId)}?view=portal-card`):'',pitchNotation:summaryPitchNotation(),measurementSystem:reportSummaryIsMetric()?'metric':'imperial',exteriorUrl:fullHouseModel?fmUrl(`projects/${encodeURIComponent(projectId)}/exterior-model`):'',designUrl:fullHouseModel?fmUrl(`projects/${encodeURIComponent(projectId)}/exterior-design`):'',materialsUrl:fullHouseModel&&orgId&&platformProjectId&&isPlatformProjectId(platformProjectId)?`/v1/materials/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(platformProjectId)}/material-lists`:'',media:assets?.media||[],holidayLights:holidayLightsEnabled()};
  }

  // The finished report's model, from the order alone, for a surface that cannot read published measurements.
  async function reportOrderModelData(){
    const projectId=activeMeasurementProjectId();
    if(!projectId || !reportOrderHasReadyAssets())return null;
    let assets=await loadMeasurementAssets(projectId);
    // Null also means another caller is still loading them.
    for(let tries=0;!assets&&tries<20;tries++){await new Promise(resolve=>setTimeout(resolve,250));assets=await loadMeasurementAssets(projectId);}
    const data=reportModelData(projectId,assets);
    return data.xmlUrl||data.exteriorUrl?data:null;
  }

  // A check that found no report file is repeated after a minute: the file can arrive after the order reads finished.
  const REPORT_FILE_RECHECK_MS = 60000;
  function reportAssetCheckIsStale(assets){
    if (!assets?.hasCheckedArtifacts) return true;
    if (assets.reportUrl || assets.summaryUrl) return false;
    return Date.now() - Number(assets.checkedAt || 0) >= REPORT_FILE_RECHECK_MS;
  }

  // The report file check for the project shown, wherever its order status is drawn (the Reports tab or the
  // project's Measurements card): runs at most once at a time and redraws both when it finishes.
  function ensureReportAssets(projectId = activeMeasurementProjectId()){
    if (!projectId || !fmJson || !fmUrl || measurementAssetLoads.has(projectId)) return null;
    if (!reportAssetCheckIsStale(measurementAssetCache.get(projectId))) return measurementAssetCache.get(projectId);
    return loadMeasurementAssets(projectId).then((assets) => {
      if (activeMeasurementProjectId() !== projectId) return assets;
      renderMeasurementsPanel();
      document.dispatchEvent(new CustomEvent('fm:measure-order-status'));
      return assets;
    });
  }

  async function loadMeasurementAssets(projectId){
    if (!projectId || !fmJson || !fmUrl) return null;
    const cached = measurementAssetCache.get(projectId) || null;
    if (cached?.hasCheckedArtifacts && !reportAssetCheckIsStale(cached)) {
      if (activeMeasurementProjectId() === projectId && (reportOrderReleaseHoldIsActive() || reportOrderIsRejected() || reportOrderIsCancelled())) {
        const next = { ...cached, reportUrl: '', summaryUrl: '', xmlUrl: '' };
        measurementAssetCache.set(projectId, next);
        return next;
      }
      return cached;
    }
    if (measurementAssetLoads.has(projectId)) return null;
    measurementAssetLoads.add(projectId);
    try {
      const data = await fmJson(`projects/${encodeURIComponent(projectId)}`);
      const files = Array.isArray(data?.project?.files) ? data.project.files : [];
      const manifest = (data?.project?.manifest && typeof data.project.manifest === 'object') ? data.project.manifest : {};
      if (manifest && Object.keys(manifest).length && activeMeasurementProjectId() === projectId) {
        mergeReportManifestIntoActiveProject(manifest);
      }
      const names = new Set(files.map((file) => String(file?.name || '')));
      const lowerNames = new Set(files.map((file) => String(file?.name || '').toLowerCase()));
      const status = String(data?.project?.status || data?.project?.manifest?.status || '').toLowerCase();
      const releaseHeld = reportReleaseHoldIsActive(manifest);
      const activeMeasurement = reportOrderMeasurement();
      const activeRaw = activeMeasurement?.raw && typeof activeMeasurement.raw === 'object' ? activeMeasurement.raw : {};
      const rejected = activeMeasurementProjectId() === projectId && isRejectedStatus(
        status,
        manifest.status,
        reportOrderState?.status,
        activeMeasurement.status,
        activeRaw.status
      );
      const cancelled = activeMeasurementProjectId() === projectId && isCancelledStatus(
        status,
        manifest.status,
        reportOrderState?.status,
        activeMeasurement.status,
        activeRaw.status
      );
      const terminalWithoutReport = releaseHeld || rejected || cancelled;
      // The report's files exist from the technician's submission on, before QA approves them; a report in QA or
      // sent back (requeue) shows none of them, whatever an older copy of the order says (FM-625).
      const reportReturned = (isFirstMeasureReturnedReportStatus(status) || manifest.customer_rework_in_qa === true) && !terminalWithoutReport;
      const known = activeMeasurementProjectId() === projectId ? reportOrderKnownAssetUrls() : {};
      const assets = {
        ...cached,
        reportUrl: !reportReturned ? '' : (cached?.reportUrl || known.reportUrl || ((lowerNames.has('report.pdf') || !files.length) ? fmUrl(`projects/${encodeURIComponent(projectId)}/artifacts/Report.pdf`) : '')),
        summaryUrl: !reportReturned ? '' : (cached?.summaryUrl || known.summaryUrl || ((lowerNames.has('summary.pdf') || !files.length) ? fmUrl(`projects/${encodeURIComponent(projectId)}/artifacts/Summary.pdf`) : '')),
        xmlUrl: !reportReturned ? '' : (cached?.xmlUrl || known.xmlUrl || (lowerNames.has('model_data.xml') ? fmUrl(`projects/${encodeURIComponent(projectId)}/artifacts/model_data.xml`) : '')),
        instantPdfUrl: cached?.instantPdfUrl || known.instantPdfUrl || (lowerNames.has('instant report.pdf') ? fmUrl(`projects/${encodeURIComponent(projectId)}/artifacts/Instant%20Report.pdf`) : ''),
        hasInstantPayload: names.has('instant-structures.json') || names.has('insights.json') || names.has('dsm.tif'),
        media: terminalWithoutReport ? [] : [
          // solarImg is the frozen, cropped top view used by the PDF, regardless of provider.
          ...(/^data:image\/(?:jpeg|png|webp);base64,/i.test(data?.project?.pdf_state?.solarImg || '')
            ? [{url:data.project.pdf_state.solarImg,get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_020e15c6bea221","Aerial view") ?? "Aerial view"); }}] : []),
          ...files.filter(file => /^customer-reference-.*\.(?:jpg|jpeg|png|webp|mp4|mov|webm)$/i.test(file.name)).map(file => ({
            url: fmUrl(`projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(file.name)}`),
            label: file.name, video: /\.(mp4|mov|webm)$/i.test(file.name)
          }))
        ],
        hasCheckedArtifacts: true,
        checkedAt: Date.now(),
        checkFailed: false,
      };
      measurementAssetCache.set(projectId, assets);
      if (reportOrderState?.ordered && !terminalWithoutReport && (reportReturned || assets.reportUrl || assets.summaryUrl)) {
        reportOrderState.hasReadyReport = true;
      }
      return assets;
    } catch (error) {
      // An order whose report cannot be read (missing, not allowed) is checked all the same: the card says the file is
      // not available instead of checking forever, and the check repeats after a minute.
      const failed = { ...(cached || {}), hasCheckedArtifacts: true, checkedAt: Date.now(), checkFailed: true };
      measurementAssetCache.set(projectId, failed);
      return failed;
    } finally {
      measurementAssetLoads.delete(projectId);
    }
  }

  function setActiveMeasurementTab(tab, options = {}){
    const available = measurementTabs();
    const next = available.find((entry) => entry.id === tab && !entry.disabled)
      || available.find((entry) => entry.id === 'standard' && !entry.disabled)
      || available.find((entry) => !entry.disabled)
      || available[0];
    activeMeasurementTab = next?.id || 'standard';
    if (options.user) {
      userMeasurementTab = activeMeasurementTab;
      userMeasurementTabProject = activeMeasurementProjectId() || '';
    }
    if (options.updateRoute !== false && !window.Portal?.navigation?.applying) window.Portal?.navigation?.push?.({ reportView:activeMeasurementTab }, { source:'project-report-view', ownedKeys:['reportView'] });
    appliedRouteView = window.Portal?.navigation?.read?.().reportView || '';
    renderMeasurementsPanel();
  }

  // Hydrating a project picks its opening report view. A view the route names or the user picked wins;
  // otherwise Summary opens where it is offered, then the 3D model where that is, then the caller's fallback, then Standard.
  function selectInitialMeasurementTab(fallback = 'standard', options = {}){
    const available = measurementTabs().filter((entry) => !entry.disabled);
    const offered = (id) => !!id && available.some((entry) => entry.id === id);
    const routed = window.Portal?.navigation?.read?.().reportView || '';
    const projectId = activeMeasurementProjectId() || '';
    const chosen = userMeasurementTab && userMeasurementTabProject === projectId ? userMeasurementTab : '';
    const model = options.model && reportModelViewerEnabled() ? 'model' : '';
    const next = [routed, chosen, 'summary', model, fallback, 'standard'].find(offered) || fallback || 'standard';
    setActiveMeasurementTab(next, { updateRoute:false });
    return activeMeasurementTab;
  }

  const REJECTION_MANIFEST_KEYS = ['rejection_reason', 'rejection_reason_details', 'rejection_message', 'customer_rejection_title',
    'customer_rejection_message', 'correct_project_type', 'rejection_correct_project_type', 'rejection_reorder',
    'refund_issued', 'refund_amount', 'refund_reason', 'measurement_scope'];

  function mergeReportManifestIntoActiveProject(manifest = {}){
    if (!activeBaseProject || !manifest || typeof manifest !== 'object') return;
    const measurement = activeBaseProject.measurement_project || activeBaseProject.measurement || {};
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const currentManifest = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : {};
    manifest = { ...currentManifest, ...manifest };
    const includeWeather = Boolean(
      manifest.include_weather_report
      ?? manifest.weather_report_id
      ?? manifest.weather_report_pdf_url
      ?? measurement.include_weather_report
      ?? measurement.weather_report_id
      ?? measurement.weather_report_pdf_url
      ?? activeBaseProject.include_weather_report
      ?? activeBaseProject.weather_report_id
      ?? activeBaseProject.weather_report_pdf_url
      ?? false
    );
    const isExpedited = Boolean(manifest.is_expedited ?? measurement.is_expedited ?? activeBaseProject.is_expedited ?? false);
    const nextMeasurement = {
      ...measurement,
      status: manifest.status || measurement.status,
      include_weather_report: includeWeather,
      weather_report_tier: manifest.weather_report_tier || measurement.weather_report_tier || 'history',
      weather_report_id: manifest.weather_report_id || measurement.weather_report_id || '',
      weather_report_pdf_url: manifest.weather_report_pdf_url || measurement.weather_report_pdf_url || '',
      weather_report_status: manifest.weather_report_status || measurement.weather_report_status || '',
      weather_report_error: manifest.weather_report_error || measurement.weather_report_error || '',
      weather_report_generated_at: manifest.weather_report_generated_at || measurement.weather_report_generated_at || '',
      is_expedited: isExpedited,
      report_expedite_option: manifest.report_expedite_option || measurement.report_expedite_option || '',
      report_expedite_label: manifest.report_expedite_label || measurement.report_expedite_label || '',
      report_due_window_start: manifest.report_due_window_start || measurement.report_due_window_start || '',
      report_due_window_end: manifest.report_due_window_end || measurement.report_due_window_end || '',
      report_due_window_label: manifest.report_due_window_label || measurement.report_due_window_label || '',
      report_production_deadline_at: manifest.report_production_deadline_at || measurement.report_production_deadline_at || '',
      report_expedite_refund_status: manifest.report_expedite_refund_status || measurement.report_expedite_refund_status || '',
      report_expedite_refund_amount: Number(manifest.report_expedite_refund_amount ?? measurement.report_expedite_refund_amount ?? 0) || 0,
      report_expedite_refund_at: manifest.report_expedite_refund_at || measurement.report_expedite_refund_at || '',
      report_expedite_refund_message: manifest.report_expedite_refund_message || measurement.report_expedite_refund_message || '',
      amount_charged: Number(manifest.amount_charged ?? measurement.amount_charged ?? 0) || 0,
      raw: {
        ...raw,
        manifest
      }
    };
    activeBaseProject.is_expedited = isExpedited;
    activeBaseProject.report_expedite_option = nextMeasurement.report_expedite_option;
    activeBaseProject.report_expedite_label = nextMeasurement.report_expedite_label;
    activeBaseProject.report_due_window_start = nextMeasurement.report_due_window_start;
    activeBaseProject.report_due_window_end = nextMeasurement.report_due_window_end;
    activeBaseProject.report_due_window_label = nextMeasurement.report_due_window_label;
    activeBaseProject.report_production_deadline_at = nextMeasurement.report_production_deadline_at;
    activeBaseProject.report_expedite_refund_status = nextMeasurement.report_expedite_refund_status;
    activeBaseProject.report_expedite_refund_amount = nextMeasurement.report_expedite_refund_amount;
    activeBaseProject.report_expedite_refund_at = nextMeasurement.report_expedite_refund_at;
    activeBaseProject.report_expedite_refund_message = nextMeasurement.report_expedite_refund_message;
    activeBaseProject.amount_charged = nextMeasurement.amount_charged;
    activeBaseProject.include_weather_report = includeWeather;
    activeBaseProject.weather_report_tier = nextMeasurement.weather_report_tier;
    activeBaseProject.weather_report_id = nextMeasurement.weather_report_id;
    activeBaseProject.weather_report_pdf_url = nextMeasurement.weather_report_pdf_url;
    activeBaseProject.weather_report_status = nextMeasurement.weather_report_status;
    activeBaseProject.weather_report_error = nextMeasurement.weather_report_error;
    activeBaseProject.weather_report_generated_at = nextMeasurement.weather_report_generated_at;
    activeBaseProject.status = manifest.status || activeBaseProject.status;
    // A rejected order's reason, copy and refund, as the order states them now. A project this browser cached when
    // the order was placed has them empty, and the rejected card reads them from the project (FM-532).
    let rejectionChanged = false;
    if (isRejectedStatus(manifest.status)) REJECTION_MANIFEST_KEYS.forEach((key) => {
      const value = manifest[key];
      if (value === undefined || value === null) return;
      if (JSON.stringify(value) !== JSON.stringify(nextMeasurement[key]) || (key !== 'measurement_scope' && JSON.stringify(value) !== JSON.stringify(activeBaseProject[key]))) rejectionChanged = true;
      nextMeasurement[key] = value;
      if (key !== 'measurement_scope') activeBaseProject[key] = value;
    });
    activeBaseProject.measurement = nextMeasurement;
    activeBaseProject.measurement_project = nextMeasurement;
    if (reportOrderState) {
      reportOrderState.includeWeather = includeWeather;
      reportOrderState.weatherReportId = nextMeasurement.weather_report_id;
      reportOrderState.weatherReportPdfUrl = nextMeasurement.weather_report_pdf_url;
      reportOrderState.isExpedited = isExpedited;
      reportOrderState.reportExpediteOption = nextMeasurement.report_expedite_option;
      reportOrderState.reportDueWindowStart = nextMeasurement.report_due_window_start;
      reportOrderState.reportDueWindowEnd = nextMeasurement.report_due_window_end;
      reportOrderState.reportDueWindowLabel = nextMeasurement.report_due_window_label;
      reportOrderState.reportProductionDeadlineAt = nextMeasurement.report_production_deadline_at;
      reportOrderState.expediteRefundStatus = nextMeasurement.report_expedite_refund_status;
      reportOrderState.expediteRefundAmount = nextMeasurement.report_expedite_refund_amount;
      reportOrderState.expediteRefundAt = nextMeasurement.report_expedite_refund_at;
      reportOrderState.expediteRefundMessage = nextMeasurement.report_expedite_refund_message;
      reportOrderState.amountCharged = nextMeasurement.amount_charged;
    }
    persistActiveBaseProject();
    // The Reports cards and the left column's order status (project-request, mountMeasurementOrderStatus) redraw.
    if (rejectionChanged) {
      renderMeasurementsPanel();
      document.dispatchEvent(new CustomEvent('fm:measure-order-status'));
    }
  }

  function snapshotReportExpediteState(){
    const measurement = reportOrderMeasurement();
    return {
      project: activeBaseProject ? {
        is_expedited: activeBaseProject.is_expedited,
        report_expedite_option: activeBaseProject.report_expedite_option,
        report_expedite_label: activeBaseProject.report_expedite_label,
        report_due_window_start: activeBaseProject.report_due_window_start,
        report_due_window_end: activeBaseProject.report_due_window_end,
        report_due_window_label: activeBaseProject.report_due_window_label,
        report_production_deadline_at: activeBaseProject.report_production_deadline_at,
        amount_charged: activeBaseProject.amount_charged
      } : null,
      measurement: measurement && typeof measurement === 'object' ? {
        is_expedited: measurement.is_expedited,
        report_expedite_option: measurement.report_expedite_option,
        report_expedite_label: measurement.report_expedite_label,
        report_due_window_start: measurement.report_due_window_start,
        report_due_window_end: measurement.report_due_window_end,
        report_due_window_label: measurement.report_due_window_label,
        report_production_deadline_at: measurement.report_production_deadline_at,
        amount_charged: measurement.amount_charged
      } : null,
      reportOrderState: reportOrderState ? {
        isExpedited: reportOrderState.isExpedited,
        reportExpediteOption: reportOrderState.reportExpediteOption,
        reportExpediteLabel: reportOrderState.reportExpediteLabel,
        reportDueWindowStart: reportOrderState.reportDueWindowStart,
        reportDueWindowEnd: reportOrderState.reportDueWindowEnd,
        reportDueWindowLabel: reportOrderState.reportDueWindowLabel,
        reportProductionDeadlineAt: reportOrderState.reportProductionDeadlineAt,
        amountCharged: reportOrderState.amountCharged
      } : null
    };
  }

  function restoreReportExpediteState(snapshot){
    if (!snapshot) return;
    const measurement = reportOrderMeasurement();
    if (activeBaseProject && snapshot.project) Object.assign(activeBaseProject, snapshot.project);
    if (measurement && typeof measurement === 'object' && snapshot.measurement) Object.assign(measurement, snapshot.measurement);
    if (reportOrderState && snapshot.reportOrderState) Object.assign(reportOrderState, snapshot.reportOrderState);
  }

  function applyOptimisticReportExpedite(optionKey){
    const option = reportExpediteOption(optionKey) || reportExpediteOptions.find((entry) => entry.key === optionKey);
    if (!option || !activeBaseProject) return false;
    const now = new Date();
    const dueStart = addMinutes(now, Number(option.startMinutes) || 0);
    const dueEnd = addMinutes(now, Number(option.endMinutes) || 180);
    const productionDeadline = option.production_deadline_at
      ? new Date(option.production_deadline_at)
      : addMinutes(now, Number(option.productionDeadlineMinutes ?? option.production_deadline_minutes ?? option.startMinutes ?? 0) || 0);
    const label = reportExpediteWindowLabel(option, now);
    const measurement = reportOrderMeasurement();
    const currentCharged = reportOrderAmountCharged() || reportOrderCreditedAmountForExpediteUpgrade();
    const charged = Math.round((currentCharged + reportOrderExpediteUpgradeDelta(option)) * 100) / 100;
    const patch = {
      is_expedited: true,
      report_expedite_option: option.key,
      report_expedite_label: option.label || reportExpediteDurationLabel(option),
      report_due_window_start: dueStart.toISOString(),
      report_due_window_end: dueEnd.toISOString(),
      report_due_window_label: label,
      report_production_deadline_at: productionDeadline.toISOString(),
      amount_charged: charged
    };
    Object.assign(activeBaseProject, patch);
    if (measurement && typeof measurement === 'object') Object.assign(measurement, patch);
    if (reportOrderState) {
      reportOrderState.isExpedited = true;
      reportOrderState.reportExpediteOption = option.key;
      reportOrderState.reportExpediteLabel = patch.report_expedite_label;
      reportOrderState.reportDueWindowStart = patch.report_due_window_start;
      reportOrderState.reportDueWindowEnd = patch.report_due_window_end;
      reportOrderState.reportDueWindowLabel = label;
      reportOrderState.reportProductionDeadlineAt = patch.report_production_deadline_at;
      reportOrderState.amountCharged = charged;
    }
    return true;
  }

  async function upgradePendingReportExpedite(optionKey, button){
    const exterior = reportOrderIsExterior();
    if (!exterior && !reportExpediteOptionsEnabled()) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_f046ac228c08ff","Expediting unavailable") ?? "Expediting unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_c1d047a0b94b30","Report expediting is not enabled for this account.") ?? "Report expediting is not enabled for this account."), false);
      return;
    }
    if (!exterior && reportOrderingClosed()) {
      pendingExpediteSelection = '';
      renderMeasurementsPanel();
      showToast((globalThis.PlatformLanguage?.text("measurements","m_f046ac228c08ff","Expediting unavailable") ?? "Expediting unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_4d2965584aa9c2","Expedited turnaround is unavailable while we are closed.") ?? "Expedited turnaround is unavailable while we are closed."), false);
      return;
    }
    const projectId = activeMeasurementProjectId();
    if (!projectId || !optionKey) return;
    const original = button?.innerHTML;
    const upgrade = pendingExpediteOptions().find((entry) => entry.option?.key === optionKey);
    const chargeEstimate = Number(upgrade?.delta ?? 0) || 0;
    if (chargeEstimate > 0) {
      const creditOk = await ensureCreditsForPurchase(chargeEstimate, (globalThis.PlatformLanguage?.text("measurements","m_3853953f71ccc7","the expedited delivery upgrade") ?? "the expedited delivery upgrade"), 'expedite_credit_gate');
      if (!creditOk) return;
    }
    const snapshot = snapshotReportExpediteState();
    if (button) {
      button.disabled = true;
      button.innerHTML = (globalThis.PlatformLanguage?.htmlText("measurements","m_c351aee2646e56","Expediting...") ?? "Expediting...");
    }
    if (applyOptimisticReportExpedite(optionKey)) {
      renderMeasurementsPanel();
      syncProjectViewerTabs();
    }
    try {
      const { data } = await postAction('expedite_queued_report', {
        project_id: projectId,
        report_expedite_option: optionKey,
        report_pricing_revision: exterior ? (upgrade?.option?.pricing_revision ?? 0) : (reportExpediteOption(optionKey)?.pricing_revision ?? 0),
        report_market_revision: reportExpediteOption(optionKey)?.report_market_revision ?? 0
      });
      if (!data?.success) throw new Error(data?.error || data?.message || (globalThis.PlatformLanguage?.text("measurements","m_2ba158e4424efb","Could not expedite this report.") ?? "Could not expedite this report."));
      mergeReportManifestIntoActiveProject(data.manifest || {});
      pendingExpediteSelection = '';
      showToast((globalThis.PlatformLanguage?.text("measurements","m_550e7313d4d175_currency","Report expedited") ?? "Report expedited"), data.charge_amount ? ((v0) => globalThis.PlatformLanguage?.text("measurements","m_a57adbfbfeda02",`Charged ${v0} for the faster delivery option.`,{v0}) ?? `Charged ${v0} for the faster delivery option.`)(fmtCredit(data.charge_amount)) : (globalThis.PlatformLanguage?.text("measurements","m_fbd81f2c4d1c18","Delivery has been updated.") ?? "Delivery has been updated."), true);
      renderMeasurementsPanel();
      syncProjectViewerTabs();
      window.Portal.credits.refreshCredits().catch(() => null);
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
    } catch (error) {
      restoreReportExpediteState(snapshot);
      renderMeasurementsPanel();
      syncProjectViewerTabs();
      const credit = creditErrorDetails(error);
      if (credit.isCreditError) {
        openCreditTopupForPurchase({
          get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_3853953f71ccc7","the expedited delivery upgrade") ?? "the expedited delivery upgrade"); },
          required: credit.required || chargeEstimate,
          balance: credit.balance,
          context: 'expedite_credit_reject'
        });
      } else {
        showToast((globalThis.PlatformLanguage?.text("measurements","m_631b2250474eb4","Could not expedite") ?? "Could not expedite"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_4567836c628fdd","Please try again.") ?? "Please try again."), false);
      }
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  async function cancelPendingReportOrder(button){
    if (!reportCancellationsEnabled()) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_918d0bc7e29378","Cancellation unavailable") ?? "Cancellation unavailable"), (globalThis.PlatformLanguage?.text("measurements","m_79b508eab3ff13","Report cancellation is not enabled for this account.") ?? "Report cancellation is not enabled for this account."), false);
      return;
    }
    const cancelState = reportOrderCancelState();
    if (!cancelState.allowed || cancelState.remainingSeconds <= 0) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_918d0bc7e29378","Cancellation unavailable") ?? "Cancellation unavailable"), cancelState.expedited
        ? (globalThis.PlatformLanguage?.text("measurements","m_0dcf5f39373245","The 1-minute cancellation grace period for this expedited report has ended.") ?? "The 1-minute cancellation grace period for this expedited report has ended.")
        : (globalThis.PlatformLanguage?.text("measurements","m_5a195b5dbc85fc","The cancellation grace period for this project has ended.") ?? "The cancellation grace period for this project has ended."), false);
      renderMeasurementsPanel();
      return;
    }
    const projectId = activeMeasurementProjectId();
    if (!projectId) return;
    const original = button?.textContent || (globalThis.PlatformLanguage?.text("measurements","m_afb31b9209687b","Cancel report") ?? "Cancel report");
    if (button) {
      button.disabled = true;
      button.textContent = (globalThis.PlatformLanguage?.text("measurements","m_229afc8d27d71f","Cancelling...") ?? "Cancelling...");
    }
    try {
      const { data } = await postAction('cancel_queued_report', { project_id: projectId });
      if (!data?.success) throw new Error(data?.error || data?.message || (globalThis.PlatformLanguage?.text("measurements","m_21778024c3a70c","Could not cancel this report.") ?? "Could not cancel this report."));
      if (activeBaseProject) {
        const cancelledAt = data.manifest?.cancelled_at || data.manifest?.timestamps?.cancelled_at || new Date().toISOString();
        const refundedAmount = Number(data.refunded || 0) || 0;
        activeBaseProject.status = 'cancelled';
        activeBaseProject.workflow_state = 'measurement_cancelled';
        activeBaseProject.cancellation_refund_amount = refundedAmount;
        activeBaseProject.cancellation_refunded = refundedAmount > 0;
        activeBaseProject.updated_at = cancelledAt;
        const measurement = activeBaseProject.measurement_project || activeBaseProject.measurement || {};
        activeBaseProject.measurement = {
          ...measurement,
          status: 'cancelled',
          cancelled_at: cancelledAt,
          cancellation_refund_amount: refundedAmount,
          raw: {
            ...(measurement.raw || {}),
            manifest: data.manifest || measurement.raw?.manifest || {}
          }
        };
        activeBaseProject.measurement_project = activeBaseProject.measurement;
        if (reportOrderState) {
          reportOrderState.status = 'cancelled';
          reportOrderState.refundedAmount = refundedAmount;
          reportOrderState.hasReadyReport = false;
        }
        clearCancellationCountdown();
        persistActiveBaseProject();
        window.dispatchEvent(new CustomEvent('fm:projects:optimistic-update', {
          detail: { project: activeBaseProject, redraw: true }
        }));
      }
      showToast((globalThis.PlatformLanguage?.text("measurements","m_d588b9b5f17ee7_currency","Report cancelled") ?? "Report cancelled"), data.refunded ? `${fmtCredit(data.refunded)} was refunded to credits.` : (globalThis.PlatformLanguage?.text("measurements","m_c44638d45be320","The order was cancelled.") ?? "The order was cancelled."), true);
      window.Portal.credits.refreshCredits().catch(() => null);
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
      close();
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("measurements","m_e6b5d0f1dd87a5","Could not cancel") ?? "Could not cancel"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_4567836c628fdd","Please try again.") ?? "Please try again."), false);
      if (button) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  }

  function mountInlineProjectMap(panelRoot){
    const app = window.Portal?.modules?.projectMap || window.Portal?.ProjectMapApp || null;
    if (!app?.mount || !panelRoot) return null;
    if (!panelRoot.querySelector('#rMap .gm-style')) {
      app.reset?.();
    }
    const mounted = app.mount({
      activeTab: 'map',
      activeProject: activeBaseProject,
      project: activeBaseProject,
      projectId: activeBaseProject?.id || '',
      panelRoot,
      previewRoot: panelRoot,
      overlayRoot: document.querySelector('#rOverlay'),
      host: hostFor(),
      projectWorkspace: hostFor(),
      active: activeMeasurementTab === 'map'
    });
    app.initializeMapView?.(activeBaseProject);
    return mounted;
  }

  function reportHeaderTabs(projectTabs, reportTabs, ordered){
    return window.Portal.ProjectViewer.reportHeaderTabs(projectTabs, reportTabs, ordered);
  }

  function renderReportNavigation(){
    if (!state.mounted || !state.host) return;
    const root = currentPanelRoot();
    const overlay = root?.closest('#rOverlay');
    const header = overlay?.querySelector('.r-modal-header');
    // The strip may sit anywhere in this panel or in the header; a render that missed it left the old
    // highlight (and its click handlers) in place while the panes switched (1M8-205).
    const tabsEl = root?.querySelector('#rMeasureTabs') || root?.closest('.r-preview-panel')?.querySelector('#rMeasureTabs') || header?.querySelector('#rMeasureTabs');
    if (!root || !header || !tabsEl) return;
    const context = callHost('reportNavigationContext') || {};
    const reports = measurementTabs();
    const flat = reportHeaderTabs(context.tabs || [], reports, context.ordered);
    header.querySelector('#rOpeningReportTabs')?.remove();
    // A rebuilt panel brings a new tab strip; the one moved into the header earlier is stale and
    // would keep showing (and answering clicks for) its old selection.
    overlay.querySelectorAll('#rMeasureTabs').forEach((strip) => { if (strip !== tabsEl) strip.remove(); });
    const merged = !!flat || !!header.querySelector('#rProjectViewerTabs.single-tab');
    if (merged) header.insertBefore(tabsEl, header.querySelector('.modal-shell-actions'));
    else root.insertBefore(tabsEl, root.firstChild);
    overlay.classList.toggle('report-tabs-in-header', merged);
    overlay.classList.toggle('flat-report-navigation', !!flat);
    const selected = flat && context.activeTab !== 'measurements' ? 'project:'+context.activeTab : activeMeasurementTab;
    window.Portal.ProjectViewer.renderTabs(tabsEl, (flat || reports).map(tab => ({
      ...tab,active:tab.id === selected,buttonId:'rSubTab'+tab.id[0].toUpperCase()+tab.id.slice(1)
    })), {tabClass:'r-measure-tab',iconOnly:!!flat,onTabClick:tab => {
      if (tab.id.startsWith('project:')) setActivePreviewTab(tab.id.slice(8), {history:'push',source:'report-header'});
      else {
        if (flat && context.activeTab !== 'measurements') setActivePreviewTab('measurements', {history:'push',source:'report-header'});
        setActiveMeasurementTab(tab.id, { user:true });
      }
    }});
    tabsEl.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-selected',String(button.dataset.tab === selected)));
    // The project modal repaints only this strip on many header updates; the open pane follows it.
    root.querySelectorAll('.r-measure-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.measurePane === activeMeasurementTab);
    });
  }

  // The host refreshes the tab strip on its own (modal presentation). If the active tab moved since the panes were
  // drawn, redraw the panel too, so the strip never marks one tab while another tab's content is showing.
  function syncReportNavigation(){
    const shown = currentPanelRoot()?.querySelector('.r-measure-pane.active')?.dataset.measurePane;
    if (shown && shown !== activeMeasurementTab) renderMeasurementsPanel();
    else renderReportNavigation();
  }

  function renderMeasurementsPanel(){
    const root = currentPanelRoot();
    if (!root) return;
    ensureInlineProjectMapPane();
    ensureReportSummaryPane();
    ensureReportChangesPane();
    const reportTabs = measurementTabs();
    const context = callHost('reportNavigationContext') || {};
    const compactTabs = reportHeaderTabs(context.tabs || [], reportTabs, context.ordered);
    const tabs = compactTabs ? reportTabs.filter(tab => ['model','lights','customer','standard','summary','xml'].includes(tab.id)) : reportTabs;
    if (!tabs.some((tab) => tab.id === activeMeasurementTab)) {
      activeMeasurementTab = ['summary', 'model', 'standard'].map((id) => tabs.find((tab) => tab.id === id && !tab.disabled)).find(Boolean)?.id || tabs.find((tab) => !tab.disabled)?.id || 'standard';
    }
    renderReportNavigation();
    root.querySelectorAll('.r-measure-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.measurePane === activeMeasurementTab);
    });
    const instant = $('#rMeasurementInstant', root);
    const map = $('#rMeasurementMap', root);
    const summary = $('#rMeasurementSummary', root);
    const standard = $('#rMeasurementStandard', root);
    const customer = $('#rMeasurementCustomer', root);
    const xml = $('#rMeasurementXml', root);
    const weather = $('#rMeasurementWeather', root);
    const changes = $('#rMeasurementChanges', root);
    const projectId = activeMeasurementProjectId();
    const terminalWithoutReport = reportOrderReleaseHoldIsActive() || reportOrderIsRejected() || reportOrderIsCancelled();
    const knownAssets = reportOrderKnownAssetUrls();
    const cachedAssets = projectId
      ? primeMeasurementAssetCacheFromKnownUrls(projectId)
      : ((knownAssets.reportUrl || knownAssets.summaryUrl || knownAssets.xmlUrl || knownAssets.instantPdfUrl)
        ? { ...knownAssets, hasCheckedArtifacts: true }
        : null);
    const modelRoot = root.querySelector('#rMeasurementModel');
    const modelKey = JSON.stringify([projectId,cachedAssets?.xmlUrl,cachedAssets?.media,terminalWithoutReport,reportSummaryIsFullHouse(),holidayLightsEnabled()]);
    if(activeMeasurementTab !== 'model' || terminalWithoutReport){roofViewer?.destroy();roofViewer=null;roofViewerKey='';}
    else if(modelRoot && !window.FirstMateWidgets){
      modelRoot.innerHTML=`<div class="r-report-pending" role="status">${(globalThis.PlatformLanguage?.htmlText("measurements","m_8a27a13894e81a","The roof viewer could not load. Refresh to try again.") ?? "The roof viewer could not load. Refresh to try again.")}</div>`;
    }
    else if(modelRoot && window.FirstMateWidgets && (roofViewerKey!==modelKey || !roofViewer)){
      roofViewer?.destroy();roofViewerKey=modelKey;
      // Full-house reports also draw the walls, openings and base from the published exterior model.
      const data=reportModelData(projectId,cachedAssets);
      roofViewer=window.FirstMateWidgets.mount(modelRoot,{id:'reports.roof',version:'1',config:{}},{surface:'project',data:{'reports.roof':data}});
    }
    const lightsRoot = root.querySelector('#rMeasurementLights');
    const lightsKey = JSON.stringify([projectId,cachedAssets?.xmlUrl]);
    if(activeMeasurementTab !== 'lights' || terminalWithoutReport){holidayLights?.destroy();holidayLights=null;holidayLightsKey='';}
    else if(lightsRoot && !window.FirstMeasureHolidayLights){
      lightsRoot.innerHTML=`<div class="r-report-pending" role="status">${(globalThis.PlatformLanguage?.htmlText("measurements","hl_view_unavailable","The holiday lights view could not load. Refresh to try again.") ?? "The holiday lights view could not load. Refresh to try again.")}</div>`;
    }
    else if(lightsRoot && (holidayLightsKey!==lightsKey || !holidayLights)){
      holidayLights?.destroy();holidayLightsKey=lightsKey;
      holidayLights=window.FirstMeasureHolidayLights.mount(lightsRoot,{xmlUrl:cachedAssets?.xmlUrl||''});
    }
    if (map && inlineProjectMapWithReports() && activeMeasurementTab === 'map') {
      mountInlineProjectMap(map);
    }
    if (summary) {
      summary.innerHTML = measurementReportSummaryEnabled()
        ? reportSummaryHtml(cachedAssets || {}, projectId)
        : '';
      if (measurementReportSummaryEnabled() && reportOrderIsCompleteLike() && cachedAssets?.xmlUrl) {
        loadReportSummaryMetricsFromXml(cachedAssets.xmlUrl, projectId);
      }
    }
    if (instant) {
      if (activeMeasurementTab === 'instant') {
        renderInstantMeasurement(projectId);
      } else if (activeInstantMountKey) {
        disposeInstantMeasurement();
      } else if (!instant.innerHTML.trim()) {
        instant.innerHTML = pendingReportHtml('instant');
      }
    }
    if (!terminalWithoutReport) keepReportFilesOnDevice(cachedAssets);
    bindOfflineReportLinks();
    if (standard) {
      standard.innerHTML = !terminalWithoutReport && cachedAssets?.reportUrl
        ? `${reportExpediteRefundNoticeHtml()}${reportFrameHtml(cachedAssets.reportUrl)}`
        : pendingReportHtml('standard');
    }
    if (customer) {
      customer.innerHTML = !terminalWithoutReport && cachedAssets?.summaryUrl
        ? `${reportExpediteRefundNoticeHtml()}${reportFrameHtml(cachedAssets.summaryUrl)}`
        : pendingReportHtml('customer');
    }
    if (xml) {
      xml.innerHTML = xmlDownloadPanelHtml(terminalWithoutReport ? '' : (cachedAssets?.xmlUrl || ''));
    }
    if (weather) { weather.innerHTML = weatherReportPanelHtml(); weather.__weatherKey = weatherPaneKey(); }
    const weatherInfo = weatherReportInfo();
    if (weatherInfo.ordered && !weatherInfo.url && weatherInfo.status !== 'failed') {
      scheduleWeatherReportPoll(projectId);
    } else if (!weatherInfo.ordered || weatherInfo.url || weatherInfo.status === 'failed') {
      clearWeatherReportPoll();
      if (weatherInfo.url || weatherInfo.status === 'failed') weatherReportPollAttempt = 0;
    }
    if (changes) changes.innerHTML = reportChangesPanelHtml();
    renderReportFollowupButton(cachedAssets);
    if (projectId && hasReportOrdered() && reportAssetCheckIsStale(cachedAssets) && !measurementAssetLoads.has(projectId)) {
      ensureReportAssets(projectId);
    }
    document.querySelectorAll('[data-download-xml]').forEach((button) => {
      button.addEventListener('click', () => downloadXmlModel(cachedAssets?.xmlUrl || '', projectId));
    });
    document.querySelectorAll('[data-download-measurements-csv]').forEach((button) => {
      button.addEventListener('click', () => downloadMeasurementsCsv(projectId, cachedAssets || {}));
    });
    document.querySelectorAll('[data-import-project-measurements]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await window.FirstMeasureAPI.roofMeasurements.import(activeBaseProject || {});
          measurementSummaryMetricCache.clear();
          showToast((globalThis.PlatformLanguage?.text("measurements","m_ee2e95ef4a2d84","Measurements refreshed") ?? "Measurements refreshed"), (globalThis.PlatformLanguage?.text("measurements","m_52f356edab1915","Report values were refreshed. Manual overrides were preserved.") ?? "Report values were refreshed. Manual overrides were preserved."), true);
          renderMeasurementsPanel();
        } catch (error) {
          button.disabled = false;
          showToast((globalThis.PlatformLanguage?.text("measurements","m_81c35a6db09047","Measurements unavailable") ?? "Measurements unavailable"), error?.message || (globalThis.PlatformLanguage?.text("measurements","m_70cd41e8830a84","The report could not be imported.") ?? "The report could not be imported."), false);
        }
      });
    });
    document.querySelectorAll('[data-select-upgrade-expedite]').forEach((button) => {
      button.addEventListener('click', () => selectPendingReportExpedite(button.dataset.selectUpgradeExpedite));
    });
    document.querySelectorAll('[data-confirm-upgrade-expedite]').forEach((button) => {
      button.addEventListener('click', () => upgradePendingReportExpedite(button.dataset.confirmUpgradeExpedite, button));
    });
    document.querySelectorAll('[data-cancel-report-order]').forEach((button) => {
      button.addEventListener('click', () => cancelPendingReportOrder(button));
    });
    document.querySelectorAll('[data-reorder-report-order]').forEach((button) => {
      button.addEventListener('click', () => reorderCancelledReportOrder());
    });
    // The left column's order status redraws its own card and handles these clicks itself (project-request,
    // mountMeasurementOrderStatus); binding them here too would run a reorder twice, or not at all after a redraw.
    const outsideOrderStatus = (button) => !button.closest('[data-measure-order-status]');
    document.querySelectorAll('[data-reorder-rejected-report]').forEach((button) => {
      if (outsideOrderStatus(button)) button.addEventListener('click', () => reorderRejectedReportOrder());
    });
    // Touch has no hover: a tap on the reason's (i) shows its tooltip (anchored on the icon, which the platform's
    // tooltip has not just hidden for that tap); the next tap anywhere hides it.
    document.querySelectorAll('[data-rejection-why]').forEach((button) => {
      if (outsideOrderStatus(button)) button.addEventListener('click', (event) => {
        event.preventDefault();
        showRejectionWhy(button);
      });
    });
    document.querySelectorAll('[data-reorder-rejected-exterior]').forEach((button) => {
      if (outsideOrderStatus(button)) button.addEventListener('click', () => reorderRejectedExteriorReport(button.dataset.reorderRejectedExterior));
    });
    document.querySelectorAll('[data-order-weather-report]').forEach((button) => {
      button.addEventListener('click', () => orderWeatherReport(button));
    });
    document.querySelectorAll('[data-check-weather-report]').forEach((button) => {
      button.addEventListener('click', () => checkWeatherReportStatus(button));
    });
    document.querySelectorAll('[data-open-support-request]').forEach((button) => {
      button.addEventListener('click', openReportRequestModal);
    });
    if (activePreviewTab === 'measurements' && reportOrderState?.ordered && reportCancellationsEnabled() && reportOrderIsActivelyPending()) {
      scheduleCancellationCountdown();
    } else {
      clearCancellationCountdown();
    }
    syncReportExpediteMinuteRefresh();
  }


  function mount(context = {}){
    state.host = hostFor(context);
    state.model = modelFromContext(context);
    state.panelRoot = resolveRoot(context);
    state.mounted = !!state.panelRoot;
    state.active = context.active !== false;
    if (state.model && window.FirstMateAppContext?.installProjectContextAccessors) {
      window.FirstMateAppContext.installProjectContextAccessors(state.model, { overwrite: false });
    }
    installHostGlobals();
    const routedView = window.Portal?.navigation?.read?.().reportView;
    const chosenView = userMeasurementTab && userMeasurementTabProject === (activeMeasurementProjectId() || '') ? userMeasurementTab : '';
    // Every host call re-runs mount(): apply the routed view only when the route moved, or a stale route value
    // would override the tab the person just chose; otherwise a remount keeps the person's tab for this project.
    if (routedView && routedView !== appliedRouteView) activeMeasurementTab = routedView;
    else if (chosenView) activeMeasurementTab = chosenView;
    if (routedView) appliedRouteView = routedView;
    if (state.active && state.panelRoot) renderMeasurementsPanel();
    return api;
  }

  function activate(context = {}){
    if (context.host || context.projectWorkspace || context.panelRoot) mount(context);
    state.active = true;
    if (state.panelRoot) renderMeasurementsPanel();
  }

  function reset(){
    const overlay = state.panelRoot?.closest('#rOverlay');
    const headerTabs = overlay?.querySelector('.r-modal-header #rMeasureTabs');
    if (headerTabs && state.panelRoot) state.panelRoot.prepend(headerTabs);
    overlay?.classList.remove('report-tabs-in-header','flat-report-navigation');
    clearCancellationCountdown();
    clearWeatherReportPoll();
    disposeInstantMeasurement();
    pendingExpediteSelection = '';
    roofViewer?.destroy();roofViewer=null;roofViewerKey='';
    holidayLights?.destroy();holidayLights=null;holidayLightsKey='';
    activeMeasurementTab = 'summary';
    appliedRouteView = '';
    reportRequestModalState = null;
    weatherReportPollAttempt = 0;
  }

  function invoke(name, args = []){
    const fn = api[name];
    return typeof fn === 'function' ? fn(...(Array.isArray(args) ? args : [])) : undefined;
  }

  // The 3D model's "Open Holiday Lights" (roof-viewer.js, in the project details tray or Reports › 3D Model) opens
  // Reports › Holiday Lights when this project offers it; otherwise the viewer expands itself.
  document.addEventListener('fm:open-report-view', (event) => {
    const view = event.detail?.view;
    if (!view || !state.host || !measurementTabs().some((tab) => tab.id === view && !tab.disabled)) return;
    event.preventDefault();
    setActivePreviewTab('measurements', { history: 'push' });
    setActiveMeasurementTab(view, { user: true });
  });

  const api = {
    mount,
    activate,
    reset,
    destroy: reset,
    unmount: reset,
    invoke,
    measurementTabs,
    renderReportNavigation: syncReportNavigation,
    isPlatformProjectId,
    isFirstMeasureCompleteStatus,
    isFirstMeasureReturnedReportStatus,
    isCancelledStatus,
    isRejectedStatus,
    reportOrderStatus,
    reportOrderIsCancelled,
    reportOrderIsRejected,
    reportOrderKnownAssetUrls,
    primeMeasurementAssetCacheFromKnownUrls,
    reportOrderHasReadyAssets,
    reportOrderModelData,
    reportOrderIsCompleteLike,
    reportOrderIsActivelyPending,
    reportOrderPendingStage,
    firstMeasurementId,
    activeMeasurementProjectId,
    parseReportDate,
    reportOrderSubmittedAt,
    reportOrderIsStaleSubmitted,
    reportReleaseHoldIsActive,
    reportOrderReleaseHoldIsActive,
    reportOrderMeasurement,
    reportOrderExpediteKey,
    reportOrderIsExpedited,
    reportExpediteRefundInfo,
    reportExpediteRefundNoticeHtml,
    reportOrderDueEnd,
    reportOrderCustomerDeliveryText,
    formatMinutesDuration,
    formatCancelRemaining,
    reportOrderRemainingMinutes,
    reportOrderCancelState,
    clearCancellationCountdown,
    scheduleCancellationCountdown,
    refreshCancellationCountdown,
    pendingExpediteOptions,
    pendingExpeditePriceHtml,
    selectPendingReportExpedite,
    pendingReportHtml,
    reportCompletePlaceholderHtml,
    reportFileUnavailableHtml,
    ensureReportAssets,
    cancelledReportHtml,
    staleSubmittedReportHtml,
    normalizeProjectTypeLabel,
    reportOrderReorderType,
    customerRejectionCopy,
    normalizeOrderProjectType,
    reorderSourceProjectId,
    applyReorderPrefillState,
    rejectedReportHtml,
    reorderCurrentReportOrder,
    reorderCancelledReportOrder,
    reorderRejectedReportOrder,
    reorderRejectedExteriorReport,
    showRejectionWhy,
    reportFrameHtml,
    xmlDownloadFileName,
    xmlDownloadPanelHtml,
    downloadXmlModel,
    weatherApiUrl,
    weatherReportInfo,
    weatherReportStructureCount,
    weatherReportTotalPrice,
    weatherReportOrderButtonHtml,
    weatherReportPanelHtml,
    measurementReportSummaryEnabled,
    reportSummaryHtml,
    reportSummaryMetricRows,
    reportSummaryDeliveryInfo,
    ensureReportSummaryPane,
    clearWeatherReportPoll,
    markWeatherReportOrderedLocally,
    refreshWeatherReportState,
    scheduleWeatherReportPoll,
    checkWeatherReportStatus,
    orderWeatherReport,
    reportRequestProjectType,
    reportChangeRequests,
    reportRequestsAreSupportOnly,
    reportChangeRequestLabel,
    reportChangeRequestStatusText,
    reportChangesPanelHtml,
    ensureReportChangesPane,
    reportHasReturnedAssets,
    renderReportFollowupButton,
    reportRequestExistingPins,
    reportRequestNewPins,
    reportRequestStructureCount,
    syncReportRequestStructureCount,
    reportRequestChargeEstimate,
    reportRequestExpediteOptions,
    fitReportRequestMap,
    updateReportRequestModalDynamicUi,
    setupReportRequestMap,
    closeReportRequestModal,
    reportRequestModalTypeMeta,
    refreshReportRequestModal,
    openReportRequestModal,
    readReportRequestPhotos,
    mergeReportReworkResponse,
    submitReportReworkRequestAction,
    submitReportRequestModal,
    disposeInstantMeasurement,
    buildInstantMeasurementProject,
    renderInstantMeasurement,
    loadMeasurementAssets,
    setActiveMeasurementTab,
    selectInitialMeasurementTab,
    reportModelViewerEnabled,
    mergeReportManifestIntoActiveProject,
    snapshotReportExpediteState,
    restoreReportExpediteState,
    applyOptimisticReportExpedite,
    upgradePendingReportExpedite,
    cancelPendingReportOrder,
    renderMeasurementsPanel,
    cache: () => ({ measurementAssetCache, measurementAssetLoads }),
    context: () => ({ mounted: state.mounted, active: state.active, activeMeasurementTab }),
    activeTab: () => activeMeasurementTab
  };

  const definition = {
    id: 'project.measurements',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("measurements","m_fc81637c875032","Reports") ?? "Reports"),
    get label(){ return (globalThis.PlatformLanguage?.text("measurements","m_fc81637c875032","Reports") ?? "Reports"); },
    icon: 'fa-ruler-combined',
    order: 60,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    enabled: measurementsVisible,
    pending: (context = {}) => !!context.reportOrderPending,
    panelHtml,
    mount
  };

  api.singleton = true;
  api.definition = definition;
  Portal.modules = Portal.modules || {};
  Portal.modules.projectMeasurements = api;
  Portal.ProjectMeasurementsApp = api;
  window.Portal?.navigation?.registerHandler?.('project-report-view', {
    priority:600,
    apply:(route) => {
      if (!route.project || route.projectTab !== 'measurements' || !state.mounted) return;
      if (route.reportView) setActiveMeasurementTab(route.reportView, { updateRoute:false });
      else selectInitialMeasurementTab('standard', { model:true });
    }
  });

  runtime?.registerApp?.(definition);
});
