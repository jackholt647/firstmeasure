/* public/libraries/apps/scheduling/app.js
 * Dashboard tab: calendar plus branch-configurable appointment groups.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  if (!window.Portal) return;
  /* GP-564: one calendar, two tabs. The office Scheduling tab is the instance made at the end of this file; Crew's
   * Schedule tab (portal.crew_schedule, crew/app.js) makes its own with { crew:true } through
   * FirstMateScheduling.mountCrew: the same calendar, read-only, showing only the person's own assigned work as
   * /crew/me/projects returns it (the server checks crew.schedule.view and keeps it to their assignments). Crew mode
   * offers no creating, no waiting column or tray, no settings, no schedule filters and no Routing or Timeline.
   * The body below keeps its original indentation. */
  function createSchedulingApp(appOptions = {}){
  const crewMode = appOptions.crew === true;
  const SCHEDULE_TAB = crewMode ? 'crew_schedule' : 'scheduling';

  // The portal can load Scheduling directly, without the app-manifest bundles.
  const bookingScriptUrl = new URL('../../appointment-booking/booking.js?v=20261129-gp325', document.currentScript?.src || new URL('/libraries/apps/scheduling/app.js', location.href)).href;
  let bookingScriptLoading;
  async function openBookingWidget(){
    if (!window.FirstMateBooking) await (bookingScriptLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = bookingScriptUrl;
      script.onload = resolve;
      script.onerror = () => { bookingScriptLoading = null; script.remove(); reject(new Error('Could not load appointment booking.')); };
      document.head.append(script);
    }));
    return window.FirstMateBooking.open({orgId:orgId(), onBooked:() => scheduleLoad()});
  }

  const cfg = window.Portal.cfg || {};
  const { injectCSS, escapeHtml } = window.Portal.util;
  const portalShowToast = window.Portal.ui.showToast;
  // Scheduling toasts are compact (as wide as the rail at desktop widths), so
  // one waiting to be dismissed never covers grid cells or the placement
  // banner's Cancel.
  function showToast(title, message, ok = true){
    const options = ok && typeof ok === 'object' ? ok : { tone:ok === false ? 'error' : (ok === true || ok === undefined ? 'success' : ok) };
    return portalShowToast(title, message, { ...options, compact:true });
  }
  const SHOW_CALENDAR_STATS = false;
  const SHOW_CALENDAR_STAT_SUMMARIES = false;
  const ENABLE_CALENDAR_DISPLAY_SWITCH = false;

  let rootEl = null;
  let viewMode = 'week';
  let anchorDate = new Date();
  // "scope:YYYY-MM-DD" -> unassigned count from the last auto-route run, so
  // the pane can flag an overbooked day until a later run clears it.
  const routingOverbooked = {};
  let activeDayModal = null;
  let activeCrewSettingsModal = null;
  let pendingRouteDay = '';
  let loading = false;
  // False until the first data load settles: views and the waiting rail show
  // a loading state instead of a false "nothing here" empty state.
  let dataLoaded = false;
  // Unsaved edits of the open event editor. Edits never touch the live
  // collections until Save succeeds, so Cancel / outside click / a failed save
  // leave the calendar showing the stored event. { id, patch }
  let eventEditorDraft = null;
  let equipmentConflictMode = '';
  let lastDataRefreshAt = 0;
  let pendingGanttScrollDate = null;
  let schedulingConfig = null;
  let dashboardConfig = null;
  let branchProjectConfig = { title_mode:'all_contacts' };
  let users = [];
  let projects = [];
  let events = [];
  let allEvents = [];
  let floatingEvents = [];
  let collapsedGroups = {};
  let breakdownMode = 'user';
  let breakdownValue = 'all';
  let scheduleMode = 'sales';
  let showSalesSchedule = true;
  let showProductionSchedule = true;
  let showOtherSchedule = true;
  let showMaterialSchedule = true;
  let calendarDisplayMode = 'events';
  let mobileViewMenuOpen = false;
  let mobileMonthMenuOpen = false;
  let mobilePickerYear = new Date().getFullYear();
  let mobilePickerMonth = new Date().getMonth();
  let mobileTrayOpen = false;
  let mobileTrayClosing = false;
  let mobileTrayCloseTimer = null;
  let mobileScheduleMenuOpen = false;
  let mobileLayout = null;
  // GP-479: the person opened (true) or folded (false) the waiting column from the header; null follows
  // GP-354 (folded while nothing waits).
  let railChoice = null;
  // GP-539: the column slides out before the calendar takes its room.
  let railMoving = false;
  // The calendar range the Calendar button goes back to from Routing or Timeline.
  let lastCalendarView = 'week';
  // GP-354: the app's own width (px), measured from the page, not the window.
  let appWidth = 0;
  let appWidthObserver = null;
  let filterMenuOpen = false;
  let modeMenuOpen = false;
  let appointmentScheduleDraft = null;
  let appointmentScheduleProjectId = '';
  let appointmentScheduleEventId = '';
  let appointmentScheduleMenuEventId = '';
  let appointmentScheduleLiveTravel = true;
  let appointmentScheduleScrollLeft = null;
  let appointmentScheduleScrollTop = null;
  let salesRoutingScale = 'hourly';
  let productionRoutingScale = 'daily';
  let productionVehiclesVisible = false;
  let vehiclePlacementUnitId = '';
  let vehiclePlacementDraft = null;
  let productionLiveTravel = false;
  let ganttZoomPxPerDay = 0;
  let ganttGroupBy = 'project';
  let ganttCollapsedGroups = [];
  // Production detail filter inside Timeline; Sales/Production/Other come
  // from the shared header toggles like every other view.
  let ganttVisibleKinds = new Set(['labor', 'equipment', 'deliveries']);
  let ganttVisibleRange = null;
  // GP-645: Fit pressed in the header's zoom (the scale is the one Fit chose).
  let ganttFitActive = false;
  let ganttZoomPersistTimer = null;
  let schedulePrefsApplied = false;
  // GP-494: the link named the view / Show chips, or the person changed
  // view, chips or the waiting column since the tab opened; the account copy
  // read after load then leaves them alone.
  let routeNamedView = false;
  let routeNamedTypes = false;
  let scheduleStateTouched = false;
  let routeSpecifiedView = false;
  let defaultViewApplied = false;
  let mobileRoutingPane = 'sales';
  let scheduleScrollPositions = {};
  let scheduleScrollResetPending = false;
  let productionScheduleDraft = null;
  let productionScheduleBundleKey = '';
  let productionScheduleBundleDrafts = [];
  // Jobs whose items the person folded in the rail (shown by default, GP-516).
  const collapsedProductionBundles = new Set();
  const placementUndoStack = [];
  const placementRedoStack = [];
  let placementHistoryApplying = false;
  // One placement commit at a time (see runPlacementSave); the banner keeps
  // "Saving…" through re-renders while it runs.
  let placementSaveInFlight = false;
  let placementSavingShown = false;
  // GP-493: what the last render showed, so the banner and the selected rail
  // item animate in only when they first appear.
  let placementBannerEnterAt = { key:'', at:0 };
  let railSelectedEnterAt = { key:'', at:0 };
  let productionScheduleProjectId = '';
  let productionScheduleEventId = '';
  let materialScheduleDraft = null;
  let materialScheduleProjectId = '';
  let materialScheduleEventId = '';
  let focusedScheduleEventId = '';
  let pendingScheduleFocus = null;
  let assignmentMenuEventId = '';
  let assignmentMenuDocHandler = null;
  let expandedMonthDates = [];
  let eventDraftPopoverId = '';
  let eventEditorEventId = '';
  let eventDraftProjectQuery = '';
  let eventDraftDocHandler = null;
  let eventDraftKeyHandler = null;
  let eventDraftProjectUndo = null;
  let eventCustomerDetailsOpen = false;
  let eventEquipmentDetailsOpen = false;
  let workforceResources = [];
  let equipmentUnits = [];
  let equipmentTypes = [];
  let workforceTerminology = {};
  let workforceGroupKinds = [];
  let loadQueued = false;
  // A queued load is a background one only when every request for it was.
  let loadQueuedBackground = true;
  let loadTimer = null;
  // GP-400: what the screen shows (markup, data read, view), so a background
  // refresh changes only what changed (docs/architecture/incremental-refresh.md).
  let appliedSchedule = { html:'', data:'', view:'' };
  let loadedScheduleKey = '';
  // A background refresh that came while Scheduling was not on screen.
  let scheduleRefreshOwed = false;
  let lastLoadFailedAt = 0;
  // Projects / company calendar items that could not be fetched. Before the
  // first good load this is an error state with Retry; after it, the last
  // good data stays on screen with a "Couldn't refresh" notice.
  let scheduleLoadError = '';
  let scheduleRefreshFailedAt = 0;
  let quietRefreshTries = 0;
  let quietRefreshTimer = null;
  // "View only" explains a permission, it is not an error: neutral info toast.
  const VIEW_ONLY_TOAST = { tone:'info' };
  const eventRangeSaveVersions = new Map();
  const eventRangeSaveQueues = new Map();

  /* A transient layer (date/time picker, assignee menu, confirm dialog) that
   * sits above an editor owns the next outside gesture: it closes itself and
   * the editor underneath stays open. */
  function openTransientLayer(surface = null){
    if (document.querySelector('fm-date-time-picker')) return true;
    if (document.querySelector('.fm-dialog-backdrop')) return true;
    if (surface && !surface.classList?.contains('dash-assignee-popover') && document.querySelector('.dash-assignee-popover')) return true;
    return false;
  }
  function bindOutsidePointerDismiss(surface, onDismiss, insideNodes = []){
    let pointerStartedOutside = false;
    const isInside = (target) => !!target && (surface.contains(target) || target.closest?.('.fm-dialog-backdrop') || insideNodes.some((node) => node?.contains?.(target)));
    const pointerTarget = (event) => document.elementFromPoint?.(Number(event.clientX), Number(event.clientY)) || event.target;
    const onPointerDown = (event) => { pointerStartedOutside = !isInside(pointerTarget(event)) && !openTransientLayer(surface); };
    const onPointerUp = (event) => {
      const pointerEndedOutside = !isInside(pointerTarget(event));
      if (pointerStartedOutside && pointerEndedOutside) onDismiss(pointerTarget(event));
      pointerStartedOutside = false;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
    };
  }

  /* GP-354: the layout breakpoints follow the app's own width as well as the
   * window's. Each breakpoint keeps its window @media rule and gets a copy of
   * its rules under the matching data-dash-width token (syncAppWidth); :where()
   * adds no specificity, so the cascade is the same as the @media copy. The
   * rules are flat (no nested blocks). */
  function splitSelectorList(list){
    const selectors = []; let depth = 0, from = 0;
    for (let index = 0; index < list.length; index++) {
      const char = list[index];
      if (char === '(') depth++;
      else if (char === ')') depth--;
      else if (char === ',' && !depth) { selectors.push(list.slice(from, index)); from = index + 1; }
    }
    selectors.push(list.slice(from));
    return selectors.map((selector) => selector.trim()).filter(Boolean);
  }
  function mapCssSelectors(rules, map){
    return String(rules).replace(/\/\*[\s\S]*?\*\//g, '').replace(/([^{}]+)\{([^{}]*)\}/g, (match, selectors, body) => `${splitSelectorList(selectors).map(map).join(',')}{${body}}`);
  }
  function appWidthCss(token, media, rules){
    return `@media(${media}){${rules}}\n${mapCssSelectors(rules, (selector) => `:where([data-dash-width~="${token}"]) ${selector}`)}`;
  }
  // Wide-window rules the app's own phone layout must not get.
  function notPhoneCss(media, rules){
    return `@media(${media}){${mapCssSelectors(rules, (selector) => `${selector}:not(:where([data-dash-width~="phone"] *))`)}}`;
  }

  const css = `
    .dash-shell{height:100%;min-height:0;display:flex;flex-direction:column;background:#eef2f6;color:#101828}
    /* GP-479: the header is PlatformScheduleHeader's (schedule-header.js), shared with the project window's Schedule tab. */
    .dash-view-only-note{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;height:18px;padding:0 8px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;font-size:10.5px;font-weight:950;white-space:nowrap;cursor:default}
    .dash-view-only-note{font-family:inherit;line-height:1;cursor:help}
    .dash-view-only-note i{font-size:10.5px}
    .dash-view-only-note:focus-visible,.dash-mobile-view-only:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .dash-view-only-note{position:relative}
    body.dash-open{--fm-toast-compact-width:266px}body.dash-open.dash-schedule-mode{--fm-toast-compact-width:320px}
    .dash-refreshing{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;height:18px;color:#667085;font-size:10.5px;font-weight:850;white-space:nowrap;animation:dash-refreshing-in .2s ease 1.2s both}.dash-refreshing i{font-size:9.5px}
    @keyframes dash-refreshing-in{from{opacity:0}to{opacity:1}}
    /* Only the spinner shows (the text is for screen readers and the tooltip)
     * so the filter pills never lose width to it. */
    .dash-refreshing-text{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
    @media(pointer:coarse){.dash-view-only-note::after{content:"";position:absolute;inset:-8px -4px}}
    ${appWidthCss('narrow', 'max-width:1100px', `.psh-status:has(>.dash-filter-indicator) .dash-view-only-note{font-size:0;gap:0;padding:0 6px}`)}
    .dash-mobile-view-only{flex:0 0 auto;height:30px;display:inline-flex;align-items:center;gap:4px;padding:0 7px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;font:inherit;font-size:11px;font-weight:900;cursor:pointer}
    .dash-filter-indicator{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;height:18px;padding:0 3px 0 8px;border:1px solid rgba(var(--primary-rgb,217,48,37),.28);border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:950;white-space:nowrap}
    .dash-filter-indicator span{overflow:hidden;text-overflow:ellipsis}
    .dash-filter-indicator button{width:14px;height:14px;flex:0 0 auto;border:0;border-radius:999px;background:rgba(15,23,42,.08);color:inherit;display:inline-grid;place-items:center;cursor:pointer;font-size:10px;padding:0}
    .dash-loading-state{height:100%;min-height:220px;display:flex;align-items:center;justify-content:center;gap:10px;color:#667085;font-size:13px;font-weight:900;background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:14px}
    .dash-loading-rail{display:flex;align-items:center;gap:9px;padding:14px;border:1px dashed rgba(15,23,42,.14);border-radius:14px;background:#fff;color:#667085;font-size:12px;font-weight:900}
    .dash-empty-hint{flex:0 0 auto;margin:0 0 10px;padding:12px;border:1px dashed rgba(15,23,42,.16);border-radius:12px;background:#fff;color:#667085;font-size:12px;font-weight:850;line-height:1.4}
    .dash-load-error{height:100%;min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:20px;text-align:center;color:#475467;font-size:13px;font-weight:800;background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:14px}
    .dash-load-error>i{font-size:22px;color:#b54708}
    .dash-load-error strong{font-size:15px;font-weight:1000;color:#101828}
    .dash-refresh-notice{flex:0 0 auto;display:flex;align-items:center;gap:9px;margin:0 0 10px;padding:7px 8px 7px 12px;border:1px solid #fedf89;border-radius:12px;background:#fffaeb;color:#93370d;font-size:12px;font-weight:850;line-height:1.35}
    .dash-refresh-notice>span{flex:1 1 auto;min-width:0}
    .dash-load-retry{flex:0 0 auto;height:30px;display:inline-flex;align-items:center;gap:6px;padding:0 12px;border:1px solid rgba(15,23,42,.16);border-radius:10px;background:#fff;color:#344054;font-size:12px;font-weight:950;cursor:pointer}
    .dash-load-retry:hover:not(:disabled){border-color:rgba(15,23,42,.3);background:#f8fafc}
    .dash-load-retry:disabled{cursor:progress;opacity:.75}
    .dash-shell .prs-mobile-toolbar{display:none}
    ${appWidthCss('phone', 'max-width:720px', `.dash-shell .prs-mobile-toolbar{display:flex}`)}
    /* Month/year lists scroll on their own (and open centred on the current
     * choice) instead of the whole popover scrolling. */
    .dash-shell .prs-mobile-month-picker{height:min(280px,calc(100vh - 150px));grid-template-rows:minmax(0,1fr)}
    .dash-shell .prs-mobile-month-picker section{min-height:0}
    .dash-sub{margin:3px 0 0;font-size:12px;font-weight:800;color:#667085}
    .dash-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
    .dash-btn{height:36px;border:1px solid rgba(15,23,42,.12);border-radius:11px;background:#fff;color:#344054;padding:0 12px;font-weight:950;display:inline-flex;align-items:center;gap:7px;cursor:pointer}
    .dash-btn:hover{border-color:rgba(15,23,42,.24);background:#f8fafc}
    .dash-btn.active{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .dash-btn.segment{height:32px;border-radius:10px;padding:0 10px;font-size:12px}
    .dash-control-group{display:inline-flex;align-items:center;gap:3px;border:1px solid rgba(15,23,42,.10);background:#fff;border-radius:12px;padding:3px}
    .dash-control-label{font-size:10px;font-weight:1000;text-transform:uppercase;color:#667085;padding:0 7px}
    .dash-segmented{display:inline-flex;align-items:center;gap:2px;height:36px;box-sizing:border-box;border:1px solid rgba(15,23,42,.10);background:#fff;border-radius:12px;padding:3px}
    .dash-segmented>button{height:28px;border:0;border-radius:9px;background:transparent;color:#475467;padding:0 10px;font:inherit;font-size:12px;font-weight:950;display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}
    .dash-segmented>button i{font-size:11px}
    .dash-segmented>button:hover{background:#f2f4f7;color:#101828}
    .dash-segmented>button.active{background:rgba(var(--primary-rgb,217,48,37),.10);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-segmented>button:focus-visible,.dash-type-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    .dash-nav-group>button[data-dash-nav]{width:30px;padding:0;justify-content:center}
    .dash-segmented-label{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em;color:#98a2b3;padding:0 6px 0 5px}
    .dash-type-chips{display:inline-flex;align-items:center;gap:5px;height:36px;box-sizing:border-box;padding:0 3px 0 0}
    .dash-type-chips .dash-control-label{padding:0 2px 0 4px;color:#98a2b3;letter-spacing:.04em}
    .dash-type-chip{--dash-chip-color:#64748b;height:30px;border:1px solid rgba(15,23,42,.12);border-radius:999px;background:#fff;color:#667085;padding:0 11px 0 6px;font:inherit;font-size:12px;font-weight:950;display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}
    .dash-type-chip.sales{--dash-chip-color:#16a34a}
    .dash-type-chip.production{--dash-chip-color:#d97706}
    .dash-type-chip.other{--dash-chip-color:#64748b}
    .dash-type-chip-box{width:16px;height:16px;border-radius:5px;border:1.5px solid var(--dash-chip-color);box-sizing:border-box;display:grid;place-items:center;color:#fff;font-size:9px}
    .dash-type-chip-box i{opacity:0}
    .dash-type-chip:hover{border-color:rgba(15,23,42,.24);color:#344054}
    .dash-type-chip:disabled{opacity:.45;cursor:not-allowed}
    .dash-type-chip.active{color:#101828;border-color:color-mix(in srgb,var(--dash-chip-color) 45%,#fff);background:color-mix(in srgb,var(--dash-chip-color) 8%,#fff)}
    .dash-type-chip.active .dash-type-chip-box{background:var(--dash-chip-color)}
    .dash-type-chip.active .dash-type-chip-box i{opacity:1}
    /* Narrower desktops keep the toolbar on one row: Routing/Timeline become
     * icon buttons (named by their tooltip) and the chips tighten. */
    ${appWidthCss('compact', 'max-width:1320px', `
      .dash-segmented>button.has-icon .dash-view-label{display:none}
      .dash-segmented>button.has-icon{padding:0 9px}
      .dash-type-chips>.dash-control-label{display:none}
      .dash-type-chip{padding:0 9px 0 5px}
    `)}
    /* GP-479: the calendar fills the body edge to edge (no gutter); what waits to be placed is a column at the
     * right edge, opened and folded from the header (GP-354's folded rail took a grey column of its own). */
    .dash-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:0;padding:0;overflow:hidden;background:#fff}
    .dash-body.schedule-mode{grid-template-columns:minmax(0,1fr) 320px}
    .dash-body.rail-folded,.dash-body.schedule-mode.rail-folded{grid-template-columns:minmax(0,1fr)}
    .dash-right{padding:10px 10px 14px;border-left:1px solid rgba(15,23,42,.08);background:#f8fafc;box-sizing:border-box}
    .dash-left{padding:0}
    /* GP-733: opening or folding the waiting column moves one edge (toggleSchedulingRail animates .dash-body's grid
     * columns): the calendar takes or gives the room as the column, kept at its own width, slides at the right edge. */
    .dash-body.rail-moving>.dash-right{pointer-events:none}
    /* GP-354: the week and day grids fit the calendar's column at every
     * desktop width (the shared view's 920px minimum is for wide hosts), so
     * the calendar never scrolls sideways; narrower apps get the phone layout. */
    #dashEventCalendarView{--prs-day-min:64px}
    #dashEventCalendarView .prs-time-grid,#dashEventCalendarView .prs-all-day-grid{min-width:0}
    .dash-left,.dash-right{min-height:0;overflow:auto}
    .dash-body.schedule-mode .dash-right{overflow:hidden}
    .dash-body.schedule-mode .dash-right>.dash-groups{height:100%;min-height:0}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-rail-title{flex:0 0 auto}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group{display:flex;flex:0 1 auto;min-height:min(118px,100%);flex-direction:column}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group.empty{flex:0 0 auto}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group.empty,.dash-body.schedule-mode .dash-right>.dash-groups>.dash-group:has(>.dash-rail-loading){min-height:0}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group:has(>.dash-group-head[aria-expanded="false"]){flex:0 0 auto;min-height:0}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-vehicle-bank{flex:0 1 auto;min-height:min(96px,100%);overflow-y:auto;overscroll-behavior:contain}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group.empty>.dash-group-body{flex:0 0 auto;overflow:visible}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group.empty>.dash-group-body>.dash-empty{padding:2px 0 10px!important;font-size:12px}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group>.dash-group-head{flex:0 0 auto}
    .dash-body.schedule-mode .dash-right>.dash-groups>.dash-group>.dash-group-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
    .dash-body.events-mode .dash-left{display:flex;flex-direction:column;overflow:hidden}
    .dash-body.events-mode .dash-stats-row{flex:0 0 auto}
    .dash-body.schedule-mode .dash-left{display:flex;flex-direction:column;overflow:hidden}
    .dash-body.schedule-mode .dash-stats-row{flex:0 0 auto}
    .dash-stats-row{--dash-mode-col:50px;--dash-filter-col:170px;--dash-stat-gap:8px;--dash-stat-count:5;--dash-filter-cols:6;display:grid;grid-template-columns:var(--dash-mode-col) minmax(126px,var(--dash-filter-col)) repeat(var(--dash-stat-count),minmax(92px,1fr));gap:var(--dash-stat-gap);margin-bottom:12px;align-items:stretch;position:relative}
    .dash-filter-card{display:contents}
    .dash-mode-wrap,.dash-value-wrap{position:relative;min-width:0}
    .dash-mode-btn{width:100%;aspect-ratio:1/1;border:1px solid rgba(15,23,42,.10);border-radius:14px;background:#fff;color:#344054;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:15px}
    .dash-mode-btn:hover,.dash-filter-select:hover{border-color:rgba(15,23,42,.22);background:#f8fafc}
    .dash-mode-menu{position:absolute;left:0;top:calc(100% + 8px);width:180px;background:#fff;border:1px solid rgba(15,23,42,.10);border-radius:14px;box-shadow:0 20px 50px rgba(15,23,42,.16);z-index:35;padding:6px}
    .dash-mode-option{width:100%;height:36px;border:0;border-radius:10px;background:transparent;color:#344054;display:flex;align-items:center;gap:10px;padding:0 10px;font-size:12px;font-weight:1000;cursor:pointer;text-align:left}
    .dash-mode-option i{width:16px;text-align:center;color:var(--primary-readable,var(--primary,#d93025))}
    .dash-mode-option:hover{background:#f8fafc}
    .dash-mode-option.active{background:rgba(var(--primary-rgb),.08);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-filter-select{height:100%;min-height:58px;width:100%;border:1px solid rgba(15,23,42,.12);border-radius:14px;background:#fff;color:#101828;font-size:12px;font-weight:1000;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;cursor:pointer;min-width:0}
    .dash-filter-select span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-filter-menu{position:absolute;left:calc(var(--dash-mode-col) + var(--dash-stat-gap));top:calc(100% + 8px);right:0;max-height:360px;overflow:auto;background:#fff;border:1px solid rgba(15,23,42,.10);border-radius:16px;box-shadow:0 24px 70px rgba(15,23,42,.18);z-index:30;padding:8px 0}
    .dash-filter-table{display:grid;gap:2px;min-width:640px}
    .dash-filter-row{display:grid;grid-template-columns:repeat(var(--dash-filter-cols),minmax(0,1fr));gap:var(--dash-stat-gap);align-items:center;padding:9px 0;border-radius:11px;border:0;background:transparent;color:#344054;text-align:left;font:inherit;cursor:pointer}
    .dash-filter-row.header{cursor:default;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em}
    .dash-filter-row:not(.header):hover{background:#f8fafc}
    .dash-filter-row.active{background:rgba(var(--primary-rgb),.08);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-filter-statcell{min-width:0;display:flex;align-items:center;justify-content:center;gap:8px;padding:0 12px}
    .dash-filter-statcell:first-child{justify-content:flex-start}
    .dash-filter-name{font-weight:1000;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-filter-name i{width:16px;text-align:center;margin-right:8px;color:var(--primary-readable,var(--primary,#d93025));flex-shrink:0}
    .dash-filter-cell{font-size:12px;font-weight:950;text-align:center;white-space:nowrap;margin:0 auto}
    .dash-stats{display:contents}
    .dash-stat{border:1px solid rgba(15,23,42,.08);border-radius:14px;background:#fff;padding:9px 10px;display:flex;align-items:center;gap:9px;min-width:0;height:58px;box-sizing:border-box}
    .dash-stat i{width:28px;height:28px;border-radius:10px;background:rgba(var(--primary-rgb),.09);color:var(--primary-readable,var(--primary,#d93025));display:flex;align-items:center;justify-content:center;font-size:12px;flex-shrink:0}
    .dash-stat>div{min-width:0}
    .dash-stat small{display:block;font-size:10px;font-weight:1000;color:#667085;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-stat strong{display:block;font-size:16px;font-weight:1000;color:#101828;line-height:1.1;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-card{background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;overflow:hidden}
    .dash-schedule-card{flex:1;min-height:0;box-sizing:border-box;display:flex;flex-direction:column;background:transparent;border:0;border-radius:0;overflow:hidden}
    .dash-schedule-view{flex:1;min-height:0;min-width:0;overflow:hidden}
    .dash-schedule-split{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;justify-content:flex-start;gap:0;overflow:hidden}
    .dash-schedule-pane{min-height:0;min-width:0;display:flex;flex:0 1 auto;flex-direction:column;overflow:hidden;box-sizing:border-box}
    .dash-schedule-pane-title{flex:0 0 auto;min-height:30px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em;color:#667085;padding:10px 12px 8px;box-sizing:border-box;flex-wrap:wrap;row-gap:6px}
    /* GP-637: panes in the Routing split are divided by a rule, and their lane labels line up with the pane title. */
    .dash-schedule-split>.dash-schedule-pane+.dash-schedule-pane{border-top:1px solid rgba(15,23,42,.10)}
    .dash-schedule-split:not(.mobile-routing) :is(.prs-resource-corner,.prs-resource-label,.psv-person){padding-left:12px}
    .dash-schedule-pane-heading{display:flex;align-items:baseline;gap:8px;min-width:0}
    .dash-routing-date{color:#101828;font-size:12px;font-weight:1000;letter-spacing:0;text-transform:none;white-space:nowrap}
    .dash-routing-scale{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid rgba(15,23,42,.10);border-radius:9px;background:#fff;text-transform:none;letter-spacing:0}
    .dash-routing-pane-controls{display:inline-flex;align-items:center;gap:8px}
    .dash-routing-flag{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:1000;letter-spacing:.02em;text-transform:uppercase;white-space:nowrap}
    .dash-routing-flag.conflict{background:#fee2e2;color:#b42318;border:1px solid #fca5a5}
    .dash-routing-flag.overbooked{background:#fef3c7;color:#92400e;border:1px solid #fcd34d}
    .dash-routing-travel{height:26px;border:1px solid rgba(15,23,42,.10);border-radius:9px;background:#fff;color:#667085;padding:0 9px;display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:10px;font-weight:1000;text-transform:none;letter-spacing:0;cursor:pointer}
    .dash-routing-travel:hover{background:#f8fafc}
    .dash-routing-travel.active{border-color:rgba(var(--primary-rgb,217,48,37),.35);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-gantt-view{display:flex;flex-direction:column;min-height:0}
    .dash-gantt-view .psv-gantt-wrap{flex:1;min-height:0}
    .dash-routing-scale button{height:24px;padding:0 8px;border:0;border-radius:7px;background:transparent;color:#667085;font:inherit;font-size:10px;cursor:pointer}
    .dash-routing-scale button.active{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .dash-schedule-view .psv-wrap,.dash-schedule-view .prs-wrap{min-height:0;min-width:0}
    .dash-schedule-view .psv-grid,.dash-schedule-view .prs-resource-grid,.dash-schedule-view .prs-resource-time-grid{min-height:0}
    .dash-schedule-view .psv-surface,.dash-schedule-view .prs-resource-scroll{min-width:0}
    .dash-schedule-view .prs-work-chip.focused{box-shadow:0 0 0 3px rgba(var(--primary-rgb),.24),0 12px 26px rgba(15,23,42,.18);z-index:30}
    .dash-week{display:grid;grid-template-columns:58px repeat(7,minmax(82px,1fr));width:100%;min-width:0}
    .dash-week-head,.dash-time-head{min-height:92px;border-bottom:1px solid rgba(15,23,42,.08);display:flex;align-items:stretch;justify-content:center;background:#fff;min-width:0}
    .dash-day-head{display:flex;flex-direction:column;text-align:center;padding:8px 6px;min-width:0;width:100%}
    .dash-day-head-title{font-size:12px;font-weight:1000;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-bottom:7px;border-bottom:1px solid rgba(15,23,42,.10)}
    .dash-head-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;margin-top:7px;min-width:0}
    .dash-head-stat{display:flex;align-items:center;justify-content:center;gap:5px;font-size:10px;font-weight:1000;color:#475467;min-width:0;padding:2px 3px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-left:1px solid rgba(15,23,42,.10)}
    .dash-head-stat:nth-child(2n+1){border-left:0}
    .dash-head-stat i{font-size:10px;color:var(--primary-readable,var(--primary,#d93025));flex-shrink:0}
    .dash-head-stat span{min-width:0;overflow:hidden;text-overflow:ellipsis}
    .dash-time-cell{height:72px;border-right:1px solid rgba(15,23,42,.08);border-bottom:1px solid rgba(15,23,42,.06);font-size:11px;font-weight:900;color:#98a2b3;display:flex;align-items:flex-start;justify-content:center;padding-top:7px;background:#fff}
    .dash-day-cell{height:72px;border-right:1px solid rgba(15,23,42,.06);border-bottom:1px solid rgba(15,23,42,.06);position:relative;background:#fff;overflow:visible}
    .dash-day-cell:nth-child(8n){border-right:0}
    .dash-event{position:absolute;left:5px;right:5px;z-index:8;border-radius:10px;background:#e0ecff;border-left:4px solid #2563eb;color:#1e3a8a;padding:5px 7px;font-size:11px;font-weight:900;line-height:1.22;overflow:hidden;cursor:pointer;box-shadow:0 8px 16px rgba(37,99,235,.12);box-sizing:border-box}
    .dash-event-title,.dash-event-assigned,.dash-event-address{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-event-assigned{color:#344054;font-weight:900;margin-top:2px}
    .dash-event-address{color:#667085;font-weight:800;margin-top:2px}
    .dash-month{display:grid;grid-template-columns:54px repeat(7,minmax(78px,1fr));width:100%;min-width:0}
    .dash-month.no-stats{grid-template-columns:repeat(7,minmax(78px,1fr))}
    .dash-month-head,.dash-week-stat-head{height:38px;display:flex;align-items:center;justify-content:center;border-bottom:1px solid rgba(15,23,42,.08);font-size:12px;font-weight:1000;color:#667085;background:#fff}
    .dash-week-stat{min-height:122px;border-right:1px solid rgba(15,23,42,.08);border-bottom:1px solid rgba(15,23,42,.06);background:#fbfcfe;padding:8px 4px;display:flex;flex-direction:column;justify-content:center;gap:7px;min-width:0}
    .dash-mini-stat{display:flex;align-items:center;justify-content:center;gap:5px;font-size:11px;font-weight:1000;color:#344054;position:relative}
    .dash-mini-stat i{font-size:10px;color:var(--primary-readable,var(--primary,#d93025))}
    .dash-month-day{min-height:122px;border-right:1px solid rgba(15,23,42,.06);border-bottom:1px solid rgba(15,23,42,.06);padding:8px;background:#fff;position:relative;cursor:pointer}
    .dash-month-day:nth-child(8n){border-right:0}
    .dash-month-day.muted{background:#f8fafc;cursor:default}
    .dash-month-num{font-size:12px;font-weight:1000;color:#344054;margin-bottom:8px}
    .dash-month-day.muted .dash-month-num{color:#c0c7d1}
    .dash-day-stats{display:grid;gap:5px}
    .dash-day-stat{display:flex;align-items:center;justify-content:space-between;gap:5px;font-size:10px;font-weight:900;color:#475467;min-width:0}
    .dash-day-stat span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .dash-day-stat b{font-weight:1000;color:#101828}
    .dash-future-count{position:absolute;right:9px;bottom:8px;color:var(--primary-readable,var(--primary,#d93025));font-size:12px;font-weight:1000}
    .dash-day-events{display:grid;gap:4px;min-width:0}
    .dash-month-event{height:22px;border-radius:7px;background:#e0ecff;color:#1e3a8a;border-left:3px solid #2563eb;padding:3px 6px;font-size:10px;font-weight:950;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box}
    .dash-month-more{font-size:10px;font-weight:1000;color:var(--primary-readable,var(--primary,#d93025));padding:1px 2px}
    .dash-day-list{display:grid;gap:10px}
    .dash-list-event{border:1px solid rgba(15,23,42,.08);border-radius:16px;background:#fff;padding:14px;display:grid;grid-template-columns:96px 1fr auto;gap:14px;align-items:center;cursor:pointer}
    .dash-list-time{font-size:12px;font-weight:1000;color:#1d4ed8}
    .dash-day-list .dash-list-event{width:100%;box-sizing:border-box;min-width:0;text-align:left;font:inherit;color:inherit;padding:12px 14px;grid-template-columns:132px minmax(0,1fr) auto}
    @media(max-width:640px){.dash-day-list .dash-list-event{grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;padding:10px 12px}.dash-day-list .dash-list-time{grid-column:1 / -1}.dash-day-list .dash-list-title,.dash-day-list .dash-list-meta{overflow-wrap:anywhere}}.dash-day-list .dash-list-event:hover,.dash-day-list .dash-list-event:focus-visible{border-color:rgba(var(--primary-rgb,217,48,37),.35);background:#fcfcfd;outline:none}.dash-day-list .dash-list-title,.dash-day-list .dash-list-meta{display:block}
    .dash-schedule-view .prs-month .prs-day-num{cursor:pointer;position:relative;z-index:12;border-radius:999px}.dash-schedule-view .prs-month .prs-day-num:hover{text-decoration:underline}.dash-schedule-view .prs-month .prs-day-num:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    .dash-list-title{font-size:14px;font-weight:1000;color:#101828}
    .dash-list-meta{font-size:12px;font-weight:800;color:#667085;margin-top:2px}
    .dash-empty{border:1px dashed rgba(15,23,42,.18);border-radius:18px;background:#fff;padding:24px;text-align:center;color:#667085;font-weight:850}
    .dash-groups{display:flex;flex-direction:column;gap:12px}
    .dash-rail-title{font-size:12px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em;color:#667085;padding:2px 4px 0}
    .dash-group{background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:16px;overflow:hidden}
    .dash-group-head{width:100%;border:0;background:#fff;padding:13px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;color:#101828}
    .dash-group-head strong{font-size:13px;font-weight:1000}
    .dash-group-head span{font-size:11px;font-weight:1000;color:#667085}
    .dash-group-body{padding:0 14px 12px;display:grid;gap:8px;align-content:start}
    .dash-group.collapsed .dash-group-body{display:none}
    .dash-appt-tile{border:0;background:transparent;width:100%;padding:11px 0;border-top:1px solid rgba(15,23,42,.07);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px 12px;text-align:left;cursor:pointer;align-items:center}
    .dash-appt-tile.selected{position:relative;color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb),.07);border-radius:12px;padding-left:10px;padding-right:10px}
    .dash-appt-tile.selected:before{content:"";position:absolute;left:0;top:9px;bottom:9px;width:3px;border-radius:999px;background:var(--primary,#d93025)}
    .dash-appt-tile.selected .dash-appt-title{color:var(--primary-readable,var(--primary,#d93025))}
    .dash-appt-tile.selected .dash-appt-sales,.dash-appt-tile.selected .dash-appt-address{color:#344054}
    .dash-appt-tile.selected .dash-appt-title,.dash-appt-tile.selected .dash-appt-address{white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .dash-appt-tile.selected .dash-stage-pill{background:rgba(var(--primary-rgb),.14);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-appt-tile.selected:not(.project-only):not(.has-action) .dash-appt-title,.dash-appt-tile.selected:not(.project-only):not(.has-action) .dash-appt-sales{grid-column:1/-1;max-width:none;justify-self:stretch}
    .dash-appt-tile.selected:not(.project-only):not(.has-action) .dash-stage-pill{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;justify-self:end}
    .dash-appt-tile.unscheduled{border-top-style:dashed;background:linear-gradient(90deg,rgba(15,23,42,.022),transparent 70%)}
    .dash-appt-tile.unscheduled .dash-appt-title{font-style:italic}
    .dash-appt-tile.unscheduled .dash-stage-pill{background:#f2f4f7;color:#667085;border:1px dashed #98a2b3}
    .dash-appt-tile.missing-address{background:#fff8e8;border-color:#f5c76d}
    .dash-appt-tile.missing-address.selected{background:#fff3d6}
    .dash-missing-address-label{display:inline-flex;align-items:center;gap:4px;width:max-content;max-width:100%;padding:2px 6px;border:1px solid #eaaa35;border-radius:999px;background:#fff1c2;color:#8a4b08;font-size:10px;font-weight:900;font-style:normal;line-height:1.25}
    .dash-appt-tile.has-action{grid-template-columns:minmax(0,1fr) auto 26px;gap:4px 10px;padding:8px 0}
    .dash-appt-tile.has-action.selected{padding-left:10px;padding-right:10px}
    .dash-appt-tile.has-action .dash-appt-sales{grid-column:2/3;justify-self:end;text-align:right;max-width:92px}
    .dash-appt-tile.has-action .dash-appt-address{grid-column:1/3}
    .dash-appt-tile.project-only{grid-template-columns:minmax(0,1fr) auto}
    .dash-appt-tile.material{position:relative;padding-left:10px;border-left:4px solid #f97316}
    .dash-appt-tile.material.unordered{border-left-style:dashed;background:#fffaf5}
    .dash-appt-tile.material.ordered{background:#f0fdf4}
    .dash-appt-tile.unconfirmed{position:relative;padding-left:10px;border-left:3px dashed #f59e0b}
    .dash-appt-tile.confirmation-declined{position:relative;padding-left:10px;border-left:3px dashed #dc2626}
    .dash-appt-confirm-marker{margin-right:5px;font-size:9.5px;color:#b45309}
    .dash-appt-confirm-marker.bad{color:#b42318}
    .dash-event-status-pill.confirm-warn{background:#fef3c7;color:#b45309}
    .dash-event-status-pill.confirm-good{background:#dcfce7;color:#15803d}
    .dash-event-status-pill.confirm-bad{background:#fee4e2;color:#b42318}
    .dash-event-confirm-panel{display:grid;gap:9px;padding:11px;border:1px solid rgba(15,23,42,.10);border-radius:11px;background:#f8fafc}
    .dash-event-confirm-status{display:flex;align-items:center;gap:6px;font-size:10.5px;font-weight:950;line-height:1.35}
    .dash-event-confirm-status.warn{color:#b45309}
    .dash-event-confirm-status.good{color:#15803d}
    .dash-event-confirm-status.bad{color:#b42318}
    .dash-event-confirm-options{display:none;gap:9px;padding-top:9px;border-top:1px solid rgba(15,23,42,.08)}
    .dash-event-confirm-options.open{display:grid}
    .dash-event-confirm-channels{display:flex;flex-wrap:wrap;gap:10px}.dash-event-confirm-channels .dash-event-customer-option,.dash-event-confirm-channels .dash-event-customer-option:first-child{margin-top:0;align-items:center}
    .dash-event-confirm-detail{display:flex;flex-wrap:wrap;gap:9px}
    .dash-event-confirm-field{display:grid;gap:4px;color:#667085;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}
    .dash-event-confirm-field select,.dash-event-confirm-field input{height:32px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#344054;padding:0 8px;font-size:11.5px;font-weight:900;text-transform:none;letter-spacing:0}
    .dash-reschedule-review{display:grid;gap:9px;padding:11px;border:1px solid #f5c26b;border-radius:10px;background:#fffbeb;color:#7a4b06}.dash-reschedule-review>div:first-child{display:grid;gap:3px}.dash-reschedule-review strong{font-size:12px}.dash-reschedule-review small{font-size:10.5px;line-height:1.45}.dash-reschedule-review>div:last-child{display:flex;justify-content:flex-end;gap:7px}.dash-reschedule-review button{border:1px solid #d9b36c;border-radius:8px;background:#fff;color:#7a4b06;padding:7px 10px;font:900 10px/1 inherit;cursor:pointer}.dash-reschedule-review button.approve{border-color:#1f8a57;background:#1f8a57;color:#fff}.dash-reschedule-review button:disabled{opacity:.55;cursor:wait}
    .dash-schedule-pile{border-top:1px dashed rgba(15,23,42,.18);padding:0 0 8px}
    .dash-schedule-pile>.dash-appt-tile{border-top:0}
    .dash-schedule-pile.selected{margin:4px -6px 0;padding:0 6px 8px;border-radius:12px;background:rgba(var(--primary-rgb),.055)}
    .dash-bundle-items{display:grid;gap:3px;margin:-3px 8px 0 16px;padding-left:10px;border-left:2px solid rgba(15,23,42,.10)}
    .dash-bundle-summary{width:calc(100% - 24px);height:28px;margin:-3px 8px 2px 16px;padding:0 7px;border:0;border-radius:8px;background:transparent;color:#667085;display:flex;align-items:center;gap:7px;text-align:left;font-size:11px;font-weight:950;cursor:pointer}
    .dash-bundle-summary:hover{background:#f8fafc;color:#344054}.dash-bundle-summary i{width:12px;text-align:center}
    .dash-bundle-item{height:27px;border:0;border-radius:8px;background:transparent;color:#475467;padding:0 7px;display:flex;align-items:center;gap:7px;text-align:left;font-size:11px;font-weight:900;cursor:pointer;min-width:0}
    .dash-bundle-item:hover,.dash-bundle-item.selected{background:rgba(var(--primary-rgb),.08);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-bundle-item span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-bundle-item{height:auto;min-height:27px;padding-top:4px;padding-bottom:4px}.dash-bundle-item>span:not(.dash-bundle-item-pill){white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.3}
    .dash-bundle-item-row{display:flex;align-items:center;gap:4px;min-width:0}.dash-bundle-item-row>.dash-bundle-item{flex:1 1 auto}
    .dash-bundle-item-pill{margin-left:auto;flex:0 0 auto;border-radius:999px;padding:2px 6px;background:#f2f4f7;color:#667085;font-size:9.5px;font-weight:1000}.dash-bundle-item-pill.ordered{background:#dcfce7;color:#15803d}
    .dash-bundle-child-cancel{width:22px;height:22px;flex:0 0 22px;border:0;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:rgba(15,23,42,.07);color:#667085;cursor:pointer}
    .dash-bundle-cancel{width:22px;height:22px;border:0;border-radius:7px;background:rgba(15,23,42,.06);color:#667085;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
    .dash-bundle-cancel:hover,.dash-bundle-child-cancel:hover{background:#fee4e2;color:#b42318}
    .dash-schedule-pile{position:relative}.dash-schedule-pile>.dash-bundle-cancel{position:absolute;top:10px;right:10px;z-index:1}.dash-bundle-cancel-slot{width:22px;height:22px;justify-self:end}
    /* GP-516: the rail reads like the project window's "to place" column: plain section heads, each item a chip
     * (the top one names its project on a second line, no card around it), the days it runs as a menu beside it
     * and the work under a job on branches. States are the primary colour: waiting is light with a dashed edge,
     * the item being placed is solid, and what is placed along with it is light with a solid edge. */
    .dash-groups{--dash-wait-c:var(--primary,#d93025);--dash-wait-ink:var(--primary-readable,var(--primary,#d93025));--dash-wait-light:color-mix(in srgb,var(--dash-wait-c) 9%,#fff);--dash-wait-mid:color-mix(in srgb,var(--dash-wait-c) 16%,#fff);--dash-wait-edge:color-mix(in srgb,var(--dash-wait-c) 55%,#fff)}
    .dash-groups>.dash-group{background:transparent;border:0;border-radius:0;overflow:visible}
    .dash-groups>.dash-group>.dash-group-head{padding:6px 4px;background:transparent;border-top:1px solid rgba(15,23,42,.08)}
    .dash-groups>.dash-group:first-of-type>.dash-group-head{border-top:0}
    .dash-groups>.dash-group>.dash-group-head strong{color:#667085;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase}
    .dash-groups>.dash-group>.dash-group-head>span{display:inline-flex;align-items:center;gap:6px;font-size:10.5px;font-weight:700}
    .dash-groups>.dash-group>.dash-group-body{padding:0 0 8px;gap:8px}
    .dash-groups>.dash-group.empty>.dash-group-body>.dash-empty{padding:2px 4px 10px!important;border:0;background:transparent;color:#667085;font-size:12px;font-weight:600;text-align:left}
    .dash-wait-pile,.dash-wait-pile.selected{position:relative;display:grid;grid-template-columns:16px minmax(0,1fr);align-items:start;gap:4px 0;margin:0;padding:0;border:0;border-radius:0;background:transparent}
    .dash-wait-pile>*{grid-column:1/-1;min-width:0}
    .dash-wait-pile>.dash-wait-branch{grid-column:1;width:8px;height:13px;margin:0 0 0 7px;border-left:2px solid var(--dash-wait-edge);border-bottom:2px solid var(--dash-wait-edge);border-bottom-left-radius:4px}
    .dash-wait-pile>.dash-wait-branch+.dash-wait-entry{grid-column:2}
    .dash-wait-entry{display:flex;align-items:stretch;width:100%;min-width:0}
    .dash-wait-item,.dash-wait-item.dash-bundle-item{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;height:30px;min-height:0;padding:0 9px;border:1px dashed var(--dash-wait-edge);border-radius:9px;background:var(--dash-wait-light);color:var(--dash-wait-ink);font:inherit;font-size:11.5px;font-weight:900;text-align:left;cursor:pointer;touch-action:pan-y;-webkit-user-select:none;user-select:none}
    .dash-wait-item>span:not(.dash-wait-tag):not(.dash-bundle-item-pill):not(.dash-wait-text){flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
    .dash-wait-item>i{flex:0 0 auto;width:13px;text-align:center}
    .dash-wait-item:hover,.dash-wait-item.dash-bundle-item:hover{border-style:solid;border-color:var(--dash-wait-c);background:var(--dash-wait-mid);color:var(--dash-wait-ink)}
    .dash-wait-item:focus{outline:none}.dash-wait-item:focus-visible{outline:2px solid var(--dash-wait-c);outline-offset:1px}
    .dash-wait-item.is-top{height:auto;min-height:40px;padding:5px 9px}
    .dash-wait-item.is-job{font-weight:950}
    .dash-wait-item.is-child,.dash-wait-item.is-child.dash-bundle-item{height:26px;padding:0 8px;gap:5px;background:#fff;font-size:10.5px;font-weight:850}
    .dash-wait-item.is-along,.dash-wait-item.is-along:hover,.dash-wait-item.is-child.is-along{border:1px solid var(--dash-wait-c);background:var(--dash-wait-mid);color:var(--dash-wait-ink)}
    .dash-wait-item.is-active,.dash-wait-item.is-active:hover,.dash-wait-item.is-child.is-active{border:1px solid var(--dash-wait-c);background:var(--dash-wait-c);color:var(--on-primary,#fff)}
    .dash-wait-item.has-days{border-top-right-radius:0;border-bottom-right-radius:0}
    .dash-wait-item.missing-address.is-waiting{border-color:#eaaa35;background:#fff8e8}
    .dash-wait-text{flex:1 1 auto;display:grid;gap:1px;min-width:0}
    .dash-wait-text>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-wait-sub{color:#667085;font-size:10.5px;font-weight:700}
    .dash-wait-item.is-active .dash-wait-sub{color:inherit;opacity:.85}
    .dash-wait-days{flex:0 0 auto;display:inline-flex;align-items:center;margin-left:-1px;padding:0 8px 0 7px;border:1px dashed var(--dash-wait-edge);border-left-style:solid;border-radius:0 9px 9px 0;background:var(--dash-wait-light);color:var(--dash-wait-ink);font:inherit;font-size:10.5px;font-weight:850;white-space:nowrap;cursor:pointer}
    .dash-wait-days.is-child{background:#fff}
    .dash-wait-days:hover,.dash-wait-days[aria-expanded="true"]{border-style:solid;border-color:var(--dash-wait-c);background:var(--dash-wait-mid)}
    .dash-wait-days:focus-visible{outline:2px solid var(--dash-wait-c);outline-offset:1px}
    .dash-wait-days.is-along{border:1px solid var(--dash-wait-c);background:var(--dash-wait-mid)}
    .dash-wait-days.is-active,.dash-wait-days.is-active:hover{border:1px solid var(--dash-wait-c);border-left-color:rgba(255,255,255,.45);background:var(--dash-wait-c);color:var(--on-primary,#fff)}
    .dash-wait-days.readonly{cursor:default}
    .dash-wait-fold{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:24px;margin-left:4px;padding:0 5px;border:0;border-radius:8px;background:transparent;color:var(--dash-wait-ink);font:inherit;font-size:10px;font-weight:900;cursor:pointer}
    .dash-wait-fold:hover{background:var(--dash-wait-light)}
    .dash-wait-fold:focus-visible{outline:2px solid var(--dash-wait-c);outline-offset:1px}
    .dash-wait-entry>:is(.dash-bundle-cancel,.dash-bundle-child-cancel){position:static;flex:0 0 22px;align-self:center;margin-left:5px}
    .dash-wait-item .dash-wait-tag,.dash-wait-item .dash-bundle-item-pill{flex:0 0 auto;margin-left:auto;padding:2px 7px;border:1px dashed var(--dash-wait-edge);border-radius:999px;background:#fff;color:var(--dash-wait-ink);font-size:10px;font-weight:800;font-style:normal}
    .dash-wait-item .dash-wait-tag.ordered,.dash-wait-item .dash-bundle-item-pill.ordered{border:0;background:#dcfce7;color:#15803d}
    .dash-wait-item.is-active :is(.dash-wait-tag,.dash-bundle-item-pill){border-color:rgba(255,255,255,.5);background:rgba(255,255,255,.16);color:inherit}
    .dash-rail-drag-ghost{position:fixed;left:0;top:0;z-index:2147483400;max-width:220px;padding:6px 12px;border-radius:12px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:12px;font-weight:900;box-shadow:0 10px 28px rgba(15,23,42,.28);pointer-events:none;white-space:nowrap}
    .dash-rail-drag-ghost>span{display:block;max-width:196px;overflow:hidden;text-overflow:ellipsis}
    html.dash-rail-dragging,html.dash-rail-dragging *{cursor:grabbing!important;-webkit-user-select:none!important;user-select:none!important}
    .dash-group-head .fa-chevron-up,.dash-group-head .fa-chevron-down{margin-left:6px;font-size:9px}
    .dash-group-head[aria-expanded="false"]+.dash-group-body{display:none}
    .dash-group-head:focus-visible,.dash-appt-tile:focus-visible,.dash-bundle-item:focus-visible,.dash-bundle-summary:focus-visible,.dash-bundle-cancel:focus-visible,.dash-bundle-child-cancel:focus-visible,.dash-vehicle-bank-item:focus-visible,.dash-placement-cancel:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
    .dash-appt-draft-time{color:var(--primary-readable,var(--primary,#d93025))}
    .dash-rail-loading,.dash-schedule-loading{display:flex;align-items:center;justify-content:center;gap:9px;min-height:120px;border:1px dashed rgba(15,23,42,.14);border-radius:14px;background:#fff;color:#667085;font-size:12px;font-weight:900}
    .dash-placement-banner{flex:0 0 auto;display:flex;align-items:center;gap:10px;margin:0 0 8px;padding:7px 8px 7px 12px;border:1px solid rgba(var(--primary-rgb,217,48,37),.28);border-radius:11px;background:rgba(var(--primary-rgb,217,48,37),.06);color:#344054;font-size:12px;font-weight:850;line-height:1.35}
    .dash-placement-banner>i{color:var(--primary-readable,var(--primary,#d93025))}.dash-placement-banner>span{flex:1;min-width:0}.dash-placement-banner strong{color:#101828;font-weight:1000}
    .dash-placement-banner.past{border-color:#f5c26b;background:#fffbeb}.dash-placement-banner-warn{color:#b45309;font-weight:950;white-space:nowrap}
    .dash-rail-viewonly{display:flex;align-items:center;gap:7px;margin:0 0 8px;padding:7px 10px;border:1px dashed rgba(15,23,42,.18);border-radius:10px;background:#fff;color:#667085;font-size:11px;font-weight:900;line-height:1.35}
    .dash-groups.view-only .dash-appt-tile,.dash-groups.view-only .dash-bundle-item,.dash-groups.view-only .dash-vehicle-bank-item{cursor:default}
    .dash-groups.view-only .dash-appt-tile:hover,.dash-groups.view-only .dash-bundle-item:hover{transform:none;box-shadow:none;border-color:rgba(15,23,42,.08)}
    .dash-groups .dash-group-body>.dash-empty{padding:9px 12px!important;font-size:12px;font-weight:850;color:#667085}
    /* GP-493: the placement banner floats over the calendar on every width and never takes height from it.
     * It slides in once when placing starts (.enter, from bindPlacementBanner). Grids that scroll get room
     * to bring their last row out from under it; the month grid fills the card and is not shortened. */
    .dash-schedule-card:has(>.dash-placement-banner){position:relative}
    .dash-schedule-card>.dash-placement-banner{position:absolute;z-index:40;left:16px;right:16px;bottom:calc(14px + var(--dash-banner-bottom,0px));width:max-content;max-width:min(760px,calc(100% - 32px));margin:0 auto;box-sizing:border-box;background:#fff7f6;box-shadow:0 10px 28px rgba(15,23,42,.18)}
    .dash-schedule-card>.dash-placement-banner.past{background:#fffbeb}
    .dash-schedule-card>.dash-placement-banner.enter{animation:dash-banner-in .24s cubic-bezier(.2,.8,.2,1) var(--dash-enter-delay,0ms) both}
    @keyframes dash-banner-in{from{opacity:0;transform:translateY(16px) scale(.98)}to{opacity:1;transform:none}}
    .dash-schedule-card:has(>.dash-placement-banner) :is(.prs-surface:not(:has(>.prs-month)),.dash-schedule-pane:last-child .prs-resource-scroll){padding-bottom:var(--dash-banner-space,68px);scroll-padding-bottom:var(--dash-banner-space,68px);box-sizing:border-box}
    ${appWidthCss('phone', 'max-width:720px', `.dash-schedule-card>.dash-placement-banner{left:8px;right:8px;bottom:calc(8px + var(--dash-banner-bottom,0px));width:auto;max-width:none}`)}
    ${appWidthCss('phone', 'max-width:720px', `.dash-placement-banner:has(>.dash-placement-save){flex-wrap:wrap;row-gap:6px}.dash-placement-banner:has(>.dash-placement-save)>span:nth-child(2){flex:1 1 calc(100% - 30px)}.dash-placement-banner>.dash-placement-save{margin-left:auto}`)}
    /* GP-493: a waiting item eases into its selected look when it is picked (.select-enter, once per selection);
     * one unselected in place fades back. */
    .dash-appt-tile,.dash-bundle-item,.dash-routing-placement-tile,.dash-schedule-pile{transition:background-color .2s ease,color .2s ease,border-color .2s ease}
    .dash-appt-tile.selected.select-enter{animation:dash-select-tile .24s cubic-bezier(.2,.8,.2,1) var(--dash-enter-delay,0ms) both}
    .dash-appt-tile.selected.select-enter:before{animation:dash-select-bar .24s cubic-bezier(.2,.8,.2,1) var(--dash-enter-delay,0ms) both}
    .dash-appt-tile.selected.select-enter .dash-appt-title{animation:dash-select-title .24s ease var(--dash-enter-delay,0ms) both}
    :is(.dash-bundle-item,.dash-routing-placement-tile,.dash-schedule-pile).selected.select-enter{animation:dash-select-fill .24s ease var(--dash-enter-delay,0ms) both}
    @keyframes dash-select-tile{from{background-color:rgba(var(--primary-rgb),0);padding-left:0;padding-right:0;border-radius:0}}
    @keyframes dash-select-bar{from{transform:scaleY(0);opacity:0}}
    @keyframes dash-select-title{from{color:#101828}}
    @keyframes dash-select-fill{from{background-color:transparent}}
    @media(prefers-reduced-motion:reduce){.dash-schedule-card>.dash-placement-banner.enter,.select-enter,.select-enter:before,.select-enter .dash-appt-title{animation:none!important}.dash-appt-tile,.dash-bundle-item,.dash-routing-placement-tile,.dash-schedule-pile{transition:none}}
    ${appWidthCss('phone', 'max-width:720px', `#dashEventCalendarView .prs-month-bar .prs-work-chip.has-confirm .prs-confirm{top:-10px;right:-6px;transform:none;width:24px;height:24px;z-index:3}#dashEventCalendarView .prs-work-chip.has-confirm .prs-confirm::after{content:"";position:absolute;inset:-5px;border-radius:999px}`)}
    .dash-placement-busy [data-prs-confirm],.dash-placement-busy .prs-draft-confirm{pointer-events:none;opacity:.5;cursor:progress}
    .dash-key-place:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
    .dash-placement-banner[data-saving]>span{color:#475467}.dash-placement-banner[data-saving]>span i{margin-right:4px}
    /* GP-639: the Timeline's banner saves the staged draft (its bars have no ✓). */
    .dash-placement-save{height:28px;flex:0 0 auto;border:1px solid transparent;border-radius:8px;background:var(--primary,#d93025);color:var(--on-primary,#fff);padding:0 11px;font:inherit;font-size:11px;font-weight:950;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px}.dash-placement-save:hover{filter:brightness(.95)}.dash-placement-save:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .dash-schedule-card:has(>.dash-placement-banner) .dash-gantt-view .psv-gantt-scroll{padding-bottom:var(--dash-banner-space,68px);scroll-padding-bottom:var(--dash-banner-space,68px);box-sizing:border-box}
    .dash-placement-cancel{height:28px;flex:0 0 auto;border:1px solid rgba(15,23,42,.14);border-radius:8px;background:#fff;color:#344054;padding:0 10px;font:inherit;font-size:11px;font-weight:950;cursor:pointer;white-space:nowrap}.dash-placement-cancel:hover{background:#f8fafc}.dash-placement-cancel:disabled{opacity:.5;cursor:not-allowed;background:#fff}
    .dash-routing-flag.double-booked{background:#fee2e2;color:#b42318;border:1px solid #fca5a5}
    .dash-schedule-view .prs-work-chip.dash-double-booked{outline:2px solid #f04438;outline-offset:-2px}
    .dash-schedule-view .prs-work-chip.compact-resource-item{display:flex;align-items:center;gap:6px}.dash-schedule-view .prs-work-chip.compact-resource-item>.prs-chip-top{flex:1 1 auto;min-width:0}.dash-schedule-view .prs-work-chip.compact-resource-item>.prs-chip-bottom{flex:0 1 auto;min-width:0;max-width:45%;margin:0}.dash-schedule-view .prs-work-chip.compact-resource-item>.prs-chip-bottom>.prs-project-title,.dash-schedule-view .prs-work-chip.compact-resource-item>.prs-chip-bottom>.prs-time{display:none}
    .dash-appt-title{font-size:13px;font-weight:1000;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-appt-kind{font-style:italic;font-weight:800;color:#667085}
    .dash-appt-sales{font-size:11px;font-weight:950;color:#475467;white-space:nowrap;max-width:130px;overflow:hidden;text-overflow:ellipsis}
    .dash-appt-address{font-size:12px;font-weight:850;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-stage-pill{justify-self:end;border-radius:999px;background:rgba(var(--primary-rgb),.09);color:var(--primary-readable,var(--primary,#d93025));font-size:10px;font-weight:1000;padding:4px 8px;white-space:nowrap}
    .dash-appt-actions{grid-row:1/3;grid-column:3/4;justify-self:end;align-self:center;display:flex;flex-direction:column;gap:4px}
    .dash-appt-action{width:23px;height:23px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#667085;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:10px}
    .dash-appt-action:hover{background:#f8fafc;border-color:rgba(15,23,42,.22);color:#344054}
    .dash-assignee-popover{position:fixed;z-index:2600;width:220px;overflow-y:auto;overscroll-behavior:contain;background:#fff;border:1px solid rgba(15,23,42,.12);border-radius:14px;box-shadow:0 22px 60px rgba(15,23,42,.20);padding:6px;box-sizing:border-box}
    .dash-assignee-option{width:100%;height:36px;border:0;border-radius:10px;background:transparent;color:#344054;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 9px;font-size:12px;font-weight:950;cursor:pointer;text-align:left}
    .dash-assignee-option:hover{background:#f8fafc}
    .dash-assignee-option.active{background:rgba(var(--primary-rgb),.09);color:var(--primary-readable,var(--primary,#d93025))}
    .dash-assignee-option.warn i{color:#f59e0b}
    .dash-assignee-option span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-assignee-option .dash-assignee-check{flex:0 0 auto;color:#98a2b3;font-size:13px}
    .dash-assignee-option.active .dash-assignee-check{color:inherit}
    .dash-assignee-option .dash-assignee-check+span{flex:1 1 auto}
    .dash-assignee-head{padding:4px 9px 6px;color:#667085;font-size:10.5px;font-weight:900;text-transform:uppercase;letter-spacing:.04em}
    .dash-event-popover{position:fixed;z-index:2600;width:420px;height:620px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box;background:#fff;border:1px solid rgba(15,23,42,.12);border-radius:16px;box-shadow:0 22px 60px rgba(15,23,42,.20);padding:16px;display:flex;flex-direction:column;gap:12px}.dash-event-popover>*{flex-shrink:0}
    .dash-event-popover.dash-event-saving{cursor:progress}.dash-event-popover.dash-event-saving :is(input,textarea,select,button,label,[role="button"]){pointer-events:none}.dash-event-popover.dash-event-saving :is(input,textarea,select){opacity:.72}
    .dash-event-title-input{width:100%;height:34px;border:1px solid rgba(15,23,42,.12);border-radius:10px;padding:0 9px;font-size:14px;font-weight:1000;color:#101828;outline:none;box-sizing:border-box}
    .dash-event-title-input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.10)}
    .dash-event-time-options{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:8px}
    .dash-event-switch{display:inline-flex;align-items:center;gap:7px;color:#344054;font-size:11px;font-weight:950;cursor:pointer;white-space:nowrap}
    .dash-event-switch input{position:absolute;opacity:0;pointer-events:none}
    .dash-event-switch-track{position:relative;width:30px;height:18px;flex:0 0 30px;border-radius:999px;background:#d0d5dd;box-shadow:inset 0 0 0 1px rgba(15,23,42,.08);transition:.18s ease}
    .dash-event-switch-track:after{content:"";position:absolute;top:3px;left:3px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.24);transition:.18s ease}
    .dash-event-switch input:checked+.dash-event-switch-track{background:var(--primary,#d93025)}
    .dash-event-switch input:checked+.dash-event-switch-track:after{transform:translateX(12px)}
    .dash-event-switch input:focus-visible+.dash-event-switch-track{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .dash-event-recurrence-fields{display:none;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:9px;padding:10px;border:1px solid rgba(15,23,42,.10);border-radius:11px;background:#f8fafc}
    .dash-event-recurrence-fields.open{display:grid}
    .dash-event-recurrence-fields label{display:grid;gap:4px;font-size:10px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;color:#667085}
    .dash-event-recurrence-fields [hidden]{display:none!important}
    .dash-event-recurrence-fields input,.dash-event-recurrence-fields select{width:100%;height:32px;box-sizing:border-box;border:1px solid rgba(15,23,42,.14);border-radius:8px;background:#fff;color:#101828;padding:0 8px;font:inherit;font-size:12px;font-weight:800;text-transform:none;letter-spacing:0}
    .dash-event-recurrence-note{grid-column:1/-1;font-size:11px;line-height:1.35;color:#667085}
    .dash-event-equipment{position:relative;border:1px solid rgba(15,23,42,.08);border-radius:12px;padding:8px 10px;background:#fbfcfe;display:grid;gap:8px}
    .dash-event-equipment-head{min-height:28px;display:flex;align-items:center;gap:8px;min-width:0;padding-right:36px}
    .dash-event-equipment-head .dash-event-equipment-empty{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-event-equipment-head .dash-event-equipment-chips{flex:1 1 auto;min-width:0;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none}.dash-event-equipment-head .dash-event-equipment-chips::-webkit-scrollbar{display:none}.dash-event-equipment-head .dash-event-equipment-chip{flex:0 0 auto;white-space:nowrap;height:28px;box-sizing:border-box}.dash-event-equipment-details-toggle{flex:0 0 28px;margin-left:auto}.dash-event-equipment-details-toggle[aria-expanded="true"]{color:var(--primary,#d93025)}
    .dash-event-equipment>.dash-equipment-picker:not([open]),.dash-event-equipment>.dash-equipment-picker[open]>summary{position:absolute;top:8px;right:10px}.dash-equipment-picker[open]>summary{border-color:var(--primary,#d93025);color:var(--primary,#d93025)}
    .dash-event-equipment-chips{display:flex;flex-wrap:wrap;gap:6px}
    .dash-event-equipment-chip{display:inline-flex;align-items:center;gap:6px;border-radius:999px;background:#f2f4f7;color:#344054;padding:5px 8px;font-size:11px;font-weight:850}
    .dash-event-equipment-chip.warn{background:#fffaeb;color:#93540c}
    .dash-event-equipment-chip.warn .fa-triangle-exclamation{color:#f79009}
    .dash-event-equipment-chip button{appearance:none;border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:10px;opacity:.7}
    .dash-event-equipment-chip button:hover{opacity:1}
    .dash-event-equipment-empty{font-size:11px;font-weight:750;color:#98a2b3}
    .dash-event-equipment-add{border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;padding:7px 9px;font-size:11.5px;font-weight:850;color:#344054;outline:none;font-family:inherit}
    .dash-equipment-picker summary{cursor:pointer;display:flex;align-items:center;gap:8px;list-style:none}.dash-equipment-picker summary::-webkit-details-marker{display:none}.dash-equipment-picker summary{justify-content:center}
    .dash-equipment-options[hidden],.dash-equipment-confirm[hidden]{display:none}.dash-equipment-options{display:grid;gap:4px;max-height:240px;overflow:auto;margin-top:0;background:#fff;padding:4px;border:1px solid #e4e7ec;border-radius:9px}
    .dash-equipment-option{display:flex;align-items:center;gap:10px;width:100%;padding:9px;border:0;border-radius:6px;background:#fff;text-align:left;color:#344054;font:inherit;cursor:pointer}.dash-equipment-option:hover,.dash-equipment-option:focus-visible{background:#f2f4f7}.dash-equipment-option>i{width:22px;text-align:center}.dash-equipment-option span{min-width:0;display:grid;gap:3px;overflow-wrap:anywhere}.dash-equipment-option strong{font-size:12px}.dash-equipment-option small{font-size:11px;color:#667085}
    .dash-equipment-option.down,.dash-event-equipment-chip.down{color:#b42318;background:#fef3f2}.dash-equipment-option.down small{color:#b42318}.dash-equipment-option.down strong,.dash-event-equipment-chip.down .dash-equipment-name{text-decoration:line-through}
    .dash-equipment-confirm{padding:10px;border:1px solid #fda29b;border-radius:8px;background:#fef3f2;color:#b42318;font-size:12px}.dash-equipment-confirm p{margin:0 0 8px}.dash-equipment-confirm button{padding:7px 10px;border:1px solid #fda29b;border-radius:6px;background:#fff;color:#b42318;font:inherit;cursor:pointer}.dash-equipment-confirm button+button{margin-left:6px}.dash-equipment-confirm [data-equipment-confirm]{background:#b42318;color:#fff}
    .dash-event-equipment-require{display:grid;grid-template-columns:minmax(0,1fr) 72px 34px;gap:6px;align-items:end}.dash-event-equipment-require input{height:34px;box-sizing:border-box;border:1px solid rgba(15,23,42,.12);border-radius:8px;padding:0 8px;font:850 11px/1 inherit}.dash-event-equipment-require button{height:34px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#475467;cursor:pointer}.dash-event-advanced-note{font-size:10px;font-weight:800;color:#667085;line-height:1.4}
    .dash-event-equipment-allocation{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;padding:7px;border-radius:9px;background:#f8fafc}.dash-event-equipment-allocation strong{grid-column:1/-1;font-size:10px;color:#475467}.dash-event-equipment-allocation label{display:grid;gap:3px;font-size:8px;font-weight:950;color:#667085;text-transform:uppercase}.dash-event-equipment-allocation input{width:100%;min-width:0;height:30px;box-sizing:border-box;border:1px solid rgba(15,23,42,.12);border-radius:7px;padding:0 6px;font:800 11px/1 inherit;color:#344054}.dash-event-requirement-alert{display:flex;gap:8px;align-items:flex-start;border:1px solid #fda29b;border-radius:10px;background:#fef3f2;color:#b42318;padding:9px 10px;font-size:11px;font-weight:850;line-height:1.35}.dash-event-requirement-lines{display:grid;gap:4px;min-width:0}.dash-event-requirement-lines p{margin:0}.dash-event-teams-setup{margin-left:6px;height:22px;padding:0 9px;border:1px solid #b42318;border-radius:999px;background:#fff;color:#b42318;font:inherit;font-size:11px;font-weight:700;cursor:pointer}.dash-event-teams-setup:hover{background:#b42318;color:#fff}.dash-event-teams-setup:disabled{opacity:.55;cursor:default}.dash-routing-vehicles{height:30px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#667085;padding:0 9px;cursor:pointer}.dash-routing-vehicles.active{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb),.07);color:var(--primary,#d93025)}.dash-vehicle-bank{display:grid;gap:7px;padding:10px 12px;border-top:1px solid rgba(15,23,42,.08)}.dash-vehicle-bank-title{font-size:10px;font-weight:1000;letter-spacing:.06em;text-transform:uppercase;color:#667085}.dash-vehicle-bank-items{display:grid;gap:6px}.dash-vehicle-bank-item{display:flex;align-items:center;gap:8px;text-align:left;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff;padding:8px;color:#344054;font-size:11px;font-weight:900;cursor:pointer}.dash-vehicle-bank-item>span{min-width:0;display:grid;gap:1px}.dash-vehicle-bank-item small{font-size:10px;font-weight:800;color:#667085}.dash-vehicle-bank-item.reserved{border-style:dashed;background:#fffbeb}.dash-vehicle-bank-flag{margin-left:auto;flex:0 0 auto;border-radius:999px;padding:2px 6px;background:#fef3c7;color:#b45309;font-size:9.5px;font-weight:1000}.dash-routing-vehicles{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:10px;font-weight:1000;text-transform:none;letter-spacing:0}.dash-vehicle-bank-item.active{border-color:var(--primary,#d93025);box-shadow:0 0 0 2px rgba(var(--primary-rgb),.08)}
    .dash-event-customer-panel{display:grid;border:1px solid rgba(15,23,42,.08);border-radius:12px;background:#fbfcfe;overflow:hidden}.dash-event-customer-head{display:grid;grid-template-columns:minmax(0,1fr) 34px;align-items:center;padding-right:6px}.dash-event-customer-share{display:grid;grid-template-columns:minmax(0,1fr) 34px;gap:10px;align-items:center;min-height:28px;padding:8px 4px 8px 10px;cursor:pointer}
    .dash-event-customer-details-toggle{width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#667085;cursor:pointer}.dash-event-customer-details-toggle:hover{background:#eaecf0;color:#344054}
    .dash-event-customer-share input{position:absolute;opacity:0;pointer-events:none}.dash-event-share-switch{position:relative;width:34px;height:20px;border-radius:999px;background:#d0d5dd;transition:.18s ease}.dash-event-share-switch:after{content:"";position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.22);transition:.18s ease}.dash-event-customer-share input:checked+.dash-event-share-switch{background:var(--primary,#d93025)}.dash-event-customer-share input:checked+.dash-event-share-switch:after{transform:translateX(14px)}
    .dash-event-customer-options{display:none;gap:9px;padding:0 11px 11px;border-top:1px solid rgba(15,23,42,.08)}.dash-event-customer-options.open{display:grid}.dash-event-customer-option{display:flex;align-items:flex-start;gap:8px;color:#344054;font-size:11px;font-weight:900;line-height:1.35}.dash-event-customer-option:first-child{margin-top:10px}.dash-event-customer-option input{margin:1px 0 0;accent-color:var(--primary,#d93025)}.dash-event-customer-note{display:grid;gap:5px;color:#667085;font-size:9px;font-weight:1000;letter-spacing:.05em;text-transform:uppercase}.dash-event-customer-note textarea{min-height:64px;resize:vertical;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff;padding:8px 9px;color:#101828;font:inherit;font-size:11px;font-weight:800;line-height:1.45;letter-spacing:0;text-transform:none;outline:none}.dash-event-customer-note textarea:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.08)}
    .dash-event-pop-head{position:relative;padding-right:30px}.dash-event-pop-meta{display:grid;gap:7px;margin-top:13px;line-height:1.3}.dash-event-pop-project-name-row{display:flex;align-items:center;gap:7px;min-width:0;margin-right:-30px}.dash-event-pop-project-name{min-width:0;flex:1;font-size:13px;font-weight:1000;color:#344054;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dash-event-project-clear{width:22px;height:22px;flex:0 0 auto;border:0;border-radius:7px;background:#f2f4f7;color:#667085;display:inline-grid;place-items:center;cursor:pointer}.dash-event-project-clear:hover,.dash-event-project-clear:focus-visible{background:#fee4e2;color:#b42318;outline:none}.dash-event-pop-address,.dash-event-pop-time{font-size:12px;font-weight:850;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dash-event-pop-time{color:#475467}.dash-event-pop-time-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}.dash-event-pop-time-row .dash-event-pop-time{min-width:0;flex:1 1 auto}.dash-event-pop-time-row .dash-event-switch{flex:0 0 auto;white-space:nowrap}.dash-event-sales-badge{flex:0 0 auto;margin-left:auto;display:inline-flex;align-items:center;gap:5px;height:22px;border-radius:999px;background:#ecfdf3;color:#067647;padding:0 9px;font-size:10.5px;font-weight:1000;white-space:nowrap}.dash-event-sales-badge i{font-size:10px}.dash-event-time-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;min-width:0;margin-top:11px}.dash-event-time-field{display:grid;gap:4px;min-width:0;color:#667085;font-size:9px;font-weight:1000;letter-spacing:.05em;text-transform:uppercase}.dash-event-time-field input{display:block;width:100%;min-width:0;max-width:100%;height:34px;box-sizing:border-box;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff;padding:0 7px;color:#101828;font:inherit;font-size:10.5px;font-weight:900;letter-spacing:0;text-transform:none;outline:none}.dash-event-time-field input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.08)}
    .dash-event-close{position:absolute;right:-3px;top:-3px;width:26px;height:26px;border:0;border-radius:8px;background:#f2f4f7;color:#667085;display:flex;align-items:center;justify-content:center;cursor:pointer}
    .dash-event-close:hover{background:#e4e7ec;color:#101828}
    .dash-event-type-pills{display:flex;align-items:center;flex-wrap:wrap;gap:7px}.dash-event-pop-project-name-row .dash-event-type-pills{flex:0 1 auto;min-width:0;margin-left:auto;flex-wrap:nowrap}.dash-event-pop-project-name-row .dash-event-type-pills>*{height:22px;box-sizing:border-box;padding:0 9px;font-size:10.5px;white-space:nowrap}
    .dash-event-assignees{border:1px solid rgba(15,23,42,.08);border-radius:12px;padding:8px 10px;background:#fbfcfe}
    .dash-event-assignees-row{display:flex;align-items:center;gap:8px;min-width:0}
    .dash-event-assignees-label,.dash-event-section-label{flex:0 0 auto;font-size:12px;font-weight:900;color:#344054;white-space:nowrap}
    .dash-event-assignee-missing{flex:0 0 auto;white-space:nowrap;display:inline-flex;align-items:center;height:24px;box-sizing:border-box;border:1px solid #fda29b;border-radius:999px;background:#fef3f2;color:#b42318;padding:0 10px;font-size:11px;font-weight:900}
    .dash-event-assign-add{flex:0 0 28px;width:28px;height:28px;border:1px solid rgba(15,23,42,.12);border-radius:999px;background:#fff;color:#344054;padding:0;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .dash-event-assign-add:hover{border-color:rgba(15,23,42,.26);background:#f8fafc}.dash-event-assign-add[aria-expanded="true"]{border-color:var(--primary,#d93025);color:var(--primary,#d93025)}
    .dash-event-assignee-chips{flex:1 1 auto;min-width:0;display:flex;flex-wrap:nowrap;align-items:center;gap:6px;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none;-webkit-overflow-scrolling:touch}.dash-event-assignee-chips::-webkit-scrollbar{display:none}
    .dash-event-assignee-chips.more-after{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 22px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 22px),transparent)}.dash-event-assignee-chips.more-before{-webkit-mask-image:linear-gradient(90deg,transparent,#000 22px);mask-image:linear-gradient(90deg,transparent,#000 22px)}.dash-event-assignee-chips.more-before.more-after{-webkit-mask-image:linear-gradient(90deg,transparent,#000 22px,#000 calc(100% - 22px),transparent);mask-image:linear-gradient(90deg,transparent,#000 22px,#000 calc(100% - 22px),transparent)}
    .dash-event-assignee-chip{flex:0 0 auto;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;height:28px;box-sizing:border-box;border-radius:999px;background:#eef2f6;color:#101828;padding:0 6px 0 11px;font-size:11px;font-weight:950}
    .dash-event-assignee-chip.warn{background:#fee2e2;color:#b42318}
    .dash-event-assignee-chip button{width:18px;height:18px;border:0;border-radius:999px;background:rgba(15,23,42,.08);color:inherit;font-size:12px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
    .dash-event-assignee-chip button:hover{background:rgba(15,23,42,.16)}
    .dash-event-assignee-empty{color:#98a2b3;font-size:11px;font-weight:850;white-space:nowrap}
    .dash-event-assign-menu{margin-top:8px;border:1px solid rgba(15,23,42,.10);border-radius:10px;background:#fff;max-height:180px;overflow:auto;padding:4px}
    .dash-event-assign-menu button{width:100%;border:0;border-radius:8px;background:transparent;color:#344054;text-align:left;padding:7px 9px;font-size:12px;font-weight:950;cursor:pointer}
    .dash-event-assign-menu button:hover{background:#f8fafc}
    .dash-event-assign-menu small{color:#98a2b3;font-weight:800}.dash-event-type-pill{height:30px;border-radius:999px;background:#f2f4f7;color:#344054;padding:0 10px;display:inline-flex;align-items:center;width:max-content;max-width:100%;font-size:11px;font-weight:1000}.dash-event-status-pill{height:30px;border:1px dotted #b54708;border-radius:999px;background:#fffaeb;color:#93370d;padding:0 10px;display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:1000}
    .dash-event-type-row{display:flex;flex-wrap:wrap;gap:6px}
    .dash-event-type-btn{flex:1 1 auto;height:32px;min-width:64px;max-width:100%;padding:0 10px;border:1px solid rgba(15,23,42,.10);border-radius:10px;background:#f8fafc;color:#344054;font-size:11px;font-weight:950;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dash-event-type-btn:hover{border-color:rgba(15,23,42,.22);background:#fff}
    .dash-event-type-btn.active{border-color:var(--primary,#d93025);box-shadow:inset 0 0 0 1px var(--primary,#d93025);background:rgba(var(--primary-rgb),.07);color:#101828}
    .dash-event-project-picker{position:relative;z-index:3}.dash-event-project-picker:has(>.dash-event-project-list:not([hidden])){z-index:7}.dash-event-project-picker-row{display:grid;grid-template-columns:minmax(0,1fr) 38px;gap:7px}.dash-event-project-create{width:38px;height:38px;border:1px solid rgba(15,23,42,.12);border-radius:10px;background:#fff;color:#475467;display:grid;place-items:center;cursor:pointer}.dash-event-project-create:hover,.dash-event-project-create:focus-visible{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb),.06);color:var(--primary,#d93025);outline:none}.dash-event-search{width:100%;height:38px;box-sizing:border-box;border:1px solid rgba(15,23,42,.12);border-radius:10px;padding:0 10px;font-size:12px;font-weight:850;color:#101828;outline:none}
    .dash-event-search:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.10)}
    .dash-event-desc{min-height:74px;resize:vertical;border:1px solid rgba(15,23,42,.12);border-radius:10px;padding:9px 10px;font-size:12px;font-weight:850;color:#101828;outline:none;font-family:inherit}
    .dash-event-desc:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.10)}
    .dash-event-project-list{position:absolute;left:0;right:0;top:calc(100% + 5px);display:grid;gap:4px;max-height:210px;overflow:auto;padding:6px;background:#fff;border:1px solid rgba(15,23,42,.12);border-radius:11px;box-shadow:0 18px 45px rgba(15,23,42,.18)}.dash-event-project-list[hidden]{display:none}
    .dash-event-project-option{border:0;border-radius:9px;background:transparent;color:#344054;text-align:left;padding:8px 9px;display:grid;gap:2px;cursor:pointer}
    .dash-event-project-option:hover{background:#f8fafc}
    .dash-event-project-option strong{font-size:12px;font-weight:1000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-event-project-option span{font-size:10px;font-weight:850;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dash-event-pop-actions{position:sticky;bottom:-16px;z-index:6;display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:auto;padding:10px 0 2px;background:#fff;border-top:1px solid rgba(15,23,42,.07)}
    /* The phone tray grows to fit the editor, so its footer is the last row
       of the form, not a sticky strip over it; a tray too short for the form
       scrolls to it without covering anything (GP-145). */
    .prs-event-tray .dash-event-pop-actions{position:static;background:none;border-top:0;padding:2px 0 0}
    .dash-event-view-btn{height:34px;border:1px solid rgba(15,23,42,.12);border-radius:10px;background:#fff;color:#344054;padding:0 11px;font-size:12px;font-weight:950;cursor:pointer}
    .dash-event-delete{height:34px;border:1px solid #fecdca;border-radius:10px;background:#fff;color:#b42318;padding:0 11px;font-size:12px;font-weight:950;cursor:pointer}.dash-event-delete:hover{background:#fef3f2}.dash-event-delete:disabled{opacity:.55;cursor:wait}
    .dash-event-save{height:34px;border:0;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);padding:0 13px;font-size:12px;font-weight:1000;cursor:pointer}
    .dash-event-save:disabled{background:#d0d5dd;color:#667085;cursor:not-allowed}.dash-event-view-btn:disabled{opacity:.55;cursor:wait}
    .dash-event-notice{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border-radius:10px;font-size:11px;font-weight:850;line-height:1.4;border:1px solid #d0d5dd;background:#f8fafc;color:#475467}.dash-event-notice i{margin-top:2px}.dash-event-notice.locked{border-color:#fedf89;background:#fffaeb;color:#93370d}.dash-event-notice.error{border-color:#fda29b;background:#fef3f2;color:#b42318}.dash-event-notice ul{margin:4px 0 0;padding-left:16px}
    .dash-event-popover.read-only input:disabled,.dash-event-popover.read-only textarea:disabled,.dash-event-popover.read-only select:disabled,.dash-event-popover .dash-event-time-field input:disabled{background:#f8fafc;color:#475467;cursor:default}
    .dash-event-popover.read-only [data-event-assign-add],.dash-event-popover.read-only [data-event-assign-remove],.dash-event-popover.read-only [data-event-equipment-remove],.dash-event-popover.read-only [data-event-equipment-require-remove]{display:none}.dash-event-popover.read-only button:disabled{opacity:.5;cursor:default}
    .dash-event-popover .dash-event-switch input:disabled+.dash-event-switch-track{opacity:.5}.dash-event-popover .dash-event-switch:has(>input:disabled){cursor:default}
    .dash-event-title-input.invalid,.dash-event-title-input.invalid:focus{border-color:#d92d20;background:#fef3f2 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='7' fill='%23d92d20'/%3E%3Cpath d='M8 4v5' stroke='%23fff' stroke-width='1.8' stroke-linecap='round'/%3E%3Ccircle cx='8' cy='11.6' r='1' fill='%23fff'/%3E%3C/svg%3E") no-repeat right 10px center/15px;padding-right:32px;box-shadow:0 0 0 3px rgba(217,45,32,.18)}
    .dash-event-title-input.invalid::placeholder{color:#b42318}
    #dashEventCalendarView .prs-work-chip.dash-dep-conflict{box-shadow:inset 0 0 0 1.5px #d92d20}
    #dashEventCalendarView .dash-dep-conflict-marker{position:relative;display:inline-grid;vertical-align:-2px;margin-right:3px;flex:0 0 auto;width:13px;height:13px;border-radius:999px;background:#d92d20;color:#fff;place-items:center;font-size:7px;line-height:1;pointer-events:auto;cursor:pointer}
    .dash-assignee-popover.above{box-shadow:0 -18px 50px rgba(15,23,42,.18)}
    .dash-event-confirm-actions{display:flex;flex-wrap:wrap;gap:6px}.dash-event-confirm-actions button{height:28px;border:1px solid rgba(15,23,42,.14);border-radius:8px;background:#fff;color:#344054;padding:0 9px;font:inherit;font-size:11px;font-weight:950;cursor:pointer}.dash-event-confirm-actions button.primary{border-color:#1f8a57;background:#1f8a57;color:#fff}.dash-event-confirm-actions button:disabled{opacity:.55;cursor:wait}
    .dash-event-equipment-meta{display:grid;gap:4px;padding:9px 10px;border:1px solid rgba(15,23,42,.10);border-radius:10px;background:#f8fafc;font-size:12px;font-weight:850;color:#344054}.dash-event-equipment-meta small{color:#667085;font-weight:800}
    .dash-equipment-option:disabled{cursor:not-allowed;opacity:.75}
    .dash-modal-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.42);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px}
    .dash-modal{width:min(760px,94vw);max-height:min(720px,90vh);overflow:auto;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28);border:1px solid rgba(15,23,42,.12)}
    .dash-modal-head{padding:16px 18px;border-bottom:1px solid rgba(15,23,42,.08);display:flex;align-items:flex-start;justify-content:space-between;gap:14px}
    .dash-modal-head h3{margin:0;font-size:18px;font-weight:1000;color:#101828}
    .dash-modal-body{padding:16px 18px 18px}
    .dash-modal-close{border:0;background:#f2f4f7;width:34px;height:34px;border-radius:10px;cursor:pointer;color:#344054}
    .dash-crew-settings-modal{width:min(1280px,96vw);height:min(860px,92vh);max-height:92vh;display:flex;flex-direction:column;overflow:hidden}
    .dash-crew-settings-modal>.dash-modal-body{flex:1;min-height:0;overflow:auto;padding:0}
    .dash-crew-settings-host{min-height:100%;background:#f8fafc}
    .dash-crew-settings-host .cs-wrap.embedded-tab-only{max-width:none;padding:16px}
    .dash-crew-settings-host .cs-wrap.embedded-tab-only>.cs-title,
    .dash-crew-settings-host .cs-wrap.embedded-tab-only>.cs-sub,
    .dash-crew-settings-host .cs-wrap.embedded-tab-only>.cs-tabs{display:none}
    .dash-crew-settings-host .cs-wrap.embedded-tab-only>.cs-card{margin:0}
    .dash-crew-settings-loading{display:flex;align-items:center;justify-content:center;gap:9px;min-height:240px;color:#667085;font-size:13px;font-weight:850}
    .dash-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    .dash-settings-field{display:grid;gap:6px;font-size:11px;font-weight:1000;text-transform:uppercase;letter-spacing:.03em;color:#667085}
    .dash-settings-field.full{grid-column:1/-1}
    .dash-settings-field input,.dash-settings-field select,.dash-settings-field textarea{width:100%;box-sizing:border-box;border:1px solid rgba(15,23,42,.12);border-radius:11px;background:#fff;color:#101828;font:inherit;font-size:13px;font-weight:800;text-transform:none;letter-spacing:0;padding:10px 11px;outline:none}
    .dash-settings-field textarea{resize:vertical;min-height:84px}
    .dash-settings-field input:focus,.dash-settings-field select:focus,.dash-settings-field textarea:focus{border-color:rgba(var(--primary-rgb),.42);box-shadow:0 0 0 3px rgba(var(--primary-rgb),.10)}
    .dash-settings-grid.hidden,.dash-settings-field.hidden{display:none}
    .dash-crew-pay-mode{display:flex;align-items:center;gap:6px;border:1px solid rgba(15,23,42,.10);background:#f8fafc;border-radius:12px;padding:4px;width:max-content;max-width:100%;margin:0 0 12px}
    .dash-crew-pay-mode button{height:30px;border:0;border-radius:9px;background:transparent;color:#667085;font-size:11px;font-weight:1000;padding:0 10px;cursor:pointer}
    .dash-crew-pay-mode button.active{background:#fff;color:#101828;box-shadow:0 1px 4px rgba(15,23,42,.10)}
    .dash-crew-members{display:grid;gap:8px;margin-top:12px}
    .dash-crew-member-row{display:grid;grid-template-columns:minmax(150px,1.2fr) minmax(130px,.9fr) auto 34px;gap:8px;align-items:end;border:1px solid rgba(15,23,42,.08);border-radius:12px;padding:10px}
    .dash-crew-member-details{grid-column:1/-1;display:none;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;border-top:1px solid rgba(15,23,42,.08);padding-top:10px}
    .dash-crew-member-row.open .dash-crew-member-details{display:grid}
    .dash-crew-member-row.crew-pay .member-pay-field{display:none}
    .dash-modal-actions{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:16px}
    .dash-modal-actions-right{display:flex;align-items:center;justify-content:flex-end;gap:10px}
    .dash-section-modal{width:min(520px,94vw)}.dash-section-modal h3{margin:0;font-size:17px;font-weight:1000;color:#101828}
    .dash-section-name{display:grid;gap:6px;color:#475467;font-size:12px;font-weight:950}.dash-section-name input{height:38px;border:1px solid rgba(15,23,42,.14);border-radius:10px;padding:0 10px;font:inherit;font-size:14px;font-weight:850;color:#101828;outline:none}.dash-section-name input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.1)}
    .dash-section-note{margin:8px 0 14px;color:#667085;font-size:12px;font-weight:800;line-height:1.4}
    .dash-section-items-head{margin:0 0 6px;color:#475467;font-size:11px;font-weight:1000;letter-spacing:.04em;text-transform:uppercase}
    .dash-section-items{display:grid;gap:4px;max-height:min(320px,40vh);overflow:auto;padding:4px;border:1px solid rgba(15,23,42,.08);border-radius:12px;background:#f8fafc}
    .dash-section-item{display:flex;align-items:flex-start;gap:9px;padding:7px 8px;border-radius:9px;background:#fff;cursor:pointer}.dash-section-item:hover{background:#f2f4f7}.dash-section-item input{margin-top:2px;flex:0 0 auto}
    .dash-section-item span{display:grid;gap:2px;min-width:0}.dash-section-item strong{font-size:13px;font-weight:950;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dash-section-item small{font-size:11px;font-weight:800;color:#667085}
    .dash-section-empty{padding:10px;color:#667085;font-size:12px;font-weight:800}
    .dash-section-delete{color:#b42318;border-color:#fecdca}.dash-section-delete:hover{background:#fef3f2}
    [data-section-status]:empty{display:none}[data-section-status]{margin-top:8px;color:#b42318;font-size:12px;font-weight:900}
    .dash-modal-status{font-size:12px;font-weight:850;color:#667085}
    ${appWidthCss('narrow', 'max-width:1100px', `
      /* The shell keeps the tab's height: the toolbar stays put, the calendar
       * fills the visible body and scrolls inside itself, and the waiting rail
       * sits below it, reached by scrolling the body. */
      /* A narrower tab keeps the column at the right, only slimmer. */
      .dash-body{grid-template-columns:minmax(0,1fr) 250px}
      .dash-body.schedule-mode{grid-template-columns:minmax(0,1fr) 270px}
      .dash-left{overflow:hidden;min-height:0}
      .dash-stats-row{grid-template-columns:var(--dash-mode-col) minmax(126px,var(--dash-filter-col)) repeat(var(--dash-stat-count),minmax(92px,1fr));overflow-x:auto;padding-bottom:2px}
      .dash-filter-menu{left:calc(var(--dash-mode-col) + var(--dash-stat-gap));right:auto;width:650px}
    `)}
      .dash-new-appointment{background:var(--primary,#d93025)!important;color:var(--on-primary,#fff)!important;border:0!important;border-radius:8px;padding:9px 13px;font:inherit;font-weight:700;cursor:pointer;white-space:nowrap}
    /* GP-58: the Setup tag while Scheduling's setup is to do (the same tag as Operations' Labor/Equipment and Money's). */
    :is(.dash-new-appointment,.psh-new,.psh-phone-new)[data-setup-pending]{position:relative;overflow:visible}
    :is(.dash-new-appointment,.psh-new,.psh-phone-new) .dash-setup-pill{position:absolute;top:-9px;right:-8px;border:1px solid #f2ca72;border-radius:20px;background:#fff0cb;color:#794c00;padding:0 5px;font-size:9px;font-weight:700;line-height:14px;white-space:nowrap;pointer-events:none;box-shadow:0 1px 2px rgba(16,24,40,.12)}
    :is(.dash-mobile-appointment,.psh-phone-new) .dash-setup-pill{top:-6px;right:-6px}
    .dash-mobile-toolbar{display:none}
    ${appWidthCss('phone', 'max-width:720px', `
      /* Phone Routing lanes: the person's name gets the full label width and
       * the lane actions sit on a line below it instead of truncating it. */
      .dash-schedule-view .psv-resource-label-main{flex-wrap:wrap;row-gap:2px;justify-content:flex-start}
      .dash-schedule-view .psv-resource-label-name{flex:1 1 100%;font-size:10.5px;line-height:1.2;letter-spacing:-.1px}
      .dash-schedule-view .psv-resource-label-actions:empty{display:none}
      .dash-shell>.dash-toolbar{display:none}
      .psh-sheet .dash-rail-title{display:none}
      .dash-shell .prs-mobile-toolbar{flex:0 0 50px;gap:2px}
      /* The month label is as wide as its text and only truncates when the
       * toolbar runs out of room (FM-471). */
      .dash-shell .prs-mobile-menu:has(>.month){flex:0 1 auto;min-width:58px}
      .dash-shell .prs-mobile-control.month{width:100%;max-width:none;min-width:0;padding:0 4px;box-sizing:border-box}
      .dash-shell .prs-mobile-control.today,.dash-shell .prs-mobile-control.nav{flex-shrink:0}
      .dash-shell .dash-mobile-appointment{display:inline-flex;align-items:center;justify-content:center;flex:0 0 40px;width:40px;height:40px;padding:0;margin-left:2px;border-radius:10px;font-size:20px;line-height:1}
      .dash-mobile-appointment:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .dash-mobile-toolbar{position:relative;z-index:40;display:flex;align-items:center;gap:2px;height:50px;padding:0 6px;background:#fff;border-bottom:0;box-sizing:border-box;white-space:nowrap}
      .dash-mobile-menu-wrap{position:relative;flex:0 0 auto}
      .dash-mobile-control{height:34px;border:0;border-radius:8px;background:transparent;color:#344054;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:0 8px;font:inherit;font-size:12px;font-weight:1000;cursor:pointer}
      .dash-mobile-control:hover,.dash-mobile-control[aria-expanded="true"]{background:#f2f4f7}
      .dash-mobile-control.view{width:34px;padding:0;font-size:13px}
      .dash-mobile-control.view .fa-chevron-down{font-size:8px;margin-left:1px}
      .dash-mobile-control.month{width:104px;max-width:104px;overflow:hidden;text-overflow:ellipsis}
      .dash-mobile-control.month span{overflow:hidden;text-overflow:ellipsis}
      .dash-mobile-control.today{width:32px;padding:0;margin-left:auto;color:#475467}
      .dash-mobile-today-date{width:19px;height:20px;border:1.5px solid currentColor;border-radius:3px;display:grid;place-items:center;padding-top:4px;box-sizing:border-box;font-size:9px;line-height:1;font-weight:1000;position:relative}
      .dash-mobile-today-date:before{content:"";position:absolute;left:-1.5px;right:-1.5px;top:4px;border-top:1.5px solid currentColor}
      .dash-mobile-nav{width:25px;padding:0;font-size:10px}
      .dash-mobile-type{width:28px;padding:0;color:#667085;font-size:12px}
      .dash-mobile-type.active{background:rgba(var(--primary-rgb),.10);color:var(--primary-readable,var(--primary,#d93025))}
      .dash-mobile-show{width:32px;padding:0;color:#475467}
      .dash-mobile-popover{position:absolute;top:calc(100% + 6px);left:0;width:190px;max-height:min(420px,calc(100vh - 70px));overflow:auto;padding:6px;border:1px solid rgba(15,23,42,.10);border-radius:12px;background:#fff;box-shadow:0 18px 45px rgba(15,23,42,.18);box-sizing:border-box}
      .dash-mobile-popover.months{width:min(334px,calc(100vw - 16px));padding:10px}
      .dash-mobile-popover.schedules{left:auto;right:0;width:min(250px,calc(100vw - 24px))}
      .dash-mobile-month-picker{display:grid;grid-template-columns:1fr 1fr;gap:10px;max-height:280px}
      .dash-mobile-month-picker section{min-width:0;overflow:auto;border:1px solid rgba(15,23,42,.08);border-radius:9px;padding:3px}
      .dash-mobile-month-picker button{height:31px;font-size:11px}
      .dash-mobile-popover button{width:100%;height:36px;border:0;border-radius:8px;background:transparent;color:#344054;display:flex;align-items:center;gap:10px;padding:0 9px;font:inherit;font-size:12px;font-weight:950;text-align:left;cursor:pointer}
      .dash-mobile-popover button:hover,.dash-mobile-popover button.active{background:rgba(var(--primary-rgb),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .dash-mobile-popover button i{width:15px;text-align:center}
      .dash-mobile-popover button:disabled{opacity:.45;cursor:default;background:transparent}
      .dash-mobile-popover button.dash-type-chip-child{height:32px;padding-left:28px;font-size:11.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis}
      .dash-mobile-popover button.dash-type-chip.mixed{background:rgba(var(--primary-rgb),.04)}
      .dash-body,.dash-body.schedule-mode{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) auto;gap:0;padding:0;overflow-x:hidden;overflow-y:auto;background:#fff}
      .dash-shell{height:100%;background:#fff}
      .dash-left,.dash-body.events-mode .dash-left{overflow:hidden}
      .dash-right{display:none}
      .dash-card,.dash-schedule-card{border:0;border-radius:0;box-shadow:none}
      .dash-body.events-mode .dash-schedule-card{min-height:0}
      .dash-schedule-view,.dash-schedule-view .prs-wrap{min-height:0;min-width:0}
      .dash-schedule-view .prs-surface,.dash-schedule-view .prs-resource-scroll{border:0;border-radius:0;box-shadow:none;background:#fff}
      .dash-body.events-mode .dash-schedule-view .prs-surface{touch-action:none;overscroll-behavior:contain}
      .dash-schedule-view .prs-month,.dash-schedule-view .prs-month-head-row,.dash-schedule-view .prs-month-week,.dash-schedule-view .prs-month-item-track{min-width:100%!important;grid-template-columns:repeat(7,minmax(0,1fr))!important}
      .dash-schedule-view .prs-month-head-row{height:28px}
      .dash-schedule-view .prs-month-head{height:28px;font-size:9px}
      .dash-schedule-view .prs-month-week{min-height:max(84px,calc((100vh - 104px) / 6));flex-basis:max(84px,calc((100vh - 104px) / 6))}
      .dash-schedule-view .prs-month-week .prs-day{min-height:84px;padding:2px}
      .dash-schedule-view .prs-day-num{font-size:10px;line-height:15px;margin-bottom:0}
      .dash-schedule-view .prs-month-item-viewport{height:calc(100% - 17px)}
      .dash-schedule-view .prs-month-bar{margin:17px 1px 0}
      .dash-schedule-view .prs-month-bar .prs-work-chip,.dash-schedule-view .prs-month-day-peek-item .prs-work-chip{height:18px;min-height:18px;border-left-width:2px;border-radius:4px;padding:1px 2px;font-size:7px;line-height:1.1;box-shadow:none}
      .dash-schedule-view .prs-month-bar .prs-chip-bottom,.dash-schedule-view .prs-month-bar .prs-assignee,.dash-schedule-view .prs-month-bar .prs-work-chip:after{display:none}
      .dash-schedule-view .prs-month-overflow{width:calc(100% - 2px);height:13px;margin:0 1px 1px;padding:0 2px;font-size:7px;line-height:13px}
      .dash-body.events-mode .dash-schedule-view .prs-surface{width:100%;max-width:100%;overflow-x:hidden!important}
      .dash-body.events-mode .dash-schedule-view .prs-time-grid,.dash-body.events-mode .dash-schedule-view .prs-all-day-grid{width:100%!important;max-width:100%!important;box-sizing:border-box;grid-template-columns:40px repeat(var(--prs-days),minmax(0,1fr));min-width:100%!important}
      .dash-body.events-mode .dash-schedule-view .prs-time-head,.dash-body.events-mode .dash-schedule-view .prs-day-head,.dash-body.events-mode .dash-schedule-view .prs-all-day-cell{min-width:0;overflow:hidden}
      .dash-body.events-mode .dash-schedule-view .prs-slot{min-width:0;overflow:visible}.dash-body.events-mode .dash-schedule-view .prs-slot .prs-work-chip{z-index:4}
      /* Slots stay free of z-index (no stacking context, as on desktop): a
       * later slot's white background never paints over a longer chip that
       * starts in an earlier slot, and never takes its taps. */
      .dash-schedule-view .prs-time-grid.prs-time-header-grid{height:48px}
      .dash-schedule-view .prs-time-head,.dash-schedule-view .prs-day-head{height:48px;font-size:10px;line-height:1.1}
      .dash-schedule-view .prs-day-head{flex-direction:column;gap:2px}
      .dash-schedule-view .prs-day-head-desktop{display:none}
      .dash-schedule-view .prs-day-head-mobile{display:flex;flex-direction:column;align-items:center;line-height:1.05}
      .dash-schedule-view .prs-day-head-mobile strong{font-size:12px;color:#101828}
      .dash-schedule-view .prs-all-day-grid,.dash-schedule-view .prs-wrap.mobile-layout .prs-all-day-grid{top:48px}
      .dash-schedule-view .prs-all-day-grid:not(.week-overflow),.dash-schedule-view .prs-wrap.mobile-layout .prs-all-day-grid:not(.week-overflow){min-height:48px!important;height:auto!important;max-height:118px;grid-template-rows:auto!important;padding-bottom:4px;box-sizing:border-box}
      .dash-schedule-view .prs-all-day-label-cell{font-size:8px;line-height:1.05;text-align:center;text-transform:uppercase;padding:3px}
      .dash-schedule-view .prs-all-day-label-desktop{display:none}
      .dash-schedule-view .prs-all-day-label-mobile{display:inline}
      .dash-schedule-view .prs-all-day-cell{min-height:48px}
      .dash-schedule-view .prs-all-day-bar-top{margin:3px 1px 0}
      .dash-schedule-view .prs-all-day-bar-top .prs-work-chip{height:24px;min-height:24px;border-left-width:2px;border-radius:5px;padding:2px 3px;font-size:8px;box-shadow:none}
      .dash-schedule-view .prs-all-day-bar-top .prs-chip-bottom,.dash-schedule-view .prs-all-day-bar-top .prs-assignee{display:none}
      .dash-schedule-view .prs-time-label{height:48px;font-size:9px;padding-top:4px}
      .dash-schedule-view .prs-slot{height:48px}
      .dash-schedule-view .prs-work-chip.timed{border-left-width:2px;border-radius:6px;padding:3px;font-size:8px;box-shadow:none}
      .dash-schedule-view .prs-work-chip.timed .prs-chip-bottom,.dash-schedule-view .prs-work-chip.timed .prs-assignee,.dash-schedule-view .prs-work-chip.timed .prs-address{display:none}
      .dash-routing-tabs{display:flex;align-items:stretch;gap:2px;min-height:40px;padding:4px 6px;background:#fff;border-bottom:1px solid rgba(15,23,42,.08)}
      .dash-routing-tab{flex:1;min-width:0;border:0;border-radius:8px;background:transparent;color:#667085;font:inherit;font-size:12px;font-weight:1000;cursor:pointer}
      .dash-routing-tab.active{background:rgba(var(--primary-rgb),.10);color:var(--primary-readable,var(--primary,#d93025))}
      .dash-schedule-split.mobile-routing{gap:0;height:100%}
      .dash-schedule-split.mobile-routing .dash-schedule-pane{flex:1 1 auto;height:0;min-height:0}
      .dash-schedule-split.mobile-routing .dash-schedule-pane-title{min-height:30px;padding:3px 6px 4px;align-items:center;justify-content:flex-end}
      .dash-schedule-split.mobile-routing .dash-schedule-pane-title>span:first-child{display:none}
      .dash-schedule-split.mobile-routing .dash-schedule-pane-title.plain{display:none}
      .dash-schedule-split.mobile-routing .dash-routing-scale{border-radius:8px}
      .dash-schedule-split.mobile-routing .dash-routing-scale button{height:23px;padding:0 7px}
      .dash-schedule-split.mobile-routing .prs-resource-scroll{touch-action:pan-x;overscroll-behavior-x:contain}
      .dash-schedule-split.mobile-routing .psv-grid.psv-resource-grid{grid-template-columns:78px repeat(var(--slot-count,16),minmax(42px,1fr));min-width:calc(78px + var(--slot-count,16) * 42px)}
      .dash-schedule-split.mobile-routing .prs-resource-grid.mobile-resource-rows{grid-template-columns:repeat(var(--prs-days,56),minmax(44px,1fr));min-width:calc(var(--prs-days,56) * 44px)}
      .dash-schedule-split.mobile-routing .prs-resource-grid.mobile-resource-rows:before{display:none}
      .dash-schedule-split.mobile-routing .prs-resource-time-grid{grid-template-columns:82px repeat(var(--prs-slots,24),minmax(42px,1fr));min-width:calc(82px + var(--prs-slots,24) * 42px)}
      .dash-schedule-split.mobile-routing .psv-person,.dash-schedule-split.mobile-routing .prs-resource-label{padding:4px;font-size:10px}
      .dash-schedule-split.mobile-routing .psv-person small,.dash-schedule-split.mobile-routing .prs-resource-label small{display:none}
      .dash-schedule-split.mobile-routing .psv-resource-settings-btn{width:18px;height:18px;font-size:10px}
      .dash-schedule-split.mobile-routing .psv-hour{min-height:38px;padding:3px 1px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;font-size:10px;line-height:1}
      .dash-schedule-split.mobile-routing .psv-hour span{display:block}
      .dash-schedule-split.mobile-routing .prs-resource-day-head{padding:2px;font-size:9px;line-height:1.05}
      .dash-schedule-split.mobile-routing .prs-resource-day-head.today span:last-child:after{display:none}
      .dash-schedule-split.mobile-routing .prs-resource-label{position:sticky;left:0;z-index:6;min-height:34px;height:34px;padding:0 4px 0 6px;flex-direction:row;align-items:center;justify-content:space-between;font-size:12px;border-bottom:1px solid rgba(15,23,42,.08)}
      .dash-schedule-split.mobile-routing .prs-resource-label .psv-resource-label-main{max-width:100%}
      .dash-schedule-split.mobile-routing .prs-resource-cell{min-height:0}
      .dash-routing-placement-dock{flex:0 0 auto;position:relative;z-index:12;min-height:94px;padding:7px 8px 9px;background:#fff;border-top:1px solid rgba(15,23,42,.10);box-shadow:0 -8px 22px rgba(15,23,42,.07)}
      .dash-routing-placement-dock>strong{display:block;margin:0 0 6px;font-size:10px;font-weight:1000;letter-spacing:.06em;text-transform:uppercase;color:#667085}
      .dash-routing-placement-track{display:flex;gap:7px;overflow-x:auto;overscroll-behavior-x:contain;padding-bottom:2px}
      .dash-routing-placement-tile{flex:0 0 108px;min-height:58px;border:1px solid rgba(15,23,42,.10);border-radius:9px;background:#f8fafc;color:#101828;padding:7px;text-align:left;cursor:pointer}
      .dash-routing-placement-tile.selected{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .dash-routing-placement-tile.missing-address{border-color:#eaaa35;background:#fff8e8}
      .dash-routing-placement-tile strong,.dash-routing-placement-tile span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dash-routing-placement-tile strong{font-size:10px;font-weight:1000}
      .dash-routing-placement-tile span{margin-top:4px;font-size:9px;font-weight:850;color:#667085}
      .dash-routing-placement-empty{font-size:11px;font-weight:850;color:#98a2b3;padding:14px 3px}
      .dash-schedule-split.mobile-routing .prs-resource-time-head{font-size:9px;line-height:1.05}
      .dash-event-popover:not(.prs-event-tray){z-index:2147483000!important;top:0!important;right:0!important;bottom:0!important;left:0!important;width:100%!important;height:100dvh!important;max-width:none!important;max-height:none!important;border:0;border-radius:0;box-shadow:none;padding:16px;padding-top:max(16px,env(safe-area-inset-top));gap:12px}
      .dash-event-time-options{gap:10px 14px}.dash-event-switch{white-space:normal;min-width:0}
      .dash-event-pop-head .dash-event-time-fields,.dash-event-pop-head .dash-event-time-options,.dash-event-pop-head .dash-event-recurrence-fields{grid-column:1/-1}

      .dash-mobile-toolbar-placeholder{height:50px;background:#fff}
      .dash-event-pop-head{display:grid;grid-template-columns:minmax(0,1fr) 38px;column-gap:8px;align-items:center;padding-right:0}
      .dash-event-pop-project-name-row{margin-right:0}
      .dash-event-title-input{height:40px;padding:0 11px;font-size:15px}
      .dash-event-close{position:static;width:38px;height:38px}
      .dash-event-pop-meta{grid-column:1/-1;margin-top:10px}
      .dash-event-time-fields{margin-top:10px}
    `)}
    @media(min-width:721px){.prs-day-head-mobile,.prs-all-day-label-mobile{display:none}}
  `;

  // Install the tab styles as soon as this module is evaluated. The portal
  // runtime mounts apps asynchronously, so waiting until mount() can expose
  // the scheduling markup for a frame (or longer on a busy first load) before
  // its styles exist.
  injectCSS('dashboard_tab', css);

  function orgId(){ return String(cfg.userOrgId || cfg.orgId || '').trim(); }
  /* Session permission gate. Reads the signed-in user's effective permission
   * flags (Portal.currentUser.permissions); any of the '|'-separated keys
   * grants. Unknown sessions (permissions not loaded) stay permissive because
   * the API enforces the same rule on every write. */
  function sessionHasPermission(keys = ''){
    const wanted = String(keys || '').split('|').map((key) => key.trim()).filter(Boolean);
    const permissions = window.Portal?.currentUser?.permissions;
    if (!permissions || typeof permissions !== 'object' || !Object.keys(permissions).length) return true;
    return wanted.some((key) => permissions[key] === true || (permissions['*'] === true && permissions[key] !== false));
  }
  /* Whether this session may change the schedule (create, move, resize,
   * edit, lock or delete schedule items). Every renderer call and editor
   * surface in this app derives allowCreate/allowEdit/allowEventDrag and
   * read-only states from this one helper. */
  function canEditSchedule(){
    // Crew's Schedule tab never changes the schedule, whatever the person may do in Scheduling.
    return !crewMode && sessionHasPermission('manage_schedule');
  }
  /* GP-58: Scheduling's own setup (the guided experience appointments.setup). While it is not finished (the published
   * appointment-setup status has no applied_at), whoever can run it sees a Setup tag on the New appointment button,
   * and the button plays the setup every time, a skip included, before booking. pending is null when unknown (not
   * read yet, not this person's to run, or the read failed): no tag, and the button books as it always did. */
  const APPOINTMENT_SETUP_GUIDE = 'appointments.setup';
  const appointmentSetupState = { org:'', pending:null, loading:null, endedAt:0 };
  function canRunAppointmentSetup(){
    return !crewMode && window.Portal?.util?.hasPerm?.('manage_company_settings') === true && typeof window.FirstMateGuides?.play === 'function';
  }
  function appointmentSetupPending(){
    return appointmentSetupState.org === orgId() && appointmentSetupState.pending === true && canRunAppointmentSetup();
  }
  // A read nobody waited for (GP-400): once the schedule is on screen it is patched in, not drawn again.
  function showBackgroundRead(){
    if (dataLoaded && appliedSchedule.html) applyBackgroundSchedule();
    else render();
  }
  function loadAppointmentSetupStatus(force = false){
    const org = orgId();
    if (!org || !canRunAppointmentSetup() || !window.PlatformAPI?.publication?.read) return Promise.resolve(null);
    if (!force && appointmentSetupState.org === org && (appointmentSetupState.pending !== null || appointmentSetupState.loading)) return appointmentSetupState.loading || Promise.resolve(appointmentSetupState.pending);
    const before = appointmentSetupPending();
    if (appointmentSetupState.org !== org) Object.assign(appointmentSetupState, { org, pending:null });
    const loading = Promise.resolve()
      .then(() => window.PlatformAPI.publication.read(org, { provider:'appointment-setup', export:'status', target:{ scope:'organization', organizationId:org } }))
      .then((result) => { const value = result?.result ?? result; return value?.status === 'ready' && value.value?.answered ? value.value.answered.types !== true : null; }, () => null)
      .then((pending) => {
        if (appointmentSetupState.loading !== loading) return appointmentSetupState.pending;
        appointmentSetupState.loading = null;
        if (appointmentSetupState.org === org) appointmentSetupState.pending = pending;
        if (rootEl && appointmentSetupPending() !== before) showBackgroundRead();
        return pending;
      });
    appointmentSetupState.loading = loading;
    return loading;
  }
  // A setup that ended anywhere (its before_action trigger on this button, Settings, a replay): ask again, so the tag goes.
  window.addEventListener('fm:guides:ended', (event) => {
    if (event.detail?.id !== APPOINTMENT_SETUP_GUIDE) return;
    appointmentSetupState.endedAt = Date.now();
    void loadAppointmentSetupStatus(true);
    void loadAppointmentTypes(true);
  });
  /* GP-144: who sells. A sales appointment nobody is assigned to offers the salesperson setup (sales.team.setup) while
   * the organization has no salespeople at all, as a work item offers the workforce setup with no crews. Read once
   * from the published sales-team-setup status where that setup can play; null while unknown (no Set up). */
  const SALES_TEAM_SETUP_GUIDE = 'sales.team.setup';
  const salesTeamState = { org:'', none:null, departmentIds:[], loading:null };
  function loadSalesTeam(force = false){
    const org = orgId();
    if (!org || !guidesLibrary()?.experience?.(SALES_TEAM_SETUP_GUIDE) || !window.PlatformAPI?.publication?.read) return Promise.resolve(null);
    if (!force && salesTeamState.org === org && (salesTeamState.none !== null || salesTeamState.loading)) return salesTeamState.loading || Promise.resolve(salesTeamState.none);
    if (salesTeamState.org !== org) Object.assign(salesTeamState, { org, none:null, departmentIds:[] });
    const loading = Promise.resolve()
      .then(() => window.PlatformAPI.publication.read(org, { provider:'sales-team-setup', export:'status', target:{ scope:'organization', organizationId:org } }))
      .then((result) => { const value = result?.result ?? result; return value?.status === 'ready' ? value.value : null; }, () => null)
      .then((value) => {
        if (salesTeamState.loading !== loading) return salesTeamState.none;
        salesTeamState.loading = null;
        const before = salesTeamState.none;
        if (value && salesTeamState.org === org) Object.assign(salesTeamState, { none:!(Array.isArray(value.salespeople) && value.salespeople.length), departmentIds:value.department?.id ? [String(value.department.id)] : [] });
        if (rootEl && salesTeamState.none !== before) showBackgroundRead();
        return salesTeamState.none;
      });
    salesTeamState.loading = loading;
    return loading;
  }
  function noSalespeople(){
    return salesTeamState.org === orgId() && salesTeamState.none === true;
  }
  async function playSalesTeamSetup(button){
    const guides = guidesLibrary();
    if (!guides?.experience?.(SALES_TEAM_SETUP_GUIDE) || !guides?.play) return;
    if (button) button.disabled = true;
    try {
      await guides.play(SALES_TEAM_SETUP_GUIDE, { replay:true, force:true });
    } catch (error) {
      console.warn('The salesperson setup could not play.', error);
    } finally {
      if (button?.isConnected) button.disabled = false;
      void loadSalesTeam(true);
    }
  }
  /* GP-91: the event editor's type buttons are the organization's appointment types (the scheduling catalog's
   * presets, written by the appointment setup and edited in Settings › Scheduling), not a fixed list. presets is null
   * until read and empty when they cannot be read (no appointment slots, or the read failed): then the editor offers
   * the built-in Sales / Work / Delivery / Other. */
  const appointmentTypesState = { org:'', presets:null, loading:null };
  function appointmentTypes(){
    return appointmentTypesState.org === orgId() && Array.isArray(appointmentTypesState.presets) ? appointmentTypesState.presets : [];
  }
  function loadAppointmentTypes(force = false){
    const org = orgId();
    if (!org || typeof window.PlatformAPI?.appointments?.catalog !== 'function' || window.Portal?.appFlags?.has?.('scheduling', 'appointment_slots') === false) return Promise.resolve([]);
    if (!force && appointmentTypesState.org === org && (appointmentTypesState.presets !== null || appointmentTypesState.loading)) return appointmentTypesState.loading || Promise.resolve(appointmentTypes());
    if (appointmentTypesState.org !== org) Object.assign(appointmentTypesState, { org, presets:null });
    const loading = Promise.resolve()
      .then(() => window.PlatformAPI.appointments.catalog(org))
      .then((response) => (Array.isArray(response?.catalog?.presets) ? response.catalog.presets : []).filter((preset) => clean(preset?.id) && clean(preset?.label)), () => [])
      .then((presets) => {
        if (appointmentTypesState.loading === loading) appointmentTypesState.loading = null;
        if (appointmentTypesState.org !== org) return presets;
        const before = JSON.stringify(appointmentTypesState.presets);
        appointmentTypesState.presets = presets;
        // An open editor redraws with the types it did not have yet (or that Settings just changed).
        if (before !== JSON.stringify(presets) && eventDraftPopoverId && document.querySelector('.dash-event-popover')) renderEventDraftPopover(editorAnchorFor(eventDraftPopoverId));
        // The Show menu lists them (GP-690).
        else if (before !== JSON.stringify(presets) && !crewMode) render();
        return presets;
      });
    appointmentTypesState.loading = loading;
    return loading;
  }
  /* The built-in kind an appointment type's events are (sales, work, delivery), so the editor offers the right people
   * and the calendar files it under the right chip: the type's own event type, else what its departments, delivery
   * flag and who goes say. */
  function appointmentTypeEventTypeId(preset = {}){
    const config = preset.configuration || {};
    const departments = Array.isArray(config.department_ids) ? config.department_ids : [];
    if (clean(config.event_type_id)) return clean(config.event_type_id);
    if (config.delivery === true) return 'delivery';
    if (departments.includes('sales')) return 'sales_appointment';
    if (departments.includes('production') || (config.requirements || []).some((rule) => rule?.subject_type === 'resource_group')) return 'project_work';
    return 'appointment';
  }
  // The booking dialog's short names: "Sales appointment" is "Sales" on a button.
  function appointmentTypeButtonLabel(preset = {}){
    return clean(preset.label).replace(/ appointments$/i, '').replace(/ appointment$/i, '') || clean(preset.label);
  }
  function appointmentTypeTitle(preset = {}){
    return clean(preset.configuration?.title) || clean(preset.label);
  }
  function appointmentSetupText(){
    return (globalThis.PlatformLanguage?.text("scheduling","m_a5481224995f93","Set up your appointments") ?? "Set up your appointments");
  }
  function appointmentSetupTagHtml(){
    return `<span class="dash-setup-pill" aria-hidden="true">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_b06faf127e1505","Setup") ?? "Setup")}</span>`;
  }
  /* New appointment. While the setup is to do it plays first, every time (force: a skip or a put-off does not stop the
   * next press). The click its before_action trigger held and lets through when the setup ends (a script's click, not
   * the person's) has just seen the setup: it books. Whatever the setup ends with, the booking opens after it, as the
   * setup's skip note promises. */
  async function startNewAppointment(event){
    if (!canEditSchedule()) return;
    const letThrough = event?.isTrusted === false && Date.now() - appointmentSetupState.endedAt < 1500;
    if (appointmentSetupPending() && !letThrough) {
      // Someone may have finished it in another tab or window since the tag was drawn.
      const pending = await loadAppointmentSetupStatus(true);
      if (pending === true && canRunAppointmentSetup()) {
        const outcome = await window.FirstMateGuides.play(APPOINTMENT_SETUP_GUIDE, { replay:true, force:true }).catch(() => null);
        // Already showing (a second press): that one carries on and books when it ends.
        if (outcome?.status === 'busy') return;
      }
    }
    await openBookingWidget();
  }
  function scheduleReadOnlyMessage(){
    return (globalThis.PlatformLanguage?.text("scheduling","m_readonly_schedule","You can view the schedule, but you don't have permission to change it.") ?? "You can view the schedule, but you don't have permission to change it.");
  }
  function currentUserDoc(){
    const email = String(cfg.userEmail || window.__APP?.userEmail || '').trim().toLowerCase();
    const sessionUser = window.Portal?.currentUser?.user || {};
    const sessionId = clean(sessionUser.id || sessionUser.user_id);
    return (email ? users.find((user) => String(user.email || '').trim().toLowerCase() === email) : null)
      || (sessionId ? users.find((user) => clean(user.id) === sessionId) : null)
      || (sessionId ? sessionUser : null);
  }
  const SCHEDULE_USER_PREFS_KEY = 'fm:scheduling:user-preferences';
  function localSchedulePreferences(){
    try { return JSON.parse(window.localStorage?.getItem(SCHEDULE_USER_PREFS_KEY) || '{}') || {}; } catch (error) { return {}; }
  }
  /* GP-494: the person's own scheduling settings. The account copy (their org
   * user record, which the portal's session user carries from the first
   * paint, and the directory row once loaded) wins; this browser's copy
   * covers settings the account could not store, and the older per-browser
   * view/types keys are read once for people who chose them before. */
  function schedulePreferences(){
    const local = localSchedulePreferences();
    const legacy = {};
    const legacyView = readSchedulePref(SCHEDULE_VIEW_PREF_KEY);
    if (legacyView) legacy.view = legacyView;
    const legacyTypes = readSchedulePref(SCHEDULE_TYPES_PREF_KEY);
    if (legacyTypes) legacy.types = legacyTypes;
    const session = window.Portal?.currentUser?.user?.preferences?.scheduling;
    const listed = users.length ? currentUserDoc()?.preferences?.scheduling : null;
    return { ...legacy, ...local, ...(session && typeof session === 'object' ? session : {}), ...(listed && typeof listed === 'object' ? listed : {}) };
  }
  // The remembered Show chips; '' (never chosen) means all of them.
  function rememberedScheduleTypes(prefs = schedulePreferences()){
    // Crew mode has no Show filters: an office choice never hides their own work.
    if (crewMode) return null;
    return typeof prefs.types === 'string' ? scheduleTypesFromRoute(prefs.types) : null;
  }
  function applyUserSchedulePreferences(){
    if (schedulePrefsApplied) return;
    const me = currentUserDoc();
    const local = localSchedulePreferences();
    if (!me && !Object.keys(local).length) return;
    schedulePrefsApplied = true;
    const prefs = schedulePreferences();
    if (typeof prefs.live_travel === 'boolean') appointmentScheduleLiveTravel = prefs.live_travel;
    if (typeof prefs.production_live_travel === 'boolean') productionLiveTravel = prefs.production_live_travel;
    if (typeof prefs.production_vehicles === 'boolean') productionVehiclesVisible = prefs.production_vehicles;
    if (Number(prefs.gantt_zoom) > 0) ganttZoomPxPerDay = Number(prefs.gantt_zoom);
    if (['project', 'resource'].includes(clean(prefs.gantt_group_by))) ganttGroupBy = clean(prefs.gantt_group_by);
    // View and Show chips were chosen at mount from what was known then; the
    // account copy read since (another device's choice) replaces them unless
    // the link named them or the person has already changed them here.
    if (!scheduleStateTouched) {
      const view = clean(prefs.view);
      if (!routeNamedView && scheduleViewAllowed(view) && view !== viewMode) {
        viewMode = view;
        routeSpecifiedView = true;
        if (viewMode === 'gantt') pendingGanttScrollDate = { date:anchorDate, fraction:0.25 };
        syncScheduleRoute({ scheduleView:viewMode, date:routeDate() }, { history:'replace', source:'schedule-preferences', ownedKeys:['scheduleView','date'] });
      }
      const types = routeNamedTypes ? null : rememberedScheduleTypes(prefs);
      if (types && types.join(',') !== activeScheduleTypes().join(',')) {
        applyScheduleTypes(types);
        syncScheduleRoute({ scheduleType:scheduleTypeRouteValue() }, { history:'replace', source:'schedule-preferences', ownedKeys:['scheduleType'] });
      }
      if (typeof prefs.rail_open === 'boolean' && railChoice === null) railChoice = prefs.rail_open;
      restoreHiddenDepartments(prefs);
      restoreHiddenLayers(prefs);
      restoreHiddenTypes(prefs);
    }
  }
  /* Saves the signed-in person's own scheduling view settings (their own
   * user record's preferences — every member may write those), and keeps a
   * copy in this browser. A refused save is not retried for the session. */
  async function persistSchedulePreference(patch = {}){
    // The whole scheduling object is sent (the server merges per top-level
    // preference), so it starts from every copy known, not only the
    // directory row, which may not carry preferences for this person.
    const scheduling = { ...schedulePreferences(), ...patch };
    try { window.localStorage?.setItem(SCHEDULE_USER_PREFS_KEY, JSON.stringify({ ...localSchedulePreferences(), ...patch })); } catch (error) {}
    const sessionUser = window.Portal?.currentUser?.user;
    if (sessionUser && typeof sessionUser === 'object') sessionUser.preferences = { ...(sessionUser.preferences || {}), scheduling };
    const me = currentUserDoc();
    if (!me?.id || !window.PlatformAPI?.documents?.setField || persistSchedulePreference._refused) return;
    const preferences = { ...(me.preferences || {}), scheduling };
    me.preferences = preferences;
    try {
      await window.PlatformAPI.documents.setField(orgId(), 'users', me.id, 'preferences', preferences, { kind:'user_preferences' });
    } catch (error) {
      if ([401, 403].includes(Number(error?.status))) persistSchedulePreference._refused = true;
      console.warn('Could not save scheduling preference', error);
    }
  }
  function ganttViewEnabled(){
    if (crewMode) return false;
    const has = window.Portal?.appFlags?.has;
    return typeof has === 'function' ? has('scheduling', 'gantt') !== false : true;
  }
  function routingViewEnabled(){
    if (crewMode) return false;
    const has = window.Portal?.appFlags?.has;
    return typeof has === 'function' ? has('scheduling', 'routing') !== false : true;
  }
  /* GP-638: Calendar, Routing and Gantt (Timeline) are Scheduling's sub-tabs (docs/architecture/app-groups-and-headers.md):
   * More apps lists them under Scheduling, to open or pin each to the left column. A sub-tab's id is its scheduleView
   * value; `calendar` opens the calendar at the person's last range (day, 4 day, week or month). A view pinned on its
   * own is its own app (left-column-pins.js, GP-474): opened from its pin Scheduling shows it alone, titled with its
   * name and with no view switch; otherwise Scheduling leaves it out of the switch, its default and its remembered
   * view until it is unpinned. Crew's Schedule tab has no sub-tabs. */
  const SCHEDULING_APP_ID = 'portal.scheduling';
  const CALENDAR_VIEWS = ['day', '4day', 'week', 'month'];
  const SCHEDULE_SURFACES = ['calendar', 'appointment_schedule', 'gantt'];
  let calendarRangeSeen = false;
  const leftColumnPins = () => window.FirstMateLeftColumnPins;
  const scheduleTerm = (key, fallback) => window.Portal?.terminology?.get?.(key, fallback) || fallback;
  function routingViewLabel(){
    return scheduleTerm('scheduling.routing_view', window.PlatformScheduling?.labelFor?.(schedulingConfig, 'ui', 'routing_mode') || 'Routing');
  }
  function scheduleSurfaceOf(view){
    return view === 'appointment_schedule' || view === 'gantt' ? view : 'calendar';
  }
  function scheduleSurfaceEnabled(surface){
    if (surface === 'appointment_schedule') return routingViewEnabled();
    if (surface === 'gantt') return ganttViewEnabled();
    return surface === 'calendar';
  }
  // Scheduling's views as sub-tabs, in the order the person gave them in More apps.
  function scheduleSurfaceItems(){
    const items = [
      { id:'calendar', title:scheduleTerm('scheduling.calendar_view', 'Calendar'), icon:'fa-calendar-days' },
      { id:'appointment_schedule', title:routingViewLabel(), icon:'fa-route' },
      { id:'gantt', title:scheduleTerm('scheduling.gantt_view', 'Timeline'), icon:'fa-chart-gantt' }
    ].filter((item) => scheduleSurfaceEnabled(item.id));
    return leftColumnPins()?.orderSubviews ? leftColumnPins().orderSubviews(SCHEDULING_APP_ID, items) : items;
  }
  if (!crewMode) window.AppChrome?.registerSubtabs?.(SCHEDULING_APP_ID, { param:'scheduleView', icon:'fa-calendar-days', items:() => scheduleSurfaceItems() });
  // The view this tab shows alone because it was opened from its pin, else ''.
  function standaloneScheduleSurface(route){
    if (crewMode) return '';
    const id = clean(leftColumnPins()?.standalone?.(SCHEDULING_APP_ID, route));
    return SCHEDULE_SURFACES.includes(id) && scheduleSurfaceEnabled(id) ? id : '';
  }
  // Views pinned on their own, left out of the switch; none while one stands alone, and never every view.
  function pinnedOutScheduleSurfaces(){
    if (crewMode || standaloneScheduleSurface()) return new Set();
    const out = new Set([...(leftColumnPins()?.pinnedOut?.(SCHEDULING_APP_ID) || [])].filter((id) => SCHEDULE_SURFACES.includes(id)));
    return SCHEDULE_SURFACES.some((id) => scheduleSurfaceEnabled(id) && !out.has(id)) ? out : new Set();
  }
  function scheduleSurfaceShown(surface){
    const alone = standaloneScheduleSurface();
    return scheduleSurfaceEnabled(surface) && (alone ? surface === alone : !pinnedOutScheduleSurfaces().has(surface));
  }
  // The calendar range to open Calendar on: the one on screen, else the person's last.
  function calendarRange(){
    if (CALENDAR_VIEWS.includes(viewMode)) return viewMode;
    if (calendarRangeSeen) return lastCalendarView;
    const prefs = schedulePreferences();
    return [clean(prefs.calendar_view), clean(prefs.view)].find((view) => CALENDAR_VIEWS.includes(view)) || (isMobileScheduleLayout() ? '4day' : lastCalendarView);
  }
  // A scheduleView value as a view: `calendar` is the calendar at its range.
  function scheduleViewFromRoute(value){
    const view = clean(value);
    return view === 'calendar' ? calendarRange() : view;
  }
  // The view to show when the one asked for is not offered here: the standalone view, else the remembered view, else
  // the first view the switch shows.
  function fallbackScheduleView(){
    const alone = standaloneScheduleSurface();
    if (alone) return alone === 'calendar' ? calendarRange() : alone;
    const remembered = clean(schedulePreferences().view);
    if (scheduleViewAllowed(remembered)) return remembered;
    const first = scheduleSurfaceItems().find((item) => scheduleSurfaceShown(item.id))?.id || 'calendar';
    return first === 'calendar' ? calendarRange() : first;
  }
  function travelTimeEnabled(){
    const has = window.Portal?.appFlags?.has;
    return typeof has === 'function' ? has('scheduling', 'travel_time') !== false : true;
  }
  function branchId(){ return window.Portal.branchModules?.currentBranchId?.() || cfg.userBranchId || cfg.branchId || 'default'; }
  function normalizeProjectConfig(config = {}){
    const mode = clean(config?.title_mode || config?.project_title_mode || 'all_contacts');
    return {
      ...(config && typeof config === 'object' ? config : {}),
      title_mode:['all_contacts','customer_name','address','manual'].includes(mode) ? mode : 'all_contacts'
    };
  }
  function validDate(value){
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function startOfDay(date){ const d = validDate(date); if (!d) return null; d.setHours(0,0,0,0); return d; }
  function addDays(date, days){ const d = new Date(date); d.setDate(d.getDate() + days); return d; }
  function sameDay(a, b){ const left = startOfDay(a); const right = startOfDay(b); return !!left && !!right && left.getTime() === right.getTime(); }
  function weekStart(date){ const d = startOfDay(date) || startOfDay(new Date()); d.setDate(d.getDate() - d.getDay()); return d; }
  function monthStart(date){ return new Date(date.getFullYear(), date.getMonth(), 1); }
  function monthEnd(date){ return new Date(date.getFullYear(), date.getMonth() + 1, 1); }
  function routeDate(value = anchorDate){
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  /* date=YYYY-MM-DD from a link; anything that is not a real calendar date
   * (2026-13-45, 2026-00-10, garbage) is ignored instead of crashing. */
  // Links can open at most ten years either side of today: far-off dates
  // would make the Timeline lay out every day in between.
  const ROUTE_YEAR_MIN = new Date().getFullYear() - 10;
  const ROUTE_YEAR_MAX = new Date().getFullYear() + 10;
  function parseRouteDate(value){
    const text = clean(value);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return null;
    // Years outside that range are clamped (0000-01-01 → the earliest year).
    const year = Math.max(ROUTE_YEAR_MIN, Math.min(ROUTE_YEAR_MAX, Number(match[1])));
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const date = new Date(year, month, day, 12, 0, 0, 0);
    // A day that doesn't exist in its month (2026-02-30) is not rolled over.
    if (!Number.isFinite(date.getTime()) || date.getMonth() !== month || date.getDate() !== day) return null;
    return date;
  }
  const SCHEDULE_TYPE_KEYS = ['sales', 'production', 'other'];
  /* scheduleType= carries the Show chips: one type (sales | production |
   * materials, as documented) or a comma list; "none" hides everything. */
  function scheduleTypesFromRoute(value){
    const text = clean(value).toLowerCase();
    if (!text) return null;
    if (text === 'none') return [];
    const list = [...new Set(text.split(',').map((item) => item.trim()).map((item) => item === 'materials' ? 'production' : item).filter((item) => SCHEDULE_TYPE_KEYS.includes(item)))];
    return list.length ? list : null;
  }
  function applyScheduleTypes(list = SCHEDULE_TYPE_KEYS){
    showSalesSchedule = list.includes('sales');
    showProductionSchedule = list.includes('production');
    showOtherSchedule = list.includes('other');
    scheduleMode = showSalesSchedule ? 'sales' : (showProductionSchedule ? 'production' : 'sales');
  }
  function scheduleTypeRouteValue(){
    const active = activeScheduleTypes();
    if (active.length === SCHEDULE_TYPE_KEYS.length) return null;
    return active.length ? active.join(',') : 'none';
  }
  const SCHEDULE_VIEW_PREF_KEY = 'fm:scheduling:view';
  const SCHEDULE_TYPES_PREF_KEY = 'fm:scheduling:types';
  function readSchedulePref(key){
    try { return window.localStorage?.getItem(key) || ''; } catch (error) { return ''; }
  }
  function scheduleViewAllowed(view = ''){
    return ['day','4day','week','month','appointment_schedule','gantt'].includes(view)
      && (view !== 'gantt' || ganttViewEnabled())
      && (view !== 'appointment_schedule' || routingViewEnabled())
      && scheduleSurfaceShown(scheduleSurfaceOf(view));
  }
  /* GP-354: the layout follows the app's own width, not the window's: the
   * docked assistant narrows the tab without resizing the window. It is
   * written to <html> as data-dash-width tokens that the CSS reads beside
   * its window @media rules. Thresholds match the old window widths with the
   * collapsed sidebar: 1320 -> 1250 (compact), 1100 -> 1030 (narrow), and
   * 720 is the phone layout.
   * GP-570: the width is the tab's own, less the docked column's place
   * beside it (PlatformAssistant.dock.column), never .dash-body's: what the
   * dock pushes aside depends on the layout drawn (and slides), so measuring
   * it flipped desktop -> phone -> desktop without end. */
  const APP_WIDTHS = [['compact', 1250], ['narrow', 1030], ['phone', 720]];
  function measureAppWidth(){
    if (!rootEl?.isConnected) return 0;
    const style = getComputedStyle(rootEl);
    const inner = rootEl.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    if (!(inner > 0)) return 0;
    const box = rootEl.getBoundingClientRect();
    let left = box.left + rootEl.clientLeft + (parseFloat(style.paddingLeft) || 0);
    let right = left + inner;
    // The column's footprint over the tab (none when it pushed the whole tab aside or floats over a map).
    const column = window.PlatformAssistant?.dock?.column?.(rootEl);
    if (column && !column.floating) {
      if (column.side === 'left') left = Math.max(left, column.right + column.gap);
      else right = Math.min(right, column.left - column.gap);
    }
    const width = right - left;
    return width > 0 ? Math.round(width) : 0;
  }
  function syncAppWidth(){
    const width = measureAppWidth();
    if (width) appWidth = width;
    // A hidden instance (Crew's Schedule while Scheduling shows, GP-564) leaves the page's tokens alone.
    if (!rootEl || !width) return;
    // On the page root: the event editor and other popovers live in <body>.
    const tokens = APP_WIDTHS.filter(([, max]) => appWidth && appWidth <= max).map(([token]) => token).join(' ');
    if (document.documentElement.getAttribute('data-dash-width') !== tokens) document.documentElement.setAttribute('data-dash-width', tokens);
    // The shared calendar's phone rules (platform-schedule-view) follow too.
    rootEl.toggleAttribute('data-prs-phone', !!appWidth && appWidth <= 720);
  }
  function watchAppWidth(){
    if (typeof ResizeObserver !== 'function' || !rootEl) return;
    if (!appWidthObserver) appWidthObserver = new ResizeObserver(appWidthChanged);
    appWidthObserver.disconnect();
    appWidthObserver.observe(rootEl);
  }
  // Measured a frame later; a new width that keeps the same layout draws nothing again.
  function appWidthChanged(){
    cancelAnimationFrame(watchAppWidth.frame);
    watchAppWidth.frame = requestAnimationFrame(() => {
      if (!rootEl) return;
      const before = appWidth;
      syncAppWidth();
      if (appWidth !== before) onLayoutResize();
    });
  }
  // The docked assistant came, went, moved or changed width: the room the tab has changed with no resize of it.
  window.addEventListener('fm:assistant:dock-column', appWidthChanged);
  function isMobileScheduleLayout(){
    if (window.matchMedia?.('(max-width: 720px)').matches === true) return true;
    return !!appWidth && appWidth <= 720;
  }
  function openMobileTray(){
    if (mobileTrayCloseTimer) window.clearTimeout(mobileTrayCloseTimer);
    mobileTrayCloseTimer = null;
    mobileTrayClosing = false;
    mobileTrayOpen = true;
  }
  function closeMobileTray(){
    if (!mobileTrayOpen || mobileTrayClosing) return;
    mobileTrayClosing = true;
    if (mobileTrayCloseTimer) window.clearTimeout(mobileTrayCloseTimer);
    mobileTrayCloseTimer = window.setTimeout(() => {
      mobileTrayOpen = false;
      mobileTrayClosing = false;
      mobileTrayCloseTimer = null;
      render();
    }, 210);
  }
  function mobileMonthChoices(){
    return Array.from({ length:25 }, (_, index) => new Date(anchorDate.getFullYear(), anchorDate.getMonth() + index - 12, 1));
  }
  function mobileYearChoices(){
    return Array.from({ length:25 }, (_, index) => mobilePickerYear + index - 12);
  }
  // Crew's Schedule tab routes only its view, date and day (the crew package's route keys in the apps manifest).
  const CREW_ROUTE_KEYS = ['scheduleView', 'date', 'day'];
  function syncScheduleRoute(patch = {}, options = {}){
    if (window.Portal?.navigation?.applying) return;
    let ownedKeys = options.ownedKeys || Object.keys(patch);
    if (crewMode) {
      patch = Object.fromEntries(Object.entries(patch).filter(([key]) => CREW_ROUTE_KEYS.includes(key)));
      ownedKeys = ownedKeys.filter((key) => CREW_ROUTE_KEYS.includes(key));
      if (!ownedKeys.length) return;
    }
    // Calendar standing alone keeps `calendar` in the route (its pin's route), whatever its range.
    if (CALENDAR_VIEWS.includes(patch.scheduleView) && standaloneScheduleSurface() === 'calendar') patch = { ...patch, scheduleView:'calendar' };
    window.Portal?.navigation?.write?.({ tab:SCHEDULE_TAB, ...patch }, {
      history:options.history || 'replace',
      source:options.source || 'scheduling',
      ownedKeys
    });
  }
  function fmtTime(date){ const value = validDate(date); return value ? value.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }) : '' ; }
  function fmtDayTime(date){
    const value = validDate(date);
    if (!value) return '';
    const time = fmtTime(value);
    const today = new Date();
    if (value.getFullYear() === today.getFullYear() && value.getMonth() === today.getMonth() && value.getDate() === today.getDate()) return time;
    return `${value.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' })} · ${time}`;
  }
  function eventStart(event){ return window.PlatformScheduling?.eventStart?.(event) || null; }
  function eventEnd(event){ return window.PlatformScheduling?.eventEnd?.(event) || eventStart(event); }
  function eventProject(event){ return projects.find((project) => String(project.id) === String(event.project_id)) || {}; }
  function dayNumber(dateValue){
    const date = new Date(`${dateValue}T12:00:00`);
    return Number.isFinite(date.getTime()) ? date.getDay() : new Date().getDay();
  }
  function appointmentWindowForDate(dateValue){
    const availability = schedulingConfig?.availability || schedulingConfig?.scheduling?.availability || {};
    if (!availability.apply_limits_to_internal_users) return { start: '08:00', end: '18:00' };
    const globalStart = clean(availability.sales_appointment_start_time || '09:00') || '09:00';
    const globalEnd = clean(availability.sales_appointment_end_time || '17:00') || '17:00';
    const targetDay = dayNumber(dateValue);
    const workingHours = Array.isArray(availability.working_hours) ? availability.working_hours : [];
    const matching = workingHours.find((entry) => Array.isArray(entry?.days) && entry.days.map(Number).includes(targetDay));
    if (!matching) {
      return {
        start: globalStart,
        end: globalEnd,
        disabled: true,
        message: (globalThis.PlatformLanguage?.text("scheduling","m_40cdabf6fe63f1","No slots available for this day because this day is turned off.") ?? "No slots available for this day because this day is turned off.")
      };
    }
    return {
      start: clean(matching.start || matching.start_time || globalStart) || globalStart,
      end: clean(matching.end || matching.end_time || globalEnd) || globalEnd,
    };
  }
  function minutesForClock(value = '', fallback = 0){
    const match = /^(\d{1,2}):(\d{2})/.exec(clean(value));
    if (!match) return fallback;
    return Math.max(0, Math.min(24 * 60, Number(match[1]) * 60 + Number(match[2])));
  }
  const FILTER_TYPES = {
    user: { label: (globalThis.PlatformLanguage?.text("scheduling","m_dfd6687ea85fad","User") ?? "User"), icon: 'fa-user' },
    lead_source: { label: (globalThis.PlatformLanguage?.text("scheduling","m_666e28a29b15b2","Lead Source") ?? "Lead Source"), icon: 'fa-bullhorn' },
    city: { label: (globalThis.PlatformLanguage?.text("scheduling","m_38e1463e6f0488","City") ?? "City"), icon: 'fa-location-dot' },
  };
  function clean(value){ return String(value ?? '').trim(); }
  function norm(value){ return clean(value).toLowerCase(); }
  function eventTypeId(event = {}){
    event = event || {};
    return clean(event.event_type_default_id || event.type_id || event.event_type_id || event.type);
  }
  function eventKind(event = {}){
    event = event || {};
    return clean(window.PlatformScheduling?.eventKind?.(event) || event.kind || event.event_kind || event.schedule_item_kind || eventTypeId(event)).toLowerCase().replace(/[\s-]+/g, '_');
  }
  function productionResourceType(event = {}){
    event = event || {};
    const explicit = clean(event.resource_type).toLowerCase().replace(/[\s-]+/g, '_');
    if (['material', 'labor', 'equipment'].includes(explicit)) return explicit;
    const scheduleKind = clean(event.schedule_item_kind || event.scheduleItemKind).toLowerCase().replace(/[\s-]+/g, '_');
    if (['material_delivery', 'materials_delivery'].includes(scheduleKind)) return 'material';
    if (['labor', 'equipment'].includes(scheduleKind)) return scheduleKind;
    return '';
  }
  function isSalesEvent(event){ return !!event && (Array.isArray(event.department_ids)?event.department_ids.includes('sales'):eventKind(event)==='sales_appointment'); }
  function isSalesFollowUpEvent(event){ return !!event && eventKind(event) === 'sales_follow_up'; }
  /* A project's schedule section (Timeline group): production-side, but
   * never a placement of its own. */
  function isProjectSection(event){
    return !!event && !!clean(event.project_id) && event.floating_event !== true
      && window.PlatformScheduling?.eventIsSpan?.(event) === true;
  }
  /* An item that sits under another one (a piece of its parent). */
  function eventIsChild(event){
    return !!clean(window.PlatformScheduling?.eventParentId?.(event || {}));
  }
  function isProductionEvent(event){
    if (!event) return false;
    if(Array.isArray(event.department_ids))return event.department_ids.includes('production');
    const resourceType = productionResourceType(event);
    return resourceType === 'labor' || resourceType === 'equipment' || eventKind(event) === 'project_work';
  }
  function isMaterialEvent(event){
    if (!event) return false;
    const resourceType = productionResourceType(event);
    if (resourceType === 'labor' || resourceType === 'equipment') return false;
    if (resourceType === 'material') return true;
    if (window.PlatformScheduleView?.isMaterialDeliveryEvent?.(event)) return true;
    const kind = eventKind(event);
    const type = eventTypeId(event).toLowerCase().replace(/[\s-]+/g, '_');
    const sourceType = clean(event?.source_ref?.type || event?.source?.type || event?.source_type).toLowerCase().replace(/[\s-]+/g, '_');
    return kind === 'material_delivery' || kind === 'materials_delivery' || type === 'delivery' || type === 'material_delivery' || type.startsWith('material_delivery_') || ['material_list','materials_list'].includes(sourceType);
  }
  function isVehicleBooking(event = {}){
    return event.vehicle_booking === true || eventKind(event) === 'equipment_booking';
  }
  function calendarEventCategory(event = {}){
    if (isSalesEvent(event) || isSalesFollowUpEvent(event)) return 'sales';
    if (isProductionEvent(event) || isMaterialEvent(event)) return 'production';
    // A project's schedule group (e.g. "Roof Replacement") is production
    // work, so it follows the Production chip rather than Other.
    if (isProjectSection(event)) return 'production';
    return 'other';
  }
  function eventIsScheduled(event){
    if (window.PlatformScheduling?.eventIsScheduled) return window.PlatformScheduling.eventIsScheduled(event);
    return clean(event?.status).toLowerCase() !== 'unscheduled' && !!eventStart(event);
  }
  function eventIsLocked(event){
    return window.PlatformScheduling?.eventIsLocked?.(event) === true
      || window.PlatformScheduleView?.eventIsLocked?.(event) === true
      || event?.schedule_locked === true
      || event?.locked === true;
  }
  function materialEventIsOrdered(event = {}){
    if (window.PlatformScheduleView?.materialDeliveryIsOrdered) return window.PlatformScheduleView.materialDeliveryIsOrdered(event);
    const status = clean(event.order_status || event.material_order_status || event.order?.status).toLowerCase();
    return event.ordered === true || event.is_ordered === true || ['ordered','submitted','confirmed','processing','scheduled','delivering','partially_delivered','delivered'].includes(status);
  }
  /* What the delivery is for ("Dry-In"), not its list (GP-237). */
  function materialDeliveryTitle(event = {}){
    const name = window.PlatformScheduling?.materialDeliveryName?.(event, [...(eventProject(event).events || []), ...events]);
    if (name) return name;
    const list = event.material_list && typeof event.material_list === 'object' ? event.material_list : {};
    const title = clean(event.title || event.list_title || list.title || list.name);
    return title.replace(/\s+delivery$/i, '').trim() || 'Materials';
  }
  function materialDeliveryLabel(event = {}){
    return ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_125c945f2583c5",`${v0} Delivery`,{v0}) ?? `${v0} Delivery`)(materialDeliveryTitle(event));
  }
  function materialDeliveryQueueTitle(event = {}){
    return (String(escapeHtml(materialDeliveryTitle(event))) + "<span class=\"dash-appt-kind\">" + (globalThis.PlatformLanguage?.text("scheduling","m_6450c5cf07510a"," — delivery") ?? " — delivery") + "</span>");
  }
  function eventMaterialListId(event = {}){
    return clean(window.PlatformScheduling?.materialListId?.(event)
      || event.source_ref?.id
      || event.source?.id);
  }
  function materialScheduleAvailable(){
    return allEvents.some(isMaterialEvent)
      || !!clean(materialScheduleEventId)
      || !!clean(pendingScheduleFocus?.material_list_id || pendingScheduleFocus?.materialListId);
  }
  function activeScheduleTypes(){
    const types = [];
    if (showSalesSchedule) types.push('sales');
    if (showProductionSchedule) types.push('production');
    if (showOtherSchedule) types.push('other');
    return types;
  }
  function scheduleTypeActive(type){
    return activeScheduleTypes().includes(type);
  }
  const hiddenAppointmentDepartments=new Set();
  // The organization's own active departments, never a stand-in Sales and Production (GP-679).
  function schedulingDepartments(){return (schedulingConfig?.appointment_catalog?.departments||[]).filter(d=>d.status!=='archived');}
  function eventDepartments(event){return Array.isArray(event.department_ids)?event.department_ids:[calendarEventCategory(event)].filter(id=>id!=='other');}
  // GP-58: the department chips filter between real departments. An organization with none has no chips (not even
  // 'No department', which then means every event), so nothing is filtered out where nothing could turn it back on.
  // 'No department' is offered only beside them and while some event has no department: otherwise it filters nothing.
  // GP-494: the department chips (Sales, Production, other departments, No
  // department) are remembered like the Show chips: in the link and in the
  // person's own scheduling preferences.
  function rememberShownSchedules(){
    scheduleMode = showSalesSchedule ? 'sales' : (showProductionSchedule ? 'production' : 'sales');
    scheduleStateTouched = true;
    const typesValue = scheduleTypeRouteValue();
    persistSchedulePreference({ types:typesValue || '', hidden_departments:[...hiddenAppointmentDepartments] });
    syncScheduleRoute({ scheduleType:typesValue }, { history:'replace', source:'schedule-type', ownedKeys:['scheduleType'] });
  }
  function restoreHiddenDepartments(prefs){
    if (crewMode || !Array.isArray(prefs.hidden_departments)) return;
    hiddenAppointmentDepartments.clear();
    prefs.hidden_departments.map(clean).filter(Boolean).forEach((id) => hiddenAppointmentDepartments.add(id));
  }
  // Crew see only their own work: no schedule filters there.
  function departmentFiltersOffered(){return !crewMode&&schedulingDepartments().length>0;}
  function noDepartmentFilterOffered(){return departmentFiltersOffered()&&(!showOtherSchedule||allEvents.some(event=>!eventDepartments(event).length)||floatingEvents.some(event=>!eventDepartments(event).length)||departmentTypes('other').length>0);}
  function departmentVisible(id){if(!departmentFiltersOffered())return true;if(id!=='other'&&!schedulingDepartments().some(d=>d.id===id))return true;return id==='sales'?showSalesSchedule:id==='production'?showProductionSchedule:id==='other'?showOtherSchedule:!hiddenAppointmentDepartments.has(id);}
  function departmentFiltersHtml(){
    if(!departmentFiltersOffered())return '';
    return departmentFilterItems().map(scheduleFilterChipsHtml).join('')+(schedulingConfig?.appointment_catalog?.groups||[]).map(g=>`<button type="button" class="dash-btn" data-department-group="${escapeHtml(g.id)}">${escapeHtml(g.label)}</button>`).join('');
  }
  // A Show menu row as phone chips: the row, then its types indented under it (GP-690).
  function scheduleFilterChipsHtml(item){
    const chip=(row,child)=>`<button type="button" class="dash-type-chip${child?' dash-type-chip-child':''}${row.on?' active':''}${row.on==='mixed'?' mixed':''}" ${row.attrs} aria-pressed="${row.on==='mixed'?'mixed':row.on?'true':'false'}"${row.title?` title="${escapeHtml(row.title)}"`:''}>${row.icon?`<i class="fas ${escapeHtml(row.icon)}" aria-hidden="true"></i> `:''}${escapeHtml(row.label)}</button>`;
    return chip(item,false)+(item.children||[]).map((row)=>chip(row,true)).join('');
  }
  // The same filters as data for the shared header (GP-479): rows of its Show menu.
  function departmentFilterItems(){
    if(!departmentFiltersOffered())return [];
    const item=(id,label)=>{const on=departmentVisible(id);const children=scheduleTypeRows(departmentTypes(id),on,`department:${id}`);return {label,on:on&&children.some((child)=>!child.on)?'mixed':on,attrs:`data-appointment-department="${escapeHtml(id)}"`,children};};
    return [...schedulingDepartments().map(d=>item(d.id,d.label)),...(noDepartmentFilterOffered()?[item('other',(globalThis.PlatformLanguage?.text("scheduling","m_1219b46c201c34","No department") ?? "No department"))]:[])];
  }
  /* GP-690: each appointment type and each layer's type can be turned off on its own, under its department or layer in
   * the Show menu (the row above it turns them all off at once). What is off is remembered in the person's own scheduling
   * preferences (`hidden_types`), by appointment type id (an event's appointment_preset_id) or layer type id. */
  const hiddenScheduleTypes=new Set();
  function restoreHiddenTypes(prefs){
    if(crewMode||!Array.isArray(prefs.hidden_types))return;
    hiddenScheduleTypes.clear();
    prefs.hidden_types.map(clean).filter(Boolean).forEach((id)=>hiddenScheduleTypes.add(id));
  }
  // The type an event is hidden by: its appointment type, else its layer's type.
  function eventHiddenType(event){return clean(event?.appointment_preset_id)||(clean(event?.schedule_layer)?eventTypeId(event):'');}
  // The appointment types filed under a department ('other': the types with no department).
  function departmentTypes(id){
    const known=new Set(schedulingDepartments().map((d)=>d.id));
    return appointmentTypes().filter((preset)=>{const ids=(preset.configuration?.department_ids||[]).filter((d)=>known.has(d));return id==='other'?!ids.length:ids.includes(id);}).map((preset)=>({id:clean(preset.id),label:appointmentTypeTitle(preset)}));
  }
  function scheduleTypeRows(types,parentOn,parent){
    return types.filter((type)=>type.id).map((type)=>({label:type.label,on:parentOn&&!hiddenScheduleTypes.has(type.id),attrs:`data-schedule-type="${escapeHtml(type.id)}" data-schedule-type-parent="${escapeHtml(parent)}"`}));
  }
  // An organization with no departments still hides appointment types one by one: a section of its own.
  function appointmentTypeFilterItems(){
    if(crewMode||departmentFiltersOffered())return [];
    return scheduleTypeRows(appointmentTypes().map((preset)=>({id:clean(preset.id),label:appointmentTypeTitle(preset)})),true,'');
  }
  // The types under a Show menu row ('department:<id>' or 'layer:<id>').
  function scheduleParentTypeIds(parent){
    const [kind,id]=[parent.slice(0,parent.indexOf(':')),parent.slice(parent.indexOf(':')+1)];
    if(kind==='department')return departmentTypes(id).map((type)=>type.id);
    if(kind==='layer')return (scheduleLayerList.find((layer)=>clean(layer.id)===id)?.types||[]).map((type)=>clean(type.id)).filter(Boolean);
    return [];
  }
  function scheduleParentOn(parent){
    const id=parent.slice(parent.indexOf(':')+1);
    return parent.startsWith('layer:')?!hiddenScheduleLayers.has(id):parent.startsWith('department:')?departmentVisible(id):true;
  }
  function setDepartmentShown(id,on){
    if(id==='sales')showSalesSchedule=on;else if(id==='production')showProductionSchedule=on;else if(id==='other')showOtherSchedule=on;else if(on)hiddenAppointmentDepartments.delete(id);else hiddenAppointmentDepartments.add(id);
  }
  /* A row with types under it: some off, it shows them all; all on, it turns off; off, it turns back on as it was (or
   * with every type, when every one was off). */
  function toggleScheduleParent(parent){
    const ids=scheduleParentTypeIds(parent);const on=scheduleParentOn(parent);const someHidden=ids.some((id)=>hiddenScheduleTypes.has(id));
    const id=parent.slice(parent.indexOf(':')+1);const set=(value)=>parent.startsWith('layer:')?(value?hiddenScheduleLayers.delete(id):hiddenScheduleLayers.add(id)):setDepartmentShown(id,value);
    if(on&&someHidden)ids.forEach((type)=>hiddenScheduleTypes.delete(type));
    else if(on)set(false);
    else {set(true);if(ids.length&&ids.every((type)=>hiddenScheduleTypes.has(type)))ids.forEach((type)=>hiddenScheduleTypes.delete(type));}
  }
  // A type whose row is off turns its row on with only that type; otherwise it switches by itself.
  function toggleScheduleType(id,parent){
    if(!id)return;
    if(parent&&!scheduleParentOn(parent)){
      const id2=parent.slice(parent.indexOf(':')+1);
      if(parent.startsWith('layer:'))hiddenScheduleLayers.delete(id2);else setDepartmentShown(id2,true);
      scheduleParentTypeIds(parent).forEach((type)=>{if(type!==id)hiddenScheduleTypes.add(type);});
      hiddenScheduleTypes.delete(id);
    } else if(hiddenScheduleTypes.has(id))hiddenScheduleTypes.delete(id);else hiddenScheduleTypes.add(id);
    rememberScheduleVisibility();
  }
  function rememberScheduleVisibility(){
    rememberShownSchedules();
    persistSchedulePreference({ hidden_layers:[...hiddenScheduleLayers], hidden_types:[...hiddenScheduleTypes] });
  }
  function departmentGroupButtonsHtml(){
    return (schedulingConfig?.appointment_catalog?.groups||[]).map(g=>`<button type="button" data-department-group="${escapeHtml(g.id)}">${escapeHtml(g.label)}</button>`).join('');
  }
  /* Schedule layers (docs/architecture/schedule-events.md, "Action events and layers"): kinds of events that are not
   * work, such as the CRM's sales actions and marketing posts and blasts. Each is a row of the header's Show menu, under the
   * departments (GP-679), on until the person turns it off; what is off is remembered in their own scheduling preferences (`hidden_layers`), on the server. */
  const hiddenScheduleLayers=new Set();
  let scheduleLayerList=[];
  let scheduleLayersRequested=false;
  function loadScheduleLayers(){
    if(scheduleLayersRequested||crewMode||!orgId()||!window.PlatformAPI?.request)return;
    scheduleLayersRequested=true;
    window.PlatformAPI.request(`${location.origin}/v1/crm/organizations/${encodeURIComponent(orgId())}/schedule-layers`)
      .then((answer)=>{const list=Array.isArray(answer?.layers)?answer.layers:[];if(!list.length)return;scheduleLayerList=list;render();})
      .catch(()=>{});
  }
  function restoreHiddenLayers(prefs){
    if(!Array.isArray(prefs.hidden_layers))return;
    hiddenScheduleLayers.clear();
    prefs.hidden_layers.map(clean).filter(Boolean).forEach((id)=>hiddenScheduleLayers.add(id));
  }
  // Every layer is offered, with its types under it (GP-690: Marketing is there before its first post is planned).
  function scheduleLayerToggles(){
    if(crewMode)return [];
    return scheduleLayerList.filter((layer)=>clean(layer.id)).map((layer)=>{
      const id=clean(layer.id);const on=!hiddenScheduleLayers.has(id);
      const title=on?(globalThis.PlatformLanguage?.text("scheduling","m_layer_hide","Hide {layer}",{layer:layer.title}) ?? `Hide ${layer.title}`):(globalThis.PlatformLanguage?.text("scheduling","m_layer_show","Show {layer}",{layer:layer.title}) ?? `Show ${layer.title}`);
      const icon=String(layer.icon||'fa-layer-group').split(/\s+/).find((part)=>/^fa-(?!solid$|regular$)/.test(part))||'fa-layer-group';
      const children=scheduleTypeRows((layer.types||[]).map((type)=>({id:clean(type.id),label:clean(type.title)})),on,`layer:${id}`);
      return { label:clean(layer.title), note:clean(layer.description), title, icon, on:on&&children.some((child)=>!child.on)?'mixed':on, attrs:`data-schedule-layer="${escapeHtml(id)}"`, children };
    });
  }
  // On a phone the layers are chips in the Schedules to show menu, beside the department chips (no room in the row).
  function scheduleLayerChipsHtml(){
    return [...appointmentTypeFilterItems(),...scheduleLayerToggles()].map(scheduleFilterChipsHtml).join('');
  }
  function toggleScheduleLayer(id){
    if(!id)return;
    toggleScheduleParent(`layer:${id}`);
    scheduleStateTouched=true;
    persistSchedulePreference({ hidden_layers:[...hiddenScheduleLayers], hidden_types:[...hiddenScheduleTypes] });
    render();
  }
  function eventMatchesMode(event){
    const layer=clean(event?.schedule_layer);
    if(layer&&hiddenScheduleLayers.has(layer))return false;
    const type=eventHiddenType(event);
    if(type&&hiddenScheduleTypes.has(type))return false;
    const departments=eventDepartments(event);
    return departments.length?departments.some(departmentVisible):showOtherSchedule;
  }

  /* An item's primary assignee ({ kind, id, name, unit_id? }) or null: the
   * first assignee in its resource_refs. */
  function workCrewRef(event = {}){
    return window.PlatformScheduling?.eventPrimaryAssignee?.(event || {}) || null;
  }
  function workCrewId(event = {}){
    return clean(workCrewRef(event)?.id);
  }
  function workCrewName(event = {}){
    const ref = workCrewRef(event);
    if (!ref) return '';
    return clean(ref.name) || clean(workforceResources.find((resource) => clean(resource.id) === ref.id)?.name);
  }
  /* A pickable assignee record as a resource_refs entry, or null. */
  function assigneeRefForSubject(subject = null){
    const id = clean(subject?.id);
    if (!id) return null;
    const unitId = clean(subject.unit_id);
    return {
      kind:clean(subject.subject_type || subject.resource_kind || subject.kind) || 'resource_group',
      id,
      name:clean(subject.name || subject.email) || id,
      ...(unitId ? { unit_id:unitId } : {})
    };
  }
  function normalizeWorkforceResources(result, groupKinds = workforceGroupKinds){
    const resources = Array.isArray(result?.resources) ? result.resources : (Array.isArray(result?.assignable_resources) ? result.assignable_resources : []);
    return resources.map((resource) => {
      const id = clean(resource?.resource_id || resource?.id);
      const name = clean(resource?.name || resource?.work_resource_ref?.name || id);
      const resourceKind = clean(resource?.resource_kind || resource?.work_resource_ref?.kind || resource?.kind);
      const groupKindId = clean(resource?.group_kind_id || resource?.kind_id);
      const groupKind = (Array.isArray(groupKinds) ? groupKinds : []).find((definition) => clean(definition?.id) === groupKindId) || null;
      return {
        ...resource,
        id,
        name,
        subject_type:clean(resource?.subject_type || resourceKind),
        resource_kind:resourceKind,
        group_kind_id:groupKindId,
        group_kind:groupKind,
        group_kind_name:clean(resource?.group_kind_name || groupKind?.name || groupKind?.label),
        group_kind_icon:clean(resource?.group_kind_icon || groupKind?.icon),
        icon:clean(resource?.icon || groupKind?.icon),
        assignment_tag_ids:Array.isArray(resource?.assignment_tag_ids) ? resource.assignment_tag_ids.map(clean).filter(Boolean) : [],
        capability_scope_ids:Array.isArray(resource?.capability_scope_ids) ? resource.capability_scope_ids.map(clean).filter(Boolean) : []
      };
    }).filter((resource) => resource.id && clean(resource.status || 'active') !== 'archived');
  }
  function workforceTerm(kind, form = 'singular'){
    const defaults = {
      resource_group:{ singular:'Crew', plural:'Crews' },
      organization_connection:{ singular:'Subcontractor', plural:'Subcontractors' }
    };
    const configured = workforceTerminology?.[kind] || {};
    const fallback=clean(configured?.[form] || configured?.singular || defaults[kind]?.[form] || defaults[kind]?.singular || 'Team');
    return window.PlatformTerminology?.get?.(`workforce.${kind}_${form}`, fallback) || fallback;
  }
  function workResourceLabel(form = 'singular'){
    return `${workforceTerm('resource_group', form)} / ${workforceTerm('organization_connection', form)}`;
  }
  function productionWorkResources(scopeTemplateId = '', historical = null){
    const normalizedScopeId = clean(scopeTemplateId);
    const Scheduling = window.PlatformScheduling;
    const eventTypeId = clean(historical?.event_type_default_id || historical?.type_id || 'project_work');
    const eventType = schedulingConfig?.event_types?.[eventTypeId] || {};
    const policy = Scheduling?.assignmentPolicyForEventType?.(eventType, eventTypeId) || eventType.assignment_policy || {};
    const people = users.map((user) => Scheduling?.normalizeAssignableSubject?.({
      ...Scheduling.normalizeUser(user),
      subject_type:'organization_user',
      name:clean(user.name || user.email || user.id),
      user
    }) || user);
    const resources = (Scheduling?.filterAssignableSubjects?.([...people, ...workforceResources], policy) || workforceResources).filter((resource) => {
      const ids = Array.isArray(resource.capability_scope_ids) ? resource.capability_scope_ids.map(clean) : [];
      return resource.subject_type === 'organization_user' || !normalizedScopeId || !ids.length || ids.includes(normalizedScopeId);
    });
    const historicalId = currentAssignmentId(historical || {});
    if (historicalId && !resources.some((resource) => clean(resource.id) === historicalId)) {
      const known = [...people, ...workforceResources].find((resource) => clean(resource.id) === historicalId);
      const kind = clean(workCrewRef(historical)?.kind || known?.resource_kind);
      resources.push(known || {
        id:historicalId,
        name:workCrewName(historical || {}) || clean(historical?.assigned_user_name || historical?.assigned_users?.[0]?.name) || userDisplayName(historicalId),
        subject_type:kind || (historical?.assigned_user_id ? 'organization_user' : 'resource_group'),
        resource_kind:kind || (historical?.assigned_user_id ? 'organization_user' : 'resource_group'),
        capability_scope_ids:[]
      });
    }
    return resources;
  }
  /* The patch that makes `subject` the primary assignee of `item` and keeps
   * every other resource on it (equipment, operators, further assignees). No
   * subject removes the item's assignees. */
  function workResourcePayload(subject = null, item = {}){
    const ref = assigneeRefForSubject(subject);
    // The same assignee keeps the unit it already has on the item.
    const held = ref && !ref.unit_id
      ? (window.PlatformScheduling?.eventAssignees?.(item || {}) || []).find((entry) => entry.id === ref.id && entry.kind === ref.kind)
      : null;
    const next = window.PlatformScheduling?.setEventPrimaryAssignee?.(item || {}, held?.unit_id ? { ...ref, unit_id:held.unit_id } : ref);
    return { resource_refs:Array.isArray(next?.resource_refs) ? next.resource_refs : [] };
  }
  function assignmentPayloadForSubject(subject = null, item = {}){
    const type = clean(subject?.subject_type || subject?.resource_kind);
    if (type === 'organization_user') {
      const id = clean(subject?.id);
      const name = clean(subject?.name || subject?.email || id);
      return {
        ...workResourcePayload(null, item),
        assigned_user_ids:id ? [id] : [],
        assigned_users:id ? [{ id, name, role_ids:subject?.role_ids || subject?.roles || subject?.user?.roles || [] }] : [],
        assigned_user_id:id,
        assigned_user_name:name
      };
    }
    return {
      assigned_user_ids:[],
      assigned_users:[],
      assigned_user_id:'',
      assigned_user_name:'',
      ...workResourcePayload(subject, item)
    };
  }
  /* The assignment an item carries, as the fields a save writes. */
  function assignmentPayloadForEvent(event = {}){
    const users = (Array.isArray(event.assigned_users) ? event.assigned_users : []).filter((user) => clean(user?.id));
    const ids = [...new Set([...(Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : []), event.assigned_user_id, ...users.map((user) => user.id)].map(clean).filter(Boolean))];
    return {
      resource_refs:window.PlatformScheduling?.eventResources?.(event) || [],
      assigned_user_ids:ids,
      assigned_users:ids.map((id) => users.find((user) => clean(user.id) === id) || { id, name:id === clean(event.assigned_user_id) ? clean(event.assigned_user_name) : '' }),
      assigned_user_id:ids[0] || '',
      assigned_user_name:ids.length ? clean(event.assigned_user_name || users.find((user) => clean(user.id) === ids[0])?.name || users.find((user) => clean(user.id) === ids[0])?.email) : ''
    };
  }
  // No crews and no subcontractors at all (GP-85): a work item without one says so, and offers to set them up.
  function hasNoTeams(){
    return dataLoaded && !workforceResources.some((resource) => ['resource_group', 'organization_connection'].includes(clean(resource.subject_type || resource.resource_kind)));
  }
  function noTeamsLabel(){
    const term = (path, fallback) => clean(window.PlatformTerminology?.get?.(path, fallback) || window.Portal?.terminology?.get?.(path, fallback)) || fallback;
    return `No ${term('workforce.resource_group_plural', 'Crews').toLowerCase()} or ${term('workforce.organization_connection_plural', 'Subcontractors').toLowerCase()}`;
  }
  function requirementWarningsForEvent(event = {}){
    return window.PlatformScheduling?.eventRequirementWarnings?.(event, {
      equipmentUnits,
      includeEquipment:equipmentSchedulingOn(),
      noTeams:hasNoTeams(),
      noTeamsLabel:noTeamsLabel(),
      noSalespeople:noSalespeople(),
      salesDepartmentIds:salesTeamState.departmentIds
    }) || [];
  }
  function guidesLibrary(){
    return window.FirstMateGuides || (() => { try { return window.top?.FirstMateGuides; } catch (_) { return null; } })();
  }
  /**
   * Sets up crews and subcontractors from a work item's "No crews or subcontractors" or the New appointment dialog
   * (GP-85): the workforce setup where it can play (it needs Operations and the crew app), otherwise Crew settings.
   * Then the schedule reloads. The dialog finds it as `window.FirstMateTeamsSetup`.
   */
  async function playTeamsSetup(button){
    const guides = guidesLibrary();
    if (!guides?.experience?.('operations.workforce.setup') || !guides?.play) { openScheduleWorkResourceSettings({}); return; }
    if (button) button.disabled = true;
    try {
      const outcome = await guides.play('operations.workforce.setup', { replay:true, force:true });
      if (outcome?.status === 'completed') window.dispatchEvent(new CustomEvent('fm:workforce:updated'));
    } catch (error) {
      console.warn('The workforce setup could not play.', error);
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }
  function decorateWorkEvent(event = {}){
    // A section/group bar only spans its items: it has no assignee picker.
    const group = window.PlatformScheduling?.eventIsSpan?.(event) === true;
    const assigneeNames = group ? [] : workAssigneeNames(event);
    return {
      ...event,
      requirement_warnings:requirementWarningsForEvent(event),
      project_title: projectTitle(eventProject(event), event),
      project_address: event.project_address || projectAddress(eventProject(event), event),
      ...assignmentPayloadForEvent(event),
      // Every crew/person, in the same form the assignee picker stores
      // ("Alpha Crew, Bravo Crew"), so a save of this copy never trims the
      // label to the first crew. The pill shows the compact "Alpha Crew +1".
      assignee_label: group ? '' : (assigneeNames.length > 1 ? assigneeNames.join(', ') : (workCrewName(event) || assignedLabel(event) || 'Unassigned')),
      __assignee_names: assigneeNames,
      __assignee_short_label: assigneeNames.length > 1 ? `${assigneeNames[0]} +${assigneeNames.length - 1}` : ''
    };
  }
  /* Names of every crew and person on a work item, crews first. */
  function workAssigneeNames(event = {}){
    const crewNames = eventCrewRefs(event).map((ref) => {
      const known = workforceResources.find((resource) => clean(resource.id) === ref.id);
      return clean(ref.name && ref.name !== ref.id ? ref.name : (known?.name || ref.name));
    });
    const people = (Array.isArray(event.assigned_users) ? event.assigned_users : [])
      .map((user) => clean(user?.name || user?.email || userDisplayName(user?.id)));
    return [...new Set([...crewNames, ...people].filter(Boolean))];
  }
  function decorateSalesEvent(event = {}){
    const project = eventProject(event);
    const address = event.project_address || projectAddress(project, event);
    // Auto-titled events render from the type's title_template ("{project} —
    // Sales") with the address as the second line; the type is already shown
    // by color, so the chip spends its two lines on customer + address.
    const autoTitle = shouldAutoTitle(event)
      ? clean(window.PlatformScheduling?.autoEventTitle?.(schedulingConfig, event, project))
      : '';
    return {
      ...event,
      requirement_warnings:requirementWarningsForEvent(event),
      ...(autoTitle ? { title: autoTitle } : {}),
      secondary_label: address,
      project_title: projectTitle(project, event),
      project_address: address,
      assignee_label: assignedLabel(event)
    };
  }
  /* Routing lanes under a person filter: that person's lane plus any lane
   * (e.g. their crew) that holds one of the filtered items. */
  function routingLanesForFilter(resources = [], items = [], resourceIdFn = currentAssignmentId){
    if (breakdownValue === 'all' || breakdownMode !== 'user') return resources;
    const used = new Set(items.map((item) => norm(resourceIdFn(item))).filter(Boolean));
    const kept = new Set(resources.filter((resource) => norm(resource.id) === norm(breakdownValue) || used.has(norm(resource.id))).map((resource) => norm(resource.id)));
    return resources.filter((resource) => kept.has(norm(resource.id))
      || clean(resource.resource_kind) === 'materials'
      || (clean(resource.resource_kind) === 'vehicle_lane' && kept.has(norm(resource.vehicle_crew_id))));
  }
  function salesRoutingEvents(){
    const byId = new Map();
    [...allEvents, ...floatingEvents].forEach((event, index) => {
      // Routing honours the header's person/lead-source/city filter too.
      if (!isSalesEvent(event) || !eventIsScheduled(event) || !eventMatchesBreakdown(event)) return;
      const key = clean(event.id || event.event_id) || `sales_routing_${index}`;
      byId.set(key, decorateSalesEvent(event));
    });
    return Array.from(byId.values()).sort((left, right) => {
      return (eventStart(left)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (eventStart(right)?.getTime() ?? Number.MAX_SAFE_INTEGER);
    });
  }
  function decorateMaterialEvent(event = {}){
    const project = eventProject(event);
    const ordered = materialEventIsOrdered(event);
    // A timed delivery shows its window ("7:00 AM – 9:00 AM") under the title.
    const windowStart = event.all_day === false || clean(event.schedule_granularity).toLowerCase() === 'time' ? eventStart(event) : null;
    const windowEnd = windowStart ? eventEnd(event) : null;
    const deliveryWindow = windowStart && windowEnd && sameDay(windowStart, windowEnd) ? `${fmtTime(windowStart)} – ${fmtTime(windowEnd)}` : '';
    return {
      ...event,
      ...(deliveryWindow && !clean(event.secondary_label) ? { secondary_label:deliveryWindow } : {}),
      kind: 'material_delivery',
      project_title: projectTitle(project, event),
      project_address: event.project_address || projectAddress(project, event),
      assignee_label: '',
      awaiting_crew: false,
      icon: event.icon || 'fa-truck-ramp-box',
      category_color: event.category_color || event.material_delivery_color || event.color || '#0f766e',
      material_list_color: event.material_list_color || event.accent_color || event.material_color || event.sub_color || '#f97316',
      ordered
    };
  }
  function addressKey(value){
    return clean(value).toLowerCase().replace(/\s+/g, ' ').replace(/[^\w\s#-]/g, '').trim();
  }
  function travelKey(origin, destination){
    return `${addressKey(origin)}=>${addressKey(destination)}`;
  }
  function projectTravelTimes(project){
    return (project && typeof project.travel_times === 'object' && project.travel_times) || {};
  }
  function dashboardTravelTimeCache(){
    const cache = {};
    projects.forEach((project) => {
      Object.entries(projectTravelTimes(project)).forEach(([key, value]) => {
        const minutes = Number(typeof value === 'object' && value ? value.minutes : value);
        if (key && Number.isFinite(minutes) && minutes > 0) cache[key] = minutes;
      });
    });
    return cache;
  }
  /* Availability is one model (v1/assignees/availability.ts) read through FirstMateAvailability: working hours,
   * days off, holds and recurring time off for a person, group, type, role, department, branch or everyone. A
   * resource row is off for a day when nothing of that day is available to it. */
  let availabilityRenderQueued = false;
  function renderWhenAvailabilityLands(){
    if (availabilityRenderQueued) return;
    availabilityRenderQueued = true;
    requestAnimationFrame(() => { availabilityRenderQueued = false; render(); });
  }
  if (!window.__fmSchedulingAvailabilityListener) {
    window.__fmSchedulingAvailabilityListener = true;
    window.addEventListener('fm:availability:changed', () => renderWhenAvailabilityLands());
  }
  function subjectAvailabilityRow(subjectId, dateValue){
    const id = clean(subjectId);
    const date = clean(dateValue);
    if (!id || !date || !window.FirstMateAvailability || !orgId()) return null;
    return window.FirstMateAvailability.rowOn(orgId(), id, date, renderWhenAvailabilityLands) || null;
  }
  function subjectUnavailableOn(subjectId, dateValue){
    return subjectAvailabilityRow(subjectId, dateValue)?.status === 'off';
  }
  function schedulerResourcesForDay(resources, dateValue){
    return (resources || []).map((resource) => ({ ...resource, unavailable: subjectUnavailableOn(resource.id, dateValue) }));
  }
  async function toggleSubjectAvailability(subjectId, dateValue){
    const id = clean(subjectId);
    const date = clean(dateValue);
    if (!id || !date) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    const key = subjectAvailabilityRow(id, date)?.assignee_id || (id.includes(':') ? id : `organization_user:${id}`);
    try {
      await window.FirstMateAvailability.toggleDay(orgId(), key, date);
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_6ac7483c379968","Availability update failed") ?? "Availability update failed"), error?.message || 'Could not save the availability change.', false);
    }
  }
  function projectMatchesAddress(project, address){
    return addressKey(project?.address || project?.project_address || '') === addressKey(address);
  }
  async function persistTravelTime({ key, origin, destination, minutes } = {}){
    const id = orgId();
    const mins = Math.max(1, Math.ceil(Number(minutes) || 0));
    if (!id || !key || !mins) return;
    const entry = {
      key,
      origin: clean(origin),
      destination: clean(destination),
      minutes: mins,
      source: 'google_distance_matrix',
      updated_at: new Date().toISOString(),
    };
    const candidates = projects.filter((project) => projectMatchesAddress(project, origin) || projectMatchesAddress(project, destination));
    const targetProjects = candidates.length ? candidates : (selectedScheduleProject() ? [selectedScheduleProject()] : []);
    await Promise.all(targetProjects.filter((project) => project?.id).map(async (project) => {
      const next = { ...projectTravelTimes(project), [key]: entry };
      project.travel_times = next;
      try {
        await window.PlatformAPI?.documents?.setField?.(id, 'projects', project.id, 'travel_times', next, {
          kind: 'project_travel_times',
          updated_by: 'dashboard_schedule',
        });
      } catch (error) {
        console.warn('Could not persist travel time cache', error);
      }
    }));
  }
  function userById(id){
    const key = norm(id);
    return users.find((user) => [user.id, user.user_id, user.email, user.name].some((value) => norm(value) === key)) || null;
  }
  function eventAssignedUsers(event){
    const rows = [];
    (Array.isArray(event.assigned_users) ? event.assigned_users : []).forEach((user) => {
      const id = clean(user.id || user.user_id || user.email || user.name);
      if (!id) return;
      rows.push({ id, label: clean(user.name || user.email || user.id) || id });
    });
    (Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : []).forEach((id) => {
      const text = clean(id);
      if (!text || rows.some((row) => norm(row.id) === norm(text))) return;
      const user = userById(text);
      rows.push({ id: text, label: clean(user?.name || user?.email || text) });
    });
    return rows;
  }
  function leadSource(project){
    const source = project?.lead_source || project?.leadSource || project?.source || project?.source_name || project?.lead?.source || project?.intake?.source || project?.origin?.source;
    return clean(source) || 'Unknown';
  }
  function projectCity(project){
    const comps = project?.components || project?.address_components || project?.addressComponents || {};
    const city = comps.locality || comps.city || comps.town || comps.municipality || project?.city;
    if (clean(city)) return clean(city);
    const parts = clean(project?.address).split(',').map((part) => part.trim()).filter(Boolean);
    return parts.length >= 2 ? parts[1] : 'Unknown';
  }
  function dimensionEntriesForEvent(event, type = breakdownMode){
    const project = eventProject(event);
    if (type === 'user') {
      const assigned = eventAssignedUsers(event);
      return assigned.length ? assigned : [{ id: 'unassigned', label: (globalThis.PlatformLanguage?.text("scheduling","m_8a993ed9b573b4","Unassigned") ?? "Unassigned") }];
    }
    if (type === 'lead_source') {
      const label = leadSource(project);
      return [{ id: norm(label) || 'unknown', label }];
    }
    const label = projectCity(project);
    return [{ id: norm(label) || 'unknown', label }];
  }
  function eventMatchesBreakdown(event){
    if (breakdownValue === 'all') return true;
    return dimensionEntriesForEvent(event, breakdownMode).some((entry) => norm(entry.id) === norm(breakdownValue));
  }
  function projectMatchesBreakdown(project){
    if (breakdownValue === 'all') return true;
    if (breakdownMode === 'lead_source') return norm(leadSource(project)) === norm(breakdownValue);
    if (breakdownMode === 'city') return norm(projectCity(project)) === norm(breakdownValue);
    return allEvents.some((event) => String(event.project_id) === String(project.id) && eventMatchesMode(event) && eventMatchesBreakdown(event));
  }
  function visibleEvents(){ return allEvents.filter((event) => eventMatchesMode(event) && eventMatchesBreakdown(event)); }
  function visibleProjects(){ return projects.filter(projectMatchesBreakdown); }
  function userDisplayName(userId){
    const id = clean(userId);
    const user = users.find((item) => clean(item.id) === id);
    return clean(user?.name || user?.email) || id;
  }
  function assignedLabel(event){
    if (workCrewId(event)) return workCrewName(event) || workCrewId(event);
    const assigned = Array.isArray(event.assigned_users) ? event.assigned_users : [];
    if (assigned.length) return assigned.map((user) => user.name || user.email || userDisplayName(user.id)).filter(Boolean).join(', ');
    if (clean(event.assigned_user_name)) return clean(event.assigned_user_name);
    const ids = Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : [];
    return ids.length ? ids.map(userDisplayName).join(', ') : 'Unassigned';
  }
  function openProjectFromEvent(event){
    const project = eventProject(event);
    if (!project?.id) return;
    // Land on the event itself: the project's Schedule tab, on the week that
    // contains it. A project's summary bar (Timeline) opens the project's own
    // Timeline at its next upcoming work instead of an arbitrary week.
    const pad = (value) => String(value).padStart(2, '0');
    const dateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    if (event?.__project_rollup === true) {
      const today = startOfDay(new Date());
      const upcoming = projectScheduleItems(project.id).filter(eventIsScheduled)
        .map((item) => ({ start:eventStart(item), end:eventEnd(item) }))
        .filter((item) => item.start && (item.end || item.start) >= today)
        .sort((a, b) => a.start - b.start)[0];
      const target = upcoming ? (upcoming.start < today ? today : upcoming.start) : (eventStart(event) || today);
      const rollupOptions = { tab:'schedule', projectScheduleView:'gantt', projectScheduleDate:dateKey(target) };
      if (window.Portal.modules?.request?.openProject) window.Portal.modules.request.openProject(project, rollupOptions);
      else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, ...rollupOptions } }));
      return;
    }
    const start = eventStart(event);
    const options = start
      ? { tab:'schedule', projectScheduleView:'week', projectScheduleDate:dateKey(start) }
      : { tab:'schedule' };
    if (window.Portal.modules?.request?.openProject) window.Portal.modules.request.openProject(project, options);
    else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, ...options } }));
  }
  function visibleTitle(){
    // Compact formats keep the title on one line so the toolbar height (and
    // the calendar under it) never jumps between views.
    if (viewMode === 'appointment_schedule') return `${window.Portal?.terminology?.get?.('scheduling.routing_view', 'Routing') || 'Routing'} · ${anchorDate.toLocaleDateString([], anchorDate.getFullYear() === new Date().getFullYear() ? { weekday:'short', month:'short', day:'numeric' } : { weekday:'short', month:'short', day:'numeric', year:'numeric' })}`;
    if (viewMode === 'gantt') return ganttRangeTitle() || window.Portal?.terminology?.get?.('scheduling.gantt_view', 'Timeline') || 'Timeline';
    if (viewMode === 'day') return anchorDate.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric', year:'numeric' });
    if (viewMode === 'month') return anchorDate.toLocaleDateString([], { month:'long', year:'numeric' });
    const start = viewMode === '4day' ? startOfDay(anchorDate) : weekStart(anchorDate);
    const end = addDays(start, viewMode === '4day' ? 3 : 6);
    return `${start.toLocaleDateString([], { month:'short', day:'numeric' })} - ${end.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' })}`;
  }
  function ganttRangeTitle(range = ganttVisibleRange){
    const start = validDate(range?.start);
    const end = validDate(range?.end);
    if (!start || !end) return '';
    const sameYear = start.getFullYear() === end.getFullYear();
    if (sameYear && start.getMonth() === end.getMonth()) return start.toLocaleDateString([], { month:'long', year:'numeric' });
    return `${start.toLocaleDateString([], sameYear ? { month:'short' } : { month:'short', year:'numeric' })} – ${end.toLocaleDateString([], { month:'short', year:'numeric' })}`;
  }
  function productionStatDefs(){
    return [
      { id: 'production_scheduled', label: (globalThis.PlatformLanguage?.text("scheduling","m_c2e6380e130020","Production") ?? "Production"), icon: 'fa-helmet-safety' },
      { id: 'production_completed', label: (globalThis.PlatformLanguage?.text("scheduling","m_1a818de238a78e","Completed Work") ?? "Completed Work"), icon: 'fa-circle-check' },
      { id: 'projects_completed', label: (globalThis.PlatformLanguage?.text("scheduling","m_8ab24e0cedffa9","Projects Completed") ?? "Projects Completed"), icon: 'fa-flag-checkered' },
    ];
  }
  function projectLifecycle(project = {}){
    const projection = project.work_projection && typeof project.work_projection === 'object' ? project.work_projection : {};
    if (projection.lifecycle && typeof projection.lifecycle === 'object') return projection.lifecycle;
    return (project.lifecycle && typeof project.lifecycle === 'object') ? project.lifecycle : {};
  }
  function projectActiveInstances(project = {}){
    const projection = project.work_projection && typeof project.work_projection === 'object' ? project.work_projection : {};
    if (Array.isArray(projection.active_instances)) return projection.active_instances.filter((instance) => instance && typeof instance === 'object');
    const instances = Array.isArray(projection.instances) ? projection.instances : [];
    return instances.filter((instance) => instance && typeof instance === 'object' && (instance.status === 'active' || instance.status === 'pending'));
  }
  function projectStagePillLabel(project = {}){
    const instances = projectActiveInstances(project);
    const primary = instances.find((instance) => instance.sales === true) || instances[0] || null;
    const label = String(primary?.stage_title || primary?.title || '').trim();
    if (label) return label;
    const status = norm(projectLifecycle(project).status);
    if (status === 'lost') return 'Lost';
    if (status === 'completed') return 'Completed';
    if (status === 'canceled' || status === 'cancelled') return 'Cancelled';
    return '';
  }
  function projectCompletedDate(project = {}){
    const direct = projectLifecycle(project).completed_at;
    if (direct) {
      const date = new Date(direct);
      if (Number.isFinite(date.getTime())) return date;
    }
    return null;
  }
  function projectLooksCompleted(project = {}){
    return norm(projectLifecycle(project).status) === 'completed' || !!projectCompletedDate(project);
  }
  function projectSoldDate(project = {}){
    const direct = projectLifecycle(project).sold_at;
    if (direct) {
      const date = new Date(direct);
      if (Number.isFinite(date.getTime())) return date;
    }
    return null;
  }
  function projectLooksSold(project = {}){
    if (projectSoldDate(project)) return true;
    const proposal = project.proposal || project.active_proposal || project.contract || {};
    const statuses = [
      project.signature_status,
      project.proposal_signature_status,
      project.contract_status,
      project.acceptance_status,
      proposal.signature_status,
      proposal.status,
      proposal.acceptance_status
    ].map(norm);
    if (statuses.some((status) => ['signed', 'accepted', 'approved', 'contract_signed', 'sold', 'won'].includes(status))) return true;
    return project.contract_signed === true
      || project.signed_contract === true
      || project.proposal_signed === true
      || project.has_signed_contract === true
      || project.accepted === true;
  }
  function productionStatsFor(start, end, scopedEvents = visibleEvents(), scopedProjects = visibleProjects()){
    const inRangeEvents = scopedEvents.filter((event) => {
      const startAt = eventStart(event);
      return startAt >= start && startAt < end;
    });
    const completedEvents = inRangeEvents.filter((event) => {
      const status = norm(event.status);
      const endAt = eventEnd(event);
      return ['completed', 'complete', 'done', 'ran', 'finished'].includes(status) || (endAt && endAt <= new Date());
    });
    const completedProjects = scopedProjects.filter((project) => {
      if (!projectLooksCompleted(project)) return false;
      const completedAt = projectCompletedDate(project);
      return !completedAt || (completedAt >= start && completedAt < end);
    });
    return {
      production_scheduled: inRangeEvents.length,
      production_completed: completedEvents.length,
      projects_completed: completedProjects.length
    };
  }
  function statDefs(){ return scheduleMode === 'production' ? productionStatDefs() : window.PlatformAPI.dashboard.normalizeConfig(dashboardConfig || {}).stats; }
  function statsFor(start, end, scopedEvents = visibleEvents(), scopedProjects = visibleProjects()){
    if (scheduleMode === 'production') return productionStatsFor(start, end, scopedEvents, scopedProjects);
    return window.PlatformAPI.dashboard.statsForRange({ projects: scopedProjects, events: scopedEvents, start, end });
  }
  function statValueHtml(stat, stats){
    if (scheduleMode === 'production') return escapeHtml(Number(stats[stat.id] || 0).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.()));
    return escapeHtml(window.PlatformAPI.dashboard.formatStatValue(stat.id, stats[stat.id]));
  }
  function dimensionLabel(){
    return FILTER_TYPES[breakdownMode]?.label || 'User';
  }
  function allDimensionLabel(){
    if (breakdownMode === 'lead_source') return 'All Lead Sources';
    if (breakdownMode === 'city') return 'All Cities';
    return 'All Users';
  }
  function dimensionIcon(){
    return FILTER_TYPES[breakdownMode]?.icon || 'fa-user';
  }
  function statValueText(stat, stats){
    if (scheduleMode === 'production') return Number(stats[stat.id] || 0).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.());
    return window.PlatformAPI.dashboard.formatStatValue(stat.id, stats[stat.id]);
  }
  function rangeEvents(start, end, source = allEvents){
    return source.filter((event) => {
      const d = eventStart(event);
      return d >= start && d < end;
    });
  }
  function dimensionRows(start, end){
    const modeEvents = allEvents.filter(eventMatchesMode);
    const baseEvents = rangeEvents(start, end, modeEvents);
    const rows = new Map();
    baseEvents.forEach((event) => {
      dimensionEntriesForEvent(event, breakdownMode).forEach((entry) => {
        const id = clean(entry.id) || norm(entry.label) || 'unknown';
        if (!rows.has(id)) rows.set(id, { id, label: entry.label || id, events: [] });
        rows.get(id).events.push(event);
      });
    });
    const defs = statDefs();
    return [...rows.values()].map((row) => {
      const scopedProjectIds = new Set(row.events.map((event) => String(event.project_id)));
      const scopedProjects = projects.filter((project) => scopedProjectIds.has(String(project.id)) || (
        breakdownMode !== 'user' && row.events.some((event) => String(event.project_id) === String(project.id))
      ));
      const stats = statsFor(start, end, row.events, scopedProjects);
      const sortValue = scheduleMode === 'production' ? Number(stats.production_scheduled || 0) : Number(stats.appointments?.total || 0);
      return { ...row, stats, sortValue, defs };
    }).filter((row) => row.sortValue > 0).sort((a, b) => b.sortValue - a.sortValue || a.label.localeCompare(b.label));
  }
  function statTipHtml(stat, start, end){
    const rows = dimensionRows(start, end);
    const title = `${stat.label || stat.id} by ${dimensionLabel()}`;
    if (!rows.length) return `<div class="fm-tip-title">${String(escapeHtml(title))}</div><div>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1a2168116885d3","No data in this range.") ?? "No data in this range.")}</div>`;
    return `
      <div class="fm-tip-title">${escapeHtml(title)}</div>
      ${rows.slice(0, 12).map((row) => `<div class="fm-tip-row"><span class="fm-tip-name">${escapeHtml(row.label)}</span><span class="fm-tip-value">${escapeHtml(statValueText(stat, row.stats))}</span></div>`).join('')}
    `;
  }
  function filterControlsHtml(start, end){
    const rows = dimensionRows(start, end);
    const selected = rows.find((row) => norm(row.id) === norm(breakdownValue));
    const defs = statDefs();
    const modeEvents = allEvents.filter(eventMatchesMode);
    const allStats = statsFor(start, end, modeEvents, projects);
    const modeMeta = FILTER_TYPES[breakdownMode] || FILTER_TYPES.user;
    const rowCells = (label, stats) => `
      <span class="dash-filter-statcell"><span class="dash-filter-name"><i class="fas ${escapeHtml(modeMeta.icon)}"></i>${escapeHtml(label)}</span></span>
      ${defs.map((stat) => `<span class="dash-filter-statcell"><span class="dash-filter-cell">${escapeHtml(statValueText(stat, stats))}</span></span>`).join('')}
    `;
    return `
      <div class="dash-filter-card">
        <div class="dash-mode-wrap">
          <button type="button" class="dash-mode-btn" data-mode-menu-toggle aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_788258bf9e693f","Choose dashboard breakdown") ?? "Choose dashboard breakdown")}"><i class="fas ${String(escapeHtml(modeMeta.icon))}"></i></button>
          ${String(modeMenuOpen ? `<div class="dash-mode-menu">${Object.entries(FILTER_TYPES).map(([id, meta]) => `<button type="button" class="dash-mode-option ${breakdownMode === id ? 'active' : ''}" data-breakdown-mode="${escapeHtml(id)}"><i class="fas ${escapeHtml(meta.icon)}"></i><span>${escapeHtml(meta.label)}</span></button>`).join('')}</div>` : '')}
        </div>
        <div class="dash-value-wrap">
          <button type="button" class="dash-filter-select" data-filter-menu-toggle><span>${String(escapeHtml(selected?.label || allDimensionLabel()))}</span><i class="fas fa-chevron-${String(filterMenuOpen ? 'up' : 'down')}"></i></button>
        </div>
      </div>
      ${String(filterMenuOpen ? `
        <div class="dash-filter-menu">
          <div class="dash-filter-table">
            <button type="button" class="dash-filter-row ${breakdownValue === 'all' ? 'active' : ''}" data-breakdown-value="all">${rowCells(allDimensionLabel(), allStats)}</button>
            ${rows.map((row) => `<button type="button" class="dash-filter-row ${norm(breakdownValue) === norm(row.id) ? 'active' : ''}" data-breakdown-value="${escapeHtml(row.id)}">${rowCells(row.label, row.stats)}</button>`).join('')}
          </div>
        </div>
      ` : '')}
    `;
  }
  function rangeForView(){
    if (viewMode === 'appointment_schedule') return [startOfDay(anchorDate), addDays(anchorDate, 1)];
    if (viewMode === 'month') return [monthStart(anchorDate), monthEnd(anchorDate)];
    if (viewMode === 'day') return [startOfDay(anchorDate), addDays(anchorDate, 1)];
    if (viewMode === '4day') return [startOfDay(anchorDate), addDays(startOfDay(anchorDate), 4)];
    const start = weekStart(anchorDate);
    return [start, addDays(start, 7)];
  }
  function ganttControls(){
    return window.PlatformScheduleView?.ganttControls?.(rootEl?.querySelector('#dashGanttView')) || null;
  }
  /* Timeline paging scrolls smoothly; once it settles, date= follows the
   * middle of what is on screen so reloads and shared links land there. */
  function syncGanttRouteDate(options = {}){
    // Back/Forward just scrolled the Timeline to the entry's date: that
    // scroll must not rewrite the entry it came from.
    if (options.history !== 'push' && !syncGanttRouteDate._push && Date.now() < ganttRouteSyncHoldUntil) return;
    clearTimeout(syncGanttRouteDate._timer);
    syncGanttRouteDate._timer = setTimeout(() => {
      if (viewMode !== 'gantt') return;
      const range = ganttControls()?.visibleRange?.() || ganttVisibleRange;
      const start = validDate(range?.start);
      const end = validDate(range?.end);
      if (!start || !end) return;
      // The left edge of the visible range; a reload scrolls it back there.
      // A manual scroll only records it in the link (the date other views
      // open on stays the one picked with the header).
      const leftEdge = startOfDay(start) || anchorDate;
      // A header page keeps moving the anchor (and its "push") even when the
      // smooth scroll's viewport callbacks re-arm the timer.
      if (syncGanttRouteDate._moveAnchor === true) anchorDate = leftEdge;
      syncGanttRouteDate._moveAnchor = false;
      // Prev/Next/Today are their own history entries (like the other
      // views); plain scrolling only updates the current one.
      const push = syncGanttRouteDate._push === true;
      syncGanttRouteDate._push = false;
      syncScheduleRoute({ date:routeDate(leftEdge) }, { history:push ? 'push' : 'replace', source:'scheduling-date', ownedKeys:['date'] });
    }, 450);
    if (options.history === 'push') syncGanttRouteDate._push = true;
    if (options.moveAnchor !== false) syncGanttRouteDate._moveAnchor = true;
  }
  let ganttRouteSyncHoldUntil = 0;
  /* Rapid Prev/Next clicks add up: each page moves on from where the
   * previous (still animating) page is heading, not from the current
   * scroll position. */
  let ganttPageTarget = null;
  function pageGantt(delta){
    const controls = ganttControls();
    if (!controls) return;
    const range = controls.visibleRange?.();
    const start = validDate(range?.start);
    const end = validDate(range?.end);
    if (!start || !end || typeof controls.scrollToTime !== 'function') {
      controls.page?.(delta);
      return;
    }
    const span = (end.getTime() - start.getTime()) * 0.8;
    const base = ganttPageTarget && Date.now() - ganttPageTarget.at < 900 ? ganttPageTarget.time : start.getTime();
    const target = base + (delta < 0 ? -1 : 1) * span;
    ganttPageTarget = { time:target, at:Date.now() };
    // The page's date is known now; Back/Forward compare against it even
    // before the smooth scroll settles.
    anchorDate = startOfDay(new Date(target)) || anchorDate;
    controls.scrollToTime(target, 0, 'smooth');
  }
  function nav(delta){
    if (viewMode === 'gantt') {
      pageGantt(delta);
      syncGanttRouteDate({ history:'push' });
      return;
    }
    if (viewMode === 'month') anchorDate = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + delta, 1);
    else anchorDate = addDays(anchorDate, viewMode === 'week' ? delta * 7 : (viewMode === '4day' ? delta * 4 : delta));
    if (viewMode === 'appointment_schedule') resetScheduleScrollPersistence();
    // Paging keeps a rail selection (and its staged draft) like production
    // placement does; the banner keeps saying where the draft sits.
    appointmentScheduleMenuEventId = '';
    // Each page is its own history entry: Back returns to the previous
    // range instead of leaving Scheduling.
    syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-date', ownedKeys:['date'] });
    render();
  }
  function goToToday(){
    anchorDate = startOfDay(new Date()) || new Date();
    if (viewMode === 'gantt' && ganttControls()) {
      ganttPageTarget = null;
      ganttControls().today();
      syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-today', ownedKeys:['date'] });
      return;
    }
    resetScheduleScrollPersistence();
    appointmentScheduleMenuEventId = '';
    // Today always brings today's week back into view, also in the month
    // already shown.
    scrollMonthToToday._key = '';
    syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-today', ownedKeys:['date'] });
    render();
  }
  function primaryProjectContact(project = {}){
    const manifest = project.manifest && typeof project.manifest === 'object' && !Array.isArray(project.manifest) ? project.manifest : {};
    const contacts = Array.isArray(project.contacts) ? project.contacts : (Array.isArray(manifest.contacts) ? manifest.contacts : []);
    const contact = contacts.find((entry) => entry?.primary)
      || contacts.find((entry) => clean(entry?.name || entry?.email || entry?.phone))
      || {};
    const customer = project.customer && typeof project.customer === 'object' && !Array.isArray(project.customer)
      ? project.customer
      : (manifest.customer && typeof manifest.customer === 'object' && !Array.isArray(manifest.customer) ? manifest.customer : {});
    const resident = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident)
      ? project.resident
      : (manifest.resident && typeof manifest.resident === 'object' && !Array.isArray(manifest.resident) ? manifest.resident : {});
    return {
      ...contact,
      name:clean(contact.name
        || project.customer_name
        || project.customerName
        || project.primary_contact_name
        || (typeof project.resident === 'string' ? project.resident : '')
        || project.resident_name
        || project.residentName
        || manifest.customer_name
        || manifest.primary_contact_name
        || manifest.resident_name
        || customer.name
        || resident.name),
      email:clean(contact.email || project.customer_email || project.primary_contact_email || customer.email || resident.email),
      phone:clean(contact.phone || project.customer_phone || project.primary_contact_phone || customer.phone || resident.phone)
    };
  }
  function isEventTypeTitle(value, event = {}){
    const text = norm(value);
    if (!text) return false;
    return text === 'sales appointment'
      || text === 'sales_appointment'
      || text === norm(event.title)
      || text === norm(event.mapped_type?.label)
      || text === norm(event.event_type_id)
      || text === norm(event.type_id);
  }
  function projectTitle(project = {}, event = {}){
    const contact = primaryProjectContact(project);
    const manifest = project.manifest && typeof project.manifest === 'object' && !Array.isArray(project.manifest) ? project.manifest : {};
    const address = clean(project.address || project.project_address || project.property_address || project.formatted_address || manifest.address || event.project_address);
    const savedCandidates = [
      project.project_title,
      project.project_name,
      project.projectName,
      project.title,
      project.name,
      manifest.project_title,
      manifest.project_name,
      manifest.title,
      event.project_title
    ];
    const savedTitle = clean(savedCandidates.find((value) => clean(value)
      && norm(value) !== norm(address)
      && !isEventTypeTitle(value, event)));
    const customerName = clean((branchProjectConfig?.title_mode === 'all_contacts' ? window.Portal?.modules?.request?.formatProjectContactNames?.(project.contacts) : '') || contact.name || event.customer_name);
    const mode = branchProjectConfig?.title_mode || 'all_contacts';
    if (mode === 'manual') return savedTitle || customerName || address || 'Project';
    if (mode === 'address') return address || customerName || savedTitle || 'Project';
    return customerName || address || savedTitle || 'Project';
  }
  /* Title for new work created from a project with no schedule items yet
   * ("sold, unscheduled"): the job's own title, never the customer's name
   * (the chip's second line already shows the customer). */
  function projectWorkTitle(project = {}){
    const manifest = project?.manifest && typeof project.manifest === 'object' && !Array.isArray(project.manifest) ? project.manifest : {};
    const address = clean(project?.address || project?.project_address || manifest.address);
    const customer = clean(primaryProjectContact(project || {})?.name);
    const saved = [project?.project_title, project?.project_name, project?.projectName, project?.title, project?.name, manifest.project_title, manifest.project_name, manifest.title]
      .map(clean)
      .find((value) => value && norm(value) !== norm(address) && norm(value) !== norm(customer));
    return saved || (globalThis.PlatformLanguage?.text("scheduling","m_222066ef57ae0e","Work") ?? "Work");
  }
  function projectAddress(project, event){
    return projectAddressValue(project, event) || 'No address yet';
  }
  function projectAddressValue(project = {}, event = {}){
    if(event.location_mode==='none')return '';
    if(['company_office','custom'].includes(event.location_mode))return clean(event.location?.address||event.address||(event.location_mode==='company_office'?'Company office':''));
    return [project.address, project.project_address, project.property_address, project.formatted_address, project.manifest?.address, event.project_address]
      .map(clean)
      .find((value) => value && !/^(?:no|missing|unknown|n\/?a)(?:\s+address)?(?:\s+yet)?$/i.test(value)) || '';
  }
  function missingAddressLabel(){
    return `<span class="dash-missing-address-label"><i class="fas fa-location-dot"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d2a739fd3d6c7f"," Missing address") ?? " Missing address")}</span>`;
  }
  function appointmentTile(item){
    const project = item.project || eventProject(item.event);
    const event = item.event || {};
    const confirmation = window.PlatformScheduling?.visibleConfirmationState?.(event) || null;
    const confirmClass = confirmation
      ? `${confirmation.awaiting ? 'unconfirmed' : ''} ${confirmation.declined ? 'confirmation-declined' : ''}`
      : '';
    const confirmMarker = confirmation && (confirmation.awaiting || confirmation.declined)
      ? `<i class="fas ${escapeHtml(confirmation.icon)} dash-appt-confirm-marker ${confirmation.declined ? 'bad' : ''}" title="${escapeHtml(confirmation.label)}"></i>`
      : '';
    return `
      <button type="button" class="dash-appt-tile ${confirmClass}" data-event-id="${escapeHtml(event.id)}">
        <div class="dash-appt-title">${confirmMarker}${escapeHtml(projectTitle(project, event))}</div>
        <div class="dash-appt-sales">${escapeHtml(item.salesperson || assignedLabel(event))}</div>
        <div class="dash-appt-address">${escapeHtml(projectAddress(project, event))}</div>
        <div class="dash-stage-pill">${escapeHtml(projectStagePillLabel(project) || 'Stage')}</div>
      </button>
    `;
  }
  function topStatsHtml(){
    if (!SHOW_CALENDAR_STATS) return '';
    const [start, end] = rangeForView();
    const stats = statsFor(start, end);
    const defs = statDefs();
    return `<div class="dash-stats-row" style="--dash-stat-count:${Math.max(1, defs.length)};--dash-filter-cols:${Math.max(2, defs.length + 1)}">${filterControlsHtml(start, end)}<div class="dash-stats">${defs.map((stat) => `
      <div class="dash-stat" data-stat-tip="${escapeHtml(stat.label || stat.id)}" data-stat-id="${escapeHtml(stat.id)}" data-stat-start="${start.toISOString()}" data-stat-end="${end.toISOString()}" tabindex="0">
        <i class="fas ${escapeHtml(stat.icon || 'fa-chart-simple')}"></i>
        <div><small>${escapeHtml(stat.label || stat.id)}</small><strong>${statValueHtml(stat, stats)}</strong></div>
      </div>
    `).join('')}</div></div>`;
  }
  function miniStatsHtml(stats, start, end){
    if (!SHOW_CALENDAR_STAT_SUMMARIES) return '';
    return statDefs().map((stat) => `<div class="dash-mini-stat" data-stat-tip="${escapeHtml(stat.label || stat.id)}" data-stat-id="${escapeHtml(stat.id)}" data-stat-start="${start.toISOString()}" data-stat-end="${end.toISOString()}" tabindex="0"><i class="fas ${escapeHtml(stat.icon || 'fa-chart-simple')}"></i><span>${statValueHtml(stat, stats)}</span></div>`).join('');
  }
  function dayStatsHtml(day){
    if (!SHOW_CALENDAR_STAT_SUMMARIES) return '';
    const start = startOfDay(day);
    const end = addDays(day, 1);
    const stats = statsFor(start, end);
    return `<div class="dash-day-stats">${statDefs().map((stat) => `<div class="dash-day-stat" data-stat-tip="${escapeHtml(stat.label || stat.id)}" data-stat-id="${escapeHtml(stat.id)}" data-stat-start="${start.toISOString()}" data-stat-end="${end.toISOString()}" tabindex="0"><span>${escapeHtml(stat.label || stat.id)}</span><b>${statValueHtml(stat, stats)}</b></div>`).join('')}</div>`;
  }
  function compactDayEventsHtml(day, limit = 3){
    const dayEvents = events.filter((event) => sameDay(eventStart(event), day)).sort((a, b) => eventStart(a) - eventStart(b));
    const visible = dayEvents.slice(0, limit);
    const more = dayEvents.length - visible.length;
    return `<div class="dash-day-events">${visible.map((event) => `<div class="dash-month-event" data-event-id="${escapeHtml(event.id)}">${escapeHtml(fmtTime(eventStart(event)))} ${escapeHtml(projectTitle(eventProject(event), event))}</div>`).join('')}${more > 0 ? `<div class="dash-month-more">+${more}</div>` : ''}</div>`;
  }
  function headerStatsHtml(day){
    if (!SHOW_CALENDAR_STAT_SUMMARIES) return '';
    const start = startOfDay(day);
    const end = addDays(day, 1);
    const stats = statsFor(start, end);
    const defs = statDefs();
    return `<div class="dash-head-stats">${defs.map((stat) => `<span class="dash-head-stat" data-stat-tip="${escapeHtml(stat.label || stat.id)}" data-stat-id="${escapeHtml(stat.id)}" data-stat-start="${start.toISOString()}" data-stat-end="${end.toISOString()}" tabindex="0"><i class="fas ${escapeHtml(stat.icon || 'fa-chart-simple')}"></i><span>${statValueHtml(stat, stats)}</span></span>`).join('')}</div>`;
  }
  function dayAppointmentCount(day){
    return visibleEvents().filter((event) => sameDay(eventStart(event), day)).length;
  }
  function weekEventLayout(day, hours){
    const firstHour = hours[0] || 8;
    const lastHour = hours[hours.length - 1] || 18;
    const visibleStart = firstHour * 60;
    const visibleEnd = (lastHour + 1) * 60;
    const items = events
      .filter((event) => sameDay(eventStart(event), day))
      .map((event) => {
        const start = eventStart(event);
        const end = eventEnd(event);
        const startMinute = start.getHours() * 60 + start.getMinutes();
        const fallbackEndMinute = startMinute + Math.max(15, Number(event.duration_minutes || 60));
        const endMinute = Number.isFinite(end.getTime()) && end > start
          ? end.getHours() * 60 + end.getMinutes()
          : fallbackEndMinute;
        return {
          event,
          startMinute,
          endMinute: Math.max(startMinute + 15, endMinute)
        };
      })
      .filter((item) => item.endMinute > visibleStart && item.startMinute < visibleEnd)
      .sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute);
    const layout = new Map();
    const flushCluster = (cluster) => {
      if (!cluster.length) return;
      const columns = [];
      cluster.forEach((item) => {
        let column = columns.findIndex((endMinute) => endMinute <= item.startMinute);
        if (column < 0) {
          column = columns.length;
          columns.push(0);
        }
        columns[column] = item.endMinute;
        item.column = column;
      });
      const columnCount = Math.max(1, columns.length);
      cluster.forEach((item) => layout.set(String(item.event.id || ''), { ...item, columnCount }));
    };
    let cluster = [];
    let clusterEnd = 0;
    items.forEach((item) => {
      if (!cluster.length || item.startMinute < clusterEnd) {
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.endMinute);
      } else {
        flushCluster(cluster);
        cluster = [item];
        clusterEnd = item.endMinute;
      }
    });
    flushCluster(cluster);
    return layout;
  }
  function renderMonth(){
    const first = monthStart(anchorDate);
    const gridStart = addDays(first, -first.getDay());
    const weeks = Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, day) => addDays(gridStart, week * 7 + day)));
    let html = `<div class="dash-card"><div class="dash-month ${SHOW_CALENDAR_STAT_SUMMARIES ? '' : 'no-stats'}">${SHOW_CALENDAR_STAT_SUMMARIES ? '<div class="dash-week-stat-head"></div>' : ''}${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day) => `<div class="dash-month-head">${day}</div>`).join('')}`;
    weeks.forEach((weekDays) => {
      if (SHOW_CALENDAR_STAT_SUMMARIES) {
        const weekEnd = addDays(weekDays[0], 7);
        const weekStats = statsFor(weekDays[0], weekEnd);
        html += `<div class="dash-week-stat">${miniStatsHtml(weekStats, weekDays[0], weekEnd)}</div>`;
      }
      weekDays.forEach((day) => {
        const active = day.getMonth() === anchorDate.getMonth();
        const future = startOfDay(day) > startOfDay(new Date());
        const count = dayAppointmentCount(day);
        html += `<div class="dash-month-day ${active ? '' : 'muted'}" ${active ? `data-day="${day.toISOString()}"` : ''}>
          <div class="dash-month-num">${day.getDate()}</div>
          ${active && calendarDisplayMode === 'events' ? compactDayEventsHtml(day, 4) : ''}
          ${active && calendarDisplayMode === 'summary' && !future ? dayStatsHtml(day) : ''}
          ${active && calendarDisplayMode === 'summary' && future && count ? `<div class="dash-future-count">${scheduleMode === 'production' ? 'work' : 'appointments'} ${count}</div>` : ''}
        </div>`;
      });
    });
    return `${html}</div></div>`;
  }
  function renderWeek(){
    const dayCount = viewMode === '4day' ? 4 : 7;
    const start = viewMode === '4day' ? startOfDay(anchorDate) : weekStart(anchorDate);
    const days = Array.from({ length: dayCount }, (_, i) => addDays(start, i));
    const hours = Array.from({ length: 11 }, (_, i) => i + 8);
    const layouts = new Map(days.map((day) => [day.toDateString(), weekEventLayout(day, hours)]));
    let html = `<div class="dash-card"><div class="dash-week" style="grid-template-columns:58px repeat(${dayCount},minmax(82px,1fr))"><div class="dash-time-head"></div>`;
    html += days.map((day) => `<div class="dash-week-head"><div class="dash-day-head"><div class="dash-day-head-title">${escapeHtml(day.toLocaleDateString([], { weekday:'short' }))} - ${escapeHtml(day.toLocaleDateString([], { month:'short', day:'numeric' }))}</div>${calendarDisplayMode === 'summary' ? headerStatsHtml(day) : compactDayEventsHtml(day, 2)}</div></div>`).join('');
    hours.forEach((hour) => {
      html += `<div class="dash-time-cell">${hour > 12 ? hour - 12 : hour}${hour >= 12 ? 'p' : 'a'}</div>`;
      days.forEach((day) => {
        const layout = layouts.get(day.toDateString()) || new Map();
        const dayEvents = events.filter((event) => sameDay(eventStart(event), day) && eventStart(event).getHours() === hour);
        html += `<div class="dash-day-cell">${dayEvents.map((event) => {
          const startTime = eventStart(event);
          const details = layout.get(String(event.id || '')) || {};
          const top = Math.max(0, Math.min(70, startTime.getMinutes() * 1.2));
          const startMinute = details.startMinute ?? (startTime.getHours() * 60 + startTime.getMinutes());
          const endMinute = details.endMinute ?? (startMinute + Math.max(15, Number(event.duration_minutes || 60)));
          const height = Math.max(28, ((endMinute - startMinute) / 60) * 72 - 4);
          const columnCount = Math.max(1, Number(details.columnCount || 1));
          const column = Math.max(0, Number(details.column || 0));
          const left = (column / columnCount) * 100;
          const width = 100 / columnCount;
          const project = eventProject(event);
          return `<div class="dash-event" style="top:${top}px;height:${height}px;left:calc(${left}% + 5px);width:calc(${width}% - 10px);right:auto" data-event-id="${escapeHtml(event.id)}">
            <span class="dash-event-title">${escapeHtml(projectTitle(project, event))}</span>
            <span class="dash-event-assigned">${escapeHtml(assignedLabel(event))}</span>
            <span class="dash-event-address">${escapeHtml(projectAddress(project, event))}</span>
          </div>`;
        }).join('')}</div>`;
      });
    });
    return `${html}</div></div>`;
  }
  function renderDay(){
    const dayEvents = events.filter((event) => sameDay(eventStart(event), anchorDate));
    if (!dayEvents.length) return `<div class="dash-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_42c2c08b6a9c94","No events scheduled for this day.") ?? "No events scheduled for this day.")}</div>`;
    return `<div class="dash-day-list">${dayEvents.map((event) => `
      <div class="dash-list-event" data-event-id="${escapeHtml(event.id)}">
        <div class="dash-list-time">${escapeHtml(fmtTime(eventStart(event)))}<br>${escapeHtml(fmtTime(eventEnd(event)))}</div>
        <div><div class="dash-list-title">${escapeHtml(projectTitle(eventProject(event), event))}</div><div class="dash-list-meta">${escapeHtml(event.project_address || eventProject(event).address || 'Project')} - ${escapeHtml(assignedLabel(event))}</div></div>
        <div class="r-viewer-type-tag">${escapeHtml((event.mapped_roles || []).map((role) => role.label).join(', ') || 'Event')}</div>
      </div>
    `).join('')}</div>`;
  }
  function projectHasSalesAppointment(project){
    return allEvents.some((event) => String(event.project_id) === String(project.id) && String(event.event_type_id || event.type_id || '').includes('sales_appointment'));
  }
  function unscheduledProductionProjects(){
    const projectIdsWithWork = new Set(allEvents.filter((event) => isProductionEvent(event) || isMaterialEvent(event)).map((event) => String(event.project_id || '')).filter(Boolean));
    return visibleProjects()
      .filter(projectLooksSold)
      .filter((project) => !projectIdsWithWork.has(String(project.id || '')))
      .sort((a, b) => projectTitle(a).localeCompare(projectTitle(b)));
  }
  function unscheduledEvents(predicate){
    return allEvents
      .filter(predicate)
      .filter(eventMatchesBreakdown)
      // A span waits like any other work once there is something under it
      // to place.
      .filter((event) => !isProjectSection(event) || eventHasChildren(event))
      .filter((event) => !eventIsScheduled(event))
      .filter((event) => !['cancelled','canceled'].includes(clean(event.status).toLowerCase()))
      .sort((a, b) => clean(a.title).localeCompare(clean(b.title)) || projectTitle(eventProject(a), a).localeCompare(projectTitle(eventProject(b), b)));
  }
  /* Waiting work the rail offers to place: production work, deliveries and
   * the spans that hold them. */
  function isWaitingWorkEvent(event){
    return isProductionEvent(event) || isMaterialEvent(event) || isProjectSection(event);
  }
  function eventHasChildren(span = {}){
    const id = String(span.id || '');
    return !!id && allEvents.some((item) => String(item.project_id || '') === String(span.project_id || '') && clean(window.PlatformScheduling?.eventParentId?.(item)) === id);
  }
  /* The id of the item at the top of an item's family (itself when nothing
   * sits above it). */
  function familyRootId(event = {}){
    const ancestors = window.PlatformScheduling?.eventAncestorIds?.(projectScheduleItems(event.project_id), event) || [];
    return String(ancestors[ancestors.length - 1] || event.id || '');
  }
  /* Waiting items that belong together are placed as one pile: an item with
   * everything under it, or the pieces of one scope piece. */
  function scheduleBundleKey(event = {}){
    const projectId = String(event.project_id || eventProject(event)?.id || '');
    const rootId = familyRootId(event);
    const inFamily = rootId !== String(event.id || '') || eventHasChildren(event);
    return inFamily ? `${projectId}:${rootId}` : `${projectId}:${event.scope_piece_id || event.work_plan_id || event.id || ''}`;
  }
  function scheduleBundleGroups(rows = []){
    const groups = new Map();
    rows.forEach((event) => {
      const key = scheduleBundleKey(event) || String(event.id || '');
      const group = groups.get(key) || { key, events:[], primary:null, project:eventProject(event) };
      group.events.push(event);
      groups.set(key, group);
    });
    const Scheduling = window.PlatformScheduling;
    return [...groups.values()].map((group) => {
      // Items list in dependency order, and the bundle is placed from its
      // first work item that nothing else in the bundle waits on.
      const dependencyOrdered = Scheduling?.orderByDependencies ? Scheduling.orderByDependencies(group.events) : group.events;
      const ids = new Set(dependencyOrdered.map((event) => String(event.id || '')));
      // A waiting item is a chain start only when nothing waiting comes before
      // it, also through already-scheduled work in between (tear-off →
      // [scheduled install] → gutters: gutters is not a start).
      const byId = new Map(allEvents.map((event) => [String(event.id || ''), event]));
      const depsOf = (event) => (Scheduling?.eventDependencies ? Scheduling.eventDependencies(event) : []);
      const hasWaitingAncestor = (event, seen = new Set()) => depsOf(event).some((dep) => {
        const id = String(dep.event_id || '');
        if (!id || seen.has(id)) return false;
        seen.add(id);
        if (ids.has(id)) return true;
        const predecessor = byId.get(id);
        return predecessor ? hasWaitingAncestor(predecessor, seen) : false;
      });
      const isRoot = (event) => !hasWaitingAncestor(event);
      const ordered = [...dependencyOrdered.filter(isRoot), ...dependencyOrdered.filter((event) => !isRoot(event))];
      // The item everything else sits under drives the pile; without one, the
      // first work item nothing else waits on.
      const familyTop = ordered.find((event) => group.key === `${String(event.project_id || '')}:${String(event.id || '')}`);
      const isPrimaryRole = (event) => isProductionEvent(event);
      const primary = familyTop
        || ordered.find((event) => isPrimaryRole(event) && isRoot(event))
        || ordered.find(isPrimaryRole)
        || ordered.find(isProductionEvent)
        || ordered[0];
      return {
        ...group,
        events:ordered,
        primary,
        dependents:ordered.filter((event) => String(event.id || '') !== String(primary?.id || ''))
      };
    }).sort((a, b) => projectTitle(a.project, a.primary).localeCompare(projectTitle(b.project, b.primary)));
  }
  function selectedProductionBundle(){
    if (!productionScheduleBundleKey) return null;
    return scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent))
      .find((group) => group.key === productionScheduleBundleKey) || null;
  }
  /* What placing a pile's primary item at the staged range shows: the primary
   * itself, then the items under it where its save will put them. Those are
   * previews (flagged __placed_child): the server places children when their
   * parent is saved, so they are shown and never saved from here. */
  function scheduleBundleDrafts(primaryDraft = productionScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const bundle = selectedProductionBundle();
    const primary = bundle?.primary || selectedProductionEvent();
    const project = bundle?.project || selectedProductionProject() || eventProject(primary || {});
    const start = validDate(primaryDraft?.start);
    if (!primary || !start) return start ? [primaryDraft] : [];
    const allDay = primaryDraft.all_day !== false;
    const ownEnd = validDate(primaryDraft.end);
    const defaultMs = placementDefaultDurationMs(primary);
    const end = ownEnd && ownEnd > start
      ? ownEnd
      : (allDay ? addDays(start, Math.max(1, Math.round(defaultMs / 86400000))) : new Date(start.getTime() + defaultMs));
    const children = Scheduling?.relatedScheduleRescheduleImpact
      ? (Scheduling.relatedScheduleRescheduleImpact(primary, projectScheduleItems(project?.id || primary.project_id), { start, end, all_day:allDay }, project || {}, { config:schedulingConfig }).children || [])
      : [];
    // An assignee picked for the pile (a lane, the draft editor) is shown on
    // the work under it too.
    const pileAssignee = workCrewRef(primaryDraft);
    return [
      {
        ...primary,
        ...primaryDraft,
        id:primary.id,
        event_id:primary.id,
        start,
        end,
        all_day:allDay,
        schedule_granularity:primaryDraft.schedule_granularity || (allDay ? 'date' : 'time'),
        ...stagedDraftText(primaryDraft)
      },
      ...children.filter((child) => validDate(child.start_at)).map((child) => ({
        ...child,
        event_id:child.id,
        start:validDate(child.start_at),
        end:validDate(child.end_at),
        ...(pileAssignee && !isMaterialEvent(child) ? workResourcePayload(pileAssignee, child) : {})
      }))
    ].map((draft) => ({
      ...draft,
      project_title:projectTitle(project, draft),
      project_address:projectAddress(project, draft),
      assignee_label:isMaterialEvent(draft) ? '' : (workCrewName(draft) || 'Unassigned')
    }));
  }
  function scheduleAppointmentItems(){
    return allEvents
      .filter(isSalesEvent)
      .filter(eventMatchesBreakdown)
      .filter((event) => !['cancelled','canceled'].includes(clean(event.status).toLowerCase()))
      .map((event) => ({ event, project: eventProject(event), salesperson: assignedLabel(event), assigned: !!currentAssignmentId(event), scheduled: eventIsScheduled(event) }))
      .filter((item) => !item.scheduled || !item.assigned)
      .sort((a, b) => (eventStart(a.event)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (eventStart(b.event)?.getTime() ?? Number.MAX_SAFE_INTEGER));
  }
  /* Rail group heads collapse their group (state kept per session in
   * collapsedGroups under a "rail:" key). The expanded state lives on the head
   * so CSS can hide the body and release the group's rail height. */
  // Rail group collapse is remembered per viewer and organization (GP-494:
  // in their account, with this browser's copy for older saves).
  function railCollapseStorageKey(){ return `fm.scheduling.rail.collapsed:${orgId() || 'org'}`; }
  function restoreRailCollapsed(){
    if (restoreRailCollapsed.done) return;
    restoreRailCollapsed.done = true;
    try {
      const account = schedulePreferences().rail_collapsed;
      const saved = account && typeof account === 'object' ? account : JSON.parse(window.localStorage?.getItem(railCollapseStorageKey()) || '{}');
      if (saved && typeof saved === 'object') Object.entries(saved).forEach(([key, value]) => { if (key.startsWith('rail:') && !(key in collapsedGroups)) collapsedGroups[key] = value === true; });
    } catch (error) {}
  }
  function persistRailCollapsed(){
    try {
      const rail = Object.fromEntries(Object.entries(collapsedGroups).filter(([key, value]) => key.startsWith('rail:') && value === true));
      window.localStorage?.setItem(railCollapseStorageKey(), JSON.stringify(rail));
      persistSchedulePreference({ rail_collapsed:rail });
    } catch (error) {}
  }
  function railGroupHeadHtml(id, label, count){
    restoreRailCollapsed();
    const key = `rail:${id}`;
    const collapsed = collapsedGroups[key] === true;
    return `<button type="button" class="dash-group-head" data-toggle-group="${escapeHtml(key)}" aria-expanded="${collapsed ? 'false' : 'true'}"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(count)}<i class="fas fa-chevron-${collapsed ? 'down' : 'up'}" aria-hidden="true"></i></span></button>`;
  }
  function salesRailWhenHtml(item, selected){
    const draftStart = selected && appointmentScheduleDraft?.start ? validDate(appointmentScheduleDraft.start) : null;
    if (draftStart) return `<span class="dash-appt-draft-time">${escapeHtml(`Draft · ${fmtDayTime(draftStart)}`)}</span>`;
    return item.scheduled ? escapeHtml(fmtDayTime(eventStart(item.event))) : 'Choose a date and time';
  }
  // Keeps the selected sales tile's time in step with a draft that is dragged
  // on the calendar without re-rendering the whole tab.
  function refreshRailDraftLabel(){
    const item = scheduleAppointmentItems().find((entry) => String(entry.event?.id || '') === String(appointmentScheduleEventId || ''));
    if (!item || !rootEl) return;
    rootEl.querySelectorAll('[data-schedule-event-id]').forEach((tile) => {
      if (String(tile.dataset.scheduleEventId || '') !== String(item.event.id || '')) return;
      const label = tile.querySelector('.dash-appt-sales');
      if (label) label.innerHTML = salesRailWhenHtml(item, true);
      const pill = tile.querySelector('.dash-stage-pill');
      if (pill) pill.textContent = salesRailPillText(item, true);
    });
  }
  // The selected tile's pill follows the draft: the salesperson picked for
  // it (not "Unassigned" once someone is chosen).
  function salesRailPillText(item, selected){
    if (selected && appointmentScheduleDraft) {
      const assignment = salesDraftAssignment(appointmentScheduleDraft, item.event);
      if (currentAssignmentId(assignment)) return salesAssignmentLabel(assignment);
    }
    return item.scheduled ? 'Unassigned' : 'Unscheduled';
  }
  /* A rail item's name without its project's (the project heads its pile):
   * "Roof replacement — Kelly" reads "Roof replacement" there (GP-516). */
  function railItemTitle(event = {}, project = eventProject(event)){
    const contacts = Array.isArray(project?.contacts) ? project.contacts : [];
    const names = [project?.title, project?.name, project?.customer_name, project?.customer?.name, projectTitle(project || {}, event),
      ...contacts.map((contact) => contact?.name || [contact?.first_name, contact?.last_name].filter(Boolean).join(' '))]
      .map(clean).filter(Boolean);
    return clean(window.PlatformScheduleView?.titleWithoutProject?.({ ...event, __project_names:names }) || event.title);
  }
  /* How many days a waiting item runs: the staged draft's range while it is
   * being placed, else its planned length. 0 for deliveries and work placed
   * at a time of day (no days menu). */
  function railItemDayCount(event = {}){
    if (isMaterialEvent(event) || event.all_day === false || clean(event.schedule_granularity).toLowerCase() === 'time') return 0;
    const draft = productionScheduleDraft;
    const start = validDate(draft?.start), end = validDate(draft?.end);
    if (start && end && clean(draft.event_id || draft.id) === String(event.id || '')) {
      return Math.max(1, Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / 86400000));
    }
    return Math.max(1, Math.round(placementDefaultDurationMs(event) / 86400000));
  }
  function railDayCountLabel(count){
    return Number(count) === 1
      ? (globalThis.PlatformLanguage?.text("scheduling","m_8441977801a24a","1 day") ?? "1 day")
      : ((v1) => globalThis.PlatformLanguage?.text("scheduling","m_fae5f7b0e82d12",`${v1} days`,{v1}) ?? `${v1} days`)(count);
  }
  /* The rail's days menu: the item is planned to run that many days, and a
   * staged placement of it takes the new length at once (GP-516, as the
   * project window's column). */
  async function setRailItemDays(eventId = '', count = 0){
    const id = String(eventId || '');
    const event = allEvents.find((item) => String(item.id || '') === id);
    if (!event || !(count > 0) || !canEditSchedule()) return;
    if (eventIsLocked(event)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"), (globalThis.PlatformLanguage?.text("scheduling","m_706382522db0c5","Unlock this item before changing how long it runs.") ?? "Unlock this item before changing how long it runs."), false);
      return;
    }
    const draft = productionScheduleDraft;
    const draftStart = validDate(draft?.start);
    if (draftStart && clean(draft.event_id || draft.id) === id) {
      const start = startOfDay(draftStart);
      productionScheduleDraft = { ...draft, start, end:addDays(start, count), all_day:true, schedule_granularity:'date' };
      if (productionScheduleBundleKey) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft);
    }
    const before = event.duration_minutes;
    if (Number(before || 0) === count * 1440) { render(); return; }
    updateLocalCalendarEvent(id, { duration_minutes:count * 1440 });
    render();
    const Scheduling = window.PlatformScheduling;
    const project = eventProject(event);
    if (!Scheduling?.saveProjectEvent || !project?.id) return;
    try {
      const saved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...event, duration_minutes:count * 1440, updated_at:new Date().toISOString() }), schedulingConfig);
      if (saved?.event) updateLocalCalendarEvent(id, saved.event);
    } catch (error) {
      updateLocalCalendarEvent(id, { duration_minutes:before });
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), error?.message || '', false);
      render();
    }
  }
  /* A rail chip dragged onto the calendar is placed where it is dropped, as
   * choosing it and then clicking that day does (GP-516, as the project
   * window's column): it is chosen as the drag starts, so the calendar shows
   * it under the pointer, and the drop is that click. Mouse and pen only (a
   * finger scrolls the rail); the drop is staged as a draft like any
   * placement, saved with its ✓. */
  let railDrag = null;
  let railDragClickGuardUntil = 0;
  function bindRailDrag(button){
    button.addEventListener('pointerdown', (down) => {
      if (down.button !== 0 || down.pointerType === 'touch' || railDrag || !canEditSchedule() || isMobileScheduleLayout()) return;
      if (!['day','4day','week','month'].includes(viewMode)) return;
      down.preventDefault();
      const drag = { pointerId:down.pointerId, x:down.clientX, y:down.clientY, started:false, ghost:null };
      railDrag = drag;
      const title = clean(button.querySelector('.dash-wait-title, :scope > span')?.textContent || button.textContent);
      const begin = () => {
        drag.started = true;
        drag.ghost = document.createElement('div');
        drag.ghost.className = 'dash-rail-drag-ghost';
        drag.ghost.setAttribute('aria-hidden', 'true');
        drag.ghost.innerHTML = `<span>${escapeHtml(title)}</span>`;
        document.body.appendChild(drag.ghost);
        document.documentElement.classList.add('dash-rail-dragging');
        // Chosen now (unless it already is), so the calendar previews it.
        if (button.getAttribute('aria-pressed') !== 'true') button.click();
      };
      const move = (event) => {
        if (event.pointerId !== drag.pointerId) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (!drag.started) {
          if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 8) return;
          begin();
        }
        drag.ghost.style.transform = `translate(${Math.round(drag.x)}px, ${Math.round(drag.y - 14)}px) translate(-50%, -100%)`;
      };
      const key = (event) => { if (event.key === 'Escape') finish(null); };
      const finish = (event) => {
        if (event && event.pointerId !== drag.pointerId) return;
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('keydown', key, true);
        if (railDrag === drag) railDrag = null;
        drag.ghost?.remove();
        document.documentElement.classList.remove('dash-rail-dragging');
        if (!drag.started) return;
        railDragClickGuardUntil = Date.now() + 400;
        if (event?.type !== 'pointerup' || !placementWaitingItem()) return;
        const mount = rootEl?.querySelector('#dashEventCalendarView');
        const target = document.elementFromPoint(event.clientX, event.clientY);
        if (!mount || !target || !mount.contains(target)) return;
        mount.__dashLastPointer = { x:event.clientX, y:event.clientY };
        target.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, view:window, clientX:event.clientX, clientY:event.clientY, button:0 }));
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('keydown', key, true);
    });
  }
  /* An empty rail group while a person/filter is active says so: waiting
   * items may be hidden by the filter, not absent. */
  function railEmptyHtml(emptyHtml = ''){
    if (breakdownValue === 'all') return emptyHtml;
    return (globalThis.PlatformLanguage?.htmlText("scheduling","m_rail_empty_filtered","Nothing waiting matches the active filter. Clear the filter to see everything.") ?? "Nothing waiting matches the active filter. Clear the filter to see everything.");
  }
  function renderScheduleGroups(){
    const items = scheduleAppointmentItems();
    // Drawn like the project window's "to place" column (GP-516): one item
    // per row, its icon, name and when, and its state as a tag.
    const tile = (item) => {
      const project = item.project || {};
      const selected = String(item.event.id || '') === String(appointmentScheduleEventId || '');
      const missingAddress = !projectAddressValue(project, item.event);
      const title = projectTitle(project, item.event);
      const address = projectAddress(project, item.event);
      return `<div class="dash-wait-pile ${selected ? 'selected' : ''}">
        <button type="button" class="dash-wait-item is-top is-appointment ${selected ? 'is-active' : 'is-waiting'} ${missingAddress ? 'missing-address' : ''}" data-schedule-event-id="${escapeHtml(item.event.id || '')}" data-schedule-project-id="${escapeHtml(project.id || '')}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(address && address !== title ? `${title} · ${address}` : title)}">
          <i class="fas fa-handshake" aria-hidden="true"></i>
          <span class="dash-wait-text"><span class="dash-wait-title">${escapeHtml(title)}</span><span class="dash-appt-sales dash-wait-sub">${salesRailWhenHtml(item, selected)}</span>${missingAddress ? `<span class="dash-wait-sub">${missingAddressLabel()}</span>` : ''}</span>
          <span class="dash-stage-pill dash-wait-tag">${escapeHtml(salesRailPillText(item, selected))}</span>
        </button>
      </div>`;
    };
    const group = (label, rows) => `<div class="dash-group ${rows.length ? '' : 'empty'}">
      ${railGroupHeadHtml('sales', label, rows.length)}
      <div class="dash-group-body">${rows.length ? rows.map(tile).join('') : `<div class="dash-empty" style="padding:16px;">${railEmptyHtml((globalThis.PlatformLanguage?.htmlText("scheduling","m_9edea1c187a128","No unscheduled sales appointments.") ?? "No unscheduled sales appointments."))}</div>`}</div>
    </div>`;
    return group('Sales', items);
  }
  function bundleChildIsSelected(event = {}){
    const id = String(event.id || '');
    if (!id) return false;
    return isMaterialEvent(event)
      ? id === String(materialScheduleEventId || '')
      : !productionScheduleBundleKey && id === String(productionScheduleEventId || '');
  }
  function renderProductionScheduleGroups(){
    const canonical = unscheduledEvents((event) => isProductionEvent(event) || isProjectSection(event));
    const materials = unscheduledEvents(isMaterialEvent);
    const inferred = unscheduledProductionProjects();
    const eventGroups = scheduleBundleGroups([...canonical, ...materials]);
    const cancelLabel = (globalThis.PlatformLanguage?.htmlText("scheduling","m_3714e2e80f69ac","Cancel placement") ?? "Cancel placement");
    const orderedPill = (event, className = 'dash-bundle-item-pill') => {
      const ordered = materialEventIsOrdered(event);
      return `<span class="${className} ${ordered ? 'ordered' : ''}">${ordered ? 'Ordered' : 'Not ordered'}</span>`;
    };
    // Drawn like the project window's "to place" column (GP-516): each item
    // is a chip with its icon and name, the days it runs as a menu beside it
    // (deliveries show whether they are ordered), and the work under a job on
    // branches below it. A chip drags onto the calendar to place it there.
    const itemIcon = (event) => isMaterialEvent(event) ? 'fa-truck-ramp-box' : isProjectSection(event) ? 'fa-layer-group' : (clean(event.icon) || 'fa-hammer');
    // States in the primary colour (GP-516): waiting is light with a dashed
    // edge, the item being placed is solid, and what is placed along with it
    // is light with a solid edge.
    const daysPill = (event, state, child = false) => {
      const days = railItemDayCount(event);
      if (!days) return '';
      const title = railItemTitle(event);
      const label = railDayCountLabel(days);
      const aria = ((v1, v2) => globalThis.PlatformLanguage?.text("scheduling","m_8b01958ce966ea",`${v1} runs ${v2}. Change how many days`,{v1, v2}) ?? `${v1} runs ${v2}. Change how many days`)(title, label);
      if (!canEditSchedule()) return `<span class="dash-wait-days readonly ${state} ${child ? 'is-child' : ''}">${escapeHtml(label)}</span>`;
      return `<button type="button" class="dash-wait-days ${state} ${child ? 'is-child' : ''}" data-rail-days="${escapeHtml(event.id || '')}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(aria)}" title="${escapeHtml(aria)}">${escapeHtml(label)}</button>`;
    };
    // Children keep their real kind: work items place as production work and
    // deliveries as deliveries (a work child must never be saved as a delivery).
    const childRow = (event, project, along = false) => {
      const material = isMaterialEvent(event);
      const selected = bundleChildIsSelected(event);
      const state = selected ? 'is-active' : along ? 'is-along' : 'is-waiting';
      const label = material
        ? (String(escapeHtml(materialDeliveryTitle(event))) + "<span class=\"dash-appt-kind\">" + (globalThis.PlatformLanguage?.htmlText("scheduling","m_658f2deb4256b0"," &mdash; delivery") ?? " &mdash; delivery") + "</span>")
        : escapeHtml(railItemTitle(event, project) || (globalThis.PlatformLanguage?.text("scheduling","m_d0a9ffb325f8e6","Schedule item") ?? "Schedule item"));
      const days = material ? '' : daysPill(event, state, true);
      return `<span class="dash-wait-branch" aria-hidden="true"></span><span class="dash-wait-entry dash-bundle-item-row"><button type="button" class="dash-wait-item is-child dash-bundle-item ${state} ${selected ? 'selected' : ''} ${days ? 'has-days' : ''}" data-rail-drag data-production-bundle-child="${escapeHtml(event.id || '')}" data-bundle-child-project-id="${escapeHtml(project.id || event.project_id || '')}" data-bundle-child-kind="${material ? 'materials' : 'production'}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(material ? `${materialDeliveryTitle(event)} — delivery` : clean(event.title) || 'Schedule item')}" aria-label="${escapeHtml(material ? `${materialDeliveryTitle(event)} — delivery, ${materialEventIsOrdered(event) ? 'ordered' : 'not ordered'}` : clean(event.title) || 'Schedule item')}"><i class="fas ${itemIcon(event)}" aria-hidden="true"></i><span>${label}</span>${material ? orderedPill(event) : ''}</button>${days}${selected ? `<button type="button" class="dash-bundle-child-cancel" data-bundle-child-cancel aria-label="${cancelLabel}" title="${cancelLabel}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</span>`;
    };
    // The project names the top item on a second line (no card around it):
    // the item, then what is under it on branches, shown unless folded with
    // the chevron beside it.
    const projectLine = (project, event, missingAddress) => `<span class="dash-wait-sub">${missingAddress ? missingAddressLabel() : escapeHtml(projectTitle(project, event))}</span>`;
    const eventPile = (group) => {
      const primary = group.primary;
      const project = group.project || eventProject(primary);
      const primaryIsMaterial = isMaterialEvent(primary);
      const selected = group.key === productionScheduleBundleKey
        || (!primaryIsMaterial && String(primary.id || '') === String(productionScheduleEventId || ''))
        || (primaryIsMaterial && String(primary.id || '') === String(materialScheduleEventId || ''));
      const missingAddress = !projectAddressValue(project, primary);
      const childSelected = group.dependents.some(bundleChildIsSelected);
      const expanded = !collapsedProductionBundles.has(group.key) || childSelected;
      const deliveryCount = group.dependents.filter(isMaterialEvent).length;
      const dependentLabel = deliveryCount === group.dependents.length
        ? `${deliveryCount} ${deliveryCount === 1 ? 'delivery' : 'deliveries'}`
        : `${group.dependents.length} related item${group.dependents.length === 1 ? '' : 's'}`;
      const state = selected ? 'is-active' : 'is-waiting';
      const days = primaryIsMaterial ? '' : daysPill(primary, state);
      const title = primaryIsMaterial ? materialDeliveryQueueTitle(primary) : escapeHtml(railItemTitle(primary, project) || projectTitle(project, primary));
      const toggleLabel = `${expanded ? 'Hide' : 'Show'} ${dependentLabel}`;
      const toggle = group.dependents.length
        ? `<button type="button" class="dash-wait-fold" data-production-bundle-toggle="${escapeHtml(group.key)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="${escapeHtml(toggleLabel)}" title="${escapeHtml(toggleLabel)}"><i class="fas fa-chevron-${expanded ? 'up' : 'down'}" aria-hidden="true"></i>${expanded ? '' : `<span>${group.dependents.length}</span>`}</button>`
        : '';
      return `<div class="dash-wait-pile dash-schedule-pile ${selected ? 'selected' : ''}" data-production-bundle="${escapeHtml(group.key)}" role="group" aria-label="${escapeHtml(projectTitle(project, primary))}">
        <span class="dash-wait-entry"><button type="button" class="dash-wait-item is-top ${state} ${isProjectSection(primary) || group.dependents.length ? 'is-job' : ''} ${days ? 'has-days' : ''} ${missingAddress ? 'missing-address' : ''}" data-rail-drag data-production-bundle-primary="${escapeHtml(group.key)}" data-production-project-id="${escapeHtml(project.id || primary.project_id || '')}" data-production-event-id="${escapeHtml(primary.id || '')}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(`${clean(primary.title) || projectTitle(project, primary)} · ${projectTitle(project, primary)}`)}"><i class="fas ${itemIcon(primary)}" aria-hidden="true"></i><span class="dash-wait-text"><span class="dash-wait-title">${title}</span>${projectLine(project, primary, missingAddress)}</span>${primaryIsMaterial ? orderedPill(primary, 'dash-stage-pill dash-wait-tag') : ''}</button>${days}${toggle}${selected ? `<button type="button" class="dash-bundle-cancel" data-production-bundle-cancel="${escapeHtml(group.key)}" aria-label="${cancelLabel}" title="${cancelLabel}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</span>
        ${group.dependents.length && expanded ? group.dependents.map((event) => childRow(event, project, selected && !primaryIsMaterial)).join('') : ''}
      </div>`;
    };
    const unscheduledTile = (project) => {
      const selected = String(project.id || '') === String(productionScheduleProjectId || '') && !productionScheduleEventId;
      const missingAddress = !projectAddressValue(project, {});
      return `<div class="dash-wait-pile ${selected ? 'selected' : ''}">
        <span class="dash-wait-entry"><button type="button" class="dash-wait-item is-top is-job ${selected ? 'is-active' : 'is-waiting'} ${missingAddress ? 'missing-address' : ''}" data-rail-drag data-production-project-id="${String(escapeHtml(project.id || ''))}" aria-pressed="${selected ? 'true' : 'false'}"><i class="fas fa-hammer" aria-hidden="true"></i><span class="dash-wait-text"><span class="dash-wait-title">${String(escapeHtml(projectTitle(project)))}</span><span class="dash-wait-sub">${missingAddress ? missingAddressLabel() : escapeHtml(projectAddress(project, {}))}</span></span><span class="dash-stage-pill dash-wait-tag">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2b7432531aba4c","Unscheduled") ?? "Unscheduled")}</span></button></span>
      </div>`;
    };
    // Decision (RAIL-27): the rail lists work that has no date yet. A
    // production item leaves it once it is dated even without a crew — it then
    // shows in Routing's "Unassigned" lane and flags "Unassigned" on its chip.
    // A sales appointment only counts as scheduled once it has both a time and
    // a salesperson, so dated-but-unassigned appointments stay in the rail.
    const rows = [...eventGroups.map((group) => ({ kind:'bundle', value:group })), ...inferred.map((project) => ({ kind:'project', value:project }))];
    const group = (label, items) => `<div class="dash-group ${items.length ? '' : 'empty'}">
      ${railGroupHeadHtml('production', label, items.length)}
      <div class="dash-group-body">${items.length ? items.map((item) => item.kind === 'bundle' ? eventPile(item.value) : unscheduledTile(item.value)).join('') : `<div class="dash-empty" style="padding:16px;">${railEmptyHtml((globalThis.PlatformLanguage?.htmlText("scheduling","m_75626addb77eff","No unscheduled production projects.") ?? "No unscheduled production projects."))}</div>`}</div>
    </div>`;
    return group('Production', rows);
  }
  function selectedScheduleProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(appointmentScheduleProjectId));
    if (visible) return visible;
    const event = selectedScheduleEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedScheduleEvent(){
    return allEvents.find((event) => String(event.id || '') === String(appointmentScheduleEventId || '')) || null;
  }
  function selectedProductionProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(productionScheduleProjectId));
    if (visible) return visible;
    const event = selectedProductionEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedProductionEvent(){
    return allEvents.find((event) => String(event.id || '') === String(productionScheduleEventId || '')) || null;
  }
  function selectedMaterialProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(materialScheduleProjectId));
    if (visible) return visible;
    const event = selectedMaterialEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedMaterialEvent(){
    return allEvents.find((event) => String(event.id || '') === String(materialScheduleEventId || '')) || null;
  }
  function selectedPlacementKind(){
    if (selectedMaterialEvent()) return 'materials';
    if (selectedProductionEvent() || selectedProductionProject()) return 'production';
    if (selectedScheduleEvent()) return 'sales';
    return '';
  }
  function clonePlacementValue(value){
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(clonePlacementValue);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clonePlacementValue(entry)]));
    return value;
  }
  function placementStateSnapshot(){
    return clonePlacementValue({
      appointmentScheduleDraft,
      appointmentScheduleProjectId,
      appointmentScheduleEventId,
      productionScheduleDraft,
      productionScheduleBundleKey,
      productionScheduleBundleDrafts,
      productionScheduleProjectId,
      productionScheduleEventId,
      materialScheduleDraft,
      materialScheduleProjectId,
      materialScheduleEventId
    });
  }
  function placementStateKey(state = {}){
    return JSON.stringify(state, (_key, value) => value instanceof Date ? value.toISOString() : value);
  }
  function recordPlacementHistory(){
    if (placementHistoryApplying || viewMode !== 'appointment_schedule') return;
    const snapshot = placementStateSnapshot();
    if (placementStateKey(placementUndoStack[placementUndoStack.length - 1]) === placementStateKey(snapshot)) return;
    placementUndoStack.push(snapshot);
    if (placementUndoStack.length > 50) placementUndoStack.shift();
    placementRedoStack.length = 0;
  }
  function applyPlacementHistory(state){
    if (!state) return;
    placementHistoryApplying = true;
    appointmentScheduleDraft = clonePlacementValue(state.appointmentScheduleDraft);
    appointmentScheduleProjectId = state.appointmentScheduleProjectId || '';
    appointmentScheduleEventId = state.appointmentScheduleEventId || '';
    productionScheduleDraft = clonePlacementValue(state.productionScheduleDraft);
    productionScheduleBundleKey = state.productionScheduleBundleKey || '';
    productionScheduleBundleDrafts = clonePlacementValue(state.productionScheduleBundleDrafts || []);
    productionScheduleProjectId = state.productionScheduleProjectId || '';
    productionScheduleEventId = state.productionScheduleEventId || '';
    materialScheduleDraft = clonePlacementValue(state.materialScheduleDraft);
    materialScheduleProjectId = state.materialScheduleProjectId || '';
    materialScheduleEventId = state.materialScheduleEventId || '';
    render();
    placementHistoryApplying = false;
  }
  function undoPlacement(){
    const previous = placementUndoStack.pop();
    if (!previous) return;
    placementRedoStack.push(placementStateSnapshot());
    applyPlacementHistory(previous);
  }
  function redoPlacement(){
    const next = placementRedoStack.pop();
    if (!next) return;
    placementUndoStack.push(placementStateSnapshot());
    applyPlacementHistory(next);
  }
  function clearPlacementSelection(){
    // The placement's own draft editor (no stored/floating id behind it) has
    // nothing to edit once the placement is committed or cancelled.
    if (placementWaitingItem() && !eventEditorEventId && !eventDraftPopoverId && document.querySelector('.dash-event-popover')) {
      discardEventEditorDraft?.();
      closeEventDraftPopover();
    }
    appointmentScheduleDraft = null;
    appointmentScheduleProjectId = '';
    appointmentScheduleEventId = '';
    appointmentScheduleMenuEventId = '';
    productionScheduleDraft = null;
    productionScheduleBundleKey = '';
    productionScheduleBundleDrafts = [];
    productionScheduleProjectId = '';
    productionScheduleEventId = '';
    materialScheduleDraft = null;
    materialScheduleProjectId = '';
    materialScheduleEventId = '';
  }
  /* A placed-but-unsaved rail item keeps its real event id on the calendar,
   * so the renderers can't tell it from the stored (unscheduled) item by id.
   * Drafts handed to a renderer are flagged __draft so clicks, drags and ✓
   * route to the draft callbacks (onDraftSelect / onDraftChange), never to
   * the stored item's editor or an immediate save. */
  function renderedPlacementDraft(draft){
    if (!draft || draft.floating_event === true || String(draft.id || '').startsWith('floating_')) return draft || null;
    return { ...draft, __draft:true };
  }
  function placementDraftIds(){
    const ids = new Set();
    const add = (value) => { const id = clean(value); if (id) ids.add(id); };
    if (productionScheduleDraft?.start) { add(productionScheduleDraft.id); add(productionScheduleDraft.event_id); }
    productionScheduleBundleDrafts.forEach((draft) => { if (draft?.start) { add(draft.id); add(draft.event_id); } });
    if (materialScheduleDraft?.start) { add(materialScheduleDraft.id); add(materialScheduleDraft.event_id); }
    if (appointmentScheduleDraft?.start) add(appointmentScheduleEventId);
    if (vehiclePlacementDraft?.start) add(vehiclePlacementDraft.id || '__vehicle_draft');
    return ids;
  }
  /* A waiting item moved straight on the calendar (e.g. an unassigned
   * appointment dropped into a rep's Routing row) is saved by that move. When
   * that leaves it scheduled and assigned, placing it is finished: clear the
   * selection so the rail tile, banner and chip update at once (the rail and
   * banner live outside the calendar surface, so the tab re-renders). */
  function settlePlacementSelectionAfterSave(saved = {}){
    const id = String(saved?.id || '');
    if (!id || id !== String(appointmentScheduleEventId || '')) return false;
    if (eventIsScheduled(saved) && currentAssignmentId(saved)) clearPlacementSelection();
    render();
    return true;
  }
  function isPlacementDraftEvent(event = null){
    if (!event?.id || event.floating_event === true || String(event.id || '').startsWith('floating_')) return false;
    return event.__draft === true || placementDraftIds().has(clean(event.id));
  }
  /* Opens the editor for the placement draft (its staged time, crew, notes);
   * Save there commits the placement exactly like the draft's ✓. */
  /* A placement draft's editor edits of dates, times, crew or assignee show
   * on the staged draft at once: its chip (and the bundle that follows it),
   * the rail label and the banner update without waiting for Save. */
  function placementDraftEdited(ctx = null, patch = {}){
    if (!ctx || ctx.editorOnly === true || ctx.kind === 'floating' || !placementWaitingItem()) return;
    const keys = Object.keys(patch || {});
    const visible = ['start', 'end', 'start_at', 'end_at', 'all_day', 'schedule_granularity', 'resource_refs', 'assigned_user_id', 'assigned_user_ids', 'title', 'description'];
    if (!keys.some((key) => visible.includes(key))) return;
    // Routing keeps its chip copies here for single items too, so the copy
    // follows the editor whenever there is one.
    if (ctx.kind === 'production' && (productionScheduleBundleKey || productionScheduleBundleDrafts.length) && productionScheduleDraft?.start) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft);
    // Typing (title / notes) redraws the draft once the user pauses.
    const typing = keys.every((key) => ['title', 'description'].includes(key));
    clearTimeout(placementDraftEdited.timer);
    placementDraftEdited.timer = setTimeout(() => {
      if (!placementWaitingItem()) return;
      refreshActiveScheduleSurface();
      refreshRailDraftLabel();
      refreshPlacementBanner();
      if (keys.some((key) => ['start', 'start_at'].includes(key))) revealPlacementDraft();
    }, typing ? 250 : 0);
  }
  /* A draft moved (in its editor) to a day outside the shown range: go to
   * that day so the draft and its ✓ are on screen, as the banner says. */
  function revealPlacementDraft(){
    const item = placementWaitingItem();
    const start = validDate(item?.start);
    if (!start || item.kind === 'vehicle') return;
    const id = clean(item.kind === 'materials' ? (materialScheduleDraft?.id || materialScheduleEventId) : item.kind === 'sales' ? appointmentScheduleEventId : (productionScheduleDraft?.id || productionScheduleEventId));
    if (!id || editorAnchorFor(id)) return;
    anchorDate = startOfDay(start) || anchorDate;
    syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-date', ownedKeys:['date'] });
    render();
    // The open editor moves beside the draft on its new day.
    refreshPlacementEditor();
  }
  /* The placement editor always shows the staged draft: when the draft moves
   * (click, drag, lane drop) an open placement editor is rebuilt from it, so
   * Save commits exactly what the editor shows. */
  function refreshPlacementEditor(){
    if (!document.querySelector('.dash-event-popover') || eventEditorEventId || eventDraftPopoverId || !placementWaitingItem()) return;
    const ctx = eventEditorContext();
    if (!ctx || ctx.editorOnly === true || ctx.kind === 'floating') return;
    const id = String(ctx.event?.id || '');
    setTimeout(() => {
      const pop = document.querySelector('.dash-event-popover');
      if (!pop || eventEditorEventId || eventDraftPopoverId || !placementWaitingItem()) return;
      renderEventDraftPopover(editorAnchorFor(id) || null);
    }, 0);
  }
  function openPlacementDraftEditor(draft = {}, anchor = null){
    if (!placementWaitingItem()) return false;
    // Mid-save the draft is not editable: the banner keeps "Saving…".
    if (placementSaveInFlight) { placementSaveBusy('save'); return true; }
    closeAssignmentMenu();
    discardEventEditorDraft();
    eventDraftPopoverId = '';
    eventEditorEventId = '';
    eventDraftProjectQuery = '';
    eventCustomerDetailsOpen = false;
    eventEquipmentDetailsOpen = false;
    renderEventDraftPopover(anchor || editorAnchorFor(draft?.id));
    return true;
  }
  // The first load has not produced any data yet: rail and Routing show a
  // loading state instead of "0 / nothing waiting".
  function scheduleInitialLoading(){
    return !dataLoaded;
  }
  /* The waiting item currently being placed (rail selection or vehicle), or
   * null. An already-placed event that is merely open in the editor is not a
   * placement. */
  function placementWaitingItem(){
    // Vehicle lanes only exist in Routing; elsewhere a vehicle pick waits.
    if (vehiclePlacementUnitId && viewMode !== 'appointment_schedule') return null;
    if (vehiclePlacementUnitId) {
      const unit = equipmentUnits.find((item) => clean(item.id) === vehiclePlacementUnitId);
      return unit ? { kind:'vehicle', label:clean(unit.name || unit.id), start:vehiclePlacementDraft?.start || null } : null;
    }
    const kind = selectedPlacementKind();
    if (kind === 'materials') {
      const event = selectedMaterialEvent();
      return event && !eventIsScheduled(event) ? { kind, label:clean(stagedDraftText(materialScheduleDraft).title) || materialDeliveryLabel(event), start:materialScheduleDraft?.start || null, click:true } : null;
    }
    if (kind === 'production') {
      const bundle = selectedProductionBundle();
      if (bundle?.primary) {
        const extra = Math.max(0, (bundle.events || []).length - 1);
        return { kind, label:`${clean(stagedDraftText(productionScheduleDraft).title) || clean(bundle.primary.title) || projectTitle(bundle.project, bundle.primary)}${extra ? ` + ${extra} related item${extra === 1 ? '' : 's'}` : ''}`, start:productionScheduleDraft?.start || null, click:true };
      }
      const event = selectedProductionEvent();
      if (event) return !eventIsScheduled(event) ? { kind, label:clean(stagedDraftText(productionScheduleDraft).title) || clean(event.title) || projectTitle(eventProject(event), event), start:productionScheduleDraft?.start || null, click:true } : null;
      const project = selectedProductionProject();
      return project ? { kind, label:clean(stagedDraftText(productionScheduleDraft).title) || projectTitle(project), start:productionScheduleDraft?.start || null, click:true } : null;
    }
    if (kind === 'sales') {
      const event = selectedScheduleEvent();
      if (!event || (eventIsScheduled(event) && currentAssignmentId(event))) return null;
      return { kind, label:clean(stagedDraftText(appointmentScheduleDraft).title) || projectTitle(eventProject(event), event), start:appointmentScheduleDraft?.start || null, scheduled:eventIsScheduled(event) };
    }
    return null;
  }
  function placementDateIsPast(start){
    const day = startOfDay(start);
    const today = startOfDay(new Date());
    return !!day && !!today && day < today;
  }
  /* While placing, the draft's warnings from the assignee roster (unmet
   * staffing requirements, conflicts), as the save would find them. They never
   * stop the save. docs/architecture/schedule-events.md, "Roster and warnings". */
  function placementRosterDraft(item){
    if (item?.kind === 'production') return scheduleBundleDrafts()[0] || null;
    if (item?.kind === 'sales') {
      const event = selectedScheduleEvent();
      if (!event || !appointmentScheduleDraft?.start) return null;
      return { ...event, ...salesDraftAssignment(appointmentScheduleDraft, event), id:event.id, start:appointmentScheduleDraft.start, end:appointmentScheduleDraft.end };
    }
    return null;
  }
  function placementRosterSlotHtml(item){
    const roster = window.PlatformScheduleView?.roster;
    const draft = roster ? placementRosterDraft(item) : null;
    if (!draft) return '';
    const projectId = clean(draft.floating_event === true ? '' : draft.project_id);
    return roster.previewSlotHtml(draft, { range:{ start:draft.start, end:draft.end }, projectId });
  }
  function placementBannerHtml(surface = 'calendar'){
    if (scheduleInitialLoading()) return '';
    const item = placementWaitingItem();
    if (!item) return '';
    const name = `<strong>${escapeHtml(item.label)}</strong>`;
    const start = validDate(item.start);
    let text = '';
    // Phones: touch wording, and no keyboard hint on Cancel.
    const touch = isMobileScheduleLayout();
    const confirmVerb = touch ? 'tap' : 'click';
    if (item.kind === 'vehicle') {
      text = start ? `${name} is booked as a draft. Drag it to adjust, then ${confirmVerb} ✓ to save.` : `${touch ? 'Touch and hold' : 'Click'} a crew's vehicle lane to book ${name}.`;
    } else if (start && surface === 'gantt') {
      text = `${name} is placed as a draft on ${escapeHtml(start.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }))}${ganttPlacementAssigneeNote()}. ${touch ? 'Tap' : 'Click'} another day${ganttGroupBy === 'resource' ? ' or row' : ''} to move it, then Save.`;
    } else if (start) {
      text = `${name} is placed as a draft on ${escapeHtml(start.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }))}. Drag it to adjust, then ${confirmVerb} ✓ on it to save.`;
    } else if (surface === 'gantt') {
      // GP-639: one click (tap) on a day places it; in Group by Resource the row picks who does it.
      text = item.kind === 'sales' && item.scheduled
        ? `${name} has no salesperson. ${touch ? 'Tap' : 'Click'} a day in a person's row (Group by Resource) to assign it.`
        : `${touch ? 'Tap' : 'Click'} a day on the timeline to place ${name}${ganttGroupBy === 'resource' ? ' (a crew or person’s row assigns it to them)' : ''}.`;
    } else if (item.kind === 'sales' && item.scheduled && placementHasUnsavedEdits(item)) {
      const who = draftAssigneeNames(appointmentScheduleDraft);
      text = `${name} has unsaved changes${who ? ` (assigned to ${escapeHtml(who)})` : ''}. ${touch ? 'Tap' : 'Click'} ✓ on it to save, or drag it to a new time.`;
    } else if (item.kind === 'sales' && item.scheduled) {
      text = surface === 'routing'
        ? `${name} has no salesperson. Drag it into a salesperson's row to assign it (or to a new time), then ${confirmVerb} ✓ to save.`
        : `${name} has no salesperson. ${touch ? 'Tap' : 'Click'} it on the calendar to assign someone, or drag it to a new time.`;
    } else if (isMobileScheduleLayout()) {
      // Phones place with a touch-and-hold (a tap scrolls or opens items).
      text = surface === 'routing' ? `Touch and hold a cell in a row to place ${name}.` : `Touch and hold a day to place ${name}.`;
    } else if (surface === 'routing') {
      text = `Click a cell in a row to place ${name}.`;
    } else if (item.click) {
      text = `Click a day to place ${name}. Other items can't be moved until you finish or cancel.`;
    } else {
      text = `Click or drag on the calendar to place ${name}.`;
    }
    // A save in flight keeps saying so through any re-render (a click on the
    // draft, a reload), with Cancel disabled.
    if (placementSaveInFlight && placementSavingShown) {
      return `<div class="dash-placement-banner" data-placement-banner data-saving="1" role="status" aria-busy="true"><i class="fas fa-location-crosshairs" aria-hidden="true"></i><span><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving","Saving…") ?? "Saving…")}</span><button type="button" class="dash-placement-cancel" data-placement-cancel disabled title="${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving_no_cancel_short","Saving — can’t cancel now") ?? "Saving — can’t cancel now")}">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button></div>`;
    }
    const past = !!start && placementDateIsPast(start);
    const saveButton = surface === 'gantt' && start && item.kind !== 'vehicle'
      ? `<button type="button" class="dash-placement-save" data-placement-save title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_9e7e19c9e64a14","Save this placement") ?? "Save this placement")}"><i class="fas fa-check" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5bab3e72de1ebf","Save") ?? "Save")}</button>`
      : '';
    return `<div class="dash-placement-banner ${past ? 'past' : ''}" data-placement-banner role="status"><i class="fas fa-location-crosshairs" aria-hidden="true"></i><span>${text}</span>${start ? placementRosterSlotHtml(item) : ''}${past ? `<span class="dash-placement-banner-warn"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_74a7e43c28372e"," Date is in the past") ?? " Date is in the past")}</span>` : ''}${saveButton}<button type="button" class="dash-placement-cancel" data-placement-cancel title="${touch ? 'Stop placing' : 'Stop placing (Esc)'}">Cancel${touch ? '' : ` <span aria-hidden="true">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_f69f05e2099da1","· Esc") ?? "· Esc")}</span>`}</button></div>`;
  }
  function bindPlacementBanner(scope = rootEl){
    scope?.querySelectorAll?.('[data-placement-cancel]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelPlacement();
    }));
    scope?.querySelectorAll?.('[data-placement-save]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      confirmGanttPlacement();
    }));
    // The floating banner must not cover the calendar's last row: the
    // calendar scrollers get that much room at the bottom (CSS var). On a
    // phone's routing view it floats above the "Projects to place" dock.
    const banner = (scope?.matches?.('[data-placement-banner]') ? scope : scope?.querySelector?.('.dash-schedule-card>[data-placement-banner]')) || null;
    const card = banner?.closest?.('.dash-schedule-card');
    if (card && banner) requestAnimationFrame(() => {
      if (!banner.isConnected) return;
      card.style.setProperty('--dash-banner-space', `${Math.ceil(banner.offsetHeight + 24)}px`);
      const dock = card.querySelector(':scope>.dash-routing-placement-dock');
      card.style.setProperty('--dash-banner-bottom', `${dock ? Math.ceil(dock.offsetHeight) : 0}px`);
    });
    // GP-493: it slides in when placing starts, not on every re-render.
    const shown = rootEl?.querySelector?.('.dash-schedule-card>[data-placement-banner]') || null;
    placementBannerEnterAt = markEnter(shown ? [shown] : [], 'enter', shown ? 'banner' : '', placementBannerEnterAt);
    markRailSelectionEnter();
  }
  /* GP-493: the class that plays an element's enter animation goes on once,
   * when `key` first shows. A re-render inside the animation (a phone tap
   * renders twice) continues it where it was instead of restarting it. */
  function markEnter(nodes, className, key, last){
    const now = performance.now();
    if (!key) return { key:'', at:0 };
    const at = key === last.key ? last.at : now;
    const elapsed = now - at;
    if (elapsed < 400) nodes.forEach((node) => {
      node.classList.add(className);
      if (elapsed > 0) node.style.setProperty('--dash-enter-delay', `${-Math.round(elapsed)}ms`);
    });
    return { key, at };
  }
  // GP-493: a waiting item eases into its selected look once, when it
  // becomes selected (renders while it stays selected don't replay it).
  function markRailSelectionEnter(){
    const selected = [...(rootEl?.querySelectorAll?.(':is(.dash-appt-tile,.dash-bundle-item,.dash-routing-placement-tile,.dash-schedule-pile).selected') || [])];
    const first = selected[0];
    const key = first ? (first.dataset.scheduleEventId || first.dataset.productionBundleChild || first.dataset.productionBundle || first.dataset.productionBundlePrimary || first.dataset.productionProjectId || '') : '';
    railSelectedEnterAt = markEnter(selected, 'select-enter', key, railSelectedEnterAt);
  }
  // Updates the banner in place after a draft changes without a full render.
  function refreshPlacementBanner(){
    const current = rootEl?.querySelector('[data-placement-banner]');
    const html = placementBannerHtml(viewMode === 'appointment_schedule' ? 'routing' : viewMode === 'gantt' ? 'gantt' : 'calendar');
    if (!current || !html) return;
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const next = holder.firstElementChild;
    if (!next) return;
    current.replaceWith(next);
    bindPlacementBanner(next);
  }
  // The rail control of the item being placed, so focus can go back to it
  // when placing ends (instead of dropping to <body>).
  function placementRailFocusSelector(){
    if (vehiclePlacementUnitId) return railAttrSelector('data-vehicle-bank-unit', vehiclePlacementUnitId);
    if (productionScheduleBundleKey) return railAttrSelector('data-production-bundle-primary', productionScheduleBundleKey);
    const kind = selectedPlacementKind();
    if (kind === 'materials' && materialScheduleEventId) return `${railAttrSelector('data-production-bundle-child', materialScheduleEventId)},${railAttrSelector('data-production-event-id', materialScheduleEventId)}`;
    if (kind === 'production' && productionScheduleEventId) return railAttrSelector('data-production-bundle-child', productionScheduleEventId);
    if (kind === 'production' && productionScheduleProjectId) return `[data-production-project-id="${window.CSS?.escape ? window.CSS.escape(productionScheduleProjectId) : productionScheduleProjectId}"]:not([data-production-event-id])`;
    if (kind === 'sales' && appointmentScheduleEventId) return railAttrSelector('data-schedule-event-id', appointmentScheduleEventId);
    return '';
  }
  function cancelPlacement(){
    const focusSelector = placementRailFocusSelector();
    clearPlacementSelection();
    vehiclePlacementUnitId = '';
    vehiclePlacementDraft = null;
    if (!eventEditorEventId && !eventDraftPopoverId) closeEventDraftPopover();
    render();
    if (focusSelector) focusRailControl(`.dash-right ${focusSelector.split(',').join(',.dash-right ')}`);
  }
  // Escape stops placing when nothing is layered above the calendar; open
  // popovers and dialogs handle their own Escape first. A draft that was
  // already placed is only discarded after confirmation.
  function placementEscapeHandler(event){
    if (event.key !== 'Escape' || event.defaultPrevented || !rootEl?.isConnected) return;
    const panel = rootEl.closest?.('.fm-tabpanel');
    if (panel && !panel.classList.contains('active')) return;
    const item = placementWaitingItem();
    if (!item) return;
    if (document.querySelector('.dash-event-popover,.dash-assignee-popover,.dash-modal-backdrop,.fm-dialog-backdrop')) return;
    if (event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    event.preventDefault();
    requestCancelPlacement();
  }
  // Stop placing; a placed-but-unsaved draft asks before it is discarded.
  function requestCancelPlacement(){
    const item = placementWaitingItem();
    if (!item) return;
    // A save already on its way can't be taken back: say so instead.
    if (placementSaveBusy()) return;
    if (!item.start && !placementHasUnsavedEdits(item)) { cancelPlacement(); return; }
    if (requestCancelPlacement.pending) return;
    requestCancelPlacement.pending = true;
    confirmDiscardPendingPlacement()
      .then((discard) => { if (discard && placementWaitingItem() && !placementSaveBusy()) cancelPlacement(); })
      .finally(() => { requestCancelPlacement.pending = false; });
  }
  /* True (and tells the user) while a placement save is in flight: Esc,
   * Cancel, Discard and switching the rail selection wait for it. */
  function placementSaveBusy(reason = 'cancel'){
    if (!placementSaveInFlight) return false;
    const now = Date.now();
    if (now - (placementSaveBusy._last || 0) > 2500) {
      placementSaveBusy._last = now;
      // Another Save / ✓ / edit while one runs: nothing is lost, it's just busy.
      if (reason === 'save') {
        showToast(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving","Saving…") ?? "Saving…", globalThis.PlatformLanguage?.text("scheduling","m_placement_saving_wait","This placement is already being saved. Wait for it to finish.") ?? "This placement is already being saved. Wait for it to finish.", { tone:'info', duration:3500 });
        return true;
      }
      showToast(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving","Saving…") ?? "Saving…", globalThis.PlatformLanguage?.text("scheduling","m_placement_saving_no_cancel","This placement is being saved, so it can’t be cancelled now. Wait for it to finish.") ?? "This placement is being saved, so it can’t be cancelled now. Wait for it to finish.", { tone:'info', duration:3500 });
    }
    return true;
  }
  function placementOverlayOpen(){
    return !!document.querySelector('.dash-event-popover,.dash-assignee-popover,.dash-modal-backdrop,.fm-dialog-backdrop');
  }
  /* Moving a stored item onto an earlier day than today asks first, the
   * same way placing a waiting item there does. Items already in the past
   * that stay on their own day (a time tweak) don't ask. */
  async function confirmPastMove(event = {}, range = {}){
    const start = validDate(range.start);
    if (!start || !placementDateIsPast(start)) return true;
    const stored = allEvents.find((item) => String(item.id || '') === String(event.id || ''))
      || floatingEvents.find((item) => String(item.id || '') === String(event.id || ''))
      || event;
    const before = eventStart(stored);
    if (before && startOfDay(before)?.getTime() === startOfDay(start)?.getTime()) return true;
    return confirmPastPlacement(start, clean(event.title || event.project_title) ? `“${clean(event.title || event.project_title)}”` : 'This item', { move:true });
  }
  async function confirmPastPlacement(start, label = 'This item', options = {}){
    if (!placementDateIsPast(start)) return true;
    const confirmPlacement = window.Portal?.ui?.confirm || window.PlatformUI?.confirm;
    if (typeof confirmPlacement !== 'function') return true;
    const day = startOfDay(start);
    const dayLabel = day.toLocaleDateString([], { weekday:'long', month:'short', day:'numeric' });
    return !!(await confirmPlacement(options.move
      ? `${label} would move to ${dayLabel}, which is in the past. Move it anyway?`
      : `${label} would be placed on ${dayLabel}, which is in the past. Place it anyway?`, {
      title:options.move ? 'Move into the past?' : 'Place in the past?',
      okLabel:options.move ? 'Move anyway' : 'Place anyway',
      cancelLabel:options.move ? 'Cancel' : 'Choose another date',
      defaultFocus:'cancel'
    }));
  }
  // Switching the rail selection discards an unsaved draft; ask first.
  /* A dated sales item selected from the rail has no staged start until it
   * is moved, but an assignee or text chosen in its editor is still work. */
  function placementHasUnsavedEdits(item = placementWaitingItem()){
    if (!item || item.kind !== 'sales' || !appointmentScheduleDraft) return false;
    const draft = appointmentScheduleDraft;
    const event = selectedScheduleEvent() || {};
    const ids = (value) => (Array.isArray(value) ? value : []).map(clean).filter(Boolean).sort().join('|');
    if ((draft.user && clean(draft.user.id || draft.user) !== clean(currentAssignmentId(event))) || (Array.isArray(draft.assigned_user_ids) && ids(draft.assigned_user_ids) !== ids(event.assigned_user_ids))) return true;
    if (draft.title_is_custom && clean(draft.title) !== clean(event.title)) return true;
    return Object.prototype.hasOwnProperty.call(draft, 'description') && clean(draft.description) !== clean(event.description);
  }
  function draftAssigneeNames(draft){
    if (!draft) return '';
    const people = Array.isArray(draft.assigned_users) && draft.assigned_users.length ? draft.assigned_users : (draft.user ? [draft.user] : []);
    const names = people.map((user) => clean(user?.name || user?.display_name || user?.full_name)).filter(Boolean);
    return names.length ? names.join(', ') : clean(draft.assigned_user_name);
  }
  async function confirmDiscardPendingPlacement(){
    const item = placementWaitingItem();
    if (!item?.start && !placementHasUnsavedEdits(item)) return true;
    const confirmDiscard = window.Portal?.ui?.confirm || window.PlatformUI?.confirm;
    if (typeof confirmDiscard !== 'function') return true;
    // The control that asked keeps focus after the dialog, even when the
    // answer re-renders it.
    const focusSelector = scheduleFocusSelector(document.activeElement);
    const discard = !!(await confirmDiscard(item.start ? `${item.label} is placed as a draft but not saved yet. Discard that placement?` : `${item.label} has changes that are not saved yet. Discard them?`, {
      title:(globalThis.PlatformLanguage?.text("scheduling","m_79a5da2157852d","Discard unsaved placement?") ?? "Discard unsaved placement?"),
      okLabel:'Discard',
      cancelLabel:'Keep it',
      danger:true,
      // Enter keeps the draft; discarding takes a deliberate click.
      defaultFocus:'cancel'
    }));
    if (focusSelector) requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) focusRailControl(focusSelector);
    });
    return discard;
  }
  function focusRailControl(selector = ''){
    if (!selector) return;
    try { rootEl?.querySelector(selector)?.focus?.({ preventScroll:true }); } catch (error) {}
  }
  function railAttrSelector(attr, value){
    const escaped = window.CSS?.escape ? window.CSS.escape(String(value || '')) : String(value || '').replace(/["\\]/g, '\\$&');
    return `[${attr}="${escaped}"]`;
  }
  /* Assignment a sales placement will save: an explicit lane/menu choice, then
   * an assignee edited in the popover, otherwise the appointment keeps its
   * current salesperson (a placement never silently unassigns). */
  function salesDraftAssignment(draft = null, existing = null){
    if (draft?.assignment && typeof draft.assignment === 'object') return draft.assignment;
    if (draft && (Array.isArray(draft.assigned_user_ids) || Object.prototype.hasOwnProperty.call(draft, 'assigned_user_id') || Array.isArray(draft.resource_refs))) return assignmentPayloadForEvent(draft);
    return assignmentPayloadForEvent(existing || {});
  }
  function salesAssignmentLabel(assignment = {}){
    return clean(assignment.assigned_user_name || assignment.assigned_users?.[0]?.name) || workCrewName(assignment) || 'Unassigned';
  }
  // People who already hold sales appointments, used as Routing rows when the
  // user directory could not be read (e.g. a viewer without /users access), so
  // their appointments stay in their own rows instead of "Unassigned".
  function salesAssigneesFromEvents(){
    const byId = new Map();
    allEvents.filter((event) => isSalesEvent(event) || isSalesFollowUpEvent(event)).forEach((event) => {
      (Array.isArray(event.assigned_users) ? event.assigned_users : []).forEach((user) => {
        const id = clean(user?.id);
        if (id && !byId.has(id)) byId.set(id, { id, name:clean(user?.name || user?.email || id), email:clean(user?.email), roles:user?.role_ids || [] });
      });
      const id = clean(event.assigned_user_id);
      if (id && !byId.has(id)) byId.set(id, { id, name:clean(event.assigned_user_name || id) });
    });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  function doubleBookedEventIds(items = [], resourceIdFn = currentAssignmentId){
    const ids = new Set();
    const byResource = new Map();
    items.forEach((item) => {
      if (item?.__draft === true || ['cancelled','canceled'].includes(clean(item?.status).toLowerCase())) return;
      const resourceId = clean(resourceIdFn(item));
      const start = eventStart(item);
      const end = eventEnd(item);
      if (!resourceId || !start || !end) return;
      if (!byResource.has(resourceId)) byResource.set(resourceId, []);
      byResource.get(resourceId).push({ id:String(item.id || ''), start:start.getTime(), end:end.getTime(), item });
    });
    // An item never overlaps its own parents or the items under it.
    const familyOf = (entry) => entry.family || (entry.family = window.PlatformScheduling?.eventFamilyIds?.(items, entry.item) || new Set([entry.id]));
    byResource.forEach((list) => {
      list.sort((a, b) => a.start - b.start);
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length && list[j].start < list[i].end; j += 1) {
          if (list[j].id === list[i].id || familyOf(list[i]).has(list[j].id)) continue;
          ids.add(list[i].id);
          ids.add(list[j].id);
        }
      }
    });
    return ids;
  }
  function markDoubleBookedChips(mount, ids = new Set(), message = 'Double-booked: this person has another appointment at the same time'){
    if (!mount) return;
    mount.querySelectorAll('[data-prs-event-id]').forEach((chip) => {
      const booked = ids.has(String(chip.dataset.prsEventId || ''));
      chip.classList.toggle('dash-double-booked', booked);
      if (booked) chip.setAttribute('title', message);
    });
  }
  /* " X is double-booked with Y." when a moved/placed item now overlaps
   * another item of the same salesperson or crew; '' otherwise. */
  function scheduleOverlapNote(event = {}){
    if (isSalesEvent(event)) return salesOverlapWarning(event);
    if (!isProductionEvent(event)) return '';
    const crewId = clean(workCrewId(event));
    const start = eventStart(event);
    const end = eventEnd(event);
    if (!crewId || !start || !end) return '';
    // An item never overlaps its own parents or the items under it.
    const family = window.PlatformScheduling?.eventFamilyIds?.(projectScheduleItems(event.project_id), event) || new Set();
    const clash = allEvents.find((other) => String(other.id || '') !== String(event.id || '')
      && isProductionEvent(other) && eventIsScheduled(other) && !family.has(String(other.id || ''))
      && !['cancelled', 'canceled', 'completed', 'complete', 'done'].includes(clean(other.status).toLowerCase())
      && eventCrewRefs(other).some((ref) => clean(ref.id) === crewId)
      && eventStart(other) < end && start < eventEnd(other));
    return clash ? ` ${workCrewName(event) || 'This crew'} is double-booked with ${clean(clash.title) || 'another job'} (${projectTitle(eventProject(clash), clash)}).` : '';
  }
  function salesOverlapWarning(event = {}){
    const assigneeId = currentAssignmentId(event);
    const start = eventStart(event);
    const end = eventEnd(event);
    if (!assigneeId || !start || !end) return '';
    const clash = allEvents.find((other) => String(other.id || '') !== String(event.id || '')
      && isSalesEvent(other) && eventIsScheduled(other)
      && !['cancelled','canceled'].includes(clean(other.status).toLowerCase())
      && currentAssignmentId(other) === assigneeId
      && eventStart(other) < end && start < eventEnd(other));
    return clash ? ` ${assignedLabel(event)} is double-booked with ${projectTitle(eventProject(clash), clash)} at ${fmtTime(eventStart(clash))}.` : '';
  }
  /* The overlaps a save reported (docs/architecture/schedule-events.md,
   * "Overlap") as one sentence per assignee: who is double-booked, on which
   * other item and project, and when. A move's response covers its re-placed
   * children too, so the same overlap is named once. */
  function assigneeConflictSentences(conflicts = []){
    const seen = new Set();
    const sentences = [];
    (Array.isArray(conflicts) ? conflicts : []).forEach((entry) => {
      const assignee = entry?.assignee || {};
      const others = Array.isArray(entry?.conflicts) ? entry.conflicts : [];
      const key = `${clean(assignee.kind)}:${clean(assignee.id)}:${clean(assignee.unit_id)}:${clean(others[0]?.event_id)}`;
      if (!clean(assignee.id) || !others.length || seen.has(key)) return;
      seen.add(key);
      const name = clean(assignee.name) || clean(workforceResources.find((resource) => clean(resource.id) === clean(assignee.id))?.name) || userDisplayName(assignee.id);
      const other = others[0];
      const start = validDate(other.start_at);
      const end = validDate(other.end_at);
      const allDay = !!start && !!end && [start, end].every((date) => date.getHours() === 0 && date.getMinutes() === 0);
      const when = start ? formatEventDraftTime({ start_at:other.start_at, end_at:other.end_at, all_day:allDay }) : '';
      const title = clean(other.title) ? `“${clean(other.title)}”` : 'another item';
      const project = clean(other.project_title);
      const more = others.length - 1;
      sentences.push(`${name}${entry.reason === 'unit' ? ' (same unit)' : ''} is already booked on ${title}${project ? ` (${project})` : ''}${when ? `, ${when}` : ''}${more > 0 ? `, and on ${more} more` : ''}.`);
    });
    return sentences;
  }
  /* " X is already booked on …" for a save that went through with overlaps
   * (the organization warns instead of blocking); '' when there are none. */
  function assigneeConflictNote(saved = null){
    const sentences = assigneeConflictSentences(saved?.assignee_conflicts);
    if (!sentences.length) return '';
    return ` ${sentences.slice(0, 3).join(' ')}${sentences.length > 3 ? ` ${sentences.length - 3} more overlap${sentences.length - 3 === 1 ? ' was' : 's were'} found.` : ''}`;
  }
  function isAssigneeConflictError(error){
    return clean(error?.data?.error || error?.data?.code || error?.code) === 'assignee_conflict';
  }
  /* Children a parent's save could not move with it (locked or finished). */
  function blockedChildrenNote(saved = null){
    const blocked = Array.isArray(saved?.blocked_children) ? saved.blocked_children : [];
    if (!blocked.length) return '';
    return ` ${scheduleItemNames(blocked)} ${blocked.length === 1 ? 'is' : 'are'} locked or completed and did not move with ${blocked.length === 1 ? 'its' : 'their'} parent.`;
  }
  function equipmentTypeKind(unit = {}){
    const type = equipmentTypes.find((entry) => clean(entry?.id) === clean(unit.type_id));
    return clean(type?.kind || unit.type_kind).toLowerCase();
  }
  // The vehicle bank offers vehicle-type units only; units that are down or
  // retired are left out and reserved/in-use units are marked.
  // The Routing day the vehicle bank describes (flags are for that day, not
  // for "right now").
  function vehicleBankDayRange(){
    const start = startOfDay(anchorDate) || startOfDay(new Date());
    return { id:'__vehicle_bank_day', start, end:addDays(start, 1), all_day:true };
  }
  function vehicleBankUnits(){
    const day = vehicleBankDayRange();
    // Retired units never; a unit that is down is left out only when its
    // maintenance window covers the Routing day.
    const usable = equipmentUnits.filter((unit) => {
      const status = clean(unit.status).toLowerCase();
      if (status === 'retired') return false;
      if (status !== 'down') return true;
      return !equipmentDownDetail(unit, day);
    });
    const kindsKnown = usable.some((unit) => equipmentTypeKind(unit));
    // The type list can be missing (slow load) or kind-less; fetch the kinds
    // once so trailers, tools and dumpsters stay out of the vehicle bank.
    if (!kindsKnown && usable.length && !vehicleBankUnits.requested && window.EquipmentAPI?.types) {
      vehicleBankUnits.requested = true;
      Promise.resolve(window.EquipmentAPI.types(orgId())).then((result) => {
        const types = Array.isArray(result?.types) ? result.types : [];
        if (!types.some((type) => clean(type?.kind))) return;
        const byId = new Map(types.map((type) => [clean(type.id), type]));
        equipmentTypes = equipmentTypes.length
          ? equipmentTypes.map((type) => ({ ...(byId.get(clean(type.id)) || {}), ...type, kind:clean(type.kind || byId.get(clean(type.id))?.kind) }))
          : types;
        if (rootEl?.querySelector('.dash-vehicle-bank')) render();
      }).catch(() => { vehicleBankUnits.requested = false; });
    }
    return usable
      .filter((unit) => !kindsKnown || equipmentTypeKind(unit) === 'vehicle')
      .sort((a, b) => clean(a.name || a.id).localeCompare(clean(b.name || b.id)));
  }
  // Vehicles are booked into crews' vehicle lanes, which only Routing's
  // Production pane shows. Booking one needs schedule edit, and view-only
  // sessions can't read the equipment types that tell vehicles apart from
  // trailers and tools, so they get no bank.
  function vehicleBankShown(){
    return scheduleTypeActive('production') && productionVehiclesVisible && equipmentSchedulingOn() && viewMode === 'appointment_schedule' && showProductionSchedule && canEditSchedule();
  }
  /* GP-354: nothing waits in any group the rail shows, so it folds to a
   * small button. Loading and a placement in progress keep it open. */
  function schedulingRailEmpty(){
    if (scheduleInitialLoading() || placementWaitingItem() || vehicleBankShown()) return false;
    if (scheduleTypeActive('sales') && scheduleAppointmentItems().length) return false;
    if (scheduleTypeActive('production') && (unscheduledEvents((event) => isProductionEvent(event) || isProjectSection(event) || isMaterialEvent(event)).length || unscheduledProductionProjects().length)) return false;
    return true;
  }
  // How many things the column lists (the header's count beside its toggle).
  function schedulingRailCount(){
    if (scheduleInitialLoading()) return 0;
    let count = 0;
    if (scheduleTypeActive('sales')) count += scheduleAppointmentItems().length;
    if (scheduleTypeActive('production')) count += unscheduledEvents((event) => isProductionEvent(event) || isProjectSection(event) || isMaterialEvent(event)).length + unscheduledProductionProjects().length;
    return count;
  }
  // The column is folded when the person folded it, or (until they choose) when nothing waits.
  function schedulingRailFolded(){
    if (crewMode) return true;
    if (!dataLoaded || isMobileScheduleLayout()) return false;
    return railChoice === null ? schedulingRailEmpty() : !railChoice;
  }
  /* The column comes or goes in the page as it stands: the calendar beside it is never drawn again, so nothing in it
   * jumps, reloads or loses its scroll (GP-733). */
  function patchSchedulingRail(){
    if (!rootEl?.isConnected || !dataLoaded || !appliedSchedule.html || typeof window.PlatformUI?.patchChildren !== 'function') { render(); return; }
    const calendars = [...rootEl.querySelectorAll('[data-patch-opaque]')];
    const html = scheduleShellHtml();
    // The calendar writes its own style on its mount (--prs-timed-sticky-top): not a reason to swap it.
    const { added } = window.PlatformUI.patchChildren(rootEl, html, { key:schedulePatchKey, preserve:['style'] });
    // The markup held more than the column (a view change under way): the calendars need drawing too.
    if ([...rootEl.querySelectorAll('[data-patch-opaque]')].some((mount) => !calendars.includes(mount))) { render(); return; }
    appliedSchedule = { ...appliedSchedule, html };
    if (added.length) bind(added);
  }
  /* GP-733: the column and the calendar (Calendar, Routing and Timeline) move together, both ways: the grid's right
   * column goes between 0 and the column's width while the column itself keeps its width, clipped by .dash-body. */
  const RAIL_MOTION = { duration:240, easing:'cubic-bezier(.4,0,.2,1)' };
  function toggleSchedulingRail(){
    if (railMoving) return;
    const opening = schedulingRailFolded();
    const commit = () => {
      railChoice = opening;
      scheduleStateTouched = true;
      persistSchedulePreference({ rail_open:railChoice });
      patchSchedulingRail();
    };
    const settle = () => {
      if (viewMode === 'appointment_schedule') fitRoutingScheduleHeights();
      // The Timeline remembers the middle of what it shows, which moved with its width.
      if (viewMode === 'gantt') rootEl?.querySelector('.psv-gantt-scroll')?.dispatchEvent(new Event('scroll'));
    };
    if (opening) commit();
    const body = rootEl?.querySelector(':scope > .dash-shell > .dash-body');
    const rail = body?.querySelector(':scope > .dash-right');
    const width = rail?.offsetWidth || 0;
    const motion = width > 0 && typeof body.animate === 'function' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== true;
    if (!motion) { if (!opening) commit(); settle(); return; }
    railMoving = true;
    rail.style.width = `${width}px`;
    body.classList.add('rail-moving');
    if (!opening) rootEl.querySelectorAll('[data-rail-toggle]').forEach((button) => button.setAttribute('aria-pressed', 'false'));
    const columns = [0, width].map((size) => ({ gridTemplateColumns:`minmax(0,1fr) ${size}px` }));
    const animation = body.animate(opening ? columns : columns.reverse(), { ...RAIL_MOTION, fill:'forwards' });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      railMoving = false;
      rail.style.removeProperty('width');
      if (!rail.getAttribute('style')) rail.removeAttribute('style');
      body.classList.remove('rail-moving');
      if (!opening) commit();
      animation.cancel();
      settle();
    };
    animation.onfinish = finish;
    window.setTimeout(finish, RAIL_MOTION.duration + 120);
  }
  function renderSchedulingRail(){
    const title = window.PlatformScheduleHeader?.columnHeadHtml?.({ className:'dash-rail-title', title:(globalThis.PlatformLanguage?.text("scheduling","m_428e8510d14f87","Waiting to be scheduled") ?? "Waiting to be scheduled") })
      || `<div class="dash-rail-title"><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_428e8510d14f87","Waiting to be scheduled") ?? "Waiting to be scheduled")}</span></div>`;
    if (scheduleInitialLoading()) return `<div class="dash-groups">${title}<div class="dash-rail-loading" role="status"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_f56e0b51fbba19","Loading waiting work…") ?? "Loading waiting work…")}</div></div>`;
    const chunks = [];
    if (scheduleTypeActive('sales')) chunks.push(renderScheduleGroups());
    if (scheduleTypeActive('production')) chunks.push(renderProductionScheduleGroups());
    if (vehicleBankShown()) chunks.push(renderVehicleBank());
    if (!chunks.length) chunks.push(`<div class="dash-empty" style="padding:16px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_f0efcaaf4e06b5","Turn on Sales or Production to see work waiting to be scheduled.") ?? "Turn on Sales or Production to see work waiting to be scheduled.")}</div>`);
    // View-only sessions see what is waiting, but nothing here is actionable.
    const viewOnly = !canEditSchedule();
    const viewOnlyNote = viewOnly ? `<div class="dash-rail-viewonly" role="note"><i class="fas fa-eye" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_a9b0d9bd44a601","View only — you can see waiting work but not schedule it.") ?? "View only — you can see waiting work but not schedule it.")}</span></div>` : '';
    return `<div class="dash-groups ${viewOnly ? 'view-only' : ''}">${title}${viewOnlyNote}${String(chunks.join(''))}</div>`;
  }
  // Scrolls Routing's Production pane so the first crew vehicle lane shows.
  function revealVehicleLanes(){
    const mount = rootEl?.querySelector('#dashScheduleViewProduction');
    const lane = mount?.querySelector('[data-prs-resource^="__vehicle__:"]');
    if (!lane) return;
    mount.closest('.dash-schedule-pane')?.scrollIntoView?.({ block:'nearest' });
    const scroller = lane.closest('.prs-resource-scroll,.psv-scroll,.prs-surface');
    if (!scroller) return;
    const laneRect = lane.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const header = scroller.querySelector('.prs-resource-head,.prs-resource-header,thead')?.getBoundingClientRect?.().height || 40;
    if (laneRect.top < scrollerRect.top + header || laneRect.bottom > scrollerRect.bottom) {
      scroller.scrollTop += laneRect.top - scrollerRect.top - header - 8;
    }
    // The bank button's tooltip would stay where the button was.
    window.PlatformUI?.hideTooltip?.();
  }
  function renderVehicleBank(){
    const units = vehicleBankUnits();
    const day = vehicleBankDayRange();
    const dayLabel = day.start.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' });
    const unitButton = (unit) => {
      const active = clean(unit.id) === vehiclePlacementUnitId;
      // Flags describe the Routing day shown: booked (job, reservation or
      // another booking) or partly out of service that day.
      const down = equipmentDownDetail(unit, day);
      const booked = !down && equipmentUnitConflict(day, unit.id);
      const flag = down ? 'Down' : booked ? 'Booked' : '';
      const flagTitle = down ? down.reason : booked ? `${clean(unit.name) || 'This vehicle'} already has a booking on ${dayLabel} — check its schedule before booking.` : '';
      return `<button type="button" class="dash-vehicle-bank-item ${active ? 'active' : ''} ${flag ? 'reserved' : ''}" data-vehicle-bank-unit="${escapeHtml(unit.id)}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(flagTitle || `${clean(unit.name) || 'Vehicle'} — free on ${dayLabel}. Pick it, then click a crew's vehicle lane.`)}"><i class="fas ${escapeHtml(equipmentIconClass(unit))}" aria-hidden="true"></i><span>${escapeHtml(unit.name || unit.id)}${unit.type_name ? `<small>${escapeHtml(unit.type_name)}</small>` : ''}</span>${flag ? `<span class="dash-vehicle-bank-flag">${escapeHtml(flag)}</span>` : ''}</button>`;
    };
    return `<div class="dash-vehicle-bank"><div class="dash-vehicle-bank-title">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_fc1b55cfc4dfbc","Vehicles") ?? "Vehicles")}</div><div class="dash-vehicle-bank-items">${String(units.map(unitButton).join('') || `<span class="dash-event-equipment-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_788928fd084fda","No available vehicles.") ?? "No available vehicles.")}</span>`)}</div></div>`;
  }
  function scheduleScrollNodes(){
    return Array.from(rootEl?.querySelectorAll([
      '#dashScheduleView .psv-scroll',
      '#dashScheduleView .prs-resource-scroll',
      '#dashScheduleViewSales .psv-scroll',
      '#dashScheduleViewSales .prs-resource-scroll',
      '#dashScheduleViewProduction .psv-scroll',
      '#dashScheduleViewProduction .prs-resource-scroll',
      '#dashScheduleViewMaterials .psv-scroll',
      '#dashScheduleViewMaterials .prs-resource-scroll'
    ].join(',')) || []);
  }
  function scheduleScrollKey(scroll){
    const host = scroll?.closest?.('.dash-schedule-view');
    const hostId = host?.id || 'dashScheduleView';
    const kind = scroll?.classList?.contains('prs-resource-scroll') ? 'resource' : 'slot';
    return `${hostId}:${kind}`;
  }
  function captureScheduleScroll(){
    scheduleScrollNodes().forEach((scroll) => {
      const key = scheduleScrollKey(scroll);
      scheduleScrollPositions[key] = {
        left: scroll.scrollLeft || 0,
        top: scroll.scrollTop || 0
      };
      appointmentScheduleScrollLeft = scroll.scrollLeft || 0;
      appointmentScheduleScrollTop = scroll.scrollTop || 0;
    });
  }
  function restoreScheduleScroll(){
    scheduleScrollNodes().forEach((scroll) => {
      const saved = scheduleScrollPositions[scheduleScrollKey(scroll)] || null;
      if (saved) {
        scroll.scrollLeft = saved.left || 0;
        scroll.scrollTop = saved.top || 0;
        return;
      }
      if (scroll.classList?.contains('prs-resource-scroll')) return;
      if (Number.isFinite(appointmentScheduleScrollLeft)) scroll.scrollLeft = appointmentScheduleScrollLeft || 0;
      if (Number.isFinite(appointmentScheduleScrollTop)) scroll.scrollTop = appointmentScheduleScrollTop || 0;
    });
  }
  function resetScheduleScrollPersistence(){
    scheduleScrollPositions = {};
    appointmentScheduleScrollLeft = null;
    appointmentScheduleScrollTop = null;
    scheduleScrollResetPending = true;
  }
  function bindScheduleScrollPersistence(){
    restoreScheduleScroll();
    scheduleScrollNodes().forEach((scroll) => {
      if (scroll.dataset.dashScrollBound === '1') return;
      scroll.dataset.dashScrollBound = '1';
      scroll.addEventListener('scroll', captureScheduleScroll, { passive: true });
    });
  }
  function renderScheduleLibraryViewPreserveScroll(){
    captureScheduleScroll();
    renderScheduleLibraryView();
  }
  /* Re-render whichever scheduling surface is on screen. Event saves happen
   * from the calendar views AND the routing view; refreshing only the
   * calendar mount leaves routing rows with stale lanes and travel bars. */
  function refreshActiveScheduleSurface(){
    if (viewMode === 'appointment_schedule') renderScheduleLibraryViewPreserveScroll();
    else if (viewMode === 'gantt') renderGanttScheduleView();
    else renderEventCalendarView();
  }
  function eventCalendarMode(){
    return ['day','4day','week','month'].includes(viewMode) ? viewMode : 'week';
  }
  function eventTypeMeta(typeId = ''){
    const id = clean(typeId);
    if (id === 'sales_appointment') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_f7eaf8f28f8161","Sales appointment") ?? "Sales appointment"), title: (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment") };
    if (id === 'sales_follow_up') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_7369721d2af9d8","Sales follow-up") ?? "Sales follow-up"), title: (globalThis.PlatformLanguage?.text("scheduling","m_0d91fb6ec435fc","Sales Follow-up") ?? "Sales Follow-up") };
    if (id === 'project_work') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_222066ef57ae0e","Work") ?? "Work"), title: (globalThis.PlatformLanguage?.text("scheduling","m_222066ef57ae0e","Work") ?? "Work") };
    if (id === 'delivery' || id === 'material_delivery' || id.startsWith('material_delivery_')) return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_c12b1c3407d059","Material delivery") ?? "Material delivery"), title: (globalThis.PlatformLanguage?.text("scheduling","m_e1abe67a7e3ecb","Material Delivery") ?? "Material Delivery") };
    if (id === 'equipment_maintenance') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_type_equipment_maintenance","Equipment maintenance") ?? "Equipment maintenance"), title: (globalThis.PlatformLanguage?.text("scheduling","m_type_equipment_maintenance","Equipment maintenance") ?? "Equipment maintenance") };
    if (id === 'equipment_reservation') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_type_equipment_reservation","Equipment reservation") ?? "Equipment reservation"), title: (globalThis.PlatformLanguage?.text("scheduling","m_type_equipment_reservation","Equipment reservation") ?? "Equipment reservation") };
    if (id === 'equipment_booking') return { id, label: (globalThis.PlatformLanguage?.text("scheduling","m_type_vehicle_booking","Vehicle booking") ?? "Vehicle booking"), title: (globalThis.PlatformLanguage?.text("scheduling","m_type_vehicle_booking","Vehicle booking") ?? "Vehicle booking") };
    if (id) {
      // Company-defined and "other" types keep their configured name.
      const configured = schedulingConfig?.event_types?.[id] || schedulingConfig?.scheduling?.event_types?.[id] || {};
      const humanized = id.replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
      const label = clean(configured.label || configured.name || configured.title) || (id === 'custom' ? (globalThis.PlatformLanguage?.text("scheduling","m_4a04382820d2e1","Other") ?? "Other") : humanized);
      return { id, label, title: label };
    }
    return { id: '', label: (globalThis.PlatformLanguage?.text("scheduling","m_type_event","Event") ?? "Event"), title: (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event") };
  }
  /* Equipment windows hold a unit for a time: maintenance, reservations and
   * Routing vehicle bookings. Their editor edits only the window (no type
   * conversion, project, assignee or customer sections). */
  function isEquipmentWindowEvent(event = {}){
    const kind = eventKind(event);
    const type = eventTypeId(event);
    return ['equipment_maintenance', 'equipment_reservation', 'equipment_booking'].includes(kind) || ['equipment_maintenance', 'equipment_reservation', 'equipment_booking'].includes(type) || event?.vehicle_booking === true;
  }
  function defaultEventTitles(){
    return new Set(['New Event', 'Untyped Event', 'Sales Appointment', 'Sales Follow-up', 'Work', 'Project', 'Delivery', 'Material Delivery',
      ...appointmentTypes().flatMap((preset) => [appointmentTypeTitle(preset), clean(preset.label)])]);
  }
  function shouldAutoTitle(event = {}){
    if (event.title_is_custom === true) return false;
    const title = clean(event.title);
    const currentTypeDefault = eventTypeMeta(eventTypeId(event)).title;
    if (!title || title === currentTypeDefault || defaultEventTitles().has(title)) return true;
    // A title that matches the type's template output is still an auto title,
    // so it keeps tracking the project if the project is renamed.
    const templated = clean(window.PlatformScheduling?.autoEventTitle?.(schedulingConfig, event, eventProject(event)));
    return !!templated && title === templated;
  }
  /* The title a new event gets when nobody types one: its appointment type's
   * title, else its event type's ("New Event" with no type). */
  function defaultEventTitle(event = {}){
    const presetId = clean(event.appointment_preset_id);
    const preset = presetId ? appointmentTypes().find((entry) => entry.id === presetId) : null;
    return (preset && appointmentTypeTitle(preset)) || eventTypeMeta(eventTypeId(event)).title;
  }
  function floatingEventId(){
    return `floating_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
  function floatingAssigneeLabel(event = {}){
    if (isProductionEvent(event)) return workCrewName(event) || 'Unassigned';
    if (isSalesEvent(event)) {
      const label = assignedLabel(event);
      return label === 'Assign later' ? 'Unassigned' : label;
    }
    return clean(event.assignee_label || '');
  }
  function decorateFloatingEvent(event = {}){
    return {
      ...event,
      requirement_warnings:requirementWarningsForEvent(event),
      id: event.id || floatingEventId(),
      title: event.title || defaultEventTitle(event),
      project_title: event.project_id ? projectTitle(eventProject(event), event) : '',
      project_address: event.project_address || '',
      assignee_label: floatingAssigneeLabel(event),
      floating_event: true,
      status: event.status || 'draft',
      customer_visible: event.customer_visible === true,
      customer_show_title: event.customer_show_title !== false,
      customer_show_crew: event.customer_show_crew === true,
      customer_description: clean(event.customer_description),
    };
  }
  function eventCalendarItems(){
    return [
      // Sections (schedule groups) decorate as work: no assignee pill.
      ...events.filter(eventIsScheduled).map((event) => isProductionEvent(event) || window.PlatformScheduling?.eventIsSpan?.(event) === true
        ? decorateWorkEvent(event)
        : isMaterialEvent(event)
          ? decorateMaterialEvent(event)
          : decorateSalesEvent(event)),
      ...floatingEvents.filter((event) => !isVehicleBooking(event) && !['cancelled', 'canceled'].includes(clean(event.status).toLowerCase())).filter(eventMatchesMode).filter(eventMatchesBreakdown).map(decorateFloatingEvent)
    ];
  }
  function updateFloatingEvent(next = {}){
    const id = String(next.id || eventDraftPopoverId || floatingEventId());
    const existing = floatingEvents.find((item) => String(item.id || '') === id) || {};
    const merged = { ...existing, ...next, id };
    const start = new Date(merged.start || merged.start_at || Date.now());
    const previousStart = new Date(existing.start || existing.start_at || start);
    const previousEnd = new Date(existing.end || existing.end_at || previousStart.getTime() + 60 * 60000);
    const previousDuration = previousEnd > previousStart ? previousEnd.getTime() - previousStart.getTime() : 60 * 60000;
    const end = new Date(merged.end || merged.end_at || start.getTime() + previousDuration);
    const safeEnd = end > start ? end : new Date(start.getTime() + Math.max(15 * 60000, previousDuration || 60 * 60000));
    const hasExplicitStatus = Object.prototype.hasOwnProperty.call(next, 'status');
    const event = decorateFloatingEvent({
      ...merged,
      id,
      start,
      end: safeEnd,
      start_at: start.toISOString(),
      end_at: safeEnd.toISOString(),
      duration_minutes: Math.max(1, Math.round((safeEnd.getTime() - start.getTime()) / 60000)),
      all_day: merged.all_day === true,
      schedule_granularity: merged.schedule_granularity || (merged.all_day === true ? 'date' : 'time'),
      status: hasExplicitStatus ? clean(next.status || 'draft') : clean(existing.status || merged.status || 'draft')
    });
    floatingEvents = [event, ...floatingEvents.filter((item) => String(item.id || '') !== id)];
    return event;
  }
  /* The stored form of a company calendar item: start_at/end_at are the
   * times; the in-memory Date shadows (start/end) and __ working flags are
   * never written, so a later edit can't write an old time back. */
  function floatingEventStoragePayload(event = {}){
    const shared = window.PlatformScheduling?.persistableEvent;
    if (typeof shared === 'function') return shared(event);
    const payload = {};
    Object.keys(event || {}).forEach((key) => {
      if (key === 'start' || key === 'end' || key.startsWith('__')) return;
      payload[key] = event[key];
    });
    return payload;
  }
  async function persistFloatingEvent(event = {}){
    const payload = { ...floatingEventStoragePayload(event), branch_id: branchId() };
    const api = window.PlatformAPI;
    // Saves of a stored event carry its revision, so the server refuses a
    // stale copy (typed stale error) instead of overwriting a newer change.
    if (window.PlatformScheduling?.saveCalendarEvent && api?.calendarEvents?.save) {
      const id = payload.id || floatingEventId();
      const result = await window.PlatformScheduling.saveCalendarEvent(orgId(), { ...payload, id }, { isNew:!(Number(payload.event_revision) > 0), branchId:branchId() });
      return normalizePersistedFloatingEvent(result, { ...payload, id });
    }
    if (api?.calendarEvents?.save) {
      const result = await api.calendarEvents.save(orgId(), payload.id || floatingEventId(), payload, { kind: 'calendar_event', branch_id: branchId() });
      if (result?.missing) throw new Error('The event could not be saved: the server could not be reached. Check your connection and try again.');
      return normalizePersistedFloatingEvent(result, payload);
    }
    if (api?.calendarEvents?.upsert) return normalizePersistedFloatingEvent(await api.calendarEvents.upsert(orgId(), payload), payload);
    if (api?.calendarEvents?.create) return normalizePersistedFloatingEvent(await api.calendarEvents.create(orgId(), payload), payload);
    if (api?.events?.create) return normalizePersistedFloatingEvent(await api.events.create(orgId(), payload), payload);
    throw new Error('Calendar event persistence is not configured.');
  }
  function projectSearchText(project = {}){
    return [
      projectTitle(project),
      project.address,
      project.project_address,
      project.customer_name,
      project.customer_phone,
      project.phone,
      project.email,
      project.customer_email,
      project.city
    ].map(clean).filter(Boolean).join(' ').toLowerCase();
  }
  function projectSearchResults(query = ''){
    const q = clean(query).toLowerCase();
    if (!q) return [];
    return visibleProjects()
      .filter((project) => projectSearchText(project).includes(q))
      .sort((a, b) => projectTitle(a).localeCompare(projectTitle(b)))
      .slice(0, 8);
  }
  function normalizeFloatingEventList(result){
    const source = Array.isArray(result?.events) ? result.events
      : Array.isArray(result?.documents) ? result.documents
        : Array.isArray(result) ? result
          : [];
    return source.map((entry) => storedFloatingTimes({ ...(entry?.data || entry || {}), id: entry?.id || entry?.data?.id || entry?.id })).map(decorateFloatingEvent);
  }
  /* A stored copy's times come from start_at/end_at; an old copy that still
   * carries start/end shadows (written by earlier versions) can't override a
   * newer start_at set by another writer. */
  function storedFloatingTimes(data = {}){
    const next = { ...data };
    ['__start', '__end'].forEach((key) => { delete next[key]; });
    if (validDate(next.start_at)) delete next.start;
    if (validDate(next.end_at)) delete next.end;
    return next;
  }
  function normalizePersistedFloatingEvent(result, fallback = {}){
    const document = result?.document || result?.event || result?.calendar_event || result;
    const data = document?.data && typeof document.data === 'object' ? document.data : document;
    return decorateFloatingEvent({
      ...fallback,
      ...storedFloatingTimes(data || {}),
      id: data?.id || document?.id || fallback.id
    });
  }
  function selectedEventCalendarDraft(){
    // Only a never-saved floating event is a draft; a stored one (scheduled,
    // or an equipment window with its own status) keeps its normal styling
    // while its editor is open.
    const floatingDraft = floatingEvents.find((event) => String(event.id || '') === String(eventDraftPopoverId || '') && floatingEventIsDisposableDraft(event));
    if (floatingDraft) return floatingDraft;
    const placementKind = selectedPlacementKind();
    if (placementKind === 'materials') {
      const event = selectedMaterialEvent();
      const project = selectedMaterialProject() || eventProject(event || {});
      if (!event) return null;
      const scheduled = eventIsScheduled(event);
      return draftWithIsoRange({
        ...decorateMaterialEvent(event),
        id: event.id,
        event_id: event.id,
        project_id: project?.id || event.project_id || '',
        start: materialScheduleDraft?.start || (scheduled ? eventStart(event) : null),
        end: materialScheduleDraft?.end || (scheduled ? eventEnd(event) : null),
        all_day: materialScheduleDraft?.all_day ?? event.all_day ?? true,
        schedule_granularity: materialScheduleDraft?.schedule_granularity || event.schedule_granularity || 'date',
        ...stagedDraftText(materialScheduleDraft)
      });
    }
    if (placementKind === 'production') {
      const event = selectedProductionEvent();
      const project = selectedProductionProject() || eventProject(event || {});
      if (event) return draftWithIsoRange({
        ...event,
        id: event.id,
        event_id: event.id,
        title: event.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        project_title: projectTitle(project, event),
        project_address: projectAddress(project, event),
        start: productionScheduleDraft?.start || (eventIsScheduled(event) ? eventStart(event) : null),
        end: productionScheduleDraft?.end || (eventIsScheduled(event) ? eventEnd(event) : null),
        all_day: productionScheduleDraft?.all_day ?? event.all_day ?? true,
        schedule_granularity: productionScheduleDraft?.schedule_granularity || event.schedule_granularity || (event.all_day === false ? 'time' : 'date'),
        // The draft editor's crew/people choice shows on the draft chip.
        assignee_label: (productionScheduleDraft ? (clean(productionScheduleDraft.assignee_label) || workCrewName(productionScheduleDraft)) : '') || workCrewName(event) || 'Unassigned',
        ...(Array.isArray(productionScheduleDraft?.resource_refs) ? { resource_refs:productionScheduleDraft.resource_refs } : {}),
        ...(Array.isArray(productionScheduleDraft?.assigned_user_ids) ? { assigned_user_ids:productionScheduleDraft.assigned_user_ids, assigned_users:productionScheduleDraft.assigned_users || [], assigned_user_id:productionScheduleDraft.assigned_user_id || '', assigned_user_name:productionScheduleDraft.assigned_user_name || '' } : {}),
        // Title/notes typed in the draft editor show on the draft chip.
        ...stagedDraftText(productionScheduleDraft)
      });
      if (project?.id) return (productionScheduleDraft ? draftWithIsoRange(productionScheduleDraft) : null) || {
        id: '__production_event_draft',
        event_id: '',
        event_type_default_id: 'project_work',
        type_id: 'project_work',
        title: projectWorkTitle(project),
        project_title: projectTitle(project),
        project_address: projectAddress(project, {}),
        all_day: eventCalendarMode() === 'month',
        schedule_granularity: eventCalendarMode() === 'month' ? 'date' : 'time',
        resource_refs: []
      };
      return null;
    }
    const event = selectedScheduleEvent();
    if (!event) return null;
    const project = eventProject(event);
    // The draft carries the assignee picked in the popover or a lane so the
    // editor shows it and the confirm saves it.
    const assignment = salesDraftAssignment(appointmentScheduleDraft, event);
    return draftWithIsoRange({
      id: event.id,
      event_id: event.id,
      event_type_default_id: eventTypeId(event) || 'sales_appointment',
      type_id: eventTypeId(event) || 'sales_appointment',
      title: event.title || (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment"),
      project_title: projectTitle(project, event),
      project_address: projectAddress(project, event),
      start: appointmentScheduleDraft?.start || eventStart(event),
      end: appointmentScheduleDraft?.start ? salesDraftEnd(event) : eventEnd(event),
      all_day: appointmentScheduleDraft?.start ? false : event.all_day === true,
      schedule_granularity: appointmentScheduleDraft?.start ? 'time' : (event.schedule_granularity || 'time'),
      ...assignment,
      assignee_label: salesAssignmentLabel(assignment),
      // The chip/tooltip names the salesperson (never a raw user id).
      __assignee_names: currentAssignmentId(assignment) ? [salesAssignmentLabel(assignment)] : [],
      ...stagedDraftText(appointmentScheduleDraft),
    });
  }
  /* Title and notes typed in a placement draft's editor: they belong to the
   * staged draft (not the stored item), so every rebuilt draft, chip and
   * editor keeps showing them until ✓ / Save commits them. */
  function stagedDraftText(staged = null){
    if (!staged || typeof staged !== 'object') return {};
    const own = (key) => Object.prototype.hasOwnProperty.call(staged, key) && staged[key] !== undefined;
    return {
      ...(staged.title_is_custom === true && own('title') ? { title:staged.title, title_is_custom:true } : {}),
      ...(own('description') ? { description:staged.description, notes:staged.description } : {}),
      ...Object.fromEntries(['customer_visible', 'customer_show_title', 'customer_show_crew', 'customer_description'].filter(own).map((key) => [key, staged[key]]))
    };
  }
  /* A staged draft carries start_at/end_at matching its start/end: editors
   * and chips that read the stored item's fields then show the draft's time
   * (never the stored item's old one). */
  function draftWithIsoRange(draft = null){
    if (!draft) return draft;
    const start = validDate(draft.start);
    const end = validDate(draft.end);
    return { ...draft, ...(start ? { start_at:start.toISOString() } : {}), ...(end ? { end_at:end.toISOString() } : {}) };
  }
  function eventCalendarDefaultDraftPayload(range = {}, requestedMode = scheduleMode){
    if (!selectedScheduleEvent() && !selectedProductionProject() && !selectedProductionEvent() && !selectedMaterialEvent()) {
      const meta = eventTypeMeta('');
      return {
        id: floatingEventId(),
        event_id: '',
        title: meta.title,
        project_title: '',
        project_address: '',
        assignee_label: '',
        status: 'draft',
        floating_event: true,
      };
    }
    const placementKind = selectedPlacementKind() || requestedMode;
    if (placementKind === 'materials') {
      const event = selectedMaterialEvent();
      const project = selectedMaterialProject() || eventProject(event || {});
      return {
        ...decorateMaterialEvent(event || {}),
        id: materialScheduleEventId || '__material_event_draft',
        event_id: materialScheduleEventId || '',
        project_id: project?.id || event?.project_id || materialScheduleProjectId || '',
        title: materialDeliveryTitle(event || {}),
        project_title: projectTitle(project || {}, event || {}),
        project_address: projectAddress(project || {}, event || {}),
        all_day: eventCalendarMode() === 'month',
        schedule_granularity: eventCalendarMode() === 'month' ? 'date' : 'time',
        default_duration_ms:86400000
      };
    }
    if (placementKind === 'production') {
      const selectedEvent = selectedProductionEvent();
      const project = selectedProductionProject() || eventProject(selectedEvent || {});
      // The staged draft's assignees once it has any, else the item's own.
      const placementAssigneeSource = Array.isArray(productionScheduleDraft?.resource_refs) ? productionScheduleDraft : (selectedEvent || {});
      return {
        id: productionScheduleEventId || '__production_event_draft',
        event_id: productionScheduleEventId || '',
        event_type_default_id: eventTypeId(selectedEvent || {}) || 'project_work',
        type_id: eventTypeId(selectedEvent || {}) || 'project_work',
        project_id: project?.id || productionScheduleProjectId || '',
        title: selectedEvent?.title || clean(productionScheduleDraft?.title) || projectWorkTitle(project || {}),
        project_title: projectTitle(project || {}, productionScheduleDraft || {}),
        project_address: projectAddress(project || {}, productionScheduleDraft || {}),
        assignee_label: workCrewName(placementAssigneeSource) || 'Unassigned',
        default_duration_ms: selectedEvent ? placementDefaultDurationMs(selectedEvent) : 86400000,
        resource_refs: window.PlatformScheduling?.eventResources?.(placementAssigneeSource) || []
      };
    }
    const event = selectedScheduleEvent();
    const project = eventProject(event || {});
    const assignment = salesDraftAssignment(appointmentScheduleDraft, event);
    return {
      id: appointmentScheduleEventId || '__sales_event_draft',
      event_id: appointmentScheduleEventId || '',
      event_type_default_id: eventTypeId(event || {}) || 'sales_appointment',
      type_id: eventTypeId(event || {}) || 'sales_appointment',
      project_id: project?.id || appointmentScheduleProjectId || event?.project_id || '',
      title: event?.title || (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment"),
      project_title: projectTitle(project, event || {}),
      project_address: projectAddress(project, event || {}),
      ...assignment,
      assignee_label: salesAssignmentLabel(assignment),
    };
  }
  /* Where a click/drop places a waiting item. The calendar reports the spot
   * (a day in the band or month, a time in the grid); the item keeps its own
   * nature: all-day work, deliveries and project-only placements become
   * all-day on that day (never a 24-hour timed block), timed work keeps the
   * clicked time with its own length (a band click starts it at its usual
   * time), and a sales appointment dropped on the all-day band starts at the
   * day's booking window instead of midnight. */
  /* How long a waiting item runs when it is first placed: its own
   * duration_minutes (a span made by a scope template carries the length it
   * should run), at least a day for all-day work and an hour for timed work. */
  function placementDefaultDurationMs(source = null){
    const timed = !!source && (source.all_day === false || clean(source.schedule_granularity).toLowerCase() === 'time');
    const minutes = Number(source?.duration_minutes || 0);
    if (timed) return (minutes > 0 ? minutes : 60) * 60000;
    return Math.max(1, Math.round(minutes / 1440)) * 86400000;
  }
  function placementNaturalRange(next = null, { drag = false } = {}){
    const start = validDate(next?.start);
    if (!start || !placementWaitingItem() || vehiclePlacementUnitId) return next;
    const clickedAllDay = next.all_day !== false && clean(next.schedule_granularity).toLowerCase() !== 'time';
    const kind = selectedPlacementKind();
    const unchanged = (result) => {
      const same = validDate(result.start)?.getTime() === start.getTime()
        && validDate(result.end)?.getTime() === validDate(next.end)?.getTime()
        && (result.all_day !== false) === (next.all_day !== false);
      return same ? next : result;
    };
    if (kind === 'sales') {
      if (!clickedAllDay) return next;
      const event = selectedScheduleEvent() || {};
      // A dated appointment (e.g. scheduled but unassigned) keeps its own
      // time of day; otherwise it starts at the day's booking window.
      const ownStart = event.all_day !== true ? eventStart(event) : null;
      const minutes = ownStart ? ownStart.getHours() * 60 + ownStart.getMinutes() : minutesForClock(appointmentWindowForDate(routeDate(start)).start, 9 * 60);
      const timedStart = startOfDay(start);
      timedStart.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
      const duration = Math.max(15, Number(event.duration_minutes || schedulingConfig?.event_types?.sales_appointment?.duration_minutes || 60));
      return unchanged({ ...next, start:timedStart, end:new Date(timedStart.getTime() + duration * 60000), all_day:false, schedule_granularity:'time' });
    }
    // A drag of a staged draft is the user's explicit choice of day/time.
    if (drag || !['production', 'materials'].includes(kind)) return next;
    const source = kind === 'materials' ? selectedMaterialEvent() : selectedProductionEvent();
    const project = kind === 'materials' ? (selectedMaterialProject() || eventProject(source || {})) : (selectedProductionProject() || eventProject(source || {}));
    const sourceTimed = source && (source.all_day === false || clean(source.schedule_granularity).toLowerCase() === 'time');
    const naturalAllDay = !sourceTimed;
    const durationMs = placementDefaultDurationMs(source);
    if (naturalAllDay) {
      const day = startOfDay(start);
      const days = Math.max(1, Math.round(durationMs / 86400000));
      return unchanged({ ...next, start:day, end:addDays(day, days), all_day:true, schedule_granularity:'date' });
    }
    let timedStart = start;
    if (clickedAllDay) {
      // A timed item that already has a time of day keeps it on the new day.
      const ownStart = sourceTimed ? eventStart(source) : null;
      if (ownStart) {
        timedStart = startOfDay(start);
        timedStart.setHours(ownStart.getHours(), ownStart.getMinutes(), 0, 0);
      } else {
        timedStart = startOfDay(start);
        timedStart.setHours(8, 0, 0, 0);
      }
    }
    return unchanged({ ...next, start:timedStart, end:new Date(timedStart.getTime() + durationMs), all_day:false, schedule_granularity:'time' });
  }
  /* A range the person drew while placing (a press dragged across days,
   * GP-516) keeps its length: all-day work drawn across the time grid takes
   * those whole days, and a sales appointment drawn on the all-day band is
   * placed as a click there. */
  function placementDrawnRange(next = null){
    const start = validDate(next?.start), end = validDate(next?.end);
    if (!start || !end || end <= start || !placementWaitingItem() || vehiclePlacementUnitId) return next;
    const kind = selectedPlacementKind();
    const drawnAllDay = next.all_day !== false && clean(next.schedule_granularity).toLowerCase() !== 'time';
    if (kind === 'sales') return drawnAllDay ? placementNaturalRange(next) : next;
    if (drawnAllDay || !['production', 'materials'].includes(kind)) return next;
    const source = kind === 'materials' ? selectedMaterialEvent() : selectedProductionEvent();
    if (source && (source.all_day === false || clean(source.schedule_granularity).toLowerCase() === 'time')) return next;
    const day = startOfDay(start);
    const days = Math.max(1, Math.round((startOfDay(new Date(end.getTime() - 1)).getTime() - day.getTime()) / 86400000) + 1);
    return { ...next, start:day, end:addDays(day, days), all_day:true, schedule_granularity:'date' };
  }
  /* Click placement on a day/slot that is covered by existing items: find the
   * day (or time slot) under the last pointer press and stage the draft
   * there, exactly as a click on an empty spot would. */
  function placeOnPointerDay(mount){
    const pointer = mount?.__dashLastPointer;
    if (!pointer || !placementWaitingItem() || !document.elementsFromPoint) return false;
    const cell = document.elementsFromPoint(pointer.x, pointer.y)
      .find((node) => node.matches?.('.prs-slot[data-prs-date][data-prs-time],.prs-all-day-cell[data-prs-date],.prs-day[data-prs-date]') && mount.contains(node));
    return placeOnCalendarCell(cell);
  }
  /* Stage the waiting item on a calendar cell (a day in Month / the all-day
   * band, or a time slot), exactly as a click there would. */
  /* Keyboard placement: while a waiting item is being placed, the day cells
   * (Month days, the Week/Day all-day band) are Tab stops; Enter or Space
   * stages the draft there, and focus moves to the placed draft (its ✓
   * saves it). */
  const keyPlaceBound = new WeakSet();
  function enableKeyboardPlacement(mount){
    const item = placementWaitingItem();
    if (!mount || !item || item.kind === 'vehicle' || !canEditSchedule()) return;
    mount.querySelectorAll('.prs-month-week .prs-day[data-prs-date],.prs-all-day-cell[data-prs-date]').forEach((cell) => {
      const day = parseRouteDate(cell.dataset.prsDate);
      if (!day) return;
      // The calendar patches its cells when it draws again (GP-411): the mark is a class (not identity) and the
      // tab stop is set on every draw, while the listener, which reads the placement when pressed, is bound once.
      cell.classList.add('dash-key-place');
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.setAttribute('aria-label', ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_e1310df1f3dc43",`Place ${v0} on ${v1}`,{v0,v1}) ?? `Place ${v0} on ${v1}`)(item.label,day.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })));
      if (keyPlaceBound.has(cell)) return;
      keyPlaceBound.add(cell);
      cell.addEventListener('keydown', (keyEvent) => {
        if (!['Enter', ' '].includes(keyEvent.key) || keyEvent.target !== cell || !placementWaitingItem()) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        if (!placeOnCalendarCell(cell)) return;
        const placedId = String(productionScheduleDraft?.id || materialScheduleDraft?.id || appointmentScheduleEventId || '');
        requestAnimationFrame(() => {
          const chip = placedId ? editorAnchorFor(placedId) : null;
          try { (chip || rootEl?.querySelector(`[data-prs-date="${cell.dataset.prsDate}"].dash-key-place`))?.focus?.({ preventScroll:false }); } catch (error) {}
        });
      });
    });
  }
  function placeOnCalendarCell(cell){
    const day = parseRouteDate(cell?.dataset?.prsDate);
    if (!cell || !day || !placementWaitingItem()) return false;
    const timed = cell.matches('.prs-slot') && /^\d{1,2}:\d{2}$/.test(clean(cell.dataset.prsTime));
    const start = startOfDay(day);
    if (timed) {
      const [hours, minutes] = clean(cell.dataset.prsTime).split(':').map(Number);
      start.setHours(hours, minutes, 0, 0);
    }
    const range = { start, end:timed ? new Date(start.getTime() + 60 * 60000) : addDays(start, 1), allDay:!timed };
    const base = eventCalendarDefaultDraftPayload(range);
    const next = placementNaturalRange({ ...base, start:range.start, end:range.end, all_day:!timed, schedule_granularity:timed ? 'time' : 'date' });
    applyEventCalendarDraft(next);
    if (selectedPlacementKind() === 'production' && productionScheduleBundleKey) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft || next);
    render();
    refreshPlacementEditor();
    return true;
  }
  function applyEventCalendarDraft(next){
    if (!next?.start) return;
    if (next.floating_event === true || String(next.id || '').startsWith('floating_')) {
      updateFloatingEvent(next);
      return;
    }
    const placementKind = selectedPlacementKind() || scheduleMode;
    if (placementKind === 'materials') {
      applyMaterialScheduleDraft(next);
      return;
    }
    if (placementKind === 'production') {
      productionScheduleProjectId = String(selectedProductionProject()?.id || selectedProductionEvent()?.project_id || productionScheduleProjectId || '');
      productionScheduleEventId = String(next.event_id || productionScheduleEventId || '');
      productionScheduleDraft = {
        ...(productionScheduleDraft || {}),
        ...next,
        id: next.id || productionScheduleEventId || '__production_event_draft',
        event_id: next.event_id || productionScheduleEventId || '',
        title: next.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start: next.start,
        end: next.end || addDays(new Date(next.start), 1),
        all_day: next.all_day !== false,
        schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date'),
        // A calendar move never drops what was typed in the draft editor.
        ...stagedDraftText(productionScheduleDraft)
      };
      return;
    }
    // Only the time comes from the calendar; any assignee already chosen for
    // the draft (popover, chip menu) is kept, and so is a length set in the
    // draft editor.
    appointmentScheduleDraft = salesDraftAtStart(next.start, next.all_day === false ? next.end : null);
    appointmentScheduleEventId = String(next.event_id || appointmentScheduleEventId || '');
    appointmentScheduleProjectId = String(selectedScheduleEvent()?.project_id || appointmentScheduleProjectId || '');
  }
  /* The sales placement draft's end: the one set in its editor (or by the
   * calendar) when it follows the start, else start + the appointment length. */
  function salesDraftEnd(event = selectedScheduleEvent() || {}){
    const start = validDate(appointmentScheduleDraft?.start);
    if (!start) return eventEnd(event);
    const end = validDate(appointmentScheduleDraft?.end);
    if (end && end > start) return end;
    const storedStart = eventStart(event);
    const storedEnd = eventEnd(event);
    const minutes = storedStart && storedEnd && storedEnd > storedStart && event.all_day !== true
      ? Math.round((storedEnd.getTime() - storedStart.getTime()) / 60000)
      : Number(event.duration_minutes || schedulingConfig?.event_types?.sales_appointment?.duration_minutes || 60);
    return new Date(start.getTime() + Math.max(15, minutes) * 60000);
  }
  // Moves the sales draft to `start`, keeping its length unless `end` is given.
  function salesDraftAtStart(start, end = null){
    const nextStart = validDate(start);
    if (!nextStart) return appointmentScheduleDraft;
    const previousStart = validDate(appointmentScheduleDraft?.start);
    const previousEnd = previousStart ? salesDraftEnd() : null;
    const nextEnd = validDate(end) && validDate(end) > nextStart
      ? validDate(end)
      : (previousStart && previousEnd ? new Date(nextStart.getTime() + (previousEnd.getTime() - previousStart.getTime())) : null);
    const { end:_previous, end_at:_previousAt, start_at:_previousStartAt, ...rest } = appointmentScheduleDraft || {};
    return { ...rest, start:nextStart, ...(nextEnd ? { end:nextEnd } : {}) };
  }
  function applyMaterialScheduleDraft(next){
    if (!next?.start) return;
    const event = selectedMaterialEvent();
    materialScheduleProjectId = String(event?.project_id || materialScheduleProjectId || '');
    materialScheduleEventId = String(event?.id || next.event_id || next.id || materialScheduleEventId || '');
    materialScheduleDraft = {
      ...(materialScheduleDraft || event || {}),
      ...next,
      id: event?.id || next.id || materialScheduleEventId,
      event_id: event?.id || next.event_id || materialScheduleEventId,
      start: next.start,
      end: next.end || (next.all_day === false ? new Date(new Date(next.start).getTime() + 60 * 60000) : addDays(new Date(next.start), 1)),
      all_day: next.all_day !== false,
      schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date'),
      ...stagedDraftText(materialScheduleDraft)
    };
  }
  function projectScheduleItems(projectId = ''){
    const id = String(projectId || '');
    return id ? allEvents.filter((item) => String(item.project_id || '') === id) : [];
  }
  /* What a move of `event` to `range` implies for the items related to it.
   * -> { children, dependents, blocked, drafts }:
   *   children   the items under it, placed against the new range. These are
   *              previews: the server places them when `event` is saved, so
   *              they are shown and never saved;
   *   dependents depends_on neighbours (of the item and of its re-placed
   *              children) that the move displaces: successors pushed later
   *              only when violated, predecessors pulled earlier only when
   *              needed. The caller saves these;
   *   blocked    locked/completed items left out of place, as { event,
   *              direction, reason }; direction 'child' is a child that could
   *              not follow. */
  function scheduledRelationshipRescheduleImpact(event = {}, range = {}){
    const Scheduling = window.PlatformScheduling;
    const project = eventProject(event);
    const none = { drafts:[], blocked:[], children:[], dependents:[] };
    if (!Scheduling?.relatedScheduleRescheduleImpact || !project?.id || !range?.start || !event?.id) return none;
    return Scheduling.relatedScheduleRescheduleImpact(event, projectScheduleItems(project.id), range, project, { config:schedulingConfig }) || none;
  }
  /* The previews of a moved parent's children as local patches: shown at
   * once, never saved (the parent's save answers with where the server put
   * them). */
  function childPreviewPatches(children = []){
    return (Array.isArray(children) ? children : []).map(({ __placed_child, ...preview }) => preview);
  }
  /* After the parent's save: a previewed child the server did not re-place
   * goes back to the copy it had (`previousById`). */
  function settleChildPreviews(children = [], saved = null, previousById = new Map()){
    const placed = new Set((Array.isArray(saved?.related_events) ? saved.related_events : []).map((item) => String(item?.id || '')));
    const unplaced = new Set((Array.isArray(children) ? children : []).map((child) => String(child?.id || '')).filter((id) => id && !placed.has(id) && previousById.get(id)));
    if (!unplaced.size) return;
    allEvents = allEvents.map((item) => unplaced.has(String(item.id || '')) ? previousById.get(String(item.id || '')) : item);
    events = visibleEvents();
  }
  /* Children the server re-placed when their parent was saved: the calendar
   * takes them as stored. -> the re-placed items. */
  function applyRelatedEvents(saved = null){
    const related = (Array.isArray(saved?.related_events) ? saved.related_events : []).filter((item) => clean(item?.id));
    if (!related.length) return related;
    const byId = new Map(related.map((item) => [String(item.id), { ...item, start:item.start_at || '', end:item.end_at || '' }]));
    allEvents = allEvents.map((item) => byId.has(String(item.id || '')) ? { ...item, ...byId.get(String(item.id || '')) } : item);
    projects = projects.map((project) => !Array.isArray(project.events) || !project.events.some((item) => byId.has(String(item?.id || ''))) ? project : {
      ...project,
      events:project.events.map((item) => byId.has(String(item?.id || '')) ? { ...item, ...byId.get(String(item.id || '')) } : item)
    });
    events = visibleEvents();
    return related;
  }
  function scheduleItemNames(items = []){
    const names = items.map((item) => `“${clean(item?.title) || 'Untitled item'}”`);
    if (names.length <= 1) return names.join('');
    if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  async function chooseRelationshipReschedule(event = {}, relatedDrafts = [], blocked = []){
    const drafts = Array.isArray(relatedDrafts) ? relatedDrafts : [];
    const blockedList = Array.isArray(blocked) ? blocked : [];
    const fixed = blockedList.filter((entry) => entry?.direction !== 'child').map((entry) => entry?.event || entry).filter(Boolean);
    // Children that are locked or finished stay where they are when their
    // parent moves.
    const stuckChildren = blockedList.filter((entry) => entry?.direction === 'child').map((entry) => entry.event).filter(Boolean);
    if (!drafts.length && !fixed.length && !stuckChildren.length) return 'no';
    const count = drafts.length;
    const subject = `“${clean(event?.title) || 'This item'}”`;
    const fixedNote = `${fixed.length
      ? ` ${scheduleItemNames(fixed)} ${fixed.length === 1 ? 'is' : 'are'} locked or completed and won't move, so ${fixed.length === 1 ? 'its' : 'their'} dependency will be out of order.`
      : ''}${stuckChildren.length
      ? ` ${scheduleItemNames(stuckChildren)} ${stuckChildren.length === 1 ? 'is' : 'are'} locked or completed and won't move with it.`
      : ''}`;
    if (!count) {
      return window.Portal?.ui?.choose?.(
        `${fixed.length ? `Moving ${subject} breaks a dependency.` : `Moving ${subject} leaves part of it behind.`}${fixedNote}`,
        [
          { value:'cancel', label:(globalThis.PlatformLanguage?.text("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel") },
          { value:'no', label:(globalThis.PlatformLanguage?.text("scheduling","m_1beb27943ccbcc","Move anyway") ?? "Move anyway"), primary:true, danger:true }
        ],
        // Enter must not break the dependency: Cancel takes focus.
        { title:fixed.length ? 'Dependency conflict' : 'Locked items stay behind', defaultFocus:'cancel' }
      ) || 'cancel';
    }
    return window.Portal?.ui?.choose?.(
      `Moving ${subject} affects ${count} linked item${count === 1 ? '' : 's'}: ${scheduleItemNames(drafts)}. Move ${count === 1 ? 'it' : 'them'} too so dependencies and scheduling rules stay in order?${fixedNote}`,
      [
        { value:'cancel', label:(globalThis.PlatformLanguage?.text("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel") },
        { value:'no', label:(globalThis.PlatformLanguage?.text("scheduling","m_2f0222913078f4","No") ?? "No") },
        { value:'yes', label:(globalThis.PlatformLanguage?.text("scheduling","m_549ccd0e27a3d4","Yes") ?? "Yes"), primary:true }
      ],
      { title:(globalThis.PlatformLanguage?.text("scheduling","m_64b37c5695aa34","Move related schedule items") ?? "Move related schedule items") }
    ) || 'cancel';
  }
  /* Single entry point for any surface that reschedules a placed project item
   * (calendar drags, Routing ✓ confirm, editor saves, Timeline): computes the
   * linked items, asks once, and returns the related changes to save.
   * The items under the moved one follow it on the server: `children` are
   * their previews (shown, never saved); `changes` are the depends_on
   * neighbours the caller saves.
   * -> { cancelled, choice, changes, children, impact, leftOutOfOrder } */
  async function resolveRelatedReschedule(event = {}, range = {}){
    const Scheduling = window.PlatformScheduling;
    const impact = scheduledRelationshipRescheduleImpact(event, range);
    const dependents = impact.dependents || [];
    const outOfOrder = impact.blocked.filter((entry) => entry?.direction !== 'child');
    const asked = dependents.length || impact.blocked.length;
    const choice = asked ? await chooseRelationshipReschedule(event, dependents, impact.blocked) : 'no';
    const cancelled = choice === 'cancel' || choice === false || choice == null;
    const changes = !cancelled && choice === 'yes' && Scheduling?.updateProjectEventRange ? dependents.map((draft) => {
      const source = allEvents.find((item) => String(item.id || '') === String(draft.id || draft.event_id || '')) || draft;
      return {
        ...Scheduling.updateProjectEventRange(source, {
          start:new Date(draft.start || draft.start_at),
          end:new Date(draft.end || draft.end_at),
          all_day:draft.all_day !== false,
          schedule_granularity:draft.schedule_granularity || (draft.all_day === false ? 'time' : 'date')
        }),
        status:'scheduled'
      };
    }) : [];
    const leftOutOfOrder = cancelled ? 0 : outOfOrder.length + (choice === 'yes' ? 0 : dependents.length);
    return { cancelled, choice:cancelled ? 'cancel' : choice, changes, children:cancelled ? [] : (impact.children || []), impact, leftOutOfOrder };
  }
  // Save related changes one by one (after the moved item) and merge results.
  /* Save the linked items of a move. They go one at a time (they usually
   * share one project record, so parallel writes would race on it), with a
   * progress note for longer chains. The chain keeps going when one item
   * fails and does not depend on the view staying open, so moving around the
   * app never leaves it half-applied; failures are reported at the end. */
  async function saveRelatedRescheduleChanges(project = {}, changes = []){
    const Scheduling = window.PlatformScheduling;
    const list = Array.isArray(changes) ? changes : [];
    const failed = [];
    const saves = [];
    // Saved one after another (writes to one project must not race); a
    // running count shows the cascade is progressing.
    const progress = list.length > 1;
    for (const [index, related] of list.entries()) {
      if (progress) showToast((globalThis.PlatformLanguage?.text("scheduling","m_812cece55bd2b8","Moving linked items…") ?? "Moving linked items…"), ((v0,v1,v2) => globalThis.PlatformLanguage?.text("scheduling","m_8615af9bed16e7",`${v0} of ${v1}: ${v2}`,{v0,v1,v2}) ?? `${v0} of ${v1}: ${v2}`)(index + 1,list.length,clean(related.title) || 'schedule item'), { tone:'info', duration:15000 });
      const relatedProject = eventProject(related)?.id ? eventProject(related) : project;
      const relatedVersion = beginEventRangeSave(related.id);
      try {
        const relatedSaved = await queueEventRangeSave(related.id, () => Scheduling.saveProjectEvent(orgId(), relatedProject, projectEventSavePayload(related), schedulingConfig));
        mergeSavedCalendarEvent(relatedSaved, related, relatedVersion);
        saves.push(relatedSaved);
      } catch (error) {
        failed.push({ item:related, error });
      }
    }
    if (failed.length) {
      scheduleLoad();
      const error = new Error(`${scheduleItemNames(failed.map((entry) => entry.item))} ${failed.length === 1 ? 'was' : 'were'} not moved: ${scheduleSaveErrorMessage(failed[0].error, 'Could not save.')}`);
      error.relatedFailures = failed;
      throw error;
    }
    return combinedSaveReport(...saves);
  }
  /* What several saves of one move reported, as one: who is double-booked and
   * which children could not follow. */
  function combinedSaveReport(...saves){
    const list = saves.filter(Boolean);
    return {
      assignee_conflicts:list.flatMap((saved) => Array.isArray(saved.assignee_conflicts) ? saved.assignee_conflicts : []),
      blocked_children:list.flatMap((saved) => Array.isArray(saved.blocked_children) ? saved.blocked_children : [])
    };
  }
  function outOfOrderNote(count = 0){
    return count ? ` ${count} linked item${count === 1 ? ' is' : 's are'} now out of dependency order.` : '';
  }
  /* An editor open on a moved item shows its new time. */
  function refreshOpenEditorFor(eventId = ''){
    const pop = document.querySelector('.dash-event-popover');
    if (!pop || pop.dataset.eventId !== String(eventId || '')) return;
    if (String(eventEditorEventId || '') !== String(eventId || '') && String(eventDraftPopoverId || '') !== String(eventId || '')) return;
    renderEventDraftPopover(editorAnchorFor(eventId));
  }
  /* Toast body for a finished move/resize. `report` is what the save answered
   * (a project item): its overlaps are the ones named. */
  function scheduleMoveMessage(before = {}, after = {}, report = null){
    const sameStart = eventStart(before)?.getTime() === eventStart(after)?.getTime();
    const sameEnd = eventEnd(before)?.getTime() === eventEnd(after)?.getTime();
    // A drop into another lane (Routing) reassigns: say who has it now.
    // Work items compare their whole crew/person set (a multi-crew item can
    // change a non-primary crew).
    const workSet = (item) => isProductionEvent(item) && !isMaterialEvent(item)
      ? [...eventCrewRefs(item), ...editorAssignmentUserList(item)]
      : null;
    const setBefore = workSet(before);
    const setAfter = workSet(after);
    const assigned = setBefore && setAfter
      ? (setBefore.map((item) => item.id).join('|') !== setAfter.map((item) => item.id).join('|')
        ? (setAfter.length ? ` Assigned to ${setAfter.map((item) => clean(item.name) || item.id).join(', ')}.` : ' It is now unassigned.')
        : '')
      : (clean(currentAssignmentId(before)) !== clean(currentAssignmentId(after))
        ? (clean(currentAssignmentId(after)) ? ` Assigned to ${workCrewName(after) || salesAssignmentLabel(assignmentPayloadForEvent(after))}.` : ' It is now unassigned.')
        : '');
    // Dropping onto a slot the same person/crew already holds is allowed but
    // said out loud (the lane also marks both chips double-booked).
    const overlap = report ? assigneeConflictNote(report) : scheduleOverlapNote(after);
    if (sameStart && sameEnd && assigned) return `${assigned.trim()}${overlap}`;
    // Either edge: a start-edge resize keeps the end and changes the length.
    if (sameStart !== sameEnd) return `The calendar item was resized: ${formatEventDraftTime(after)}.${assigned}${overlap}`;
    return `The calendar item was moved to ${formatEventDraftTime(after)}.${assigned}${overlap}`;
  }
  /* Moving an occurrence of a recurring series asks which occurrences move
   * (This event / This and following / All events) — same as the editor.
   * -> 'this' | 'following' | 'all' | 'cancel' */
  async function chooseRecurringMoveScope(event = {}, range = {}){
    if (!clean(event?.recurrence_series_id) || !window.PlatformAPI?.projects?.updateRecurrenceSeries) return 'this';
    const choose = window.Portal?.ui?.choose;
    if (typeof choose !== 'function') return 'this';
    const text = (key, fallback) => globalThis.PlatformLanguage?.text("scheduling", key, fallback) ?? fallback;
    const label = clean(event.title || event.project_title) || 'This event';
    // "This event" is the safe default (focused, primary): Enter never moves
    // the whole series by accident. Short labels keep the four buttons on
    // one row.
    const choice = await choose(
      `“${label}” repeats. Move to ${formatEventDraftTime({ ...event, start:range.start, end:range.end, start_at:validDate(range.start)?.toISOString(), end_at:validDate(range.end)?.toISOString(), all_day:range.all_day === true || (range.all_day === undefined && event.all_day === true) })} — which events?`,
      [
        { value:'cancel', label:text('m_cbef679b21abb4', 'Cancel') },
        { value:'all', label:text('m_scope_all', 'All events') },
        { value:'following', label:text('m_scope_following_short', 'This & following') },
        { value:'this', label:text('m_scope_this', 'This event'), primary:true, default:true }
      ],
      { title:text('m_scope_move_title', 'Move recurring event'), defaultFocus:'this' }
    );
    return ['this', 'following', 'all'].includes(choice) ? choice : 'cancel';
  }
  async function saveRecurringMove(event = {}, range = {}, scope = 'all'){
    const seriesId = clean(event.recurrence_series_id);
    const start = validDate(range.start);
    const end = validDate(range.end) || (start ? new Date(start.getTime() + Math.max(15 * 60000, (eventEnd(event)?.getTime() || 0) - (eventStart(event)?.getTime() || 0))) : null);
    if (!seriesId || !start || !end) return;
    const moved = { ...event, start:start.toISOString(), end:end.toISOString(), start_at:start.toISOString(), end_at:end.toISOString(), all_day:range.all_day ?? event.all_day, schedule_granularity:range.schedule_granularity || event.schedule_granularity };
    try {
      await window.PlatformAPI.projects.updateRecurrenceSeries(orgId(), seriesId, recurrencePayloadForEvent(moved, { scope, hasRecurrenceFields:false }));
      await loadData({ force:true });
      window.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
      showToast(scope === 'following' ? 'This and following events moved' : 'All events moved', (globalThis.PlatformLanguage?.text("scheduling","m_27dda9a550dc57","Occurrences you changed on their own keep their own changes.") ?? "Occurrences you changed on their own keep their own changes."), true);
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not move the recurring events.'), false);
      refreshActiveScheduleSurface();
    }
  }
  /* A drag has nothing focused; when it asked something (past day, series,
   * dependencies) focus lands on the moved item afterwards instead of the
   * page body, so keyboard users keep their place. */
  async function saveEventCalendarRange(event, range){
    let asked = false;
    const onDialogClosed = () => { asked = true; };
    window.addEventListener('fm:dialog:closed', onDialogClosed);
    try {
      return await saveEventCalendarRangeNow(event, range);
    } finally {
      window.removeEventListener('fm:dialog:closed', onDialogClosed);
      const active = document.activeElement;
      if (asked && event?.id && (!active || active === document.body || !active.isConnected) && !document.querySelector('.fm-dialog-backdrop,.dash-event-popover')) {
        const anchor = editorAnchorFor(event.id);
        if (anchor && !anchor.matches('button,a,[tabindex]')) anchor.setAttribute('tabindex', '-1');
        anchor?.focus?.({ preventScroll:true });
        // Focus must not pop the item's hover card over its neighbours.
        window.PlatformUI?.hideTooltip?.();
      }
    }
  }
  async function saveEventCalendarRangeNow(event, range){
    const Scheduling = window.PlatformScheduling;
    const currentEvent = allEvents.find((item) => String(item.id || '') === String(event?.id || '')) || event;
    const project = eventProject(currentEvent);
    range = rangeKeepingLaneAssignment(currentEvent, range, event);
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      refreshActiveScheduleSurface();
      return;
    }
    // A drag replaces any unsaved time edits for the same item in the editor.
    if (eventEditorDraft && String(eventEditorDraft.id || '') === String(event?.id || '')) {
      const { start, end, start_at, end_at, all_day, schedule_granularity, ...rest } = eventEditorDraft.patch || {};
      eventEditorDraft = { ...eventEditorDraft, patch:rest };
    }
    if (eventIsLocked(event)) {
      showToast(
        (globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"),
        isMaterialEvent(event) && materialEventIsOrdered(event)
          ? 'Unlock this ordered delivery before moving it.'
          : 'Unlock this item before moving it.',
        false
      );
      return;
    }
    if (!(await confirmPastMove(currentEvent, range))) { refreshActiveScheduleSurface(); return; }
    // An occurrence of a recurring series asks which occurrences move, the
    // same choice the editor offers.
    const recurrenceScope = await chooseRecurringMoveScope(currentEvent, range);
    if (recurrenceScope === 'cancel') { refreshActiveScheduleSurface(); return; }
    if (recurrenceScope === 'following' || recurrenceScope === 'all') {
      await saveRecurringMove(currentEvent, range, recurrenceScope);
      return;
    }
    if (event?.floating_event === true || String(event?.id || '').startsWith('floating_')) {
      const saveVersion = beginEventRangeSave(event.id);
      const originalFloating = floatingEvents.find((item) => String(item.id || '') === String(event.id || '')) || null;
      const persistedFloating = !!originalFloating && !floatingEventIsDisposableDraft(originalFloating);
      const next = updateFloatingEvent({
        ...event,
        ...range,
        start: range.start,
        end: range.end,
        all_day: range.all_day,
        schedule_granularity: range.schedule_granularity || (range.all_day === false ? 'time' : 'date'),
        status: event.status === 'scheduled' ? 'scheduled' : (event.status || 'draft')
      });
      try {
        const saved = await queueEventRangeSave(event.id, async () => {
          let toSave = next;
          if (persistedFloating) {
            // Only the time is this move's change: anything else changed
            // elsewhere (title, notes, equipment) is kept.
            const ownGroups = eventChangeGroups(originalFloating, next).filter((group) => group !== 'equipment');
            const check = await checkStoredScheduleEvent(originalFloating, ownGroups);
            if (check.conflict) {
              await reloadAfterStaleChange();
              throw staleScheduleError();
            }
            if (check.fresh && check.remoteGroups.length) {
              toSave = decorateFloatingEvent(mergeEventChanges(check.fresh, next, ownGroups));
            }
          }
          return persistFloatingEvent(toSave);
        });
        if (eventRangeSaveVersions.get(String(event.id || '')) === saveVersion) {
          updateFloatingEvent({ ...next, ...saved, status: next.status || saved?.status || 'scheduled' });
          refreshOpenEditorFor(event.id);
          if (persistedFloating) {
            refreshActiveScheduleSurface();
            showToast((globalThis.PlatformLanguage?.text("scheduling","m_a1da9bcb050cbb","Schedule updated") ?? "Schedule updated"), scheduleMoveMessage(originalFloating, next), true);
          }
        }
      } catch (error) {
        if (error?.staleSchedule) return;
        if (isStaleSaveError(error)) {
          if (originalFloating) floatingEvents = [originalFloating, ...floatingEvents.filter((item) => String(item.id || '') !== String(originalFloating.id || ''))];
          await reloadAfterStaleChange(error);
          return;
        }
        if (eventRangeSaveVersions.get(String(event.id || '')) === saveVersion) {
          showToast((globalThis.PlatformLanguage?.text("scheduling","m_90522d8e2312ca","Event not saved") ?? "Event not saved"), scheduleSaveErrorMessage(error, 'Could not save the event change.'), false);
          // Put the item back where storage has it instead of leaving it at
          // the unsaved position.
          if (originalFloating) floatingEvents = [originalFloating, ...floatingEvents.filter((item) => String(item.id || '') !== String(originalFloating.id || ''))];
          refreshActiveScheduleSurface();
        }
      }
      return;
    }
    if (!Scheduling || !event?.id || !project?.id || !range?.start) return;
    // The items under this one follow it (the server places them when it is
    // saved); depends_on links decide which linked items move too.
    const related = await resolveRelatedReschedule(currentEvent, range);
    if (related.cancelled) {
      refreshActiveScheduleSurface();
      return;
    }
    const saveVersion = beginEventRangeSave(event.id);
    const payload = {
      start: new Date(range.start),
      end: range.end ? new Date(range.end) : eventEnd(event),
      all_day: range.all_day !== false,
      schedule_granularity: range.schedule_granularity || (range.all_day === false ? 'time' : 'date')
    };
    const assignment = assignmentPayloadForEvent({ ...currentEvent, ...range });
    // A work item's lane drop carries its whole new assignee set (see
    // rangeKeepingLaneAssignment): applied before the range so the crew list
    // is replaced, not merged with the old crew.
    const laneAssignees = isProductionEvent(currentEvent) && rangeCarriesAssignment(range)
      ? Object.fromEntries(Object.entries(range).filter(([key]) => !['start', 'end', 'start_at', 'end_at', 'all_day', 'schedule_granularity', 'status'].includes(key)))
      : null;
    const assignedEvent = laneAssignees ? { ...currentEvent, ...laneAssignees } : currentEvent;
    const next = (isProductionEvent(currentEvent) || isMaterialEvent(currentEvent))
      ? Scheduling.updateProjectEventRange(assignedEvent, payload)
      : {
          ...withScheduleHistory(currentEvent, 'rescheduled'),
          // Only a lane drop changes who is assigned; a plain move keeps every
          // crew and person on the item.
          ...(rangeCarriesAssignment(range) ? assignment : {}),
          start_at: payload.start.toISOString(),
          start: payload.start.toISOString(),
          end_at: payload.end.toISOString(),
          end: payload.end.toISOString(),
          all_day: payload.all_day,
          schedule_granularity: payload.schedule_granularity,
          // A resize changes the length; a stored duration follows it.
          ...(payload.all_day === false && currentEvent.duration_minutes != null
            ? { duration_minutes: Math.max(1, Math.round((payload.end - payload.start) / 60000)) }
            : {}),
          updated_at: new Date().toISOString()
        };
    const relatedChanges = related.changes;
    const changes = [next, ...relatedChanges];
    // The children show where the save will put them right away; only the
    // moved item and its linked items are saved.
    const changesById = new Map([...childPreviewPatches(related.children), ...changes].map((item) => [String(item.id || ''), item]));
    // Keep the untouched originals so a failed save can be reverted locally
    // without a data reload (which could clobber other in-flight drags).
    const previousById = new Map();
    allEvents.forEach((item) => { const id = String(item.id || ''); if (changesById.has(id)) previousById.set(id, item); });
    allEvents = allEvents.map((item) => changesById.has(String(item.id || '')) ? { ...item, ...changesById.get(String(item.id || '')) } : item);
    events = visibleEvents();
    refreshActiveScheduleSurface();
    try {
      const known = previousById.get(String(event.id || ''));
      const saved = await queueEventRangeSave(event.id, async () => {
        // Never overwrite a newer change from another window with this
        // view's older copy: only the moved fields (time, and the lane's
        // assignment) are this save's; anything else changed elsewhere since
        // this view loaded the item (description, equipment…) is kept.
        let toSave = next;
        if (known) {
          const ownGroups = eventChangeGroups(known, next).filter((group) => group !== 'equipment');
          const check = await checkStoredScheduleEvent(known, ownGroups);
          if (check.conflict) {
            await reloadAfterStaleChange();
            throw staleScheduleError();
          }
          if (check.fresh && check.remoteGroups.length) {
            toSave = mergeEventChanges(check.fresh, next, ownGroups);
          }
        }
        return Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(toSave), schedulingConfig);
      });
      mergeSavedCalendarEvent(saved, next, saveVersion);
      settleChildPreviews(related.children, saved, previousById);
      refreshOpenEditorFor(event.id);
      const linked = await saveRelatedRescheduleChanges(project, relatedChanges);
      settlePlacementSelectionAfterSave(next);
      refreshActiveScheduleSurface();
      // One message for the whole move: the item, the children that followed
      // it and its linked items.
      const report = combinedSaveReport(saved, linked);
      const conflictNote = assigneeConflictNote(report);
      const stuckNote = blockedChildrenNote(report);
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_a1da9bcb050cbb","Schedule updated") ?? "Schedule updated"), `${relatedChanges.length ? `The calendar item and ${relatedChanges.length} linked item${relatedChanges.length === 1 ? '' : 's'} were moved.${conflictNote}` : scheduleMoveMessage(known || currentEvent, next, report)}${stuckNote}${outOfOrderNote(related.leftOutOfOrder)}`, !related.leftOutOfOrder && !conflictNote && !stuckNote);
    } catch (error) {
      // A stale copy was refused before writing; the view already reloaded.
      if (error?.staleSchedule) return;
      if (isStaleSaveError(error)) {
        allEvents = allEvents.map((item) => previousById.get(String(item.id || '')) || item);
        events = visibleEvents();
        await reloadAfterStaleChange(error);
        return;
      }
      // The item itself was saved; some linked items were not (the view
      // reloads the stored state).
      if (error?.relatedFailures) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_55fc0d3f9b2c46","Some linked items were not moved") ?? "Some linked items were not moved"), error.message, false);
        return;
      }
      if (eventRangeSaveVersions.get(String(event.id || '')) === saveVersion) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not update this calendar item.'), false);
        // Roll the optimistic move back so the view matches storage instead
        // of showing a phantom position.
        allEvents = allEvents.map((item) => previousById.get(String(item.id || '')) || item);
        events = visibleEvents();
        refreshActiveScheduleSurface();
      }
    }
  }
  function salesResources(event = {}){
    const eventTypeId = clean(event.event_type_default_id || event.type_id || 'sales_appointment');
    const eventType = schedulingConfig?.event_types?.[eventTypeId] || {};
    const Scheduling = window.PlatformScheduling;
    const policy = Scheduling?.assignmentPolicyForEventType?.(eventType, eventTypeId) || eventType.assignment_policy || {};
    const person = (user) => ({
      ...(Scheduling?.normalizeUser ? Scheduling.normalizeUser(user) : user),
      subject_type:'organization_user',
      id:clean(user.id),
      name:clean(user.name || user.email || user.id),
      user
    });
    const people = users.map(person);
    const eligible = (Scheduling?.filterAssignableSubjects?.([...people, ...workforceResources], policy) || people)
      .filter((subject) => clean(subject.status || 'active') !== 'disabled')
      .filter((user) => user.id);
    // Without a readable user directory the assignment policy cannot be
    // evaluated; fall back to the people already holding appointments so a
    // drag keeps them in their own row instead of saving "Unassigned".
    if (users.length) return eligible;
    const known = new Set(eligible.map((subject) => clean(subject.id)));
    return [...eligible, ...salesAssigneesFromEvents().filter((user) => !known.has(user.id)).map(person)];
  }
  function rangeCarriesAssignment(range = {}){
    return ['assigned_user_id', 'assigned_user_ids', 'resource_refs'].some((key) => Object.prototype.hasOwnProperty.call(range || {}, key));
  }
  /* A lane drop reassigns only when the lanes can represent the item:
   * - an item whose assignee has no row of its own (unknown/unloaded person)
   *   is drawn in "Unassigned"; moving it within that row keeps the assignee;
   * - a work item's dropped copy hands its lane over to the target lane: the
   *   dragged crew/person is REPLACED (never added), other crews of a
   *   multi-crew item stay, and "Unassigned" removes every crew and person.
   *   `dragged` is the lane copy that was moved (a multi-crew item is drawn
   *   once per crew). Production drops return the item's whole assignee set
   *   (resource_refs included) so the save writes exactly that set. */
  function rangeKeepingLaneAssignment(event = {}, range = {}, dragged = event){
    if (!range || !rangeCarriesAssignment(range)) return range;
    const stripAssignment = () => Object.fromEntries(Object.entries(range).filter(([key]) => ![
      'assigned_user_id', 'assigned_user_ids', 'assigned_users', 'assigned_user_name', 'resource_refs'
    ].includes(key)));
    const currentId = currentAssignmentId(event);
    const nextId = currentAssignmentId({ ...event, ...range });
    if (isProductionEvent(event) && !isMaterialEvent(event)) {
      // The dragged copy's own lane (the renderer has already rewritten the
      // copy's assignment to the drop lane); single-crew items have one lane.
      const fromId = clean(dragged?.__lane_crew_id) || currentId;
      // Moved within its own lane: only the dates change.
      if (fromId === nextId) return stripAssignment();
      const laneIds = new Set(productionWorkResources(event?.scope_template_id, event).map((resource) => clean(resource.id)));
      // Drawn in "Unassigned" because its assignee has no lane: kept.
      if (!nextId && fromId && !laneIds.has(fromId)) return stripAssignment();
      const crews = eventCrewRefs(event);
      const people = editorAssignmentUserList(event);
      let nextCrews = [];
      let nextPeople = [];
      if (nextId) {
        const target = productionWorkResources(event?.scope_template_id, event).find((resource) => clean(resource.id) === nextId)
          || { id:nextId, name:workCrewName(range) || clean(range.assigned_user_name) || nextId, subject_type:clean(workCrewRef(range)?.kind) || (clean(range.assigned_user_id) ? 'organization_user' : 'resource_group') };
        const targetIsPerson = clean(target.subject_type || target.resource_kind) === 'organization_user';
        const targetCrew = { id:nextId, name:clean(target.name) || nextId, kind:clean(target.resource_kind || target.subject_type) || 'resource_group' };
        const targetPerson = { id:nextId, name:clean(target.name) || userDisplayName(nextId) };
        const fromIsCrew = crews.some((crew) => crew.id === fromId);
        nextCrews = crews.flatMap((crew) => crew.id === fromId ? (targetIsPerson ? [] : [targetCrew]) : [crew]);
        nextPeople = people.filter((person) => person.id !== fromId);
        if (targetIsPerson) nextPeople = [targetPerson, ...nextPeople];
        else if (!fromIsCrew) nextCrews = [targetCrew, ...nextCrews];
      }
      const dedupe = (list) => list.filter((item, index) => item.id && list.findIndex((other) => other.id === item.id) === index);
      return { ...stripAssignment(), ...assigneeSetPatch(event, dedupe(nextCrews), dedupe(nextPeople)) };
    }
    if (!currentId || nextId) return range;
    const laneIds = new Set(salesResources(event).map((resource) => clean(resource.id)));
    return laneIds.has(currentId) ? range : stripAssignment();
  }
  // The groups and companies doing a work item, primary first, as
  // { kind, id, name, unit_id? } (a job with several lists them all). A ref
  // saved without its name takes the assignee's own; the id is the last
  // resort (GP-601).
  function eventCrewRefs(event = {}){
    return (window.PlatformScheduling?.eventWorkAssignees?.(event || {})?.crews || []).map((ref) => {
      const name = clean(ref.name) !== clean(ref.id) ? clean(ref.name) : '';
      return { ...ref, name:name || clean(workforceResources.find((resource) => clean(resource.id) === clean(ref.id))?.name) || ref.id };
    });
  }
  function closeScheduleSettingsModal(){
    document.querySelector('.dash-modal-backdrop[data-schedule-settings-modal]')?.remove();
  }
  function openScheduleSettingsModal({ title = 'Settings', body = '', onSave = null, fullSettingsEvent = '' } = {}){
    closeScheduleSettingsModal();
    const modal = document.createElement('div');
    modal.className = 'dash-modal-backdrop';
    modal.dataset.scheduleSettingsModal = '1';
    modal.innerHTML = `
      <div class="dash-modal dash-settings-modal" role="dialog" aria-modal="true" aria-label="${String(escapeHtml(title))}">
        <div class="dash-modal-head">
          <h3>${String(escapeHtml(title))}</h3>
          <button type="button" class="dash-modal-close" data-modal-close aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="dash-modal-body">
          ${String(body)}
          <div class="dash-modal-actions">
            <button type="button" class="dash-btn" data-full-settings><i class="fas fa-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2e1b55e87cf6b3"," Full Settings") ?? " Full Settings")}</button>
            <div class="dash-modal-actions-right">
              <span class="dash-modal-status" data-settings-status></span>
              <button type="button" class="dash-btn" data-modal-close>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
              <button type="button" class="dash-btn active" data-settings-save><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_13fcb6ceae139c"," Save") ?? " Save")}</button>
            </div>
          </div>
        </div>
      </div>`;
    const close = () => modal.remove();
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close();
    });
    modal.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', close));
    modal.querySelector('[data-full-settings]')?.addEventListener('click', () => {
      if (fullSettingsEvent) window.dispatchEvent(new CustomEvent(fullSettingsEvent));
      close();
    });
    modal.querySelector('[data-settings-save]')?.addEventListener('click', async () => {
      if (typeof onSave !== 'function') return;
      const btn = modal.querySelector('[data-settings-save]');
      const status = modal.querySelector('[data-settings-status]');
      btn.disabled = true;
      if (status) status.textContent = (globalThis.PlatformLanguage?.text("scheduling","m_b82c4e12389843","Saving...") ?? "Saving...");
      try {
        await onSave(modal);
        if (status) status.textContent = (globalThis.PlatformLanguage?.text("scheduling","m_47bbabb50774cf","Saved.") ?? "Saved.");
        setTimeout(close, 350);
      } catch (error) {
        btn.disabled = false;
        if (status) status.textContent = error?.message || 'Could not save.';
      }
    });
    document.body.appendChild(modal);
    window.Portal?.modals?.register?.(modal, { id: 'schedule-settings', closeOnEscape: true, closeOnBackdrop: true, onClose: close });
    modal.querySelector('input,select,textarea')?.focus?.();
  }
  /* A resource row's button opens that assignee in People: a person, a crew or an outside company, each in the same
   * entity window with its left column (GP-701: people opened People › Groups, or the Photos user modal, which is
   * missing until Photos has loaded, so the button did nothing). */
  function openScheduleResourceSettings(resource = {}){
    openScheduleWorkResourceSettings(resource);
  }
  function openScheduleWorkResourceSettings(resource = {}){
    const resourceId = clean(resource?.id);
    const resourceKind = clean(resource?.subject_type || resource?.resource_kind || resource?.kind || resource?.resource_type).toLowerCase();
    // People › Users, Groups or outside companies, opened on this one when there is one (GP-120: the retired `crews` tab opened My settings).
    const person = resourceKind === 'organization_user';
    const company = !person && (resourceKind.includes('connection') || resourceKind.includes('organization'));
    const settingsView = person ? 'users' : company ? 'subcontractors' : 'groups';
    const settingsEntity = resourceId ? `${person ? 'user' : company ? 'company' : 'group'}:${resourceId}` : '';
    const resourceName = clean(resource?.name || resource?.display_name || resource?.label || 'crew');
    openEmbeddedSettingsModal({
      modalId:'schedule-crew-settings',
      source:'scheduling-crew-settings-modal',
      label:(globalThis.PlatformLanguage?.htmlText("scheduling","m_4fb8b80d0a5d90","Crew settings") ?? "Crew settings"),
      headHtml:`<h3>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_772109319abfee","Crew Settings") ?? "Crew Settings")}</h3><div class="dash-sub">${((v0) => globalThis.PlatformLanguage?.htmlText("scheduling","m_f6886ec5b464b4",`Editing ${v0} without leaving Production Routing`,{v0}) ?? `Editing ${v0} without leaving Production Routing`)(escapeHtml(resourceName))}</div>`,
      loadingHtml:(globalThis.PlatformLanguage?.htmlText("scheduling","m_7a62a2885f694e"," Loading crew settings...") ?? " Loading crew settings..."),
      unavailableHtml:(globalThis.PlatformLanguage?.htmlText("scheduling","m_76aa8eafe399cb","Crew settings are unavailable.") ?? "Crew settings are unavailable."),
      failText:'Could not load crew settings.',
      params:{ embedded:true, settingsTab:'people', settingsView, settingsEntity },
      entityWindow:!!settingsEntity
    });
  }
  /* GP-91: the gear beside the view switch opens Settings › Scheduling (appointment types first) here, in the same
   * embedded Settings the crew window uses; closing it reloads the appointment types the event editor offers. */
  function canOpenSchedulingSettings(){
    return !crewMode && window.Portal?.util?.hasPerm?.('manage_company_settings') === true && typeof window.FirstMateEmbeddableApps?.mount === 'function' && typeof window.AppChrome?.settingsModal === 'function';
  }
  function openSchedulingSettings(){
    // GP-617: the shared settings window every app's gear opens (AppChrome.settingsModal). GP-603: no header of its
    // own; Settings draws the title and the tabs in its bar, and the X sits at the end of it.
    window.AppChrome.settingsModal({
      id:'schedule-scheduling-settings',
      source:'scheduling-settings-modal',
      title:(globalThis.PlatformLanguage?.text("scheduling","m_scheduling_settings","Scheduling settings") ?? "Scheduling settings"),
      settingsTab:'scheduling',
      params:{ embedded:true, settingsTab:'scheduling' },
      onClose:() => { void loadAppointmentTypes(true); }
    });
  }
  /* A Settings tab in a window over the schedule (portal.company_settings mounted embedded on one tab). */
  function openEmbeddedSettingsModal({ modalId, source, label, headHtml, loadingHtml, unavailableHtml, failText, params, onClose = null, entityWindow = false }){
    activeCrewSettingsModal?.close?.();
    const back = document.createElement('div');
    back.className = 'dash-modal-backdrop';
    back.dataset.crewSettingsModal = '1';
    back.dataset.settingsModal = modalId;
    const closeHtml = `<button type="button" class="dash-modal-close" data-modal-close aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button>`;
    back.innerHTML = `
      <div class="dash-modal dash-crew-settings-modal" role="dialog" aria-modal="true" aria-label="${label}">
        <div class="dash-modal-head">
          <div>${headHtml}</div>
          ${closeHtml}
        </div>
        <div class="dash-modal-body">
          <div class="dash-crew-settings-host" data-crew-settings-host><div class="dash-crew-settings-loading"><i class="fas fa-spinner fa-spin"></i>${loadingHtml}</div></div>
        </div>
      </div>`;
    const host = back.querySelector('[data-crew-settings-host]');
    let modalHandle = null;
    let appHandle = null;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      modalHandle?.unregister?.();
      modalHandle = null;
      appHandle?.destroy?.();
      appHandle = null;
      back.remove();
      if (activeCrewSettingsModal?.element === back) activeCrewSettingsModal = null;
      window.removeEventListener('fm:people-entity-open', onEntityOpen);
      window.removeEventListener('fm:people-entity-close', onEntityClose);
      onClose?.();
    };
    back.querySelector('[data-modal-close]')?.addEventListener('click', close);
    /* entityWindow (GP-701): the People page is only the way to its entity window (a person, crew or outside company).
       Once that window opens this one steps out of sight, and it closes with the last People window; if none opens
       (no access, or the record is gone) the People page stays here as before. */
    const onEntityOpen = () => {
      if (closed) return;
      back.style.display = 'none';
      modalHandle?.unregister?.();
      modalHandle = null;
    };
    const onEntityClose = () => setTimeout(() => {
      if (!closed && back.style.display === 'none' && !window.FirstMatePeople?.entityModal?.current?.()) close();
    }, 0);
    if (entityWindow) {
      window.addEventListener('fm:people-entity-open', onEntityOpen);
      window.addEventListener('fm:people-entity-close', onEntityClose);
    }
    document.body.appendChild(back);
    activeCrewSettingsModal = { element:back, close };
    modalHandle = window.Portal?.modals?.register?.(back, {
      id:modalId,
      closeOnEscape:true,
      closeOnBackdrop:true,
      onClose:close
    }) || null;
    const runtime = window.FirstMateEmbeddableApps;
    if (!host || typeof runtime?.mount !== 'function') {
      if (host) host.innerHTML = `<div class="dash-crew-settings-loading">${unavailableHtml}</div>`;
      return;
    }
    Promise.resolve(runtime.mount(host, 'portal.company_settings', {
      surface:'portal_tab',
      source,
      chrome:'modal',
      params,
      roots:{ main:host }
    })).then((handle) => {
      if (closed) handle?.destroy?.();
      else appHandle = handle;
    }).catch((error) => {
      if (!closed && host) host.innerHTML = `<div class="dash-crew-settings-loading">${escapeHtml(error?.message || failText)}</div>`;
    });
  }
  function assignmentResourcesForEvent(event){
    if (isMaterialEvent(event)) return [];
    return isProductionEvent(event) ? productionWorkResources(event?.scope_template_id, event) : salesResources(event);
  }
  function currentAssignmentId(event){
    if (isMaterialEvent(event)) return '';
    return workCrewId(event) || clean(event.assigned_user_id || event.assigned_user_ids?.[0] || event.assigned_users?.[0]?.id);
  }
  function assignmentHasConflict(event, resourceId){
    if (isMaterialEvent(event)) return false;
    if (!resourceId || !event?.id) return false;
    const start = eventStart(event);
    const end = eventEnd(event);
    return allEvents.some((other) => {
      if (String(other.id || '') === String(event.id || '')) return false;
      if (isProductionEvent(event) !== isProductionEvent(other)) return false;
      const otherResourceId = currentAssignmentId(other);
      if (String(otherResourceId || '') !== String(resourceId || '')) return false;
      return start < eventEnd(other) && eventStart(other) < end;
    });
  }
  function patchRenderedAssignment(event){
    const id = String(event?.id || '');
    if (!id || !rootEl) return;
    const names = isProductionEvent(event) ? workAssigneeNames(event) : [];
    const label = names.length > 1 ? `${names[0]} +${names.length - 1}` : (currentAssignmentId(event) ? (workCrewName(event) || assignedLabel(event)) : 'Unassigned');
    rootEl.querySelectorAll('[data-prs-event-id]').forEach((chip) => {
      if (String(chip.dataset.prsEventId || '') !== id) return;
      const assignee = chip.querySelector('[data-prs-assignee]');
      if (!assignee) return;
      assignee.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_2fb2912cfc8c43",`Assign ${v0}`,{v0}) ?? `Assign ${v0}`)(label));
      const text = assignee.querySelector('span');
      if (text) text.textContent = label;
      assignee.classList.toggle('waiting', label === 'Unassigned');
      chip.classList.toggle('awaiting-crew', label === 'Unassigned');
    });
  }
  /* The people on an item as { id, name }. */
  function eventAssignedPeople(event = {}){
    const listed = Array.isArray(event.assigned_users) && event.assigned_users.length && !(Array.isArray(event.assigned_user_ids) && event.assigned_user_ids.length)
      ? event.assigned_users.map((user) => ({ id:clean(user?.id), name:clean(user?.name || user?.email) || userDisplayName(user?.id) }))
      : editorAssignmentUserList(event);
    return listed.filter((user, index) => user.id && listed.findIndex((other) => other.id === user.id) === index);
  }
  /* Every crew and person on an item (ids) — the pill's picker marks them all. */
  function eventAssigneeIds(event = {}){
    return [...new Set([...eventCrewRefs(event).map((ref) => ref.id), ...eventAssignedPeople(event).map((user) => user.id)].filter(Boolean))];
  }
  async function saveAssignment(event, resourceId = ''){
    return saveAssignmentChange(event, resourceId);
  }
  // options.toggle: add/remove this one crew or person and keep the others
  // (the picker of an item with several assignees); otherwise the pick
  // replaces the whole assignment.
  async function saveAssignmentChange(event, resourceId = '', options = {}){
    const Scheduling = window.PlatformScheduling;
    if (!event?.id || isMaterialEvent(event)) return;
    closeAssignmentMenu();
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    const floating = event?.floating_event === true || String(event?.id || '').startsWith('floating_');
    // Work from the stored item, not the chip's decorated copy.
    const known = floating
      ? (floatingEvents.find((item) => String(item.id || '') === String(event.id || '')) || event)
      : (allEvents.find((item) => String(item.id || '') === String(event.id || '')) || event);
    const project = eventProject(known);
    // An assignee that is on the item but not in the pickable list (e.g. a
    // crew outside this scope) can still be removed.
    const onItem = options.toggle === true ? (eventCrewRefs(known).find((ref) => ref.id === clean(resourceId))
      || eventAssignedPeople(known).map((user) => ({ ...user, subject_type:'organization_user' })).find((user) => user.id === clean(resourceId))) : null;
    const resource = assignmentResourcesForEvent(known).find((item) => String(item.id || '') === String(resourceId || ''))
      || (onItem ? { ...onItem, resource_kind:onItem.subject_type || onItem.kind } : null);
    const userSubject = clean(resource?.subject_type || resource?.resource_kind) === 'organization_user';
    const toggle = options.toggle === true && !!resource;
    if (options.toggle === true && !resource) return;
    let toggledOff = false;
    // Toggling one assignee of a multi-assignee item keeps every other crew
    // and person; the result is written as the explicit set.
    const toggledAssignmentFor = (base = {}) => {
      const id = clean(resource.id);
      let crews = eventCrewRefs(base);
      let people = eventAssignedPeople(base);
      if (userSubject) {
        toggledOff = people.some((user) => user.id === id);
        people = toggledOff ? people.filter((user) => user.id !== id) : [...people, { id, name:clean(resource.name || resource.email || id) }];
      } else {
        toggledOff = crews.some((crew) => crew.id === id);
        crews = toggledOff ? crews.filter((crew) => crew.id !== id) : [...crews, { id, name:clean(resource.name), kind:clean(resource.resource_kind || resource.subject_type) || 'resource_group' }];
      }
      return {
        ...(userSubject ? withScheduleHistory(base, toggledOff ? 'unassigned' : 'assigned') : base),
        ...assigneeSetPatch(base, crews, people),
        updated_at: new Date().toISOString()
      };
    };
    // The picked assignee replaces the whole assignment (every crew and
    // person), written as an explicit set so no old crew reference lingers.
    const assignmentFor = (base = {}) => toggle ? toggledAssignmentFor(base) : ({
      ...(userSubject ? withScheduleHistory(base, resource ? 'assigned' : 'unassigned') : base),
      ...assigneeSetPatch(
        base,
        resource && !userSubject ? [{ id:clean(resource.id), name:clean(resource.name), kind:clean(resource.resource_kind || resource.subject_type) || 'resource_group' }] : [],
        resource && userSubject ? [{ id:clean(resource.id), name:clean(resource.name || resource.email || resource.id) }] : []
      ),
      ...(resource && userSubject ? { assigned_users:[{ id:clean(resource.id), name:clean(resource.name || resource.email || resource.id), role_ids:resource.role_ids || resource.roles || resource.user?.roles || [] }] } : {}),
      assignee_label: resource?.name || 'Unassigned',
      updated_at: new Date().toISOString()
    });
    if (!floating && (!Scheduling || !project?.id)) return;
    const next = assignmentFor(known);
    if (floating) updateFloatingEvent(next);
    else {
      allEvents = allEvents.map((item) => String(item.id || '') === String(known.id || '') ? { ...item, ...next } : item);
      events = visibleEvents();
    }
    patchRenderedAssignment(next);
    const revert = () => {
      if (floating) floatingEvents = [known, ...floatingEvents.filter((item) => String(item.id || '') !== String(known.id || ''))];
      else {
        allEvents = allEvents.map((item) => String(item.id || '') === String(known.id || '') ? known : item);
        events = visibleEvents();
      }
      patchRenderedAssignment(event);
    };
    try {
      // Re-read first: only the assignment is written, on top of whatever is
      // stored now; an assignment changed elsewhere refuses the save.
      const check = await checkStoredScheduleEvent(known, ['assignment']);
      if (check.conflict) throw staleScheduleError();
      const payload = check.fresh ? assignmentFor(floating ? decorateFloatingEvent(check.fresh) : check.fresh) : next;
      let conflictNote = '';
      if (floating) {
        const saved = await persistFloatingEvent(updateFloatingEvent(payload));
        updateFloatingEvent({ ...payload, ...(saved || {}) });
      } else {
        const saved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(payload), schedulingConfig);
        updateLocalCalendarEvent(known.id, saved?.event || payload);
        events = visibleEvents();
        conflictNote = assigneeConflictNote(saved);
      }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_2926f24620d13c","Assignment updated") ?? "Assignment updated"), `${toggle ? `${resource.name} ${toggledOff ? 'was removed' : 'was added'}.` : (resource ? `${resource.name} is assigned.` : 'The item is unassigned.')}${conflictNote}`, !conflictNote);
    } catch (error) {
      revert();
      if (isStaleSaveError(error)) {
        await reloadAfterStaleChange(error);
        return;
      }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_d916f201614a78","Assignment failed") ?? "Assignment failed"), scheduleSaveErrorMessage(error, 'Could not update the assignment.'), false);
    }
  }
  function closeAssignmentMenu(){
    assignmentMenuEventId = '';
    if (assignmentMenuDocHandler) {
      assignmentMenuDocHandler();
      assignmentMenuDocHandler = null;
    }
    document.querySelectorAll('.dash-assignee-popover').forEach((node) => node.remove());
  }
  // onSelect lets an unsaved placement draft pick its assignee without saving.
  function openAssignmentMenu(event, anchor, onSelect = null){
    if (!event?.id || !anchor) return;
    if (assignmentMenuEventId && String(assignmentMenuEventId) === String(event.id || '') && document.querySelector('.dash-assignee-popover')) {
      closeAssignmentMenu();
      return;
    }
    closeAssignmentMenu();
    // A chip keeps the copy it was rendered with; an earlier pick from this
    // menu already changed the stored item, so read the assignment from it.
    if (typeof onSelect !== 'function') {
      const eventId = String(event.id || '');
      const stored = (event.floating_event === true || eventId.startsWith('floating_') ? floatingEvents : allEvents).find((item) => String(item.id || '') === eventId);
      if (stored) event = { ...event, ...stored };
    }
    assignmentMenuEventId = String(event.id || '');
    const currentId = currentAssignmentId(event);
    // Work items list crews first, other items people first; each group
    // alphabetical (same order as the editor's Add menu).
    const crewsFirst = isProductionEvent(event);
    const isPerson = (resource) => clean(resource.subject_type || resource.resource_kind) === 'organization_user';
    const resources = assignmentResourcesForEvent(event).slice()
      .sort((a, b) => ((isPerson(a) === crewsFirst ? 1 : 0) - (isPerson(b) === crewsFirst ? 1 : 0)) || clean(a.name).localeCompare(clean(b.name), undefined, { sensitivity:'base' }));
    const rect = anchor.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'dash-assignee-popover';
    menu.style.left = `${Math.min(window.innerWidth - 236, Math.max(8, rect.left))}px`;
    menu.style.top = `${Math.max(8, rect.bottom + 8)}px`;
    menu.style.maxHeight = `${Math.max(72, window.innerHeight - rect.bottom - 16)}px`;
    // The chip's hover tooltip would sit over the menu.
    window.PlatformUI?.hideTooltip?.();
    // An item with several crews/people shows every one of them selected;
    // a pick adds or removes that one and keeps the rest.
    const assignedIds = typeof onSelect === 'function' || isMaterialEvent(event) ? [] : eventAssigneeIds(event);
    const multi = assignedIds.length > 1;
    const option = (id, label) => {
      const conflict = assignmentHasConflict(event, id);
      const selected = multi ? assignedIds.includes(String(id || '')) : String(currentId || '') === String(id || '');
      const checkable = multi && id;
      return `<button type="button" class="dash-assignee-option ${selected ? 'active' : ''} ${conflict ? 'warn' : ''}" data-assign-resource="${escapeHtml(id || '')}"${checkable ? ` role="menuitemcheckbox" aria-checked="${selected ? 'true' : 'false'}"` : ''}>
        ${checkable ? `<i class="${selected ? 'fas fa-square-check' : 'far fa-square'} dash-assignee-check" aria-hidden="true"></i>` : ''}<span>${escapeHtml(label)}</span>${conflict ? ("<i class=\"fas fa-triangle-exclamation\" title=\"" + (globalThis.PlatformLanguage?.htmlText("scheduling","m_ba1a70707ee55c","Potential conflict") ?? "Potential conflict") + "\"></i>") : ''}
      </button>`;
    };
    const multiHead = multi ? `<div class="dash-assignee-head">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_assignee_toggle_hint","Pick to add or remove") ?? "Pick to add or remove")}</div>` : '';
    const offList = multi
      ? [...eventCrewRefs(event), ...eventAssignedPeople(event)].filter((item) => !resources.some((resource) => String(resource.id || '') === item.id))
      : [];
    menu.innerHTML = `${multiHead}${option('', multi ? 'Unassign all' : 'Unassigned')}${offList.map((item) => option(item.id, item.name || item.id)).join('')}${resources.map((resource) => option(resource.id, resource.name)).join('')}`;
    menu.querySelectorAll('[data-assign-resource]').forEach((btn) => btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
      if (typeof onSelect === 'function') {
        closeAssignmentMenu();
        onSelect(resources.find((resource) => String(resource.id || '') === String(btn.dataset.assignResource || '')) || null);
        return;
      }
      saveAssignmentChange(event, btn.dataset.assignResource || '', { toggle:multi && !!btn.dataset.assignResource });
    }));
    document.body.appendChild(menu);
    // Open upward when the list doesn't fit below the chip and there is
    // more room above (bottom-row chips).
    // Upward it stops at the top of Scheduling, never under the app's top bar.
    const topLimit = Math.max(8, Math.round(rootEl?.getBoundingClientRect?.().top || 0) + 4);
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 8 - topLimit;
    const contentHeight = menu.scrollHeight;
    if (contentHeight > spaceBelow && spaceAbove > spaceBelow) {
      const height = Math.min(contentHeight, spaceAbove);
      menu.style.maxHeight = `${Math.max(72, spaceAbove)}px`;
      menu.style.top = `${Math.max(topLimit, rect.top - 8 - height)}px`;
      menu.classList.add('above');
    }
    setTimeout(() => {
      assignmentMenuDocHandler = bindOutsidePointerDismiss(menu, closeAssignmentMenu, [anchor]);
    }, 0);
  }
  // Sharing an event with the customer only means something with a customer
  // portal; fails closed until the organization's capabilities say it is on.
  function customerPortalOn(){
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    return capabilities?.can?.('platform.customer_portal') === true;
  }
  /* --- Equipment on events (equipment.scheduling capability) ------------- */
  function equipmentSchedulingOn(){
    const has = window.Portal?.appFlags?.has || window.PlatformAPI?.appFlags?.has;
    return typeof has === 'function' && has('apps', 'equipment') === true && has('equipment', 'scheduling') === true;
  }
  // A missing crew, salesperson or required person is said on the Assigned
  // row as a red pill, not as a row of its own (GP-524). One that offers a
  // setup (nobody of that kind exists yet) stays in the alert with its button.
  const ASSIGNEE_PILL_WARNINGS = ['crew_unassigned', 'salesperson_unassigned', 'assignment_unassigned'];
  function assigneePillWarning(event = {}){
    return requirementWarningsForEvent(event).find((warning) => ASSIGNEE_PILL_WARNINGS.includes(warning?.code) && !warning.setup) || null;
  }
  function assigneePillLabel(warning){
    if (warning?.code === 'crew_unassigned') return globalThis.PlatformLanguage?.text("scheduling","m_c770b54361b506","Crew not assigned") ?? "Crew not assigned";
    if (warning?.code === 'salesperson_unassigned') return globalThis.PlatformLanguage?.text("scheduling","m_a334ca06e1243a","Salesperson not assigned") ?? "Salesperson not assigned";
    return globalThis.PlatformLanguage?.text("scheduling","m_489747e3974c8a","Person or team not assigned") ?? "Person or team not assigned";
  }
  function requirementAlertHtml(event = {}, options = {}){
    const folded = options.assigneeShown ? assigneePillWarning(event) : null;
    const warnings = requirementWarningsForEvent(event).filter((warning) => !(folded && warning?.code === folded.code && !warning.setup));
    if (!warnings.length) return '';
    // A warning names the setup that fixes it (`setup`): crews and subcontractors, or salespeople (GP-144).
    const setupButton = (warning) => warning?.setup === SALES_TEAM_SETUP_GUIDE
      ? ` <button type="button" class="dash-event-teams-setup" data-event-sales-setup>${escapeHtml('Set up')}</button>`
      : warning?.setup ? ` <button type="button" class="dash-event-teams-setup" data-event-teams-setup>${escapeHtml('Set up')}</button>` : '';
    // The triangle marks it: one line each, no bullets (GP-144).
    return `<div class="dash-event-requirement-alert" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><div class="dash-event-requirement-lines">${warnings.map((warning) => `<p>${escapeHtml(warning.label || warning)}${setupButton(warning)}</p>`).join('')}</div></div>`;
  }
  function eventEquipRefs(event = {}){
    return window.PlatformScheduling?.eventEquipment?.(event) || [];
  }
  /* Equipment held for part of an item: the items under it that carry
   * equipment, each with its own start and end. */
  function equipmentPartItems(parent = {}){
    const id = String(parent?.id || '');
    if (!id) return [];
    return (window.PlatformScheduling?.eventChildren?.(projectScheduleItems(parent.project_id), id) || [])
      .filter((child) => eventEquipRefs(child).length && !['cancelled', 'canceled'].includes(clean(child.status).toLowerCase()))
      .sort((a, b) => (eventStart(a)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (eventStart(b)?.getTime() ?? Number.MAX_SAFE_INTEGER));
  }
  function equipmentRefLabel(ref = {}){
    return clean(ref.name) || clean(equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name) || clean(ref.id);
  }
  /* Hold one unit for only part of an item: the unit comes off the item and
   * goes onto a new item under it that starts with the parent's range (the
   * user then drags or resizes it). The parent is saved first so the unit is
   * never booked twice at once. */
  async function addEquipmentPartItem(parentId = '', unitId = ''){
    const Scheduling = window.PlatformScheduling;
    const parent = allEvents.find((item) => String(item.id || '') === String(parentId || ''));
    const project = eventProject(parent || {});
    const id = clean(unitId);
    if (!Scheduling?.createProjectEvent || !parent || !project?.id || !id) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    const editing = eventEditorContext()?.event || parent;
    const ref = eventEquipRefs(editing).find((item) => item.kind === 'equipment_unit' && clean(item.id) === id)
      || eventEquipRefs(parent).find((item) => item.kind === 'equipment_unit' && clean(item.id) === id);
    if (!ref) return;
    const name = equipmentRefLabel(ref);
    const withoutUnit = (event) => (Array.isArray(event.resource_refs) ? event.resource_refs : []).filter((item) => !(clean(item?.kind) === 'equipment_unit' && clean(item?.id) === id));
    const heldByParent = eventEquipRefs(parent).some((item) => item.kind === 'equipment_unit' && clean(item.id) === id);
    const scheduled = eventIsScheduled(parent);
    const child = {
      ...Scheduling.createProjectEvent(project, 'project_work', {
        title:name,
        title_is_custom:true,
        parent_event_id:parent.id,
        resource_refs:[{ kind:'equipment_unit', id, name, role:'equipment' }],
        status:scheduled ? 'scheduled' : 'unscheduled',
        ...(scheduled ? { start:eventStart(parent), end:eventEnd(parent) } : {}),
        all_day:parent.all_day === true,
        schedule_granularity:parent.schedule_granularity || (parent.all_day === true ? 'date' : 'time'),
        scope_template_id:parent.scope_template_id
      }, schedulingConfig),
      schedule_item_kind:'equipment'
    };
    let parentSaved = null;
    try {
      if (heldByParent) {
        parentSaved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...parent, resource_refs:withoutUnit(parent), updated_at:new Date().toISOString() }), schedulingConfig);
        updateLocalCalendarEvent(parent.id, parentSaved?.event || { resource_refs:withoutUnit(parent) });
      }
      const saved = await Scheduling.saveProjectEvent(orgId(), parentSaved?.project?.id ? parentSaved.project : project, child, schedulingConfig);
      // The editor's unsaved copy lets go of the unit as well.
      if (eventEditorDraft && String(eventEditorDraft.id || '') === String(parent.id || '') && Array.isArray(eventEditorDraft.patch?.resource_refs)) {
        eventEditorDraft = { ...eventEditorDraft, patch:{ ...eventEditorDraft.patch, resource_refs:withoutUnit(eventEditorDraft.patch) } };
      }
      await loadData({ force:true });
      const conflicts = Array.isArray(saved?.equipment_conflicts) ? saved.equipment_conflicts : [];
      const note = `${conflicts.length ? ` ${clean(conflicts[0]?.message) || 'This equipment is booked elsewhere in that window.'}` : ''}${assigneeConflictNote(saved)}`;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_26d9e056b279d8","Equipment item added") ?? "Equipment item added"), ((v0,v1,v2,v3) => globalThis.PlatformLanguage?.text("scheduling","m_d7659962c79d05",`${v0} is now its own item under “${v1}”${v2}${v3}`,{v0,v1,v2,v3}) ?? `${v0} is now its own item under “${v1}”${v2}${v3}`)(name,clean(parent.title) || 'this item',scheduled ? ', covering the same time. Drag or resize it to the part it is needed for.' : '. It gets a time when this item is scheduled.',note), !note);
    } catch (error) {
      // The unit goes back on the item when its own item could not be made.
      if (parentSaved) {
        try {
          const restored = await Scheduling.saveProjectEvent(orgId(), parentSaved.project?.id ? parentSaved.project : project, projectEventSavePayload({ ...(parentSaved.event || parent), resource_refs:parent.resource_refs, updated_at:new Date().toISOString() }), schedulingConfig);
          updateLocalCalendarEvent(parent.id, restored?.event || { resource_refs:parent.resource_refs });
        } catch (restoreError) {}
      }
      await loadData({ force:true }).catch(() => null);
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_9b1cfa178d2fa4","Equipment update failed") ?? "Equipment update failed"), scheduleSaveErrorMessage(error, 'Could not add the equipment item.'), false);
    }
    if (document.querySelector('.dash-event-popover')?.dataset.eventId === String(parent.id || '')) renderEventDraftPopover(editorAnchorFor(parent.id));
  }
  /* Why a unit is taken during the event: "Reserved until …", "In
   * maintenance until …", or a generic booking note. */
  function equipmentUnitBookingNote(event, unitId){
    const Scheduling = window.PlatformScheduling;
    const generic = (globalThis.PlatformLanguage?.text("scheduling","m_c71ee644be52a3","Booked elsewhere in this window") ?? "Booked elsewhere in this window");
    if (!Scheduling?.availabilityForEquipment || !eventStart(event)) return generic;
    const availability = Scheduling.availabilityForEquipment({
      units: equipmentUnits.filter((unit) => clean(unit.id) === clean(unitId)),
      events: [...allEvents, ...floatingEvents.filter((item) => (isVehicleBooking(item) ? eventIsScheduled(item) : !floatingEventIsDisposableDraft(item)))],
      start: eventStart(event),
      end: eventEnd(event),
      excludeEventId: clean(event.id)
    });
    const bookings = availability.units[0]?.bookings || [];
    if (!bookings.length) return generic;
    const describe = (booking) => {
      const until = eventEnd(booking);
      const allDay = booking.all_day === true || clean(booking.schedule_granularity) === 'date';
      // An all-day window ends at midnight: name its last day.
      const shown = until && allDay ? new Date(until.getTime() - 1) : until;
      return shown ? shown.toLocaleString([], allDay ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : '';
    };
    const kindOf = (booking) => {
      const kind = eventKind(booking);
      const type = eventTypeId(booking);
      if (kind === 'equipment_maintenance' || type === 'equipment_maintenance') return 'maintenance';
      if (['equipment_reservation', 'equipment_booking'].includes(kind) || ['equipment_reservation', 'equipment_booking'].includes(type) || isVehicleBooking(booking)) return 'reserved';
      return 'booked';
    };
    const booking = bookings.find((item) => kindOf(item) === 'maintenance') || bookings.find((item) => kindOf(item) === 'reserved') || bookings[0];
    const until = describe(booking);
    const kind = kindOf(booking);
    if (kind === 'maintenance') return until ? `In maintenance until ${until}` : 'In maintenance';
    // Another crew's vehicle booking names that crew.
    if (isVehicleBooking(booking)) {
      const crew = clean(booking.vehicle_crew_name) || clean(workforceResources.find((resource) => clean(resource.id) === clean(booking.vehicle_crew_id))?.name);
      if (crew) return until ? `Booked by ${crew} until ${until}` : `Booked by ${crew}`;
    }
    if (kind === 'reserved') return until ? `Reserved until ${until}` : 'Reserved';
    const title = clean(booking.title);
    return title ? `Booked: ${title}${until ? ` (until ${until})` : ''}` : generic;
  }
  function equipmentUnitConflict(event, unitId){
    const Scheduling = window.PlatformScheduling;
    if (!Scheduling?.availabilityForEquipment || !eventStart(event)) return false;
    // Company calendar items (equipment reservations, maintenance windows,
    // vehicle bookings) hold units too, not only project events.
    const availability = Scheduling.availabilityForEquipment({
      units: equipmentUnits.filter((unit) => clean(unit.id) === clean(unitId)),
      // Saved vehicle bookings always hold their unit (older ones were stored
      // with a leftover draft flag).
      events: [...allEvents, ...floatingEvents.filter((item) => (isVehicleBooking(item) ? eventIsScheduled(item) : !floatingEventIsDisposableDraft(item)))],
      start: eventStart(event),
      end: eventEnd(event),
      excludeEventId: clean(event.id)
    });
    // Only real bookings count here; a unit's down/retired state is judged
    // against the event's own window by equipmentDownDetail().
    return availability.units.some((unit) => Array.isArray(unit.bookings) ? unit.bookings.length > 0 : !unit.available);
  }
  async function saveEventEquipment(event, nextRefs){
    const Scheduling = window.PlatformScheduling;
    const project = eventProject(event);
    if (!Scheduling || !project?.id || !event?.id) return;
    const otherRefs = (Array.isArray(event.resource_refs) ? event.resource_refs : [])
      .filter((ref) => !['equipment_unit', 'equipment_type'].includes(clean(ref?.kind)));
    const next = { ...event, resource_refs: [...otherRefs, ...nextRefs], updated_at: new Date().toISOString() };
    allEvents = allEvents.map((item) => String(item.id || '') === String(event.id || '') ? { ...item, ...next } : item);
    events = visibleEvents();
    try {
      const saved = await Scheduling.saveProjectEvent(orgId(), project, next, schedulingConfig);
      const conflicts = Array.isArray(saved?.equipment_conflicts) ? saved.equipment_conflicts : [];
      if (conflicts.length) showToast((globalThis.PlatformLanguage?.text("scheduling","m_7ccde50eeb747e","Equipment conflict") ?? "Equipment conflict"), conflicts[0]?.message || 'This equipment is booked elsewhere in that window.', false);
      else showToast((globalThis.PlatformLanguage?.text("scheduling","m_317eee5dd93496","Equipment updated") ?? "Equipment updated"), (globalThis.PlatformLanguage?.text("scheduling","m_2b01dd410f8b30","The equipment assignment is saved.") ?? "The equipment assignment is saved."), true);
    } catch (error) {
      allEvents = allEvents.map((item) => String(item.id || '') === String(event.id || '') ? { ...item, ...event } : item);
      events = visibleEvents();
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_9b1cfa178d2fa4","Equipment update failed") ?? "Equipment update failed"), error?.message || 'Could not update the equipment assignment.', false);
    }
    render();
    setTimeout(() => renderEventDraftPopover(editorAnchorFor(event.id)), 0);
  }
  function equipmentUnitDown(unit){
    return ['down', 'retired'].includes(clean(unit?.status).toLowerCase());
  }
  function equipmentTypeLabel(unit = {}, type = null){
    const typeId = clean(unit?.type_id);
    const candidates = [type?.name, unit?.type_name].map(clean).filter((value) => value && value !== typeId);
    if (candidates.length) return candidates[0];
    return typeId ? typeId.replace(/^eqt_/, '').replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase()) : 'Equipment';
  }
  /* The unit's known out-of-service windows (maintenance calendar items that
   * reference it), latest first. */
  function equipmentUnitMaintenanceWindows(unit, excludeEventId = ''){
    const id = clean(unit?.id);
    if (!id) return [];
    return floatingEvents
      .filter((item) => !['cancelled', 'canceled'].includes(clean(item.status).toLowerCase()))
      .filter((item) => clean(item.id) !== clean(excludeEventId))
      .filter((item) => isEquipmentWindowEvent(item) && (eventKind(item) === 'equipment_maintenance' || eventTypeId(item) === 'equipment_maintenance'))
      .filter((item) => eventEquipRefs(item).some((ref) => clean(ref.id) === id))
      .map((item) => ({ start:eventStart(item), end:eventEnd(item), title:clean(item.title) }))
      .filter((item) => item.end)
      .sort((a, b) => b.end - a.end);
  }
  function equipmentUnitMaintenanceWindow(unit){
    return equipmentUnitMaintenanceWindows(unit)[0] || null;
  }
  /* Down/retired units for the event's own window. A unit that is down
   * because of a scheduled maintenance window is only out of service during
   * that window: an event entirely before or after it can book the unit
   * (the server checks the windows the same way). The server rejects
   * bookings of an out-of-service unit when the company blocks equipment
   * conflicts, so the picker never offers "Assign anyway" in that mode. */
  function equipmentDownDetail(unit, draft = {}){
    if (!equipmentUnitDown(unit)) return null;
    const retired = clean(unit?.status).toLowerCase() === 'retired';
    // A maintenance item never counts as a booking of its own unit.
    const windows = retired ? [] : equipmentUnitMaintenanceWindows(unit, isEquipmentWindowEvent(draft) ? draft.id : '');
    if (!retired && isEquipmentWindowEvent(draft) && eventEquipRefs(draft).some((ref) => clean(ref.id) === clean(unit?.id)) && !windows.length) return null;
    const eventStartAt = eventStart(draft);
    const eventEndAt = eventEnd(draft) || eventStartAt;
    if (!retired && windows.length && eventStartAt && eventEndAt) {
      const overlapping = windows.find((item) => (item.start || item.end) < eventEndAt && item.end > eventStartAt);
      // Outside every known window the "down" badge does not apply here.
      if (!overlapping) return null;
      const until = overlapping.end.toLocaleDateString([], { month:'short', day:'numeric' });
      return {
        label:((v0) => globalThis.PlatformLanguage?.text("scheduling","m_c0f01c57e4f867",`Down until ${v0}`,{v0}) ?? `Down until ${v0}`)(until),
        reason:`${unit.name || unit.id} is down for service until ${until}, during this event.`,
        blocked:equipmentConflictMode === 'block'
      };
    }
    const maintenance = windows[0] || null;
    const until = maintenance?.end ? maintenance.end.toLocaleDateString([], { month:'short', day:'numeric' }) : '';
    const label = retired ? 'Retired' : (until ? `Down until ${until}` : 'Down for service');
    const reason = retired
      ? `${unit.name || unit.id} is retired and can't be booked.`
      : `${unit.name || unit.id} is down for service${until ? ` until ${until}` : ''}.`;
    return { label, reason, blocked:equipmentConflictMode === 'block' || retired };
  }
  /* Font Awesome class for a unit: its own icon, else its type's, when the
   * loaded icon font has it; otherwise a generic truck / toolbox (an icon the
   * font lacks would leave an empty gap). */
  function equipmentIconClass(unit = null, type = null){
    const unitType = type || (unit ? equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id)) : null);
    const fallback = clean(unitType?.kind || unit?.type_kind).toLowerCase() === 'vehicle' || !unit ? 'fa-truck-pickup' : 'fa-toolbox';
    const candidate = [clean(unit?.icon), clean(unitType?.icon)].find((value) => /^fa-[a-z0-9-]+$/.test(value) && fontIconAvailable(value));
    return candidate || fallback;
  }
  function fontIconAvailable(name = ''){
    const cache = fontIconAvailable.cache || (fontIconAvailable.cache = new Map());
    if (cache.has(name)) return cache.get(name);
    if (!document.body || typeof getComputedStyle !== 'function') return true;
    const probe = (cls) => {
      const node = document.createElement('i');
      node.className = `fas ${cls}`;
      node.setAttribute('aria-hidden', 'true');
      node.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden';
      document.body.appendChild(node);
      const content = getComputedStyle(node, '::before').content;
      node.remove();
      return !!content && !['none', 'normal', '""', "''"].includes(content);
    };
    // Until the icon font's CSS is loaded nothing can be told: keep the icon.
    if (!probe('fa-truck')) return true;
    const available = probe(name);
    cache.set(name, available);
    return available;
  }
  // Equipment's head matches Assigned: the label, then the units on the
  // same line (scrolling sideways), or "No equipment" when nothing is on the
  // event (GP-524). Its own dropdown opens the equipment details (type
  // requirements, holding a unit for part of the item): there is no editor-
  // wide "advanced" button (GP-546).
  function eventEquipmentHeadHtml(chips, detailsToggleHtml = ''){
    return `<div class="dash-event-equipment-head"><strong class="dash-event-section-label">${clean(globalThis.PlatformLanguage?.htmlText("scheduling","m_00ec8ace19ba71"," Equipment") ?? " Equipment")}</strong>${chips ? `<div class="dash-event-equipment-chips">${chips}</div>` : `<span class="dash-event-equipment-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_e97309f102e999","No equipment on this event.") ?? "No equipment on this event.")}</span>`}${detailsToggleHtml}</div>`;
  }
  function eventEquipmentSectionHtml(ctx, draft, project){
    if (!equipmentSchedulingOn()) return '';
    const refs = eventEquipRefs(draft);
    const assignedIds = new Set(refs.map((ref) => clean(ref.id)));
    // A vehicle booking, reservation or maintenance window is about its own
    // unit: that unit can't be removed or swapped here (a booking with no
    // vehicle would look booked while freeing the truck). Book another
    // vehicle from the Vehicles bank / lane instead.
    const ownUnitWindow = isEquipmentWindowEvent(draft);
    const options = ownUnitWindow ? [] : equipmentUnits.filter((unit) => !assignedIds.has(clean(unit.id)));
    const chips = refs.map((ref) => {
      const unit = equipmentUnits.find((item) => clean(item.id) === clean(ref.id)) || null;
      const conflicted = ref.kind === 'equipment_unit' && equipmentUnitConflict(draft, ref.id);
      const downDetail = equipmentDownDetail(unit, draft);
      const type = unit ? equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id)) : null;
      return `<span class="dash-event-equipment-chip ${String(downDetail ? 'down' : conflicted ? 'warn' : '')}" ${downDetail ? `title="${escapeHtml(downDetail.reason)}"` : ''}>
        <i class="fas ${String(escapeHtml(equipmentIconClass(unit, type)))}"></i>
        <span class="dash-equipment-name">${String(escapeHtml(ref.name || unit?.name || ref.id))}</span>${downDetail ? `<small>${escapeHtml(downDetail.label)}</small>` : ''}
        ${String(conflicted ? `<i class="fas fa-triangle-exclamation" title="${escapeHtml(equipmentUnitBookingNote(draft, ref.id))}"></i>` : '')}
        ${ownUnitWindow ? '' : `<button type="button" data-event-equipment-remove="${String(escapeHtml(ref.id))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_e6c8bec001e544","Remove equipment") ?? "Remove equipment")}"><i class="fas fa-xmark"></i></button>`}
      </span>`;
    }).join('');
    if (ownUnitWindow) {
      const note = isVehicleBooking(draft)
        ? 'This booking is for this vehicle. To use a different vehicle, delete this booking and book the other one from the Vehicles bank in Routing.'
        : 'This window is for this unit. To cover another unit, create a separate window for it.';
      return `<div class="dash-event-equipment" data-event-equipment>
      ${eventEquipmentHeadHtml(chips)}
      <div class="dash-event-advanced-note" data-event-equipment-locked>${escapeHtml(note)}</div>
    </div>`;
    }
    // Equipment on an item is held for the whole item. To hold a unit for
    // part of the time it gets an item of its own under this one. Only an
    // item already stored on a project can have items under it.
    const partParent = ctx?.kind !== 'floating' && ctx?.editorOnly === true && project?.id
      ? allEvents.find((item) => String(item.id || '') === String(draft.id || '')) || null
      : null;
    const allocationsHtml = eventEquipmentDetailsOpen ? refs.filter((ref) => ref.kind === 'equipment_unit').map((ref) => `<div class="dash-event-equipment-allocation" data-event-equipment-allocation="${escapeHtml(ref.id)}"><strong>${escapeHtml(equipmentRefLabel(ref))}</strong><span class="dash-event-advanced-note">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_4270355cef79db","Held for the whole item.") ?? "Held for the whole item.")}</span>${partParent ? `<button type="button" class="dash-event-equipment-add" data-event-equipment-part="${escapeHtml(ref.id)}"><i class="fas fa-plus" aria-hidden="true"></i>Add for part of this item</button>` : ''}</div>`).join('') : '';
    const partItemsHtml = (partParent ? equipmentPartItems(partParent) : []).map((child) => {
      const names = eventEquipRefs(child).map(equipmentRefLabel).filter(Boolean).join(', ');
      const when = eventIsScheduled(child) ? formatEventDraftTime(child) : (globalThis.PlatformLanguage?.text("scheduling","m_2b7432531aba4c","Unscheduled") ?? "Unscheduled");
      return `<div class="dash-event-equipment-allocation" data-event-equipment-part-item="${escapeHtml(child.id)}"><strong>${escapeHtml(names)}</strong><button type="button" class="dash-event-equipment-add" data-event-equipment-part-open="${escapeHtml(child.id)}" aria-label="${escapeHtml(`${names}: ${when}. Open this item.`)}"><i class="fas fa-clock" aria-hidden="true"></i>${escapeHtml(when)}</button></div>`;
    }).join('');
    const requirements = Array.isArray(draft.resource_requirements) ? draft.resource_requirements : [];
    const requirementsHtml = eventEquipmentDetailsOpen ? requirements.map((requirement) => {
      const typeId = clean(requirement?.equipment_type_id);
      const needed = Math.max(1, Number(requirement?.quantity || 1));
      const fulfilledCount = refs.reduce((count, ref) => {
        if (ref.kind === 'equipment_type') return clean(ref.id) === typeId ? count + Math.max(1, Number(ref.quantity || 1)) : count;
        const unit = equipmentUnits.find((item) => clean(item.id) === clean(ref.id));
        return clean(unit?.type_id) === typeId ? count + 1 : count;
      }, 0);
      const fulfilled = !!typeId && fulfilledCount >= needed;
      return `<span class="dash-event-equipment-chip ${String(fulfilled ? '' : 'warn')}" title="${String(fulfilled ? 'Requirement fulfilled' : `${fulfilledCount} of ${needed} assigned`)}">
        <i class="fas ${String(fulfilled ? 'fa-circle-check' : 'fa-circle-exclamation')}"></i>
        <span>${String(escapeHtml(clean(requirement?.label) || 'Equipment'))}${String(needed > 1 ? ` ×${needed}` : '')}</span>
        <button type="button" data-event-equipment-require-remove="${String(escapeHtml(typeId))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_05c9df91246110","Remove equipment requirement") ?? "Remove equipment requirement")}"><i class="fas fa-xmark"></i></button>
      </span>`;
    }).join('') : '';
    const requirementOptions = equipmentTypes.filter((type) => !requirements.some((requirement) => clean(requirement?.equipment_type_id) === clean(type.id)));
    // The dropdown is offered only when it has something to show.
    const hasDetails = equipmentTypes.length > 0 || requirements.length > 0 || refs.some((ref) => ref.kind === 'equipment_unit') || !!partItemsHtml;
    const detailsLabel = (globalThis.PlatformLanguage?.htmlText("scheduling","m_equipment_details","Equipment details") ?? "Equipment details");
    const detailsToggleHtml = hasDetails ? `<button type="button" class="dash-event-customer-details-toggle dash-event-equipment-details-toggle" data-event-equipment-details aria-expanded="${eventEquipmentDetailsOpen ? 'true' : 'false'}" aria-label="${detailsLabel}" title="${detailsLabel}"><i class="fas fa-chevron-${eventEquipmentDetailsOpen ? 'up' : 'down'}" aria-hidden="true"></i></button>` : '';
    return `<div class="dash-event-equipment" data-event-equipment>
      ${eventEquipmentHeadHtml(chips, detailsToggleHtml)}
      ${String(requirementsHtml ? `<div class="dash-event-equipment-chips dash-event-equipment-requirements">${requirementsHtml}</div>` : '')}
      ${String(allocationsHtml)}
      ${String(partItemsHtml ? `<div class="dash-event-advanced-note" data-event-equipment-parts>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_40bd76c4ba8e58","For part of this item") ?? "For part of this item")}</div>${partItemsHtml}` : '')}
      ${String(options.length ? `<details class="dash-equipment-picker" data-equipment-picker>
        <summary class="dash-event-assign-add" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c637d35dfeb2ed","Add equipment…") ?? "Add equipment…")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c637d35dfeb2ed","Add equipment…") ?? "Add equipment…")}"><i class="fas fa-plus" aria-hidden="true"></i></summary>
        <div class="dash-equipment-options" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_542b8612dae1ec","Equipment to assign") ?? "Equipment to assign")}">${options.map((unit) => {
          const type = equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id));
          const downDetail = equipmentDownDetail(unit, draft);
          const down = !!downDetail;
          const conflicted = !down && equipmentUnitConflict(draft, unit.id);
          // In "block" mode the server rejects these bookings outright, so
          // they are listed (with the reason) but can't be picked.
          const blocked = (down && downDetail.blocked) || (conflicted && equipmentConflictMode === 'block' && type?.allow_double_booking !== true);
          const note = down ? downDetail.label : (conflicted ? equipmentUnitBookingNote(draft, unit.id) : '');
          return `<button type="button" class="dash-equipment-option ${down ? 'down' : ''}" data-event-equipment-add="${escapeHtml(unit.id)}" ${blocked ? `disabled aria-disabled="true" title="${escapeHtml(down ? downDetail.reason : `${note}. This unit can't be booked during this window.`)}"` : ''}><i class="fas ${escapeHtml(equipmentIconClass(unit, type))}" aria-hidden="true"></i><span><strong>${escapeHtml(unit.name || unit.id)}</strong><small>${escapeHtml(equipmentTypeLabel(unit, type))}${note ? ` · ${escapeHtml(note)}` : ''}${blocked ? ' · Unavailable' : ''}</small></span></button>`;
        }).join('')}</div>
        <div class="dash-equipment-confirm" data-equipment-warning hidden role="alert"><p data-equipment-warning-text></p><button type="button" data-equipment-cancel>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" data-equipment-confirm>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_df409d3af8ced4","Assign anyway") ?? "Assign anyway")}</button></div>
      </details>` : '')}
      ${String(eventEquipmentDetailsOpen && requirementOptions.length ? `<div class="dash-event-equipment-require">
          <select class="dash-event-equipment-add" data-event-equipment-require-type><option value="">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_9f3d23d05302f4","Required equipment type…") ?? "Required equipment type…")}</option>${requirementOptions.map((type) => `<option value="${escapeHtml(type.id)}">${escapeHtml(type.name || type.id)}</option>`).join('')}</select>
          <input type="number" min="1" max="99" value="1" data-event-equipment-require-quantity aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_00ee416bc52e89","Required quantity") ?? "Required quantity")}">
          <button type="button" data-event-equipment-require-add aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1794d866e6d945","Add equipment requirement") ?? "Add equipment requirement")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1c69c58f6eed2f","Add requirement") ?? "Add requirement")}"><i class="fas fa-plus"></i></button>
        </div>` : '')}
    </div>`;
  }
  function bindEventEquipmentSection(pop, draft){
    const section = pop.querySelector('[data-event-equipment]');
    if (!section) return;
    section.querySelectorAll('[data-event-equipment-part]').forEach((btn) => btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault();
      btn.disabled = true;
      addEquipmentPartItem((eventEditorContext()?.event || draft).id, btn.dataset.eventEquipmentPart);
    }));
    section.querySelectorAll('[data-event-equipment-part-open]').forEach((btn) => btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault();
      const child = allEvents.find((item) => String(item.id || '') === String(btn.dataset.eventEquipmentPartOpen || ''));
      if (child) openPlacedCalendarEvent(child, { element:editorAnchorFor(child.id) || null });
    }));
    section.querySelectorAll('[data-event-equipment-remove]').forEach((btn) => btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault();
      const id = clean(btn.dataset.eventEquipmentRemove);
      const current = eventEditorContext()?.event || draft;
      applyEditorPatch({ resource_refs:(Array.isArray(current.resource_refs) ? current.resource_refs : []).filter((ref) => !(clean(ref?.kind) === 'equipment_unit' && clean(ref?.id) === id)) });
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    section.querySelectorAll('[data-event-equipment-require-remove]').forEach((btn) => btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault();
      const typeId = clean(btn.dataset.eventEquipmentRequireRemove);
      const current = eventEditorContext()?.event || draft;
      applyEditorPatch({ resource_requirements:(Array.isArray(current.resource_requirements) ? current.resource_requirements : []).filter((item) => clean(item?.equipment_type_id) !== typeId) });
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    const picker = section.querySelector('[data-equipment-picker]');
    // The opened list scrolls into view above the editor's sticky footer (a
    // phone tray's footer is not sticky).
    picker?.addEventListener('toggle', () => {
      if (!picker.open) return;
      requestAnimationFrame(() => {
        const pop = picker.closest('.dash-event-popover');
        if (!pop) return;
        const footer = pop.querySelector('.dash-event-pop-actions');
        const footerHeight = footer && getComputedStyle(footer).position === 'sticky' ? footer.offsetHeight : 0;
        const popRect = pop.getBoundingClientRect();
        const rect = picker.getBoundingClientRect();
        const visibleBottom = popRect.bottom - footerHeight - 8;
        const overflow = rect.bottom - visibleBottom;
        if (overflow > 0) pop.scrollTop += Math.min(overflow, Math.max(0, rect.top - popRect.top - 8));
      });
    });
    const warning = section.querySelector('[data-equipment-warning]');
    let pendingUnit = null;
    let pendingButton = null;
    const resetWarning = () => {
      pendingUnit = null;
      if (warning) warning.hidden = true;
      const options = section.querySelector('.dash-equipment-options');
      if (options) options.hidden = false;
    };
    const assignUnit = (unit) => {
      const id = clean(unit.id);
      const current = eventEditorContext()?.event || draft;
      const otherRefs = (Array.isArray(current.resource_refs) ? current.resource_refs : []).filter((ref) => !(clean(ref?.kind) === 'equipment_unit' && clean(ref?.id) === id));
      applyEditorPatch({ resource_refs: [
        ...otherRefs,
        { kind: 'equipment_unit', id, name: clean(unit.name) || id, role: 'equipment' }
      ] });
      resetWarning();
      setTimeout(() => {
        renderEventDraftPopover(editorAnchorFor(current.id));
        document.querySelector('[data-equipment-picker] summary')?.focus();
      }, 0);
    };
    section.querySelectorAll('[data-event-equipment-add]').forEach((button) => button.addEventListener('click', () => {
      const unit = equipmentUnits.find((item) => clean(item.id) === clean(button.dataset.eventEquipmentAdd));
      if (!unit) return;
      if (!equipmentDownDetail(unit, eventEditorContext()?.event || draft)) return assignUnit(unit);
      pendingUnit = unit;
      pendingButton = button;
      section.querySelector('[data-equipment-warning-text]').textContent = ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_2bec0ed8287112",`${v0} Are you sure you want to assign this equipment to the event?`,{v0}) ?? `${v0} Are you sure you want to assign this equipment to the event?`)(equipmentDownDetail(unit, eventEditorContext()?.event || draft)?.reason || `${unit.name || unit.id} is down.`);
      warning.hidden = false;
      section.querySelector('[data-equipment-cancel]').focus();
      section.querySelector('.dash-equipment-options').hidden = true;
    }));
    section.querySelector('[data-equipment-confirm]')?.addEventListener('click', () => {
      if (pendingUnit) assignUnit(pendingUnit);
    });
    section.querySelector('[data-equipment-cancel]')?.addEventListener('click', () => {
      section.querySelector('.dash-equipment-options').hidden = false;
      pendingButton?.focus();
      resetWarning();
    });
    picker?.addEventListener('toggle', () => { if (!picker.open) resetWarning(); });
    picker?.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      resetWarning();
      picker.open = false;
      picker.querySelector('summary')?.focus();
    });
    picker?.addEventListener('focusout', (event) => {
      if (event.relatedTarget && !picker.contains(event.relatedTarget)) { picker.open = false; resetWarning(); }
    });
    section.querySelector('[data-event-equipment-require-add]')?.addEventListener('click', () => {
      const typeId = clean(section.querySelector('[data-event-equipment-require-type]')?.value);
      if (!typeId) return;
      const quantity = Math.max(1, Math.round(Number(section.querySelector('[data-event-equipment-require-quantity]')?.value || 1)));
      const current = eventEditorContext()?.event || draft;
      const type = equipmentTypes.find((item) => clean(item.id) === typeId);
      const requirements = (Array.isArray(current.resource_requirements) ? current.resource_requirements : []).filter((item) => clean(item?.equipment_type_id) !== typeId);
      applyEditorPatch({ resource_requirements:[...requirements, { kind:'equipment_type', equipment_type_id:typeId, label:clean(type?.name) || typeId, quantity }] });
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    });
  }

  function closeEventDraftPopover(){
    document.querySelector('.dash-event-popover')?.remove();
    if (eventDraftDocHandler) eventDraftDocHandler();
    eventDraftDocHandler = null;
    if (eventDraftKeyHandler) document.removeEventListener('keydown', eventDraftKeyHandler, true);
    eventDraftKeyHandler = null;
  }
  function floatingProjectSnapshot(event = {}){
    return {
      project_id:clean(event.project_id),
      project_title:clean(event.project_title),
      project_address:clean(event.project_address)
    };
  }
  function rememberFloatingProjectAssignment(event = {}){
    if (!event?.id) return;
    eventDraftProjectUndo = { eventId:String(event.id), snapshot:floatingProjectSnapshot(event) };
  }
  function restoreFloatingProjectAssignment(){
    const undo = eventDraftProjectUndo;
    const current = eventEditorContext();
    if (!undo || current?.kind !== 'floating' || String(current.event?.id || '') !== undo.eventId) return false;
    stageEditorEdit(current, undo.snapshot);
    eventDraftProjectUndo = null;
    eventDraftProjectQuery = '';
    if (!editorUsesDraftCopy(current)) render();
    setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.event.id)), 0);
    return true;
  }
  /* A project made with an item's "Create a new project" button is that
   * item's project (GP-111). The project window reports it with
   * fm:project-created once the project is saved (again when its title or
   * address changed, and with discarded:true when it was dropped empty).
   * The item takes it as if it had been picked in the search: an editor open
   * on it shows it to save, otherwise only the project fields are written on
   * top of the stored copy (a new draft is saved as a scheduled item). An
   * item given another project in the meantime is left alone. */
  async function linkCreatedProject(detail = {}){
    const eventId = clean(detail.scheduleEventId);
    const projectId = clean(detail.projectId);
    if (!eventId || !projectId) return;
    const sameItem = (item) => String(item?.id || '') === eventId;
    const known = floatingEvents.find(sameItem);
    if (!known) return;
    const patchFor = (base = {}) => {
      const linked = clean(base.project_id);
      if (detail.discarded === true) return linked === projectId ? { project_id:'', project_title:'', project_address:'' } : null;
      if (linked && linked !== projectId) return null;
      const next = {
        project_id:projectId,
        project_title:clean(detail.title) || (linked ? clean(base.project_title) : ''),
        project_address:clean(detail.address) || (linked ? clean(base.project_address) : '')
      };
      return linked && next.project_title === clean(base.project_title) && next.project_address === clean(base.project_address) ? null : next;
    };
    const editorOpen = !!document.querySelector('.dash-event-popover') && String(eventDraftPopoverId || '') === eventId;
    const disposable = floatingEventIsDisposableDraft(known);
    if (editorOpen || (disposable && detail.discarded === true)) {
      const ctx = baseEventEditorContext();
      const base = editorOpen ? (eventEditorContext()?.event || known) : known;
      const patch = patchFor(base);
      if (!patch) return;
      stageEditorEdit(ctx && sameItem(ctx.event) ? ctx : { kind:'floating', event:known }, patch);
      render();
      if (editorOpen) setTimeout(() => renderEventDraftPopover(editorAnchorFor(eventId)), 0);
      return;
    }
    // Unsaved edits left on the editor's copy must not put the old project back.
    if (eventEditorDraft && String(eventEditorDraft.id || '') === eventId) {
      const pending = patchFor({ ...known, ...eventEditorDraft.patch });
      if (pending) eventEditorDraft = { id:eventId, patch:{ ...eventEditorDraft.patch, ...pending } };
    }
    if (!canEditSchedule()) return;
    let base = known;
    if (!disposable) {
      const check = await checkStoredScheduleEvent(known, ['project_id']);
      if (check.gone) return;
      if (check.fresh) base = decorateFloatingEvent({ ...known, ...check.fresh });
    }
    const patch = patchFor(base);
    if (!patch) return;
    const typeFields = eventTypeId(base) ? {} : { type_id:'custom', event_type_id:'custom', event_type_default_id:'custom' };
    const next = updateFloatingEvent({
      ...base,
      ...patch,
      ...(disposable ? { ...typeFields, title:clean(base.title) || clean(patch.project_title) || eventTypeMeta(eventTypeId(base)).title, __draft:false, __activeDraft:false, status:'scheduled' } : {}),
      updated_at:new Date().toISOString()
    });
    if (disposable && String(eventDraftPopoverId || '') === eventId) eventDraftPopoverId = '';
    render();
    try {
      const saved = await persistFloatingEvent(next);
      updateFloatingEvent({ ...next, ...(saved || {}) });
      render();
      if (patch.project_id) showToast((globalThis.PlatformLanguage?.text("scheduling","m_7142a3b1d07f95","Project linked") ?? "Project linked"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_55919a4199d793",`${v0} is now on ${v1}.`,{v0,v1}) ?? `${v0} is now on ${v1}.`)(clean(next.title) || 'The event',clean(patch.project_title) || 'the new project'), true);
    } catch (error) {
      if (!sameItem(floatingEvents.find(sameItem))) return;
      floatingEvents = [known, ...floatingEvents.filter((item) => !sameItem(item))];
      render();
      if (isStaleSaveError(error)) { await reloadAfterStaleChange(error); return; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_14ae42747fae7c","Project not linked") ?? "Project not linked"), scheduleSaveErrorMessage(error, 'The new project could not be added to this event. Pick it in the event\'s project search.'), false);
    }
  }
  function floatingEventIsDisposableDraft(event = {}){
    return event?.__draft === true || clean(event?.status).toLowerCase() === 'draft';
  }
  function editorUsesDraftCopy(ctx){
    return !!ctx && (ctx.editorOnly === true || (ctx.kind === 'floating' && !floatingEventIsDisposableDraft(ctx.event)));
  }
  /* The editor context with any unsaved edits layered over the stored event. */
  function eventEditorContext(){
    const ctx = baseEventEditorContext();
    if (!ctx || !eventEditorDraft || !editorUsesDraftCopy(ctx)) return ctx;
    if (String(eventEditorDraft.id || '') !== String(ctx.event?.id || '')) return ctx;
    const event = { ...ctx.event, ...eventEditorDraft.patch };
    if (ctx.kind !== 'floating') return { ...ctx, event, dirty:true };
    const project = event.project_id ? (projects.find((item) => String(item.id || '') === String(event.project_id || '')) || {}) : {};
    return { ...ctx, event:decorateFloatingEvent(event), project, dirty:true };
  }
  /* Route an editor edit: persisted events collect it on the draft copy; a
   * brand-new floating draft (discarded on cancel anyway) updates in place so
   * its calendar chip follows the editor. */
  function stageEditorEdit(ctx, patch = {}){
    const id = String(ctx?.event?.id || '');
    if (!id) return;
    if (ctx.kind === 'floating' && !editorUsesDraftCopy(ctx)) {
      updateFloatingEvent({ ...ctx.event, ...patch });
      return;
    }
    const previous = eventEditorDraft && String(eventEditorDraft.id || '') === id ? eventEditorDraft.patch : {};
    eventEditorDraft = { id, patch:{ ...previous, ...patch } };
  }
  // With an id, only that item's pending edits go: a save that finishes after
  // the user already opened another item leaves the new editor alone.
  function discardEventEditorDraft(eventId = ''){
    if (eventId && eventEditorDraft && String(eventEditorDraft.id || '') !== String(eventId)) return;
    eventEditorDraft = null;
  }
  /* True while the editor still shows `eventId` (or nothing at all): only
   * then may a finished save close it and clear its placement. */
  function editorStillShows(eventId = ''){
    const id = String(eventId || '');
    const open = String(eventEditorEventId || eventDraftPopoverId || '');
    return !open || open === id;
  }
  function baseEventEditorContext(){
    const floating = floatingEvents.find((event) => String(event.id || '') === String(eventDraftPopoverId || ''));
    if (floating) return { kind: 'floating', event: floating, project: floating.project_id ? (projects.find((project) => String(project.id || '') === String(floating.project_id || '')) || {}) : {} };
    const selectedEditorEvent = eventEditorEventId
      ? (eventCalendarItems().find((event) => String(event.id || '') === String(eventEditorEventId || ''))
        || allEvents.find((event) => String(event.id || '') === String(eventEditorEventId || '')))
      : null;
    if (selectedEditorEvent) {
      const project = eventProject(selectedEditorEvent || {});
      if (isProductionEvent(selectedEditorEvent) || isProjectSection(selectedEditorEvent)) {
        // Keep the item's own type (sections, custom work types); only
        // untyped production rows read as generic work.
        const typeId = eventTypeId(selectedEditorEvent) || 'project_work';
        return { kind: 'production', editorOnly: true, event: { ...selectedEditorEvent, event_type_default_id: typeId, type_id: typeId }, project };
      }
      if (isMaterialEvent(selectedEditorEvent)) {
        return { kind: 'materials', editorOnly: true, event: selectedEditorEvent, project };
      }
      // Sales appointments, follow-ups and custom project meetings keep their
      // real type so the editor labels them correctly.
      const salesLike = isSalesEvent(selectedEditorEvent) || isSalesFollowUpEvent(selectedEditorEvent);
      const typeId = eventTypeId(selectedEditorEvent) || (salesLike ? eventKind(selectedEditorEvent) : '') || 'sales_appointment';
      return { kind: salesLike ? 'sales' : 'appointment', editorOnly: true, event: { ...selectedEditorEvent, event_type_default_id: typeId, type_id: typeId }, project };
    }
    const placementKind = selectedPlacementKind() || scheduleMode;
    if (placementKind === 'materials') {
      const event = selectedMaterialEvent();
      const project = selectedMaterialProject() || eventProject(event || {});
      // start_at/end_at are rebuilt from start/end so a drag after an
      // editor edit shows the new dates when the editor reopens.
      const draft = draftWithIsoRange(materialScheduleDraft) || (event ? selectedEventCalendarDraft() : null);
      if (event?.id) return { kind: 'materials', event: { ...event, ...(draft || {}) }, project };
    } else if (placementKind === 'production') {
      const event = selectedProductionEvent();
      const project = selectedProductionProject() || eventProject(event || {});
      const draft = draftWithIsoRange(productionScheduleDraft) || (event ? selectedEventCalendarDraft() : null) || { id: '__production_event_draft', title: projectWorkTitle(project), project_id: project?.id || '', project_title: projectTitle(project), project_address: projectAddress(project || {}, {}), description: '' };
      if (project?.id || event?.id) return { kind: 'production', event: { ...draft, event_type_default_id: 'project_work', type_id: 'project_work' }, project };
    } else {
      const event = selectedScheduleEvent();
      const project = eventProject(event || {});
      const draft = event ? selectedEventCalendarDraft() : null;
      if (event?.id) return { kind: 'sales', event: { ...event, ...(draft || {}), event_type_default_id: 'sales_appointment', type_id: 'sales_appointment' }, project };
    }
    return null;
  }
  function editorAnchorFor(id = ''){
    const escaped = window.CSS?.escape ? window.CSS.escape(String(id || '')) : String(id || '').replace(/["\\]/g, '\\$&');
    return rootEl?.querySelector(`[data-prs-event-id="${escaped}"]`)
      || rootEl?.querySelector(`[data-psv-gantt-bar="${escaped}"]`)
      || rootEl?.querySelector(`[data-psv-gantt-open="${escaped}"]`);
  }
  function updateLocalCalendarEvent(eventId = '', patch = {}){
    const id = String(eventId || '');
    if (!id) return;
    const apply = (event) => String(event?.id || '') === id ? { ...event, ...patch } : event;
    events = events.map(apply);
    allEvents = allEvents.map(apply);
  }
  function beginEventRangeSave(eventId = ''){
    const id = String(eventId || '');
    const version = (eventRangeSaveVersions.get(id) || 0) + 1;
    eventRangeSaveVersions.set(id, version);
    return version;
  }
  function queueEventRangeSave(eventId = '', save){
    const id = String(eventId || '');
    const previous = eventRangeSaveQueues.get(id) || Promise.resolve();
    const queued = previous.catch(() => null).then(save);
    eventRangeSaveQueues.set(id, queued);
    queued.finally(() => {
      if (eventRangeSaveQueues.get(id) === queued) eventRangeSaveQueues.delete(id);
    }).catch(() => null);
    return queued;
  }
  function mergeSavedCalendarEvent(saved = {}, fallback = {}, version = 0){
    const id = String(fallback.id || saved?.event?.id || '');
    if (!id || eventRangeSaveVersions.get(id) !== version) return false;
    const savedEvent = saved?.event || saved?.project?.events?.find?.((item) => String(item.id || '') === id) || fallback;
    updateLocalCalendarEvent(id, savedEvent);
    applyRelatedEvents(saved);
    if (saved?.project?.id) {
      const { events:ignoredEvents, ...savedProjectFields } = saved.project;
      projects = projects.map((project) => {
        if (String(project.id || '') !== String(saved.project.id || '')) return project;
        const projectEvents = Array.isArray(project.events) ? project.events : [];
        return {
          ...project,
          ...savedProjectFields,
          events:projectEvents.map((item) => String(item.id || '') === id ? { ...item, ...savedEvent } : item)
        };
      });
    }
    events = visibleEvents();
    return true;
  }
  function ownValue(source = {}, key = ''){
    return Object.prototype.hasOwnProperty.call(source || {}, key) ? source[key] : undefined;
  }
  function firstOwnedClean(source = {}, keys = [], fallback = ''){
    for (const key of keys) {
      const value = ownValue(source, key);
      if (value !== undefined) return clean(value);
    }
    return clean(fallback);
  }
  function updateEditorDescription(value = ''){
    const ctx = eventEditorContext();
    if (!ctx) return;
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, { description: value, notes: value });
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), description: value, notes: value };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), description: value, notes: value };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), description: value, notes: value };
    placementDraftEdited(ctx, { description: value });
  }
  function updateEditorTitle(value = ''){
    // An emptied title stays empty on the draft; Save asks for one instead of
    // silently storing a placeholder. A new event goes back to its default
    // title, which the empty field shows as its placeholder.
    const title = clean(value);
    const ctx = eventEditorContext();
    if (!ctx) return;
    if (ctx.kind === 'floating') stageEditorEdit(ctx, { title: title || (floatingEventIsDisposableDraft(ctx.event) ? defaultEventTitle(ctx.event) : ''), project_title: ctx.event.project_id ? ctx.event.project_title : '', title_is_custom: !!title });
    else if (ctx.editorOnly) stageEditorEdit(ctx, { title, title_is_custom: !!title });
    // A placement draft keeps its project name: only the item title changes
    // (it shows on the draft chip and banner at once).
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), title, title_is_custom: true };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), title, title_is_custom: true };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), title, title_is_custom: true };
    placementDraftEdited(ctx, { title });
    if (ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event)) redrawTypedDraft(ctx.event.id);
  }
  // A new event's card follows its title as it is typed.
  function redrawTypedDraft(id = ''){
    clearTimeout(redrawTypedDraft.timer);
    redrawTypedDraft.timer = setTimeout(() => {
      const draft = floatingEvents.find((event) => String(event.id || '') === String(id));
      if (draft && floatingEventIsDisposableDraft(draft)) refreshActiveScheduleSurface();
    }, 120);
  }
  function dateTimeLocalValue(value){
    const date = validDate(value);
    if (!date) return '';
    const pad = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  function dateInputValue(value){
    const date = validDate(value);
    if (!date) return '';
    const pad = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  function updateEditorRange(which = 'start', value = ''){
    const ctx = eventEditorContext();
    const current = ctx?.event;
    if (!ctx || !current) return;
    const allDay = current.all_day === true || clean(current.schedule_granularity).toLowerCase() === 'date';
    const dateOnly = allDay && /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    let nextValue = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
      : validDate(value);
    if (!nextValue) return false;
    // All-day End is shown as the last included day; storage keeps the
    // exclusive midnight boundary after it.
    if (allDay && which === 'end') nextValue = addDays(nextValue, 1);
    const previousStart = eventStart(current) || new Date();
    const previousEnd = eventEnd(current) || new Date(previousStart.getTime() + (allDay ? 86400000 : 3600000));
    let start = which === 'start' ? nextValue : previousStart;
    let end = which === 'end' ? nextValue : previousEnd;
    const minimumDuration = allDay ? 86400000 : 15 * 60000;
    const previousDuration = Math.max(minimumDuration, previousEnd.getTime() - previousStart.getTime());
    // Moving Start keeps the length (like dragging the item); an End before
    // Start moves the item so it ends there, still keeping its length.
    const previousDays = Math.max(1, Math.round(previousDuration / 86400000));
    if (which === 'start') end = allDay ? addDays(start, previousDays) : new Date(start.getTime() + previousDuration);
    if (which === 'end' && end <= start) start = allDay ? addDays(end, -previousDays) : new Date(end.getTime() - previousDuration);
    const patch = {
      start,
      end,
      start_at:start.toISOString(),
      end_at:end.toISOString(),
      all_day:allDay,
      schedule_granularity:allDay ? 'date' : 'time'
    };
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, patch);
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || current), ...patch };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || current), ...patch };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || current), ...patch };
    placementDraftEdited(ctx, patch);
    return true;
  }
  /* Redraw the editor's equipment list so conflict/down states follow a time
   * change without rebuilding (and refocusing) the whole editor. */
  function refreshEditorEquipmentSection(pop){
    const section = pop?.querySelector?.('[data-event-equipment]');
    const ctx = eventEditorContext();
    if (!section || !ctx?.event) return;
    const openPicker = !!section.querySelector('[data-equipment-picker][open]');
    const holder = document.createElement('div');
    holder.innerHTML = eventEquipmentSectionHtml(ctx, ctx.event, ctx.project || {});
    const next = holder.firstElementChild;
    if (!next) return;
    section.replaceWith(next);
    if (openPicker) next.querySelector('[data-equipment-picker]')?.setAttribute('open', '');
    bindEventEquipmentSection(pop, ctx.event);
    if (pop.classList.contains('read-only')) {
      next.querySelectorAll('input,textarea,select,button').forEach((field) => { field.disabled = true; });
      next.querySelectorAll('[data-equipment-picker]').forEach((picker) => { picker.hidden = true; });
    }
  }
  /* Keep the editor's time fields and summary line in step with the draft
   * after an edit (the stored end can move when Start moves past it). */
  function syncEditorTimeFields(pop){
    const current = eventEditorContext()?.event;
    if (!pop || !current) return;
    const allDay = current.all_day === true || clean(current.schedule_granularity).toLowerCase() === 'date';
    const format = allDay ? dateInputValue : dateTimeLocalValue;
    const startInput = pop.querySelector('[data-event-start]');
    const endInput = pop.querySelector('[data-event-end]');
    if (startInput) startInput.value = format(eventStart(current));
    if (endInput) endInput.value = format(editorDisplayEnd(current));
    const line = pop.querySelector('.dash-event-pop-time');
    if (line) line.textContent = formatEventDraftTime(current);
    refreshEditorEquipmentSection(pop);
  }
  /* All-day items store an exclusive end (midnight after the last day); the
   * editor shows the last included day. */
  function editorDisplayEnd(event = {}){
    const end = eventEnd(event);
    const allDay = event?.all_day === true || clean(event?.schedule_granularity).toLowerCase() === 'date';
    if (!allDay || !end) return end;
    const start = eventStart(event);
    const atMidnight = end.getHours() === 0 && end.getMinutes() === 0 && end.getSeconds() === 0;
    const inclusive = atMidnight ? addDays(end, -1) : end;
    return start && inclusive < start ? start : inclusive;
  }
  /* Stage a patch onto whatever the event editor is currently editing —
   * same dispatch the title/range/customer setters use. */
  function applyEditorPatch(patch = {}){
    const ctx = eventEditorContext();
    if (!ctx) return null;
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, patch);
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), ...patch };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), ...patch };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || ctx.event || {}), ...patch };
    placementDraftEdited(ctx, patch);
    return ctx;
  }
  function updateEditorAllDay(nextAllDay = true){
    const current = eventEditorContext()?.event;
    if (!current) return;
    const start = eventStart(current) || new Date();
    const currentId = String(current.id || '');
    const wasTimed = current.all_day !== true && clean(current.schedule_granularity) !== 'date';
    let patch;
    if (nextAllDay) {
      // Remember the times so turning All day off again restores them.
      if (wasTimed) updateEditorAllDay.remembered = { id:currentId, minutes:start.getHours() * 60 + start.getMinutes(), duration:Math.round(((eventEnd(current) || start).getTime() - start.getTime()) / 60000) };
      const dayStart = startOfDay(start) || start;
      const dayEnd = new Date(dayStart.getTime() + 86400000);
      patch = { start:dayStart, end:dayEnd, start_at:dayStart.toISOString(), end_at:dayEnd.toISOString(), all_day:true, schedule_granularity:'date' };
    } else {
      const remembered = updateEditorAllDay.remembered?.id === currentId ? updateEditorAllDay.remembered : null;
      const timedStart = new Date(start);
      if (remembered) timedStart.setHours(Math.floor(remembered.minutes / 60), remembered.minutes % 60, 0, 0);
      else timedStart.setHours(9, 0, 0, 0);
      const duration = remembered ? Math.max(15, remembered.duration) : Math.max(15, Number(schedulingConfig?.event_types?.[eventTypeId(current)]?.duration_minutes || 60));
      const timedEnd = new Date(timedStart.getTime() + duration * 60000);
      patch = { start:timedStart, end:timedEnd, start_at:timedStart.toISOString(), end_at:timedEnd.toISOString(), all_day:false, schedule_granularity:'time' };
    }
    applyEditorPatch(patch);
  }
  /* The people on an item as { id, name }: its assigned_user_ids plus anyone
   * listed as an assignee in its resource_refs, less anyone already on it
   * through one of its groups (the group is the assignee, GP-491). */
  function groupMemberIds(groupId = ''){
    const group = workforceResources.find((resource) => clean(resource.id) === clean(groupId));
    return (Array.isArray(group?.members) ? group.members : []).map((member) => clean(member && typeof member === 'object' ? (member.user_id || member.id) : member)).filter(Boolean);
  }
  function editorAssignmentUserList(event = {}){
    return (window.PlatformScheduling?.eventWorkAssignees?.(event || {}, { membersOf:groupMemberIds })?.people || []).map((person) => ({ id:person.id, name:clean(person.name) || userDisplayName(person.id) }));
  }
  function updateEditorAssignees(list = []){
    const current = eventEditorContext()?.event || {};
    applyEditorPatch(assigneeSetPatch(current, eventCrewRefs(current), list));
  }
  /* The editor's explicit assignee set: every crew/team reference plus every
   * person. Saving writes exactly this set — crews as crew-role
   * resource_refs, people as assigned_user_ids — so a removed crew never
   * lingers in resource_refs and multi-crew items keep all of their crews. */
  function assigneeSetPatch(event = {}, crews = [], people = []){
    return window.PlatformScheduling.assigneeSetPayload(event, { crews, people });
  }
  /* What a save of a project item sends. An item under a parent goes without
   * its stored placement: the server then keeps that placement while the item
   * has not moved, and when it was moved by hand stores where it now sits
   * relative to its parent, so it holds that position when the parent moves.
   * (A placement sent along with a new range would be kept as it was.) A
   * child stored with `placement: null` does not follow its parent and keeps
   * saying so. */
  function projectEventSavePayload(event = {}){
    if (!eventIsChild(event) || !event.placement) return event;
    const { placement, ...rest } = event;
    return rest;
  }
  function updateEditorCustomerSetting(field = '', value = false){
    if (!['customer_visible', 'customer_show_title', 'customer_show_crew', 'customer_description'].includes(field)) return;
    const patch = { [field]: field === 'customer_description' ? String(value || '') : value === true };
    const ctx = eventEditorContext();
    if (!ctx) return;
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, patch);
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), ...patch };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), ...patch };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), ...patch };
  }
  /* ── Appointment confirmation editor ──────────────────────────────────────
   * Per-appointment override of the company default: whether the customer is
   * asked to confirm, over which channels, and when the ask goes out. Merges
   * into the event's `confirmation` block, which the backend reconciles with
   * the send queue on save. */

  function editorConfirmation(draft = {}){
    const Scheduling = window.PlatformScheduling;
    const settings = Scheduling?.confirmationSettings?.() || {};
    const declared = draft?.confirmation && typeof draft.confirmation === 'object' ? draft.confirmation : null;
    const defaults = {
      required: settings.default_required === true,
      channels: { email: settings.channels?.email !== false, sms: settings.channels?.sms !== false },
      include_portal_link: settings.include_portal_link === true,
      schedule: settings.schedule || { mode:'morning_of', time_of_day:'09:00', offset_minutes:120, days_before:1 },
      no_response_action: settings.no_response_action || 'keep_reserved',
      confirmation_deadline_minutes_before: Number(settings.confirmation_deadline_minutes_before) || 0,
    };
    if (!declared) return defaults;
    return {
      required: declared.required === true,
      channels: {
        email: declared.channels?.email !== false,
        sms: declared.channels?.sms !== false,
      },
      include_portal_link: declared.include_portal_link === true,
      schedule: { ...defaults.schedule, ...(declared.schedule || {}) },
      no_response_action: declared.no_response_action || defaults.no_response_action,
      confirmation_deadline_minutes_before: Number(declared.confirmation_deadline_minutes_before ?? defaults.confirmation_deadline_minutes_before) || 0,
      status: declared.status,
    };
  }

  function updateEditorConfirmation(patch = {}){
    const ctx = eventEditorContext();
    if (!ctx) return;
    const current = editorConfirmation(ctx.event || {});
    const next = {
      ...current,
      ...patch,
      channels: { ...current.channels, ...(patch.channels || {}) },
      schedule: { ...current.schedule, ...(patch.schedule || {}) },
    };
    const update = { confirmation: next };
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, update);
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), ...update };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), ...update };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), ...update };
  }

  /* Status line for the editor: a staff member marking the outcome is not
   * the customer answering. */
  function confirmationStatusLabel(state = {}){
    if (clean(state?.confirmed_via).toLowerCase() === 'manual' && (state.confirmed || state.declined)) {
      const by = clean(state.confirmed_by);
      if (state.confirmed) return by ? `Marked confirmed by ${by}` : 'Marked confirmed by staff';
      return by ? `Marked declined by ${by}` : 'Marked declined by staff';
    }
    return clean(state?.label);
  }
  function confirmationPillHtml(event = {}){
    const state = window.PlatformScheduling?.visibleConfirmationState?.(event);
    if (!state) return '';
    return `<span class="dash-event-status-pill confirm-${escapeHtml(state.tone)}" title="${escapeHtml(state.label)}"><i class="fas ${escapeHtml(state.icon)}"></i> ${escapeHtml(state.short)}</span>`;
  }

  function confirmationEditorHtml(ctx, draft = {}, project = {}){
    const Scheduling = window.PlatformScheduling;
    const settings = Scheduling?.confirmationSettings?.() || {};
    // Nothing to configure when the company hasn't turned confirmations on, or
    // when this viewer isn't allowed to see confirmation state at all.
    if (settings.enabled !== true) return '';
    if (Scheduling?.confirmationVisible && !Scheduling.confirmationVisible(settings)) return '';
    // Customer confirmation is an appointment feature: it needs a project
    // (a customer to ask) and does not apply to crew work, deliveries or
    // equipment windows.
    if (!project?.id) return '';
    // Sections/groups are containers of work, not appointments.
    if (isMaterialEvent(draft) || isProductionEvent(draft) || isEquipmentWindowEvent(draft) || window.PlatformScheduling?.eventIsSpan?.(draft) === true) return '';
    const confirmation = editorConfirmation(draft);
    const schedule = confirmation.schedule || {};
    const mode = clean(schedule.mode) || 'morning_of';
    const open = confirmation.required === true;
    const modeOption = (value, label) => `<option value="${escapeHtml(value)}" ${mode === value ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    const state = Scheduling?.confirmationState?.(draft);
    const statusLine = state && state.required && state.status !== 'pending'
      ? `<div class="dash-event-confirm-status ${escapeHtml(state.tone)}"><i class="fas ${escapeHtml(state.icon)}"></i> ${escapeHtml(state.label)}</div>`
      : '';
    // Manual outcome controls for a saved appointment that asks for a reply
    // (same actions as the project Schedule tab).
    const storedEvent = ctx.editorOnly ? allEvents.find((item) => String(item.id || '') === String(draft.id || '')) : null;
    const storedState = storedEvent ? Scheduling?.confirmationState?.(storedEvent) : null;
    const confirmActions = storedState?.required && window.PlatformAPI?.appointments?.setConfirmation && canEditSchedule()
      ? `<div class="dash-event-confirm-actions" data-event-confirm-actions>${storedState.confirmed || storedState.declined
          ? `<button type="button" data-event-confirm-set="reset">${(globalThis.PlatformLanguage?.htmlText("project-schedule","m_80ae2923b672d0","Mark unconfirmed") ?? "Mark unconfirmed")}</button>`
          : `<button type="button" class="primary" data-event-confirm-set="confirmed">${(globalThis.PlatformLanguage?.htmlText("project-schedule","m_617e25cc0ca1b3","Mark confirmed") ?? "Mark confirmed")}</button><button type="button" data-event-confirm-set="declined">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_mark_declined","Mark declined") ?? "Mark declined")}</button>`}${window.PlatformAPI?.appointments?.sendConfirmation && !storedState.confirmed ? `<button type="button" data-event-confirm-send>${storedState.sent_at ? (globalThis.PlatformLanguage?.htmlText("scheduling","m_resend_confirmation","Resend request") ?? "Resend request") : (globalThis.PlatformLanguage?.htmlText("project-schedule","m_b495e5473c85e0","Send now") ?? "Send now")}</button>` : ''}</div>`
      : '';
    return `
      <div class="dash-event-confirm-panel">
        ${storedState?.required ? `<div class="dash-event-confirm-status ${escapeHtml(storedState.tone)}"><i class="fas ${escapeHtml(storedState.icon)}"></i> ${escapeHtml(confirmationStatusLabel(storedState) || 'Awaiting confirmation')}</div>${confirmActions}` : ''}
        <label class="dash-event-customer-share">
          <input type="checkbox" data-event-confirm-required ${String(open ? 'checked' : '')}>
          <span class="dash-event-share-switch" aria-hidden="true"></span>
          <span><strong>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_ae86d3ed019015","Ask the customer to confirm") ?? "Ask the customer to confirm")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_956b2b7eb54d56","The appointment shows as unconfirmed until they reply.") ?? "The appointment shows as unconfirmed until they reply.")}</small></span>
        </label>
        ${String(storedState?.required ? '' : statusLine)}
        <div class="dash-event-confirm-options ${String(open ? 'open' : '')}" data-event-confirm-options>
          <div class="dash-event-confirm-channels">
            <label class="dash-event-customer-option"><input type="checkbox" data-event-confirm-email ${String(confirmation.channels.email ? 'checked' : '')}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5d2b9327181e33","Email") ?? "Email")}</span></label>
            <label class="dash-event-customer-option"><input type="checkbox" data-event-confirm-sms ${String(confirmation.channels.sms ? 'checked' : '')}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_def279b4381c15","Text message") ?? "Text message")}</span></label>
            <label class="dash-event-customer-option"><input type="checkbox" data-event-confirm-portal ${String(confirmation.include_portal_link ? 'checked' : '')}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0849e172757834","Include a portal link") ?? "Include a portal link")}</span></label>
          </div>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_7a5263d78130e9","Send\n            ") ?? "Send\n            ")}<select data-event-confirm-mode>
              ${String(modeOption('morning_of', 'The morning of'))}
              ${String(modeOption('time_of_day', 'At a set time on the day'))}
              ${String(modeOption('before_offset', 'A set time before the appointment'))}
              ${String(modeOption('days_before', 'A set number of days before'))}
            </select>
          </label>
          <div class="dash-event-confirm-detail" data-event-confirm-detail>
            ${String(mode === 'before_offset'
              ? `<label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_e9f168b05e36e6","Hours before") ?? "Hours before")}<input type="number" min="0.25" step="0.25" data-event-confirm-hours value="${escapeHtml(String((Number(schedule.offset_minutes) || 120) / 60))}"></label>`
              : `${mode === 'days_before' ? `<label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3955ac79d2d28d","Days before") ?? "Days before")}<input type="number" min="0" max="30" data-event-confirm-days value="${escapeHtml(String(Number(schedule.days_before) || 1))}"></label>` : ''}
                 <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3b546ab0f78697","At") ?? "At")}<input type="time" data-event-confirm-time value="${escapeHtml(clean(schedule.time_of_day) || '09:00')}"></label>`)}
          </div>
          <div class="dash-event-confirm-detail">
            <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_ea811bc50a6ba0","Deadline (minutes before)") ?? "Deadline (minutes before)")}<input type="number" min="0" step="15" data-event-confirm-deadline value="${String(escapeHtml(String(confirmation.confirmation_deadline_minutes_before || 0)))}"></label>
            <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1abad8244b5357","No reply") ?? "No reply")}<select data-event-confirm-no-response><option value="keep_reserved" ${String(confirmation.no_response_action === 'keep_reserved' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1a20e8e3d1b803","Keep reserved") ?? "Keep reserved")}</option><option value="notify_staff" ${String(confirmation.no_response_action === 'notify_staff' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_6e2a45391b23f8","Notify staff") ?? "Notify staff")}</option><option value="release_to_unscheduled" ${String(confirmation.no_response_action === 'release_to_unscheduled' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_a35abb5a7521a1","Release slot") ?? "Release slot")}</option><option value="cancel" ${String(confirmation.no_response_action === 'cancel' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</option></select></label>
          </div>
        </div>
      </div>
    `;
  }

  function bindConfirmationEditor(pop, draft = {}){
    const rerender = () => setTimeout(() => renderEventDraftPopover(editorAnchorFor(draft.id)), 0);
    const runConfirmationAction = async (outcome, button) => {
      const ctx = eventEditorContext();
      const projectId = clean(ctx?.project?.id || draft.project_id);
      const eventId = clean(ctx?.event?.id || draft.id);
      const client = window.PlatformAPI?.appointments;
      if (!projectId || !eventId || !client) return;
      pop.querySelectorAll('[data-event-confirm-actions] button').forEach((entry) => { entry.disabled = true; });
      try {
        if (outcome === 'send') await client.sendConfirmation(orgId(), projectId, eventId);
        else await client.setConfirmation(orgId(), projectId, eventId, outcome);
        await loadData({ force:true });
        showToast(
          outcome === 'send' ? 'Confirmation request sent' : outcome === 'confirmed' ? 'Marked confirmed' : outcome === 'declined' ? 'Marked declined' : 'Marked unconfirmed',
          outcome === 'send' ? 'The customer was asked to confirm this appointment.' : 'The appointment confirmation was updated.',
          true
        );
        rerender();
      } catch (error) {
        pop.querySelectorAll('[data-event-confirm-actions] button').forEach((entry) => { entry.disabled = false; });
        showToast((globalThis.PlatformLanguage?.text("project-schedule","m_cac0219c86a9cb","Confirmation update failed") ?? "Confirmation update failed"), scheduleSaveErrorMessage(error, 'Could not update the confirmation.'), false);
      }
    };
    pop.querySelectorAll('[data-event-confirm-set]').forEach((button) => button.addEventListener('click', () => runConfirmationAction(button.dataset.eventConfirmSet || 'confirmed', button)));
    pop.querySelector('[data-event-confirm-send]')?.addEventListener('click', (event) => runConfirmationAction('send', event.currentTarget));
    pop.querySelector('[data-event-confirm-required]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ required: event.target.checked === true });
      pop.querySelector('[data-event-confirm-options]')?.classList.toggle('open', event.target.checked === true);
    });
    pop.querySelector('[data-event-confirm-email]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ channels: { email: event.target.checked === true } });
    });
    pop.querySelector('[data-event-confirm-sms]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ channels: { sms: event.target.checked === true } });
    });
    pop.querySelector('[data-event-confirm-portal]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ include_portal_link: event.target.checked === true });
    });
    pop.querySelector('[data-event-confirm-deadline]')?.addEventListener('change', (event) => updateEditorConfirmation({ confirmation_deadline_minutes_before:Math.max(0, Number(event.target.value) || 0) }));
    pop.querySelector('[data-event-confirm-no-response]')?.addEventListener('change', (event) => updateEditorConfirmation({ no_response_action:event.target.value || 'keep_reserved' }));
    pop.querySelector('[data-event-confirm-mode]')?.addEventListener('change', (event) => {
      // The follow-up fields differ per mode, so redraw rather than juggle them.
      updateEditorConfirmation({ schedule: { mode: event.target.value || 'morning_of' } });
      rerender();
    });
    pop.querySelector('[data-event-confirm-time]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ schedule: { time_of_day: event.target.value || '09:00' } });
    });
    pop.querySelector('[data-event-confirm-days]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ schedule: { days_before: Math.max(0, Number(event.target.value) || 0) } });
    });
    pop.querySelector('[data-event-confirm-hours]')?.addEventListener('change', (event) => {
      const hours = Math.max(0.25, Number(event.target.value) || 2);
      updateEditorConfirmation({ schedule: { offset_minutes: Math.round(hours * 60) } });
    });
  }

  function editorCustomerScheduling(draft = {}){
    const eventTypeId = clean(draft.event_type_default_id || draft.type_id || draft.event_type_id || 'sales_appointment');
    const typePolicy = schedulingConfig?.event_types?.[eventTypeId]?.customer_scheduling || {};
    const companyPolicy = schedulingConfig?.scheduling?.self_service?.default_policy || schedulingConfig?.self_service?.default_policy || {};
    const declared = draft.customer_scheduling && typeof draft.customer_scheduling === 'object' ? draft.customer_scheduling : {};
    return {
      ...companyPolicy,
      ...typePolicy,
      ...declared,
      enabled:declared.enabled === undefined ? (typePolicy.enabled === true || companyPolicy.enabled === true) : declared.enabled === true,
      actions:Array.isArray(declared.actions) ? declared.actions : Array.isArray(typePolicy.actions) ? typePolicy.actions : ['reschedule'],
      min_notice_minutes:Number(declared.min_notice_minutes ?? typePolicy.min_notice_minutes ?? companyPolicy.min_notice_minutes ?? 120),
      booking_horizon_days:Number(declared.booking_horizon_days ?? typePolicy.booking_horizon_days ?? companyPolicy.booking_horizon_days ?? 45),
      max_reschedules:Number(declared.max_reschedules ?? typePolicy.max_reschedules ?? companyPolicy.max_reschedules ?? 3),
      assignment_mode:clean(declared.assignment_mode || typePolicy.assignment_mode || companyPolicy.assignment_mode || 'best_available'),
      reschedule_approval:clean(declared.reschedule_approval || typePolicy.reschedule_approval || companyPolicy.reschedule_approval || 'automatic'),
      reschedule_staff_notification:(declared.reschedule_staff_notification ?? typePolicy.reschedule_staff_notification ?? companyPolicy.reschedule_staff_notification) === true,
      reschedule_review_todo:(declared.reschedule_review_todo ?? typePolicy.reschedule_review_todo ?? companyPolicy.reschedule_review_todo) !== false,
      reschedule_customer_notification:clean(declared.reschedule_customer_notification || typePolicy.reschedule_customer_notification || companyPolicy.reschedule_customer_notification || 'none')
    };
  }

  function updateEditorCustomerScheduling(patch = {}){
    const ctx = eventEditorContext();
    if (!ctx) return;
    const current = editorCustomerScheduling(ctx.event || {});
    const update = { customer_scheduling:{ ...current, ...patch } };
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, update);
    else if (ctx.kind === 'materials') materialScheduleDraft = { ...(materialScheduleDraft || ctx.event || {}), ...update };
    else if (ctx.kind === 'production') productionScheduleDraft = { ...(productionScheduleDraft || ctx.event || {}), ...update };
    else appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), ...update };
  }

  function customerSchedulingEditorHtml(ctx, draft = {}, project = {}){
    // Customers reschedule from the customer portal.
    if (window.Portal?.can?.('scheduling.customer_rescheduling') !== true || !customerPortalOn()) return '';
    if (!project?.id || isMaterialEvent(draft) || isProductionEvent(draft) || isEquipmentWindowEvent(draft) || window.PlatformScheduling?.eventIsSpan?.(draft) === true) return '';
    const policy = editorCustomerScheduling(draft);
    const open = policy.enabled === true;
    const request = draft.reschedule_request && typeof draft.reschedule_request === 'object' ? draft.reschedule_request : {};
    const pending = clean(request.status) === 'pending';
    const requestedAt = new Date(request.requested_start_at || '');
    const requestedLabel = Number.isFinite(requestedAt.getTime()) ? requestedAt.toLocaleString(undefined, { weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : clean(request.requested_start_at);
    return `<div class="dash-event-confirm-panel customer-scheduling">
      ${String(pending ? `<div class="dash-reschedule-review"><div><strong>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_8af1d7ae3a4dbf","Customer requested a change") ?? "Customer requested a change")}</strong><small>${((v0) => globalThis.PlatformLanguage?.htmlText("scheduling","m_ca28a4d7fe5428",`Requested ${v0}. The current appointment remains reserved until this is reviewed.`,{v0}) ?? `Requested ${v0}. The current appointment remains reserved until this is reviewed.`)(escapeHtml(requestedLabel))}</small></div><div><button type="button" data-event-reschedule-review="declined">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0bba16c1fd1444","Decline") ?? "Decline")}</button><button type="button" class="approve" data-event-reschedule-review="approved">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_b7af2068fe4024","Approve change") ?? "Approve change")}</button></div></div>` : '')}
      <label class="dash-event-customer-share">
        <input type="checkbox" data-event-self-schedule ${String(open ? 'checked' : '')}>
        <span class="dash-event-share-switch" aria-hidden="true"></span>
        <span><strong>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3917e5ee30f080","Customer can reschedule") ?? "Customer can reschedule")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cd1d07a489e034","Uses live crew, group, buffer, travel, and capacity rules.") ?? "Uses live crew, group, buffer, travel, and capacity rules.")}</small></span>
      </label>
      <div class="dash-event-confirm-options ${String(open ? 'open' : '')}" data-event-self-schedule-options>
        ${String(draft.customer_visible === true || !customerPortalOn() ? '' : `<div class="dash-event-confirm-status warning"><i class="fas fa-eye-slash"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_746250c5372a9a"," Share this appointment with the customer to show the portal action.") ?? " Share this appointment with the customer to show the portal action.")}</div>`)}
        <div class="dash-event-confirm-detail">
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3eb3bf7ffda86b","Minimum notice") ?? "Minimum notice")}<input data-event-self-notice type="number" min="0" max="43200" step="15" value="${String(escapeHtml(policy.min_notice_minutes))}"></label>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5cd440b771cd4f","Book ahead (days)") ?? "Book ahead (days)")}<input data-event-self-horizon type="number" min="1" max="365" value="${String(escapeHtml(policy.booking_horizon_days))}"></label>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_78590ee40f42cc","Maximum changes") ?? "Maximum changes")}<input data-event-self-max type="number" min="0" max="20" value="${String(escapeHtml(policy.max_reschedules))}"></label>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_a4873ee268e55f","Assignment") ?? "Assignment")}<select data-event-self-assignment><option value="best_available" ${String(policy.assignment_mode === 'best_available' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_daeed1c0def75c","Best available") ?? "Best available")}</option><option value="preserve" ${String(policy.assignment_mode === 'preserve' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_8b680b11521f7c","Keep current") ?? "Keep current")}</option><option value="customer_choice" ${String(policy.assignment_mode === 'customer_choice' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3f1f47526e44ae","Customer chooses") ?? "Customer chooses")}</option></select></label>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_b0bb1e74e2a6d3","Review") ?? "Review")}<select data-event-self-approval><option value="automatic" ${String(policy.reschedule_approval !== 'required' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_18cf443d1817db","Apply immediately") ?? "Apply immediately")}</option><option value="required" ${String(policy.reschedule_approval === 'required' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_f9c174308ab0b5","Require approval") ?? "Require approval")}</option></select></label>
          <label class="dash-event-confirm-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0a9031a3a78e3f","Customer update") ?? "Customer update")}<select data-event-self-customer-notification><option value="none" ${String(policy.reschedule_customer_notification === 'none' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c397a240c1f8c1","Portal only") ?? "Portal only")}</option><option value="sms" ${String(policy.reschedule_customer_notification === 'sms' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_124287f184b88b","Text") ?? "Text")}</option><option value="email" ${String(policy.reschedule_customer_notification === 'email' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5d2b9327181e33","Email") ?? "Email")}</option><option value="both" ${String(policy.reschedule_customer_notification === 'both' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_bf964384bc8207","Text + email") ?? "Text + email")}</option></select></label>
        </div>
        <div class="dash-event-confirm-channels"><label class="dash-event-customer-option"><input type="checkbox" data-event-self-staff-notification ${String(policy.reschedule_staff_notification ? 'checked' : '')}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_dbc0e821db2902","Notify staff on changes") ?? "Notify staff on changes")}</span></label><label class="dash-event-customer-option"><input type="checkbox" data-event-self-review-todo ${String(policy.reschedule_review_todo ? 'checked' : '')}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_85e59d6a0fccc3","Create approval to-do") ?? "Create approval to-do")}</span></label></div>
      </div>
    </div>`;
  }

  function bindCustomerSchedulingEditor(pop){
    pop.querySelector('[data-event-self-schedule]')?.addEventListener('change', (event) => {
      updateEditorCustomerScheduling({ enabled:event.target.checked === true, actions:['reschedule'] });
      pop.querySelector('[data-event-self-schedule-options]')?.classList.toggle('open', event.target.checked === true);
    });
    pop.querySelector('[data-event-self-notice]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ min_notice_minutes:Math.max(0, Number(event.target.value) || 0) }));
    pop.querySelector('[data-event-self-horizon]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ booking_horizon_days:Math.max(1, Number(event.target.value) || 45) }));
    pop.querySelector('[data-event-self-max]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ max_reschedules:Math.max(0, Number(event.target.value) || 0) }));
    pop.querySelector('[data-event-self-assignment]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ assignment_mode:event.target.value || 'best_available' }));
    pop.querySelector('[data-event-self-approval]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ reschedule_approval:event.target.value || 'automatic' }));
    pop.querySelector('[data-event-self-customer-notification]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ reschedule_customer_notification:event.target.value || 'none' }));
    pop.querySelector('[data-event-self-staff-notification]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ reschedule_staff_notification:event.target.checked === true }));
    pop.querySelector('[data-event-self-review-todo]')?.addEventListener('change', (event) => updateEditorCustomerScheduling({ reschedule_review_todo:event.target.checked === true }));
    pop.querySelectorAll('[data-event-reschedule-review]').forEach((button) => button.addEventListener('click', async () => {
      const ctx = eventEditorContext();
      if (!ctx?.project?.id || !ctx.event?.id) return;
      const decision = button.dataset.eventRescheduleReview;
      pop.querySelectorAll('[data-event-reschedule-review]').forEach((entry) => { entry.disabled = true; });
      try {
        await window.PlatformAPI?.appointments?.reviewReschedule?.(orgId(), ctx.project.id, ctx.event.id, decision);
        closeEventDraftPopover();
        await loadData({ force:true });
        showToast(decision === 'approved' ? 'Appointment change approved' : 'Appointment change declined', decision === 'approved' ? 'The new time is now on the project schedule.' : 'The original appointment remains scheduled.', true);
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_3330f4f8d5af70","Could not review change") ?? "Could not review change"), scheduleSaveErrorMessage(error, 'Try again.'), false);
        pop.querySelectorAll('[data-event-reschedule-review]').forEach((entry) => { entry.disabled = false; });
      }
    }));
  }

  /* ── Save errors and stale-data checks ─────────────────────────────────── */
  function scheduleSaveErrorLines(error){
    const conflicts = Array.isArray(error?.data?.details?.conflicts) ? error.data.details.conflicts : [];
    const issues = Array.isArray(error?.data?.details?.issues) ? error.data.details.issues : [];
    if (isAssigneeConflictError(error)) {
      const sentences = assigneeConflictSentences(conflicts);
      return [`${sentences.slice(0, 3).join(' ') || 'An assignee is already booked during this time.'} Overlapping bookings are not allowed, so nothing was changed.`];
    }
    // All-day bookings read as dates, not "12:00 AM".
    const when = (item = {}) => {
      const date = validDate(item?.start_at);
      if (!date) return '';
      const allDay = item?.all_day === true || clean(item?.schedule_granularity).toLowerCase() === 'date' || (date.getHours() === 0 && date.getMinutes() === 0);
      return allDay ? date.toLocaleDateString([], { month:'short', day:'numeric' }) : date.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
    };
    return [
      ...conflicts.map((conflict) => {
        const booked = (Array.isArray(conflict?.events) ? conflict.events : []).slice(0, 2)
          .map((item) => [clean(item?.title || item?.project_title), when(item)].filter(Boolean).join(' · '))
          .filter(Boolean);
        return [clean(conflict?.message) || `${clean(conflict?.ref_name) || 'Equipment'} is not available.`, booked.length ? `Booked: ${booked.join('; ')}` : ''].filter(Boolean).join(' ');
      }),
      ...issues.map((issue) => clean(issue?.message || issue?.label || issue)).filter(Boolean)
    ];
  }
  function scheduleSaveErrorMessage(error, fallback = 'Could not save the change.'){
    if (Number(error?.status) === 403) return scheduleReadOnlyMessage();
    // A request that never reached the server (offline, dropped connection).
    if (!Number(error?.status) && /failed to fetch|networkerror|network request failed|load failed/i.test(clean(error?.message))) {
      return 'The server could not be reached, so nothing was changed. Check your connection and try again.';
    }
    // A timed-out save may still land on the server; say so rather than claim it failed.
    if (window.PlatformScheduling?.isSaveTimeoutError?.(error) === true) {
      return 'The server did not answer in time. The change may still be saved — refresh the schedule before trying again.';
    }
    const lines = scheduleSaveErrorLines(error);
    return lines.length ? lines.join(' ') : (clean(error?.message) || fallback);
  }
  /* Field groups a stale-save check compares. A save only conflicts with a
   * change made elsewhere when both touch the same group; otherwise the
   * other change (a colleague's description, equipment, lock…) is kept and
   * only this view's own changes are written on top of the stored copy. */
  const EVENT_TIME_KEYS = ['start', 'end', 'start_at', 'end_at', 'duration_minutes', 'all_day', 'schedule_granularity', 'start_date', 'end_date'];
  const EVENT_ASSIGNMENT_KEYS = ['assigned_user_ids', 'assigned_users', 'assigned_user_id', 'assigned_user_name', 'assignee_label'];
  const EVENT_LOCK_KEYS = ['locked', 'schedule_locked', 'schedule_lock', 'unlock_confirmed'];
  const EVENT_COMPARE_IGNORED = new Set(['id', 'updated_at', 'created_at', 'schedule_history', 'requirement_warnings', 'project_title', 'project_address', 'resource_refs', 'floating_event', 'type_id', 'event_type_id', 'event_type_default_id', 'title_is_custom', 'revision', 'version']);
  const CREW_REF_KINDS = ['resource_group', 'organization_connection', 'organization_user'];
  function crewRefsOf(event = {}){
    return (Array.isArray(event?.resource_refs) ? event.resource_refs : []).filter((ref) => CREW_REF_KINDS.includes(clean(ref?.kind)));
  }
  function equipmentRefsOf(event = {}){
    return (Array.isArray(event?.resource_refs) ? event.resource_refs : []).filter((ref) => !CREW_REF_KINDS.includes(clean(ref?.kind)));
  }
  function emptyEventValue(value){
    return value === undefined || value === null || value === '' || value === false
      || (Array.isArray(value) && !value.length)
      || (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);
  }
  function eventGroupValue(event = {}, group = ''){
    if (group === 'time') return JSON.stringify([eventStart(event)?.getTime() || 0, eventEnd(event)?.getTime() || 0, event?.all_day === true || clean(event?.schedule_granularity).toLowerCase() === 'date']);
    if (group === 'assignment') {
      const people = [...new Set([clean(event?.assigned_user_id), ...(Array.isArray(event?.assigned_user_ids) ? event.assigned_user_ids : []).map(clean)].filter(Boolean))].sort();
      return JSON.stringify([crewRefsOf(event || {}).map((ref) => [clean(ref.id), clean(ref.unit_id)].join('#')).sort(), people]);
    }
    if (group === 'equipment') return JSON.stringify(eventEquipRefs(event || {}).map((ref) => [ref.kind, ref.id, ref.quantity]).sort());
    if (group === 'lock') return eventIsLocked(event || {}) ? '1' : '0';
    const value = event?.[group];
    return emptyEventValue(value) ? '' : JSON.stringify(value);
  }
  /* The groups that differ between two copies of one schedule item. */
  function eventChangeGroups(before = {}, after = {}){
    const grouped = new Set([...EVENT_TIME_KEYS, ...EVENT_ASSIGNMENT_KEYS, ...EVENT_LOCK_KEYS]);
    const groups = new Set(['time', 'assignment', 'equipment', 'lock']);
    [...Object.keys(before || {}), ...Object.keys(after || {})].forEach((key) => {
      if (!key.startsWith('__') && !grouped.has(key) && !EVENT_COMPARE_IGNORED.has(key)) groups.add(key);
    });
    return [...groups].filter((group) => eventGroupValue(before, group) !== eventGroupValue(after, group));
  }
  /* The stored copy with this view's changes (the groups it edited) on top. */
  function mergeEventChanges(fresh = {}, edited = {}, groups = []){
    const merged = { ...fresh };
    groups.forEach((group) => {
      if (group === 'time') EVENT_TIME_KEYS.forEach((key) => { if (Object.prototype.hasOwnProperty.call(edited, key)) merged[key] = edited[key]; });
      else if (group === 'assignment') {
        EVENT_ASSIGNMENT_KEYS.forEach((key) => { merged[key] = edited[key]; });
        merged.resource_refs = [...crewRefsOf(edited), ...equipmentRefsOf(merged)];
      } else if (group === 'equipment') merged.resource_refs = [...crewRefsOf(merged), ...equipmentRefsOf(edited)];
      else if (group === 'lock') EVENT_LOCK_KEYS.forEach((key) => { if (Object.prototype.hasOwnProperty.call(edited, key)) merged[key] = edited[key]; });
      else merged[group] = edited[group];
    });
    return merged;
  }
  /* A save the server refused because the item changed since it was read
   * (typed stale error from the API), or this view's own pre-save check. */
  function isStaleSaveError(error){
    if (!error) return false;
    if (error.staleSchedule === true || error.stale === true) return true;
    if (window.PlatformAPI?.isStaleError?.(error) === true || window.PlatformScheduling?.isStaleSaveError?.(error) === true) return true;
    const code = clean(error.code || error.data?.code || error.data?.error || error.name).toLowerCase();
    return (Number(error.status) === 409 || code.includes('stale')) && /stale|revision|version|changed_elsewhere|concurrent|modified/.test(code);
  }
  function scheduleEventFingerprint(event = {}){
    return ['time', 'assignment', 'equipment', 'lock', 'title', 'status', 'description', 'notes'].map((group) => eventGroupValue(event, group)).join('|');
  }
  /* Read the stored copy of a schedule item straight from the server. */
  // With reportGone, a project read that no longer holds the item returns
  // STORED_EVENT_GONE (deleted elsewhere) instead of null (couldn't tell).
  const STORED_EVENT_GONE = Object.freeze({ gone:true });
  async function fetchStoredScheduleEvent(event = {}, { reportGone = false } = {}){
    const id = clean(event.id);
    const api = window.PlatformAPI;
    if (!id || !api) return null;
    const floating = event.floating_event === true || id.startsWith('floating_') || floatingEvents.some((item) => clean(item.id) === id);
    if (floating) {
      const result = await api.calendarEvents?.get?.(orgId(), id);
      const document = result?.document;
      if (!document) return null;
      return decorateFloatingEvent({ ...(document.data || {}), id:document.id || id });
    }
    const projectId = clean(event.project_id);
    if (!projectId || !api.projects?.get) return null;
    const result = await api.projects.get(orgId(), projectId);
    if (!result?.document) return null;
    const freshEvents = window.PlatformScheduling?.eventsFromProjects?.([result.document], schedulingConfig || {}) || [];
    return freshEvents.find((item) => clean(item.id) === id) || (reportGone ? STORED_EVENT_GONE : null);
  }
  /* Before writing, make sure nobody else changed the item since this view
   * loaded it. On a mismatch the calendar reloads and the caller aborts, so a
   * stale copy never silently overwrites a newer change. */
  /* Read the stored copy and compare it with the copy this view loaded
   * (`known`). `ownGroups` are the groups this save changes: it conflicts
   * only when the other change touched one of them. -> { fresh, conflict,
   * remoteGroups } — fresh is null when the stored copy can't be read (the
   * server's own stale check then decides). */
  async function checkStoredScheduleEvent(known, ownGroups = []){
    if (!known?.id) return { fresh:null, conflict:false, remoteGroups:[] };
    let fresh = null;
    try {
      fresh = await withTimeout(fetchStoredScheduleEvent(known, { reportGone:true }), 6000, 'Schedule freshness check');
    } catch (error) {
      return { fresh:null, conflict:false, remoteGroups:[] };
    }
    if (fresh === STORED_EVENT_GONE) return { fresh:null, gone:true, conflict:false, remoteGroups:[] };
    if (!fresh) return { fresh:null, conflict:false, remoteGroups:[] };
    const remoteGroups = eventChangeGroups(known, fresh);
    return { fresh, remoteGroups, conflict:remoteGroups.some((group) => ownGroups.includes(group)) };
  }
  /* A refused stale save: say so and reload the latest stored schedule. */
  // The toast says the calendar "now shows the latest version", so it only
  // appears once the reload has finished.
  async function reloadAfterStaleChange(error = null){
    await loadData({ force:true });
    if (error?.deleted === true) deletedElsewhereToast();
    else changedElsewhereToast();
  }
  function deletedElsewhereToast(){
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere","Deleted by someone else") ?? "Deleted by someone else"),
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere_body","This item was deleted in another window, so your changes were not saved.") ?? "This item was deleted in another window, so your changes were not saved."),
      STALE_TOAST
    );
  }
  // Stays up until dismissed (or replaced): it asks the user to redo work.
  const STALE_TOAST = { tone:'warning', duration:600000 };
  function changedElsewhereToast(error = null){
    if (error?.deleted === true) { deletedElsewhereToast(); return; }
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere","Changed by someone else") ?? "Changed by someone else"),
      (globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere_body","This item was changed in another window. The calendar now shows the latest version; review it and apply your change again.") ?? "This item was changed in another window. The calendar now shows the latest version; review it and apply your change again."),
      STALE_TOAST
    );
  }
  function scheduleItemExists(eventId = ''){
    const id = String(eventId || '');
    return !!id && (allEvents.some((event) => String(event.id || '') === id) || floatingEvents.some((event) => String(event.id || '') === id));
  }
  /* The item being saved was deleted elsewhere: drop it, close its editor
   * (never reopen it as an empty placement) and say what happened. */
  function closeEditorForDeletedItem(eventId = ''){
    const id = String(eventId || '');
    allEvents = allEvents.filter((event) => String(event.id || '') !== id);
    floatingEvents = floatingEvents.filter((event) => String(event.id || '') !== id);
    events = visibleEvents();
    discardEventEditorDraft(id);
    if (String(eventEditorEventId || '') === id || String(eventDraftPopoverId || '') === id) {
      eventDraftPopoverId = '';
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      if (productionScheduleEventId === id || appointmentScheduleEventId === id || materialScheduleEventId === id) clearPlacementSelection();
      closeEventDraftPopover();
    }
    render();
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere","Deleted by someone else") ?? "Deleted by someone else"),
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere_body","This item was deleted in another window, so your changes were not saved.") ?? "This item was deleted in another window, so your changes were not saved."),
      STALE_TOAST
    );
  }
  /* Before writing, make sure nobody else changed what this save changes
   * since this view loaded the item. On a conflict the calendar reloads and
   * the caller aborts, so a stale copy never overwrites a newer change. */
  async function eventChangedElsewhere(edited, stored){
    if (!stored?.id) return false;
    const check = await checkStoredScheduleEvent(stored, eventChangeGroups(stored, edited || stored));
    if (!check.conflict) return false;
    await reloadAfterStaleChange();
    return true;
  }
  function staleScheduleError(){
    const error = new Error('This item was changed in another window.');
    error.staleSchedule = true;
    return error;
  }
  /* After a refused stale save: reload, then reopen the editor on the latest
   * stored copy with the user's pending edits still layered on top. */
  /* The open editor while its save is on the way: fields locked, Save says
   * "Saving…" (a re-render of the editor clears it). */
  function setEventEditorSaving(saving = true){
    const pop = document.querySelector('.dash-event-popover');
    if (!pop) return;
    pop.classList.toggle('dash-event-saving', saving);
    pop.setAttribute('aria-busy', saving ? 'true' : 'false');
    const save = pop.querySelector('[data-event-save]');
    if (!save) return;
    if (saving) {
      if (!save.dataset.idleLabel) save.dataset.idleLabel = save.innerHTML;
      save.textContent = (globalThis.PlatformLanguage?.text("scheduling","m_saving","Saving…") ?? "Saving…");
      save.disabled = true;
    } else {
      if (save.dataset.idleLabel) save.innerHTML = save.dataset.idleLabel;
      delete save.dataset.idleLabel;
      save.disabled = false;
    }
  }
  async function handleStaleEditorSave(eventId = '', error = null){
    // Say so right away: the reload can take a while on a busy server.
    showToast(
      error?.deleted === true
        ? (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere","Deleted by someone else") ?? "Deleted by someone else")
        : (globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere","Changed by someone else") ?? "Changed by someone else"),
      (globalThis.PlatformLanguage?.text("scheduling","m_loading_latest","Loading the latest version…") ?? "Loading the latest version…"),
      STALE_TOAST
    );
    await loadData({ force:true });
    // Refused because the item no longer exists (or the reload shows it gone).
    if (error?.deleted === true || (dataLoaded && !scheduleRefreshFailedAt && eventId && !scheduleItemExists(eventId))) {
      closeEditorForDeletedItem(eventId);
      return;
    }
    changedElsewhereToast();
    reopenEventEditorAfterConflict(eventId, { stale:true });
  }
  function reopenEventEditorAfterConflict(eventId = '', options = {}){
    const id = String(eventId || '');
    if (!id || (String(eventEditorEventId || '') !== id && String(eventDraftPopoverId || '') !== id)) return;
    setTimeout(() => renderEventDraftPopover(editorAnchorFor(id), options.stale ? { stale:true } : {}), 0);
  }
  /* Close the editor and throw away its unsaved edits. The stored event was
   * never touched, so nothing needs restoring; a brand-new floating draft is
   * removed. A rail placement keeps its selection (placing continues on the
   * calendar) — only the popover closes. */
  function cancelEventEditor({ deferRender = false, restoreFocus = false } = {}){
    const ctx = eventEditorContext();
    discardEventEditorDraft();
    window.PlatformUI?.hideTooltip?.();
    // Keyboard close (Escape / ×) returns focus to the item it was opened from
    // (or to the day list it was opened from).
    const returnTo = dayListReturn && ctx?.event?.id && dayListReturn.eventId === String(ctx.event.id) ? dayListReturn.day : '';
    dayListReturn = null;
    const focusItem = () => {
      if (!restoreFocus || !ctx?.event?.id) return;
      if (returnTo) { openDayModal(`${returnTo}T12:00:00`); return; }
      if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return;
      const anchor = editorAnchorFor(ctx.event.id);
      if (anchor && !anchor.hasAttribute('tabindex') && !anchor.matches('button,a,[tabindex]')) anchor.setAttribute('tabindex', '-1');
      anchor?.focus?.({ preventScroll:true });
    };
    if (ctx && ctx.kind !== 'floating' && !ctx.editorOnly) {
      closeEventDraftPopover();
      focusItem();
      return;
    }
    if (ctx?.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event)) {
      floatingEvents = floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''));
    } else if (ctx) clearPlacementSelection();
    eventDraftPopoverId = '';
    eventEditorEventId = '';
    eventDraftProjectQuery = '';
    eventCustomerDetailsOpen = false;
    eventEquipmentDetailsOpen = false;
    closeEventDraftPopover();
    // An outside click can land on another calendar item; redraw after that
    // click is delivered so it still opens.
    if (deferRender) setTimeout(() => { render(); focusItem(); }, 0);
    else { render(); focusItem(); }
  }
  /* The date on screen: the Timeline's left edge (it scrolls freely), else
   * the anchor. */
  function shownScheduleDate(){
    if (viewMode === 'gantt') return startOfDay(validDate(ganttVisibleRange?.start)) || anchorDate;
    return anchorDate;
  }
  /* History depth of the entry on screen, so a Back/Forward can be undone
   * ("Keep editing") by stepping the other way. */
  let scheduleNavDepth = null;
  function currentNavDepth(){
    const depth = Number(window.history?.state?.fmNavigation?.depth);
    return Number.isFinite(depth) ? depth : null;
  }
  function rememberScheduleNavDepth(){ scheduleNavDepth = currentNavDepth(); }
  window.addEventListener('fm:route-state:updated', (event) => {
    const detail = event?.detail || {};
    // Writes (push/replace) and finished route applications; not the start
    // of a Back/Forward, whose depth is the one being decided on.
    if (detail.history !== 'apply' || detail.applying === false) rememberScheduleNavDepth();
  });
  function editorHasUnsavedEdits(){
    if (!document.querySelector('.dash-event-popover')) return false;
    const ctx = eventEditorContext();
    if (!ctx || (ctx.kind !== 'floating' && !ctx.editorOnly)) return false;
    const id = String(ctx.event?.id || '');
    const disposable = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    return disposable || (!!eventEditorDraft && String(eventEditorDraft.id || '') === id && Object.keys(eventEditorDraft.patch || {}).length > 0);
  }
  /* Back/Forward with unsaved edits: ask before the calendar moves.
   * Discard closes the editor and lets the route apply; Keep editing steps
   * history back to the entry the editor belongs to (the calendar never
   * moved, so the editor stays anchored) and focus returns into it.
   * -> true when the route may apply. */
  async function confirmRouteLeavesEditor(){
    if (!editorHasUnsavedEdits()) return true;
    const ctx = eventEditorContext();
    const id = String(ctx?.event?.id || '');
    const fromDepth = scheduleNavDepth;
    const arrivedDepth = currentNavDepth();
    const label = clean(ctx?.event?.title) || 'this event';
    settleEditorAfterRouteChange.pending = true;
    let discard = true;
    try {
      discard = window.PlatformUI?.confirm
        ? await window.PlatformUI.confirm(((v0) => globalThis.PlatformLanguage?.text("scheduling","m_4d82f3aea25496",`You have unsaved changes to “${v0}”. Discard them?`,{v0}) ?? `You have unsaved changes to “${v0}”. Discard them?`)(label), { title:(globalThis.PlatformLanguage?.text("scheduling","m_b3ebdfc21e717e","Unsaved changes") ?? "Unsaved changes"), okLabel:'Discard', cancelLabel:'Keep editing', danger:true, defaultFocus:'cancel' })
        : true;
    } finally {
      settleEditorAfterRouteChange.pending = false;
    }
    if (!editorStillShows(id)) return true;
    if (discard) {
      cancelEventEditor();
      return true;
    }
    const steps = fromDepth !== null && arrivedDepth !== null ? fromDepth - arrivedDepth : 0;
    if (steps) window.history.go(steps);
    else setTimeout(() => syncScheduleRoute({ scheduleView:viewMode, date:routeDate(shownScheduleDate()) }, { history:'replace', source:'scheduling-date', ownedKeys:['scheduleView','date'] }), 0);
    const pop = document.querySelector('.dash-event-popover');
    if (pop && !pop.contains(document.activeElement)) {
      (pop.querySelector('[data-event-title]:not([disabled])') || pop.querySelector('input:not([disabled]),textarea:not([disabled]),button:not([disabled])'))?.focus?.({ preventScroll:true });
    }
    return false;
  }
  /* A link with a date/view/chips value that can't be used falls back to a
   * working one; the URL is corrected to what is shown. */
  function normalizeScheduleRoute(route = {}){
    const patch = {};
    const rawDate = clean(route.date);
    if (rawDate) {
      const parsed = parseRouteDate(rawDate);
      const shown = routeDate(parsed || shownScheduleDate());
      if (shown !== rawDate) patch.date = shown;
    }
    const routeView = clean(route.scheduleView);
    if (routeView && routeView !== viewMode && !(routeView === 'calendar' && standaloneScheduleSurface() === 'calendar' && CALENDAR_VIEWS.includes(viewMode))) patch.scheduleView = viewMode;
    if (clean(route.scheduleType) && !scheduleTypesFromRoute(route.scheduleType)) patch.scheduleType = scheduleTypeRouteValue();
    if (clean(route.day) && !parseRouteDate(route.day)) patch.day = null;
    if (!Object.keys(patch).length) return;
    setTimeout(() => syncScheduleRoute(patch, { history:'replace', source:'schedule-restore', ownedKeys:Object.keys(patch) }), 0);
  }
  /* Browser Back/Forward moved the calendar under an open editor: a clean
   * editor closes; unsaved edits ask before they are thrown away (Keep
   * editing leaves the editor open on the new range). Rail placements keep
   * their selection, as paging does. */
  async function settleEditorAfterRouteChange(){
    if (!document.querySelector('.dash-event-popover')) return;
    const ctx = eventEditorContext();
    if (!ctx || (ctx.kind !== 'floating' && !ctx.editorOnly)) return;
    const id = String(ctx.event?.id || '');
    const disposable = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    const unsaved = disposable || (!!eventEditorDraft && String(eventEditorDraft.id || '') === id && Object.keys(eventEditorDraft.patch || {}).length > 0);
    if (!unsaved) { cancelEventEditor(); return; }
    if (settleEditorAfterRouteChange.pending) return;
    settleEditorAfterRouteChange.pending = true;
    try {
      const label = clean(ctx.event?.title) || 'this event';
      const discard = window.PlatformUI?.confirm
        ? await window.PlatformUI.confirm(((v0) => globalThis.PlatformLanguage?.text("scheduling","m_4d82f3aea25496",`You have unsaved changes to “${v0}”. Discard them?`,{v0}) ?? `You have unsaved changes to “${v0}”. Discard them?`)(label), { title:(globalThis.PlatformLanguage?.text("scheduling","m_b3ebdfc21e717e","Unsaved changes") ?? "Unsaved changes"), okLabel:'Discard', cancelLabel:'Keep editing', danger:true, defaultFocus:'cancel' })
        : true;
      if (!editorStillShows(id)) return;
      if (discard) cancelEventEditor();
      else renderEventDraftPopover(editorAnchorFor(id));
    } finally {
      settleEditorAfterRouteChange.pending = false;
    }
  }
  /* Outside click: same as Cancel for an event being edited; a rail
   * placement only closes its popover and keeps the selection. */
  /* Header navigation (Prev/Today/Next, views, Show chips) moves the calendar
   * away from the item being edited: with typed edits it asks first, like
   * browser Back does. The click is held and replayed only on Discard. */
  const EDITOR_GUARDED_CONTROLS = ['data-dash-nav', 'data-dash-today', 'data-dash-view', 'data-schedule-type-toggle'];
  function dismissEventEditor(target){
    const draftChip = target?.closest?.('[data-prs-event-id],[data-psv-gantt-bar]');
    if (draftChip && placementWaitingItem() && !eventEditorEventId && !eventDraftPopoverId
      && placementDraftIds().has(clean(draftChip.getAttribute('data-prs-event-id') || draftChip.getAttribute('data-psv-gantt-bar')))) return;
    const control = target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const typedEdits = !!eventEditorDraft && Object.keys(eventEditorDraft.patch || {}).length > 0 && editorHasUnsavedEdits();
    if (!control || !typedEdits || !window.PlatformUI?.confirm) {
      cancelEventEditor({ deferRender:true });
      return;
    }
    const attr = EDITOR_GUARDED_CONTROLS.find((name) => control.hasAttribute(name));
    const selector = `[${attr}="${String(control.getAttribute(attr) || "").replace(/"/g, "\\\"")}"]`;
    const hold = (clickEvent) => {
      if (!control.contains(clickEvent.target)) return;
      clickEvent.preventDefault();
      clickEvent.stopImmediatePropagation();
    };
    document.addEventListener("click", hold, true);
    setTimeout(() => document.removeEventListener("click", hold, true), 600);
    const ctx = eventEditorContext();
    const id = String(ctx?.event?.id || "");
    // Name the item as saved, not with the title being typed.
    const label = clean(baseEventEditorContext()?.event?.title) || clean(ctx?.event?.title) || "this event";
    window.PlatformUI.confirm(((v0) => globalThis.PlatformLanguage?.text("scheduling","m_4d82f3aea25496",`You have unsaved changes to “${v0}”. Discard them?`,{v0}) ?? `You have unsaved changes to “${v0}”. Discard them?`)(label), { title:(globalThis.PlatformLanguage?.text("scheduling","m_b3ebdfc21e717e","Unsaved changes") ?? "Unsaved changes"), okLabel:"Discard", cancelLabel:"Keep editing", danger:true, defaultFocus:"cancel" }).then((discard) => {
      if (!editorStillShows(id)) return;
      if (!discard) {
        document.querySelector(".dash-event-popover [data-event-title]")?.focus();
        return;
      }
      cancelEventEditor();
      (control.isConnected ? control : rootEl?.querySelector(selector))?.click();
    });
  }
  /* Keyboard activation (Enter/Space, detail 0) of a header control never
   * passes the pointer check above: guard it the same way. */
  document.addEventListener('click', (event) => {
    if (event.detail !== 0 || !rootEl?.contains?.(event.target)) return;
    const control = event.target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const pop = document.querySelector('.dash-event-popover');
    if (!control || !pop || pop.contains(control) || (!eventEditorEventId && !eventDraftPopoverId)) return;
    const typedEdits = !!eventEditorDraft && Object.keys(eventEditorDraft.patch || {}).length > 0 && editorHasUnsavedEdits();
    if (!typedEdits) { cancelEventEditor({ deferRender:true }); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    dismissEventEditor(control);
  }, true);
  /* Escape closes only the topmost layer: an open date/time picker or dialog
   * handles its own Escape, then the assignee menus, the project results and
   * the equipment picker inside the editor, and only then the editor. */
  function handleEventEditorEscape(pop, event){
    if (!pop?.isConnected) return false;
    if (document.querySelector('fm-date-time-picker') || document.querySelector('.fm-dialog-backdrop')) return false;
    const consume = () => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.(); return true; };
    if (document.querySelector('.dash-assignee-popover')) { closeAssignmentMenu(); return consume(); }
    const assignMenu = pop.querySelector('[data-event-assign-menu]:not([hidden])');
    if (assignMenu) {
      assignMenu.hidden = true;
      pop.querySelector('[data-event-assign-add]')?.setAttribute('aria-expanded', 'false');
      pop.querySelector('[data-event-assign-add]')?.focus();
      return consume();
    }
    const results = pop.querySelector('[data-event-project-results]:not([hidden])');
    if (results) {
      results.hidden = true;
      eventDraftProjectQuery = '';
      return consume();
    }
    const equipmentPicker = pop.querySelector('[data-equipment-picker][open]');
    if (equipmentPicker) {
      equipmentPicker.open = false;
      equipmentPicker.querySelector('summary')?.focus();
      return consume();
    }
    // The "apply to which events?" choice: Escape is its Back button, the
    // edit stays in the editor.
    const scopeBack = pop.querySelector('[data-event-recurrence-scope] [data-event-scope-back]');
    if (scopeBack) {
      scopeBack.click();
      return consume();
    }
    cancelEventEditor({ deferRender:true, restoreFocus:true });
    return consume();
  }
  function eventRecurrenceOptions(popover){
    const enabled = popover?.querySelector('[data-event-recurring]')?.checked === true;
    const endMode = clean(popover?.querySelector('[data-event-recurrence-end-mode]')?.value || 'never');
    const endDate = clean(popover?.querySelector('[data-event-recurrence-end]')?.value || '');
    const occurrenceCount = Math.max(1, Math.min(240, Math.round(Number(popover?.querySelector('[data-event-recurrence-count]')?.value || 1) || 1)));
    const amount = Number.parseFloat(popover?.querySelector('[data-event-billing-amount]')?.value || '');
    const expense = Number.parseFloat(popover?.querySelector('[data-event-expense-amount]')?.value || '');
    return {
      enabled,
      recurrence: {
        frequency: clean(popover?.querySelector('[data-event-recurrence-frequency]')?.value || 'monthly') || 'monthly',
        interval: Math.max(1, Math.round(Number(popover?.querySelector('[data-event-recurrence-interval]')?.value || 1) || 1)),
        end_at: endMode === 'date' && endDate ? new Date(`${endDate}T23:59:59`).toISOString() : '',
        occurrence_count: endMode === 'count' ? occurrenceCount : null
      },
      billing: {
        enabled: Number.isFinite(amount) && amount > 0,
        amount_cents: Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100)) : 0,
        frequency: clean(popover?.querySelector('[data-event-billing-frequency]')?.value || 'monthly') || 'monthly'
      },
      expenses: {
        enabled: Number.isFinite(expense) && expense > 0,
        amount_cents: Number.isFinite(expense) ? Math.max(0, Math.round(expense * 100)) : 0
      }
    };
  }
  function recurrencePayloadForEvent(event = {}, options = {}){
    const start = eventStart(event);
    const end = eventEnd(event);
    const duration = start && end && end > start ? Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000)) : 60;
    const type = eventTypeId(event) || 'custom';
    const payload = {
      branch_id: branchId(),
      project_id: clean(event.project_id),
      title: clean(event.title || event.project_title) || 'Recurring appointment',
      start_at: start?.toISOString(),
      recurrence: options.recurrence,
      event_template: {
        title: clean(event.title || event.project_title) || 'Recurring appointment',
        description: clean(event.description || event.notes),
        notes: clean(event.notes || event.description),
        event_type_default_id: type,
        type_id: type,
        event_type_id: type,
        duration_minutes: duration,
        assigned_user_ids: Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : [],
        assigned_users: Array.isArray(event.assigned_users) ? event.assigned_users : [],
        resource_refs: Array.isArray(event.resource_refs) ? event.resource_refs : [],
        resource_requirements: Array.isArray(event.resource_requirements) ? event.resource_requirements : [],
        customer_visible: event.customer_visible === true,
        customer_show_title: event.customer_show_title !== false,
        customer_show_crew: event.customer_show_crew === true,
        customer_description: clean(event.customer_description)
      },
      billing: options.billing,
      expenses: options.expenses
    };
    if (!clean(event.recurrence_series_id)) return payload;
    // Editing an existing series from one of its occurrences: name the
    // occurrence and its edited times instead of re-anchoring the series on it.
    delete payload.start_at;
    delete payload.project_id;
    payload.scope = options.scope === 'following' ? 'following' : 'all';
    payload.event_id = clean(event.id);
    payload.occurrence_key = clean(event.recurrence_occurrence_key);
    payload.occurrence_start_at = start?.toISOString() || '';
    payload.occurrence_end_at = end?.toISOString() || '';
    // Only send what the editor actually shows: project occurrences have no
    // cadence fields and the charge/cost inputs start empty.
    if (!options.hasRecurrenceFields) delete payload.recurrence;
    if (!options.billing?.enabled) delete payload.billing;
    if (!options.expenses?.enabled) delete payload.expenses;
    if (options.stopRepeating) {
      const day = start || new Date();
      return {
        scope: 'all',
        event_id: payload.event_id,
        occurrence_key: payload.occurrence_key,
        recurrence: { end_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59).toISOString(), occurrence_count: null }
      };
    }
    return payload;
  }
  function recurrenceSummaryText(recurrence = {}){
    const rule = recurrence && typeof recurrence === 'object' ? recurrence : {};
    const frequency = clean(rule.frequency || 'monthly').toLowerCase();
    const interval = Math.max(1, Math.round(Number(rule.interval || 1) || 1));
    const units = { daily:['day', 'days', 'daily'], weekly:['week', 'weeks', 'weekly'], monthly:['month', 'months', 'monthly'], quarterly:['quarter', 'quarters', 'quarterly'], yearly:['year', 'years', 'yearly'] }[frequency] || ['month', 'months', 'monthly'];
    const cadence = interval === 1 ? `Repeats ${units[2]}` : `Repeats every ${interval} ${units[1]}`;
    const count = Math.round(Number(rule.occurrence_count) || 0);
    const endAt = clean(rule.end_at) ? new Date(rule.end_at) : null;
    // An end date (set when the series was ended or split) is the effective
    // limit even if the original rule also counted occurrences.
    const ending = endAt && Number.isFinite(endAt.getTime())
      ? `until ${endAt.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' })}`
      : count > 0
        ? `${count} time${count === 1 ? '' : 's'}`
        : 'no end date';
    return (globalThis.PlatformLanguage?.text("scheduling","m_recurrence_summary",`${cadence} · ${ending}`,{ cadence, ending }) ?? `${cadence} · ${ending}`);
  }
  // Saving an occurrence asks which part of the series the change is for.
  function showRecurrenceScopeChoice(options = {}){
    const pop = document.querySelector('.dash-event-popover');
    const actions = pop?.querySelector('.dash-event-pop-actions');
    if (!pop || !actions) return;
    pop.querySelector('[data-event-recurrence-scope]')?.remove();
    const toggle = pop.querySelector('[data-event-recurring]');
    const stopping = !!toggle && !toggle.checked;
    const text = (key, fallback) => globalThis.PlatformLanguage?.text("scheduling", key, fallback) ?? fallback;
    const choices = stopping
      ? [['this', text('m_scope_this_only', 'Keep repeating, save this event')], ['stop', text('m_scope_stop', 'End the series after this event')]]
      : [['this', text('m_scope_this', 'This event')], ['following', text('m_scope_following', 'This and following')], ['all', text('m_scope_all', 'All events')]];
    const box = document.createElement('div');
    box.className = 'dash-event-notice';
    box.setAttribute('data-event-recurrence-scope', '');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', text('m_scope_label', 'Apply changes to'));
    box.style.cssText = 'order:-1;flex:1 1 100%;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 2px';
    box.innerHTML = `<span style="flex:1 1 0;min-width:0">${escapeHtml(stopping ? text('m_scope_stop_label', 'Recurring is off for this event. What should happen to the series?') : text('m_scope_prompt', 'This event repeats. Apply your changes to:'))}</span><button type="button" class="dash-event-view-btn" data-event-scope-back style="height:28px">${escapeHtml(text('m_scope_back', 'Back'))}</button><span style="flex-basis:100%;height:0" aria-hidden="true"></span>${choices.map(([scope, label], index) => `<button type="button" class="${index === 0 ? 'dash-event-save' : 'dash-event-view-btn'}" data-event-scope="${scope}">${escapeHtml(label)}</button>`).join('')}`;
    actions.style.flexWrap = 'wrap';
    actions.insertBefore(box, actions.firstChild);
    // The choice sits in the sticky footer; keep the title and time (what is
    // being saved) in view above it. A phone tray's footer is not sticky: the
    // choice is scrolled into view instead.
    if (getComputedStyle(actions).position === 'sticky') pop.scrollTop = 0;
    else box.scrollIntoView({ block:'nearest' });
    box.querySelectorAll('[data-event-scope]').forEach((button) => button.addEventListener('click', () => {
      const scope = button.getAttribute('data-event-scope');
      box.remove();
      saveEventEditor({ ...options, scope: scope === 'stop' ? 'all' : scope, stopRepeating: scope === 'stop' });
    }));
    box.querySelector('[data-event-scope-back]')?.addEventListener('click', () => {
      box.remove();
      pop.querySelector('[data-event-save]')?.focus();
    });
    box.querySelector('[data-event-scope]')?.focus();
  }
  async function saveRecurrenceSeriesEdit(ctx, seriesId, options = {}){
    const event = ctx.event || {};
    const api = window.PlatformAPI?.projects;
    if (!api?.updateRecurrenceSeries) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_0c17d9fba77f09","Could not save recurring item") ?? "Could not save recurring item"), (globalThis.PlatformLanguage?.text("scheduling","m_1e0aba808770e4","Recurring series are not available.") ?? "Recurring series are not available."), false);
      return;
    }
    const payload = recurrencePayloadForEvent(event, options);
    closeEventDraftPopover();
    try {
      await api.updateRecurrenceSeries(orgId(), seriesId, payload);
      discardEventEditorDraft();
      if (ctx.editorOnly) clearPlacementSelection();
      eventDraftPopoverId = '';
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      render();
      await loadData({ force: true });
      window.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
      const title = options.stopRepeating ? 'Series ended' : payload.scope === 'following' ? 'This and following events updated' : 'All events updated';
      const body = options.stopRepeating ? 'Occurrences after this event were removed.' : 'Occurrences you changed on their own keep their own changes.';
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_series_saved_title",title) ?? title), (globalThis.PlatformLanguage?.text("scheduling","m_series_saved_body",body) ?? body), true);
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_0c17d9fba77f09","Could not save recurring item") ?? "Could not save recurring item"), scheduleSaveErrorMessage(error, 'Try again.'), false);
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(event.id), { error }), 0);
    }
  }
  async function skipRecurrenceOccurrence(ctx, draft = {}, button = null){
    const seriesId = clean(draft.recurrence_series_id);
    const eventId = clean(draft.id);
    if (!seriesId || !eventId) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    const api = window.PlatformAPI?.projects;
    if (!api?.updateRecurrenceOccurrence) return;
    const label = clean(draft.title || draft.project_title) || 'this occurrence';
    const approved = window.PlatformUI?.confirm
      ? await window.PlatformUI.confirm(((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_e41dbeb6f22070",`Skip “${v0}” on ${v1}? The rest of the series stays as it is.`,{v0,v1}) ?? `Skip “${v0}” on ${v1}? The rest of the series stays as it is.`)(label,formatEventDraftTime(draft)), { title: (globalThis.PlatformLanguage?.text("scheduling","m_5077e1ccd2528c","Skip this occurrence") ?? "Skip this occurrence"), okLabel: 'Skip', cancelLabel: 'Keep it', danger:true, defaultFocus:'cancel' })
      : true;
    if (!approved) return;
    if (button) button.disabled = true;
    try {
      await api.updateRecurrenceOccurrence(orgId(), seriesId, eventId, 'skipped');
      discardEventEditorDraft();
      closeEventDraftPopover();
      if (ctx?.editorOnly) clearPlacementSelection();
      const hide = (item) => String(item?.id || '') === eventId ? { ...item, status:'cancelled' } : item;
      floatingEvents = floatingEvents.map(hide);
      allEvents = allEvents.map(hide);
      events = events.map(hide);
      eventDraftPopoverId = '';
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      render();
      await loadData({ force: true });
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_47d3ac4604e4e7","Occurrence skipped") ?? "Occurrence skipped"), (globalThis.PlatformLanguage?.text("scheduling","m_a6239fa7d881e6","The rest of the series is unchanged.") ?? "The rest of the series is unchanged."), true);
    } catch (error) {
      if (button) button.disabled = false;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_03e6d946504c88","Could not skip occurrence") ?? "Could not skip occurrence"), scheduleSaveErrorMessage(error, 'Try again.'), false);
    }
  }
  async function saveEventEditor(recurrenceOptions = {}){
    const ctx = eventEditorContext();
    if (!ctx) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    // The title field is what the user sees: a company item's stored copy
    // falls back to its type name ("Other"), so an emptied field would
    // otherwise save that placeholder silently.
    const shownTitleInput = document.querySelector('.dash-event-popover [data-event-title]');
    const titleMissing = shownTitleInput && !shownTitleInput.disabled ? !clean(shownTitleInput.value) : !clean(ctx.event?.title);
    // A new event left untitled is saved with the default its field shows.
    const hasDefaultTitle = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    if (titleMissing && !hasDefaultTitle && (ctx.kind === 'floating' || ctx.editorOnly)) {
      const titleInput = shownTitleInput;
      titleInput?.classList.add('invalid');
      titleInput?.setAttribute('aria-invalid', 'true');
      titleInput?.focus();
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_title_required","Add a title") ?? "Add a title"), (globalThis.PlatformLanguage?.text("scheduling","m_title_required_body","Give this event a title before saving.") ?? "Give this event a title before saving."), false);
      return;
    }
    const recurrenceSeriesId = clean(ctx.event?.recurrence_series_id);
    if (recurrenceSeriesId) {
      // An occurrence of a series: "This event" is an ordinary save of this
      // occurrence (kept as an exception); the other scopes edit the series.
      const options = { ...recurrenceOptions, hasRecurrenceFields: recurrenceOptions.hasRecurrenceFields ?? !!document.querySelector('.dash-event-popover [data-event-recurrence-frequency]') };
      if (!options.scope) {
        showRecurrenceScopeChoice(options);
        return;
      }
      if (options.scope === 'following' || options.scope === 'all') {
        await saveRecurrenceSeriesEdit(ctx, recurrenceSeriesId, options);
        return;
      }
    }
    if (ctx.kind === 'floating' && recurrenceOptions.enabled && !recurrenceSeriesId) {
      const payload = recurrencePayloadForEvent(ctx.event, recurrenceOptions);
      if (!payload.start_at) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_1de685e881b782","Choose a time first") ?? "Choose a time first"), (globalThis.PlatformLanguage?.text("scheduling","m_52ca64c3f28350","Recurring items need a first calendar date and time.") ?? "Recurring items need a first calendar date and time."), false);
        return;
      }
      closeEventDraftPopover();
      try {
        await window.PlatformAPI?.projects?.createRecurrenceSeries?.(orgId(), payload);
        floatingEvents = floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''));
        discardEventEditorDraft();
        eventDraftPopoverId = '';
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
        render();
        await loadData({ force: true });
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_0c17d9fba77f09","Could not save recurring item") ?? "Could not save recurring item"), scheduleSaveErrorMessage(error, 'Try again.'), false);
        setTimeout(() => renderEventDraftPopover(editorAnchorFor(ctx.event.id)), 0);
      }
      return;
    }
    if (ctx.kind === 'floating') {
      const disposable = floatingEventIsDisposableDraft(baseEventEditorContext()?.event || {});
      const original = floatingEvents.find((event) => String(event.id || '') === String(ctx.event?.id || '')) || null;
      const saveButton = document.querySelector('.dash-event-popover [data-event-save]');
      if (saveButton) saveButton.disabled = true;
      // Write only this editor's changes on top of the latest stored copy; a
      // change elsewhere to the same fields refuses the save and reopens the
      // editor on the latest version with the pending edits kept.
      let editedFloating = ctx.event;
      if (!disposable && original) {
        const ownGroups = eventChangeGroups(original, ctx.event);
        const check = await checkStoredScheduleEvent(original, ownGroups);
        if (check.conflict) { await handleStaleEditorSave(ctx.event.id); return; }
        if (check.fresh && check.remoteGroups.length) editedFloating = decorateFloatingEvent(mergeEventChanges(check.fresh, ctx.event, ownGroups));
      }
      // Another item opened while the check ran keeps its editor.
      const savedId = String(ctx.event?.id || '');
      const stillShown = editorStillShows(savedId);
      if (stillShown) closeEventDraftPopover();
      // An event saved without picking a type is stored as "Other" (custom),
      // never with an undefined type.
      const typeFields = eventTypeId(editedFloating) ? {} : { type_id:'custom', event_type_id:'custom', event_type_default_id:'custom' };
      const next = updateFloatingEvent({
        ...editedFloating,
        ...typeFields,
        __draft: false,
        __activeDraft: false,
        status: 'scheduled'
      });
      if (stillShown) {
        eventDraftPopoverId = '';
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
      }
      render();
      try {
        const saved = await persistFloatingEvent(next);
        discardEventEditorDraft(savedId);
        updateFloatingEvent({
          ...next,
          ...saved,
          __draft: false,
          __activeDraft: false,
          status: 'scheduled'
        });
        reportEditorSaved(savedId, { ...next, ...saved });
        // No success toast: the event is on the calendar, and on a phone a
        // toast covers the calendar it just landed on (GP-146).
        render();
      } catch (error) {
        // A failed save reopens its editor only if no other item was opened
        // in the meantime.
        const reopen = editorStillShows(savedId);
        if (!disposable && original && isStaleSaveError(error)) {
          floatingEvents = [original, ...floatingEvents.filter((event) => String(event.id || '') !== String(original.id || ''))];
          if (reopen) {
            eventDraftPopoverId = String(original.id || '');
            eventEditorEventId = '';
          }
          await handleStaleEditorSave(original.id, error);
          return;
        }
        // A persisted event goes back to its stored state; the edits stay on
        // the editor's draft copy so the user can retry or cancel them. A new
        // draft stays a draft.
        const draft = disposable || !original
          ? updateFloatingEvent({ ...next, __draft: true, __activeDraft: true, status: 'draft' })
          : original;
        if (!disposable && original) floatingEvents = [original, ...floatingEvents.filter((event) => String(event.id || '') !== String(original.id || ''))];
        if (reopen) {
          eventDraftPopoverId = draft.id;
          eventEditorEventId = '';
        }
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_90522d8e2312ca","Event not saved") ?? "Event not saved"), scheduleSaveErrorMessage(error, 'Could not save the event.'), false);
        render();
        if (reopen) setTimeout(() => renderEventDraftPopover(editorAnchorFor(draft.id), { error }), 0);
      }
      return;
    }
    if (ctx.editorOnly) {
      const next = ctx.event;
      let savePayload = next;
      const Scheduling = window.PlatformScheduling;
      if (!Scheduling || !ctx.project?.id || !next?.id) return;
      const saveButton = document.querySelector('.dash-event-popover [data-event-save]');
      if (saveButton) saveButton.disabled = true;
      // The editor stays open ("Saving…") until the server answers; a refused
      // save reopens it on the latest version with the edits kept.
      setEventEditorSaving(true);
      const stored = allEvents.find((event) => String(event.id || '') === String(next.id || '')) || null;
      // Only this editor's own changes are written, on top of the latest
      // stored copy (a colleague's new description or equipment survives).
      // A change elsewhere to the same fields refuses the save instead.
      if (stored) {
        const ownGroups = eventChangeGroups(stored, next);
        const check = await checkStoredScheduleEvent(stored, ownGroups);
        if (check.conflict) {
          await handleStaleEditorSave(next.id);
          return;
        }
        if (check.fresh && check.remoteGroups.length) savePayload = mergeEventChanges(check.fresh, next, ownGroups);
      }
      savePayload = projectEventSavePayload(savePayload);
      // A time change moves linked items the same way a drag does: the
      // dependency/scope rules compare the stored range with the new one.
      const rangeChanged = !!stored && (eventStart(stored)?.getTime() !== eventStart(next)?.getTime() || eventEnd(stored)?.getTime() !== eventEnd(next)?.getTime());
      const related = rangeChanged
        ? await resolveRelatedReschedule(stored, {
          start:eventStart(next),
          end:eventEnd(next),
          all_day:next.all_day === true || clean(next.schedule_granularity) === 'date',
          schedule_granularity:next.schedule_granularity || (next.all_day === true ? 'date' : 'time')
        })
        : { cancelled:false, changes:[], leftOutOfOrder:0 };
      if (related.cancelled) {
        setEventEditorSaving(false);
        return;
      }
      try {
        const saved = await Scheduling.saveProjectEvent(orgId(), ctx.project, savePayload, schedulingConfig);
        // The items under it sit where the save put them.
        applyRelatedEvents(saved);
        // Another item opened while the save ran keeps its editor.
        if (editorStillShows(next.id)) closeEventDraftPopover();
        discardEventEditorDraft(next.id);
        const linked = related.changes?.length ? await saveRelatedRescheduleChanges(ctx.project, related.changes) : null;
        const report = combinedSaveReport(saved, linked);
        reportEditorSaved(next.id, next);
        const reportNote = `${assigneeConflictNote(report)}${blockedChildrenNote(report)}`;
        // Only reset the editor if it still shows this item: the user may
        // have opened another one while the save was running.
        if (editorStillShows(next.id)) {
          clearPlacementSelection();
          eventEditorEventId = '';
          eventDraftProjectQuery = '';
        }
        await loadData({ force: true });
        const movedNote = related.changes?.length ? ` ${related.changes.length} linked item${related.changes.length === 1 ? ' was' : 's were'} moved too.` : '';
        // Mention customer sharing only when it actually changed.
        const sharingChanged = !!stored && (stored.customer_visible === true) !== (next.customer_visible === true);
        const savedNote = sharingChanged
          ? (next.customer_visible === true ? 'This event is now shared with the customer.' : 'This event is no longer shared with the customer.')
          : 'Your changes are saved.';
        // A plain save shows nothing (GP-146); a toast is only for what the
        // calendar does not show: linked moves, sharing, order and conflicts.
        const outOfOrder = outOfOrderNote(related.leftOutOfOrder);
        if (sharingChanged || movedNote || outOfOrder || reportNote) {
          showToast((globalThis.PlatformLanguage?.text("scheduling","m_13c761fb4b644a","Event updated") ?? "Event updated"), `${savedNote}${movedNote}${outOfOrder}${reportNote}`, !reportNote);
        }
      } catch (error) {
        if (isStaleSaveError(error)) { await handleStaleEditorSave(next.id, error); return; }
        if (error?.relatedFailures) {
          // The item itself was saved; only some linked items were not.
          if (editorStillShows(next.id)) closeEventDraftPopover();
          discardEventEditorDraft(next.id);
          if (editorStillShows(next.id)) eventEditorEventId = '';
          showToast((globalThis.PlatformLanguage?.text("scheduling","m_55fc0d3f9b2c46","Some linked items were not moved") ?? "Some linked items were not moved"), error.message, false);
          await loadData({ force:true });
          return;
        }
        // Nothing was applied to the live calendar; reopen the editor on the
        // same draft with the server's reason next to the fields.
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_90522d8e2312ca","Event not saved") ?? "Event not saved"), scheduleSaveErrorMessage(error, 'Could not update the event.'), false);
        setTimeout(() => renderEventDraftPopover(editorAnchorFor(next.id), { error }), 0);
      }
      return;
    }
    // A placement draft: Save commits exactly like the draft's ✓. The editor
    // stays open with a busy Save until that finishes; a cancelled, failed or
    // timed-out save leaves it open on the kept draft.
    if (placementSaveBusy('save')) return;
    const placementPop = document.querySelector('.dash-event-popover');
    const placementSaveButton = placementPop?.querySelector('[data-event-save]');
    const placementSaveLabel = placementSaveButton?.innerHTML || '';
    if (placementSaveButton) {
      placementSaveButton.disabled = true;
      placementSaveButton.setAttribute('aria-busy', 'true');
      placementSaveButton.innerHTML = `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving","Saving…") ?? "Saving…")}`;
    }
    try {
      if (ctx.kind === 'production') {
        if (!productionScheduleDraft?.start && ctx.event?.start) productionScheduleDraft = { ...(productionScheduleDraft || {}), ...ctx.event };
        // Same commit as the draft's ✓: a bundle places all of its items.
        if (productionScheduleBundleKey) await confirmProductionBundleDraft(productionScheduleDraft);
        else await confirmProductionDraft();
      } else if (ctx.kind === 'materials') {
        if (!materialScheduleDraft?.start && ctx.event?.start) materialScheduleDraft = { ...(materialScheduleDraft || {}), ...ctx.event };
        await confirmMaterialDraft();
      } else if (ctx.kind === 'sales') {
        if (!appointmentScheduleDraft?.start && ctx.event?.start) appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), start: ctx.event.start };
        await confirmDashboardDraft();
      }
    } finally {
      if (placementPop?.isConnected) {
        if (!placementWaitingItem()?.start) closeEventDraftPopover();
        else if (placementSaveButton?.isConnected) {
          placementSaveButton.disabled = false;
          placementSaveButton.removeAttribute('aria-busy');
          placementSaveButton.innerHTML = placementSaveLabel;
        }
      }
    }
  }
  /* Sections (schedule groups). Shared by the editor's Delete and the
   * Timeline's section delete: deleting a section keeps its items on the
   * schedule and ungroups them (parent_event_id cleared) so none points at a
   * section that no longer exists. */
  function sectionItems(sectionId = ''){
    const Scheduling = window.PlatformScheduling;
    const id = String(sectionId || '');
    return id ? allEvents.filter((item) => String(Scheduling?.eventParentId?.(item) || item.parent_event_id || '') === id) : [];
  }
  function sectionDeleteMessage(section = {}){
    const count = sectionItems(section.id).length;
    const label = clean(section.title) || 'this section';
    return count
      ? `Delete the section “${label}”? Its ${count} item${count === 1 ? '' : 's'} stay${count === 1 ? 's' : ''} on the schedule and ${count === 1 ? 'is' : 'are'} no longer grouped. This cannot be undone.`
      : `Delete the section “${label}”? It has no items. This cannot be undone.`;
  }
  // -> number of items ungrouped; throws when one of them could not be saved.
  async function ungroupSectionItems(project, sectionId = ''){
    const Scheduling = window.PlatformScheduling;
    const items = sectionItems(sectionId);
    let done = 0;
    for (const item of items) {
      const next = { ...item, parent_event_id:'', placement:null, updated_at:new Date().toISOString() };
      await Scheduling.saveProjectEvent(orgId(), project, next, schedulingConfig);
      allEvents = allEvents.map((event) => String(event.id || '') === String(item.id || '') ? next : event);
      done += 1;
    }
    events = visibleEvents();
    return done;
  }
  /* Delete a section after confirmation; its items stay and are ungrouped.
   * -> true when deleted. */
  async function deleteScheduleSection(section = {}, project = null, options = {}){
    const Scheduling = window.PlatformScheduling;
    const sectionProject = project?.id ? project : eventProject(section);
    if (!section?.id || !sectionProject?.id || !Scheduling?.removeProjectEvent) return false;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), { tone:'info' });
      return false;
    }
    // options.confirmed: the caller already asked (e.g. over the Timeline's
    // Edit section dialog).
    const approved = options.confirmed === true || (window.PlatformUI?.confirm
      ? await window.PlatformUI.confirm(sectionDeleteMessage(section), { title:(globalThis.PlatformLanguage?.text("scheduling","m_7b78fd90e05b38","Delete section") ?? "Delete section"), okLabel:'Delete section', cancelLabel:'Keep section', danger:true, defaultFocus:'cancel' })
      : false);
    if (!approved) return false;
    try {
      const count = await ungroupSectionItems(sectionProject, section.id);
      await Scheduling.removeProjectEvent(orgId(), sectionProject, section.id, schedulingConfig);
      allEvents = allEvents.filter((event) => String(event.id || '') !== String(section.id));
      events = visibleEvents();
      await loadData({ force:true });
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_63ed89896ca1fd","Section deleted") ?? "Section deleted"), count ? `${count} item${count === 1 ? ' is' : 's are'} no longer grouped.` : `${clean(section.title) || 'The section'} was removed.`, true);
      return true;
    } catch (error) {
      await loadData({ force:true });
      if (isStaleSaveError(error)) { changedElsewhereToast(error); return false; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_2b971ca1f6d266","Section not deleted") ?? "Section not deleted"), scheduleSaveErrorMessage(error, 'Could not delete the section.'), false);
      return false;
    }
  }
  async function deleteEventEditor(ctx, draft, button = null){
    const eventId = clean(draft?.id);
    if (!eventId || eventId.startsWith('__')) return;
    if (ctx.kind !== 'floating' && window.PlatformScheduling?.eventIsSpan?.(draft) === true) {
      // A section: its items stay and are ungrouped (shared with Timeline).
      if (button) button.disabled = true;
      const deleted = await deleteScheduleSection(allEvents.find((event) => String(event.id || '') === eventId) || draft, ctx.project);
      if (button) button.disabled = false;
      if (deleted && editorStillShows(eventId)) {
        discardEventEditorDraft(eventId);
        eventDraftPopoverId = '';
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
        clearPlacementSelection();
        closeEventDraftPopover();
        render();
      }
      return;
    }
    const disposableFloatingDraft = ctx.kind === 'floating'
      && (draft.__draft === true || clean(draft.status).toLowerCase() === 'draft');
    const confirmDelete = window.PlatformUI?.confirm;
    if (!confirmDelete) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_fe99e3347c6980","Delete unavailable") ?? "Delete unavailable"), (globalThis.PlatformLanguage?.text("scheduling","m_f60adc85aab1a2","The styled confirmation system is not available.") ?? "The styled confirmation system is not available."), false);
      return;
    }
    const label = clean(draft.title || draft.project_title) || 'this event';
    // An occurrence of a series: only this one goes; the rest stay.
    const occurrence = !!clean(draft.recurrence_series_id);
    const approved = await confirmDelete(occurrence
      ? `Delete only this occurrence of “${label}” (${formatEventDraftTime(draft)})? The other events in the series stay. This cannot be undone.`
      : `Delete “${label}”? This cannot be undone.`, {
      title: (globalThis.PlatformLanguage?.text("scheduling","m_7f5580dbb3d648","Delete event") ?? "Delete event"),
      okLabel: 'Delete',
      cancelLabel: 'Keep event',
      danger: true
    });
    if (!approved) return;
    if (button) button.disabled = true;
    // Someone else changed the item since this view loaded it: deleting
    // would throw their change away unseen, so ask again.
    const loaded = disposableFloatingDraft ? null : (ctx.kind === 'floating' ? floatingEvents : allEvents).find((event) => String(event.id || '') === eventId);
    if (loaded) {
      const check = await checkStoredScheduleEvent(loaded, []);
      // Already deleted in another window: say so, as every other surface does.
      if (check.gone) {
        eventDraftPopoverId = '';
        eventEditorEventId = '';
        clearPlacementSelection();
        closeEventDraftPopover();
        await loadData({ force:true });
        showToast(
          (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere","Deleted by someone else") ?? "Deleted by someone else"),
          ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_6e7186064bbc75",`“${v0}” was already deleted in another window.`,{v0}) ?? `“${v0}” was already deleted in another window.`)(label),
          true
        );
        return;
      }
      if (check.fresh && check.remoteGroups.length) {
        const stillDelete = await confirmDelete(`“${label}” was changed by someone else since it was shown here. Delete it anyway?`, {
          title: (globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere_delete","Changed by someone else — delete anyway?") ?? "Changed by someone else — delete anyway?"),
          okLabel: 'Delete anyway',
          cancelLabel: 'Keep event',
          danger: true,
          defaultFocus: 'cancel'
        });
        if (!stillDelete) {
          if (button) button.disabled = false;
          await loadData({ force:true });
          return;
        }
      }
    }
    try {
      let savedProject = null;
      if (ctx.kind === 'floating') {
        if (!disposableFloatingDraft) {
          if (!window.PlatformAPI?.calendarEvents?.remove) throw new Error('Calendar event deletion is not configured.');
          const removed = await window.PlatformAPI.calendarEvents.remove(orgId(), eventId);
          // A request that never reached the server reports "missing".
          if (removed?.missing) throw new Error('The event could not be deleted: the server could not be reached. Check your connection and try again.');
        }
        floatingEvents = floatingEvents.filter((event) => String(event.id || '') !== eventId);
      } else {
        if (!ctx.project?.id || !window.PlatformScheduling?.removeProjectEvent) throw new Error('Project event deletion is not configured.');
        const result = await window.PlatformScheduling.removeProjectEvent(orgId(), ctx.project, eventId, schedulingConfig);
        savedProject = result?.project || null;
      }
      allEvents = allEvents.filter((event) => String(event.id || '') !== eventId);
      events = events.filter((event) => String(event.id || '') !== eventId);
      if (savedProject?.id) {
        projects = projects.map((project) => String(project.id || '') === String(savedProject.id) ? savedProject : project);
      } else if (ctx.project?.id) {
        projects = projects.map((project) => String(project.id || '') === String(ctx.project.id)
          ? { ...project, events:(Array.isArray(project.events) ? project.events : []).filter((event) => String(event.id || '') !== eventId) }
          : project);
      }
      eventDraftPopoverId = '';
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      clearPlacementSelection();
      closeEventDraftPopover();
      render();
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_2183488d5ed71c","Event deleted") ?? "Event deleted"), disposableFloatingDraft ? `${label} was discarded.` : `${label} was removed from the calendar.`, true);
    } catch (error) {
      if (button) button.disabled = false;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_ad38658fe6f432","Event not deleted") ?? "Event not deleted"), scheduleSaveErrorMessage(error, 'Could not delete the event.'), false);
    }
  }
  /* Assignee editor inside the event popover: shows every current assignee
   * (a crew/group is ONE chip — a reference, never expanded to its members),
   * with remove buttons and an add-menu of policy-eligible subjects. Only for
   * persisted events and floating items; placement drafts keep their own
   * single-assignee flow. */
  function eventAssigneeSectionHtml(ctx, draft){
    // Equipment reservation/maintenance windows hold a unit, not people.
    if (isEquipmentWindowEvent(draft)) return '';
    // Every other item shows who is on it, deliveries and rail placements
    // too (an unassigned appointment is the reason it is still waiting,
    // RAIL-15). They used to hide behind the editor's "advanced" button,
    // which is gone (GP-546).
    // Every crew/team and every person on the item is its own chip (a crew is
    // one reference, never expanded to its members).
    const crews = eventCrewRefs(draft);
    const assignees = editorAssignmentUserList(draft);
    const eligible = assignmentResourcesForEvent(draft);
    const eligibleIds = new Set(eligible.map((resource) => clean(resource.id)));
    const membersTitle = (id) => { const names = groupMemberIds(id).map(userDisplayName).filter(Boolean); return names.length ? ` title="${escapeHtml(`Members: ${names.join(', ')}`)}"` : ''; };
    const assigneeChip = (id, name, icon = '') => ("<span class=\"dash-event-assignee-chip " + String(eligibleIds.has(id) ? '' : 'warn') + "\" " + String(eligibleIds.has(id) ? (icon ? membersTitle(id) : '') : 'title="Not eligible for this event type — saving may be rejected"') + ">" + (icon ? `<i class="fas ${icon}" aria-hidden="true"></i> ` : '') + String(escapeHtml(name)) + "<button type=\"button\" data-event-assign-remove=\"" + String(escapeHtml(id)) + "\" aria-label=\"" + ((v4) => globalThis.PlatformLanguage?.text("scheduling","m_ab4ce544c27195",`Remove ${v4}`,{v4}) ?? `Remove ${v4}`)(escapeHtml(name)) + "\">" + (globalThis.PlatformLanguage?.text("scheduling","m_dd0c616953d455","&times;") ?? "&times;") + "</button></span>");
    const chips = [
      ...crews.map((crew) => assigneeChip(crew.id, crew.name || userDisplayName(crew.id), 'fa-users')),
      ...assignees.map((user) => assigneeChip(user.id, user.name))
    ].join('');
    // Work items list crews first, other items people first; each group
    // alphabetical.
    const isPerson = (resource) => clean(resource.subject_type || resource.resource_kind) === 'organization_user';
    const crewsFirst = isProductionEvent(draft);
    const options = eligible
      .filter((resource) => !crews.some((crew) => crew.id === clean(resource.id) || groupMemberIds(crew.id).includes(clean(resource.id))) && !assignees.some((user) => user.id === clean(resource.id)))
      .slice()
      .sort((a, b) => ((isPerson(a) === crewsFirst ? 1 : 0) - (isPerson(b) === crewsFirst ? 1 : 0)) || clean(a.name).localeCompare(clean(b.name), undefined, { sensitivity:'base' }))
      .map((resource) => `<button type="button" data-event-assign-id="${escapeHtml(resource.id)}"${isPerson(resource) ? '' : membersTitle(clean(resource.id))}>${escapeHtml(resource.name)}${clean(resource.subject_type || resource.resource_kind) === 'organization_user' ? '' : ` <small>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d3cad057a8d23c","(assigns the whole team as one unit)") ?? "(assigns the whole team as one unit)")}</small>`}</button>`)
      .join('');
    // One row: who is on it, scrolling sideways when it is long, and a
    // round add button the height of a chip that never scrolls away.
    const addLabel = clean(globalThis.PlatformLanguage?.htmlText("scheduling","m_8803dece55359d"," Add") ?? " Add");
    const missing = chips ? null : assigneePillWarning(draft);
    return `<div class="dash-event-assignees">
      <div class="dash-event-assignees-row"><strong class="dash-event-assignees-label">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2f9d72baaebef0","Assigned") ?? "Assigned")}</strong><div class="dash-event-assignee-chips" data-event-assignee-chips>${String(chips || (missing ? `<span class="dash-event-assignee-missing" data-event-assignee-missing="${escapeHtml(missing.code)}">${escapeHtml(assigneePillLabel(missing))}</span>` : `<span class="dash-event-assignee-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_8a993ed9b573b4","Unassigned") ?? "Unassigned")}</span>`))}</div><button type="button" class="dash-event-assign-add" data-event-assign-add aria-expanded="false" aria-label="${addLabel}" title="${addLabel}"><i class="fas fa-plus" aria-hidden="true"></i></button></div>
      <div class="dash-event-assign-menu" data-event-assign-menu hidden>${String(options || `<div class="dash-event-assignee-empty" style="padding:7px 9px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0a906f5bfd87a7","Nobody else is eligible for this event type.") ?? "Nobody else is eligible for this event type.")}</div>`)}</div>
    </div>`;
  }
  /* The appointment editor is the flow `schedule_event` (config library `flow_template/schedule_event`, flows.md
   * "The appointment editor"): its parts are module blocks over event-blocks.js, its window the `event_editor` style.
   * Loaded once a page (when Scheduling opens, read again after a minute), then drawn synchronously on every render:
   * the style's frame, each step's blocks in the flow's order (our parts from `partsHtml`, any other block kind the
   * organization added through its renderer), and the footer the host says. The writers stay saveEventEditor's. */
  const eventEditorFlow = (() => {
    const FLOW_ID = 'schedule_event', BLOCKS = '/libraries/apps/scheduling/event-blocks.js';
    const here = document.currentScript?.src || new URL('/libraries/apps/scheduling/app.js', location.href).href;
    const version = new URL(here).searchParams.get('v') || '';
    let loaded = null, pending = null;
    const flowsBase = () => new URL((clean(window.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
    function script(src){
      return new Promise((resolve, reject) => {
        const tag = document.createElement('script'); tag.src = src;
        tag.onload = resolve; tag.onerror = () => { tag.remove(); reject(new Error('The event editor could not be loaded.')); };
        document.head.append(tag);
      });
    }
    async function load(){
      if (loaded && Date.now() - loaded.at < 60_000 && loaded.orgId === orgId()) return loaded;
      return pending ||= (async () => {
        if (!window.FirstMateFlows?.host) await script(new URL('../../flows/flow-player.js', here).href);
        const answer = await window.PlatformAPI.request(`${flowsBase()}/organizations/${encodeURIComponent(orgId())}/flows/${FLOW_ID}`);
        const flow = answer?.flow?.definition;
        if (!flow || !Array.isArray(flow.steps)) throw new Error('The event editor could not be loaded.');
        const played = await window.FirstMateFlows.host({ flow, style:'event_editor', surface:'modal' });
        played.frame.destroy();
        const module = await import(`${BLOCKS}${version ? `?v=${encodeURIComponent(version)}` : ''}`);
        loaded = { flow, style:window.FirstMateFlows.styleOf('event_editor'), renderer:played.renderer, module, at:Date.now(), orgId:orgId() };
        return loaded;
      })().finally(() => { pending = null; });
    }
    window.addEventListener('fm:flows:changed', () => { if (loaded) loaded.at = 0; });
    return { load, ready: () => loaded?.style ? loaded : null, BLOCKS };
  })();
  function playEventEditor(editor, { label, parts, nav, handlers }){
    const frame = editor.style.mount(null, { flow:editor.flow, label, handlers });
    const services = { event:{ part:(name) => String(parts[name] || '') } };
    for (const step of editor.flow.steps || []) {
      const el = document.createElement('div');
      frame.add(el, { step });
      for (const block of step.blocks || []) {
        const ours = block?.kind === 'module' && clean(block.src).split('?')[0] === eventEditorFlow.BLOCKS;
        const ctx = { block, step, options:block.options || {}, value:undefined, answers:{}, orgId:orgId(), where:'event_editor', surface:'modal', audience:'staff', preview:false,
          place:null, services, change(){}, navChanged(){}, advance(){}, live:() => ({}), mount:() => null, busy:() => false,
          L:(key, fallback) => window.FirstMateFlows?.util?.L?.(key, fallback) ?? fallback, esc:escapeHtml };
        try {
          if (ours) { editor.module.mount(el, ctx); continue; }
          const box = document.createElement('div');
          el.append(box);
          editor.renderer(block.kind)?.mount(box, ctx);
        } catch (failure) { console.warn('[scheduling] an editor part failed to draw', block?.kind, failure); }
      }
    }
    frame.nav(nav);
    return frame.dialog;
  }
  /* Opens an appointment's editor from outside the calendar (the assistant's flows_play, schedule_event): the calendar
   * goes to the item's day and its editor opens as a click on it would. `onProgress` / `onDone` hear what is saved. */
  let editorPlayCallbacks = null;
  async function openScheduleEventEditor(eventId = '', { projectId = '', onProgress = null, onDone = null } = {}){
    const id = clean(eventId);
    if (!id) return false;
    const known = () => floatingEvents.find((item) => clean(item.id) === id) || allEvents.find((item) => clean(item.id) === id) || null;
    let event = known();
    if (!event) {
      const stored = await fetchStoredScheduleEvent({ id, project_id:clean(projectId), ...(clean(projectId) ? {} : { floating_event:true }) }).catch(() => null);
      if (stored && (stored.floating_event === true || id.startsWith('floating_')) && !known()) floatingEvents.push(stored);
      event = known() || null;
    }
    if (!event) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_event_not_found","Event not found") ?? "Event not found"), (globalThis.PlatformLanguage?.text("scheduling","m_event_not_found_detail","It may have been deleted, or it is not on a schedule you can see.") ?? "It may have been deleted, or it is not on a schedule you can see."), false);
      return false;
    }
    editorPlayCallbacks = { id, onProgress, onDone };
    const start = validDate(eventStart(event));
    if (start && !editorAnchorFor(id)) {
      anchorDate = startOfDay(start) || anchorDate;
      syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-date', ownedKeys:['date'] });
      render();
    }
    openPlacedCalendarEvent(event, { element:editorAnchorFor(id) || null });
    onProgress?.({ answers:{ event_id:id, title:clean(event.title) }, done:false, summary:clean(event.title) });
    return true;
  }
  /* What was saved, for whoever played the editor (flows_play). */
  function reportEditorSaved(eventId = '', event = null){
    const play = editorPlayCallbacks;
    if (!play || play.id !== clean(eventId)) return;
    editorPlayCallbacks = null;
    const summary = [clean(event?.title), event ? formatEventDraftTime(event) : ''].filter(Boolean).join(' · ');
    play.onProgress?.({ answers:{ event_id:play.id, ...(event?.title ? { title:clean(event.title) } : {}) }, done:true, summary });
    play.onDone?.(summary);
  }
  /* Requests made before Scheduling was open (flows_play navigated here) open once its items are loaded. */
  function openQueuedScheduleEvents(){
    if (crewMode) return;
    const queued = Array.isArray(window.__fmScheduleEventQueue) ? window.__fmScheduleEventQueue.splice(0) : [];
    for (const request of queued) void openScheduleEventEditor(request.eventId, request);
  }
  function renderEventDraftPopover(anchor = null, renderOptions = {}){
    const ctx = eventEditorContext();
    if (!ctx) return;
    // The first editor of a page waits for its flow (loaded when Scheduling opens); every later one draws at once.
    const editorFlow = eventEditorFlow.ready();
    if (!editorFlow) {
      eventEditorFlow.load().then(() => { if (eventEditorContext()) renderEventDraftPopover(anchor, renderOptions); },
        (error) => showToast((globalThis.PlatformLanguage?.text("scheduling","m_event_editor_load_failed","The event could not be opened") ?? "The event could not be opened"), error?.message || '', false));
      return;
    }
    const draft = ctx.event || {};
    const project = ctx.project || {};
    // Re-rendering the same editor keeps its scroll position so a change
    // deep in the form (equipment, confirmation) stays in view.
    const previousPop = document.querySelector('.dash-event-popover');
    const previousScrollTop = previousPop && previousPop.dataset.eventId === String(draft.id || '') ? previousPop.scrollTop : 0;
    closeEventDraftPopover();
    const rect = anchor?.getBoundingClientRect?.() || editorAnchorFor(draft.id)?.getBoundingClientRect?.();
    // A cancelled item (shown greyed on the Timeline) is history: read-only.
    const cancelledItem = ['cancelled', 'canceled'].includes(clean(draft.status).toLowerCase());
    const readOnly = !canEditSchedule() || cancelledItem;
    const equipmentWindow = isEquipmentWindowEvent(draft);
    const saveError = renderOptions.error || null;
    const SchedulingLib = window.PlatformScheduling;
    // An item with others under it carries them along: changing its dates
    // re-places them. An item under another is a piece of that parent.
    const parentItem = ctx.kind !== 'floating' && eventIsChild(draft)
      ? projectScheduleItems(draft.project_id).find((item) => String(item.id || '') === clean(SchedulingLib?.eventParentId?.(draft))) || null
      : null;
    const childCount = ctx.kind !== 'floating' && clean(draft.id) ? (SchedulingLib?.eventChildren?.(projectScheduleItems(draft.project_id), draft.id) || []).length : 0;
    // A rail placement edits an unsaved draft: it never offers Delete/Lock of
    // the stored record behind it.
    const placementContext = ctx.kind !== 'floating' && ctx.editorOnly !== true;
    const activeType = eventTypeId(draft);
    const typeButton = (id, label) => `<button type="button" class="dash-event-type-btn ${activeType === id ? 'active' : ''}" data-event-type="${escapeHtml(id)}">${escapeHtml(label)}</button>`;
    // GP-91: the organization's appointment types, then Other for an event that is none of them. An event of a type
    // that is not one of them (an older Work event) shows that type in Other's place, as before.
    const typesOffered = appointmentTypes();
    const activePresetId = typesOffered.some((preset) => preset.id === clean(draft.appointment_preset_id)) ? clean(draft.appointment_preset_id) : '';
    const otherLabel = (globalThis.PlatformLanguage?.text("scheduling","m_4a04382820d2e1","Other") ?? "Other");
    const typeButtonsHtml = typesOffered.length
      ? typesOffered.map((preset) => `<button type="button" class="dash-event-type-btn ${activePresetId === preset.id ? 'active' : ''}" data-event-appointment-type="${escapeHtml(preset.id)}" title="${escapeHtml(preset.label)}">${escapeHtml(appointmentTypeButtonLabel(preset))}</button>`).join('')
        + (activePresetId || ['', 'custom'].includes(activeType) ? typeButton('custom', otherLabel) : `<button type="button" class="dash-event-type-btn active" data-event-type="${escapeHtml(activeType)}">${escapeHtml(eventTypeMeta(activeType).label)}</button>`)
      : `${typeButton('sales_appointment', 'Sales')}
          ${typeButton('project_work', 'Work')}
          ${typeButton('delivery', 'Delivery')}
          ${['', 'sales_appointment', 'project_work', 'delivery'].includes(activeType) ? typeButton('custom', otherLabel) : `<button type="button" class="dash-event-type-btn active" data-event-type="${escapeHtml(activeType)}">${escapeHtml(eventTypeMeta(activeType).label)}</button>`}`;
    const results = projectSearchResults(eventDraftProjectQuery);
    const typeMeta = eventTypeMeta(activeType);
    const projectLabel = project?.id ? projectTitle(project) : (draft.project_title && draft.project_title !== draft.title ? draft.project_title : 'No project selected');
    const projectAddressLabel = clean(project?.address || project?.project_address || draft.project_address || draft.address) || 'No project address';
    const projectNameHtml = norm(projectLabel) === norm(projectAddressLabel)
      ? ''
      : `<div class="dash-event-pop-project-name">${escapeHtml(projectLabel)}</div>`;
    const disposableFloatingDraft = ctx.kind === 'floating'
      && (draft.__draft === true || clean(draft.status).toLowerCase() === 'draft');
    const canClearProject = disposableFloatingDraft && !!clean(draft.project_id);
    const clearableProjectNameHtml = projectNameHtml || (canClearProject ? `<div class="dash-event-pop-project-name">${escapeHtml(projectLabel)}</div>` : '');
    // A stored item names its type only when it says something: a sales
    // appointment or follow-up is marked as sales; a plain "Appointment" or
    // "Event" label says nothing the editor doesn't already show. A booking
    // from the built-in Sales preset is sales even where the organization has
    // no sales department and the preset names no sales type.
    const salesKind = ctx.kind !== 'floating' && (isSalesEvent(draft) || ['sales_appointment', 'sales_follow_up'].includes(eventKind(draft)) || clean(draft.appointment_configuration?.preset_id) === 'sales')
      ? (eventKind(draft) === 'sales_follow_up' ? 'sales_follow_up' : 'sales_appointment')
      : '';
    const salesBadgeHtml = salesKind ? `<span class="dash-event-sales-badge" data-event-sales-badge><i class="fas fa-handshake" aria-hidden="true"></i>${escapeHtml(eventTypeMeta(salesKind).label)}</span>` : '';
    const materialNotOrdered = isMaterialEvent(draft) && !materialEventIsOrdered(draft);
    const typePillsHtml = [
      salesKind || ['', 'appointment', 'custom'].includes(norm(activeType)) ? '' : `<span class="dash-event-type-pill">${escapeHtml(typeMeta.label)}</span>`,
      materialNotOrdered ? `<span class="dash-event-status-pill">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0c10cb9ccabd39","Not ordered yet") ?? "Not ordered yet")}</span>` : '',
      confirmationPillHtml(draft)
    ].join('');
    // The type pill sits on the project name's line, at its right, not on a
    // row of its own (GP-546). An equipment window has no project line and
    // keeps the pills above its fields.
    const typePillsRowHtml = typePillsHtml ? `<div class="dash-event-type-pills">${typePillsHtml}</div>` : '';
    const projectNameRowHtml = clearableProjectNameHtml || canClearProject || salesBadgeHtml || typePillsHtml
      ? `<div class="dash-event-pop-project-name-row">${clearableProjectNameHtml}${salesBadgeHtml}${typePillsRowHtml}${canClearProject ? `<button type="button" class="dash-event-project-clear" data-event-project-clear aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_998fea4513bf2a","Remove selected project") ?? "Remove selected project")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_998fea4513bf2a","Remove selected project") ?? "Remove selected project")}"><i class="fas fa-xmark"></i></button>` : ''}</div>`
      : '';
    const canSave = ctx.kind === 'floating' || ctx.editorOnly === true || !!draft.start || !!productionScheduleDraft?.start || !!appointmentScheduleDraft?.start;
    const persistedFloatingEvent = ctx.kind === 'floating'
      && clean(draft.status).toLowerCase() === 'scheduled'
      && draft.__draft !== true;
    // A never-saved event has nothing to delete (Close discards it).
    // A work item/section just added from the Timeline is not stored until
    // Save: nothing to delete or lock yet (Close discards it).
    const unsavedTimelineItem = !!ganttPendingNewItem && ganttPendingNewItem.id === String(draft.id || '');
    const canDelete = !!clean(draft.id)
      && !clean(draft.id).startsWith('__')
      && !unsavedTimelineItem
      && (ctx.kind === 'floating' ? persistedFloatingEvent : (!!project?.id && !placementContext));
    // Equipment reservation/maintenance windows are not locked like work.
    const canToggleLock = (!!project?.id || persistedFloatingEvent)
      && !placementContext
      && !unsavedTimelineItem
      && !equipmentWindow
      && !!clean(draft.id)
      && !clean(draft.id).startsWith('__')
      && draft.__draft !== true;
    // Locked items keep their time: the time fields stay read-only until the
    // item is unlocked (the server rejects time changes on locked items).
    const lockedTime = eventIsLocked(draft) && !disposableFloatingDraft;
    const rawLockReason = clean(draft.schedule_lock?.reason) === 'material_order' || (isMaterialEvent(draft) && materialEventIsOrdered(draft))
      ? 'Materials are ordered for this delivery'
      : clean(draft.locked_reason || draft.schedule_lock?.note || '');
    const lockReason = rawLockReason ? `${rawLockReason.replace(/[.\s]+$/, '')}.` : '';
    const titleEdited = (!!eventEditorDraft && String(eventEditorDraft.id || '') === String(draft.id || '') && Object.prototype.hasOwnProperty.call(eventEditorDraft.patch || {}, 'title'))
      // A placement draft's retyped title (even emptied) stays in the field.
      || (placementContext && draft.title_is_custom === true && typeof draft.title === (globalThis.PlatformLanguage?.text("scheduling","m_71141eb1007090","string") ?? "string"));
    // A new event's generated title is the field's placeholder, not its text.
    const defaultTitle = disposableFloatingDraft && shouldAutoTitle(draft) ? (clean(draft.title) || defaultEventTitle(draft)) : '';
    const titleValue = defaultTitle ? '' : titleEdited ? clean(draft.title) : clean(draft.title || draft.project_title || '');
    const errorLines = saveError ? scheduleSaveErrorLines(saveError) : [];
    const noticeHtml = [
      readOnly ? `<div class="dash-event-notice" role="note"><i class="fas fa-${cancelledItem ? 'ban' : 'eye'}" aria-hidden="true"></i><span>${escapeHtml(cancelledItem ? 'This item was cancelled. It is shown for reference and can’t be changed.' : scheduleReadOnlyMessage())}</span></div>` : '',
      !readOnly && lockedTime ? `<div class="dash-event-notice locked" role="note"><i class="fas fa-lock" aria-hidden="true"></i><span>${escapeHtml(isMaterialEvent(draft) ? 'This delivery date is locked.' : 'This schedule item is locked.')} ${escapeHtml(lockReason)} ${escapeHtml('Unlock it to change the time.')}</span></div>` : '',
      renderOptions.stale ? `<div class="dash-event-notice locked" role="alert" data-event-stale-notice><i class="fas fa-rotate" aria-hidden="true"></i><span>${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere_editor","Changed by someone else. This shows the latest saved version with your unsaved changes on top. Review them and Save again.") ?? "Changed by someone else. This shows the latest saved version with your unsaved changes on top. Review them and Save again.")}</span></div>` : '',
      parentItem ? `<div class="dash-event-notice" role="note" data-event-parent-note><i class="fas fa-layer-group" aria-hidden="true"></i><span>${escapeHtml(`Part of “${clean(parentItem.title) || 'another item'}”. It moves when that item moves; a time you set here is kept relative to it.`)}</span></div>` : '',
      !readOnly && childCount ? `<div class="dash-event-notice" role="note" data-event-children-note><i class="fas fa-layer-group" aria-hidden="true"></i><span>${escapeHtml(`${childCount} item${childCount === 1 ? '' : 's'} under this one ${childCount === 1 ? 'moves' : 'move'} with it when its dates change.`)}</span></div>` : '',
      saveError ? `<div class="dash-event-notice error" role="alert" data-event-save-error><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(errorLines.length ? 'Not saved:' : `Not saved: ${scheduleSaveErrorMessage(saveError)}`)}${errorLines.length ? `<ul>${errorLines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}</span></div>` : ''
    ].join('');
    const equipmentNames = equipmentWindow ? eventEquipRefs(draft).map((ref) => clean(ref.name) || clean(equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name) || clean(ref.id)).filter(Boolean) : [];
    const equipmentWindowHtml = equipmentWindow
      ? `<div class="dash-event-equipment-meta"><span><i class="fas fa-truck-pickup" aria-hidden="true"></i> ${escapeHtml(equipmentNames.join(', ') || 'Equipment')}</span><small>${escapeHtml(isVehicleBooking(draft) ? `Booked for ${clean(draft.vehicle_crew_name) || clean(workforceResources.find((resource) => clean(resource.id) === clean(draft.vehicle_crew_id))?.name) || 'a crew'} — shown in that crew's vehicle lane in Routing.` : eventTypeId(draft) === 'equipment_reservation' || eventKind(draft) === 'equipment_reservation' ? 'Reserved — not available for other bookings in this window.' : 'Out of service — not available for bookings in this window.')}</small></div>`
      : '';
    const editorAllDay = draft.all_day === true || clean(draft.schedule_granularity).toLowerCase() === 'date';
    const timeInputType = editorAllDay ? 'date' : 'datetime-local';
    const timeValue = editorAllDay ? dateInputValue : dateTimeLocalValue;
    const draftRecurrence = draft.recurrence && typeof draft.recurrence === 'object' ? draft.recurrence : {};
    const recurrenceFrequency = clean(draftRecurrence.frequency || 'monthly') || 'monthly';
    const recurrenceInterval = Math.max(1, Math.round(Number(draftRecurrence.interval || 1) || 1));
    const recurrenceEndMode = Number(draftRecurrence.occurrence_count) > 0 ? 'count' : (clean(draftRecurrence.end_at) ? 'date' : 'never');
    const recurrenceEndDate = clean(draftRecurrence.end_at).slice(0, 10);
    const recurrenceCount = Math.max(1, Math.round(Number(draftRecurrence.occurrence_count || 1) || 1));
    const recurrenceEnabled = draft.__recurrence_enabled === false ? false : (clean(draft.recurrence_series_id) || draft.__recurrence_enabled === true);
    const recurrenceSeriesInfoHtml = clean(draft.recurrence_series_id)
      ? `<div class="dash-event-recurrence-note" data-event-recurrence-summary><i class="fas fa-repeat" aria-hidden="true"></i> ${escapeHtml(recurrenceSummaryText(draftRecurrence))}. ${(globalThis.PlatformLanguage?.htmlText("scheduling","m_series_save_hint","Saving asks whether to change this event, this and following, or all events.") ?? "Saving asks whether to change this event, this and following, or all events.")}</div>${canEditSchedule() && !clean(draft.id).startsWith('__') ? `<button type="button" class="dash-event-view-btn" data-event-occurrence-skip style="grid-column:1/-1;justify-self:start"><i class="fas fa-forward" aria-hidden="true"></i> ${(globalThis.PlatformLanguage?.htmlText("scheduling","m_skip_occurrence","Skip this occurrence") ?? "Skip this occurrence")}</button>` : ''}`
      : '';
    const assigneeSectionHtml = eventAssigneeSectionHtml(ctx, draft);
    // The editor is the flow `schedule_event` (flows.md, "The appointment editor"): each part below is one of its
    // blocks (event-blocks.js), the window, × and the footer are its style's (event_editor).
    const partsHtml = {
      title:`
        <input class="dash-event-title-input" data-event-title value="${String(escapeHtml(titleValue))}" placeholder="${disposableFloatingDraft ? escapeHtml(defaultTitle || defaultEventTitle(draft)) : (globalThis.PlatformLanguage?.htmlText("scheduling","m_e070e90d9c7a33","Event title") ?? "Event title")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_e070e90d9c7a33","Event title") ?? "Event title")}">
        <div class="dash-event-pop-meta">
          ${String(equipmentWindow ? '' : projectNameRowHtml)}
          ${String(equipmentWindow ? '' : `<div class="dash-event-pop-address">${escapeHtml(projectAddressLabel)}</div>`)}
          <div class="dash-event-pop-time-row"><div class="dash-event-pop-time">${String(escapeHtml(formatEventDraftTime(draft)))}</div>${String(equipmentWindow && !editorAllDay ? '' : `<label class="dash-event-switch"><input type="checkbox" data-event-allday ${String(editorAllDay ? 'checked' : '')}><span class="dash-event-switch-track" aria-hidden="true"></span><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_42b02bf1587e27","All day") ?? "All day")}</span></label>`)}</div>
        </div>
      `,
      when:`
        <div class="dash-event-time-fields">
          <label class="dash-event-time-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5a35275926b722","Start") ?? "Start")}<input type="${String(timeInputType)}" data-event-start value="${String(escapeHtml(timeValue(eventStart(draft))))}"></label>
          <label class="dash-event-time-field">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_80cfdb09a78f4b","End") ?? "End")}<input type="${String(timeInputType)}" data-event-end value="${String(escapeHtml(timeValue(editorDisplayEnd(draft))))}"></label>
        </div>
        ${String(ctx.kind === 'floating' && !equipmentWindow ? `<div class="dash-event-time-options"><label class="dash-event-switch"><input type="checkbox" data-event-recurring ${recurrenceEnabled ? 'checked' : ''}><span class="dash-event-switch-track" aria-hidden="true"></span><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_14bec9b094ca21","Recurring") ?? "Recurring")}</span></label></div>` : '')}
      `,
      recurrence:`
        ${String(ctx.kind === 'floating' ? `<div class="dash-event-recurrence-fields ${recurrenceEnabled ? 'open' : ''}" data-event-recurrence-fields>
          <label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_477ebb1c6c5f83","Repeats") ?? "Repeats")}<select data-event-recurrence-frequency><option value="weekly" ${recurrenceFrequency === 'weekly' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_093d55e6272fc0","Weekly") ?? "Weekly")}</option><option value="monthly" ${recurrenceFrequency === 'monthly' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d7014f792d2583","Monthly") ?? "Monthly")}</option><option value="quarterly" ${recurrenceFrequency === 'quarterly' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_03e59d03617275","Quarterly") ?? "Quarterly")}</option><option value="yearly" ${recurrenceFrequency === 'yearly' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_ef289ba5429ef5","Yearly") ?? "Yearly")}</option><option value="daily" ${recurrenceFrequency === 'daily' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_aa2628166dd6f2","Daily") ?? "Daily")}</option></select></label>
          <label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_b25bba33f32e79","Every") ?? "Every")}<input type="number" min="1" max="120" value="${escapeHtml(recurrenceInterval)}" data-event-recurrence-interval></label>
          <label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_949158d13efad4","Ends") ?? "Ends")}<select data-event-recurrence-end-mode><option value="never" ${recurrenceEndMode === 'never' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_35304e673f218d","Never") ?? "Never")}</option><option value="date" ${recurrenceEndMode === 'date' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_ab4cb92c128c9b","On a date") ?? "On a date")}</option><option value="count" ${recurrenceEndMode === 'count' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_after_n_times","After N times") ?? "After N times")}</option></select></label>
          <label data-event-recurrence-end-date ${recurrenceEndMode === 'date' ? '' : 'hidden'}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_75319fcfef3f5e","End date") ?? "End date")}<input type="date" value="${escapeHtml(recurrenceEndDate)}" data-event-recurrence-end></label>
          <label data-event-recurrence-end-count ${recurrenceEndMode === 'count' ? '' : 'hidden'}>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_328e02d666e842","Occurrences") ?? "Occurrences")}<input type="number" min="1" max="240" value="${escapeHtml(recurrenceCount)}" data-event-recurrence-count></label>
          ${project?.id ? `<label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_07092d81e20aa1","Charge each time") ?? "Charge each time")}<input type="number" min="0" step="0.01" placeholder="$0.00" data-event-billing-amount></label>
            <label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_8392c3fac72956","Bill cadence") ?? "Bill cadence")}<select data-event-billing-frequency><option value="monthly">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d7014f792d2583","Monthly") ?? "Monthly")}</option><option value="quarterly">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_03e59d03617275","Quarterly") ?? "Quarterly")}</option><option value="yearly">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_ef289ba5429ef5","Yearly") ?? "Yearly")}</option></select></label>
            <label>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_1afa80926cecc4","Cost per visit") ?? "Cost per visit")}<input type="number" min="0" step="0.01" placeholder="$0.00" data-event-expense-amount></label>` : `<div class="dash-event-recurrence-note">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_50ffa923d4cef5","Assign a project to add recurring billing and per-visit costs.") ?? "Assign a project to add recurring billing and per-visit costs.")}</div>`}
          ${recurrenceSeriesInfoHtml}
        </div>` : (recurrenceSeriesInfoHtml ? `<div class="dash-event-recurrence-fields open" data-event-recurrence-series>${recurrenceSeriesInfoHtml}</div>` : ''))}
      `,
      details:`
      ${String(noticeHtml)}
      ${String(ctx.kind === 'floating' && !equipmentWindow ? `<div class="dash-event-type-row" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_event_type","Event type") ?? "Event type")}">
          ${typeButtonsHtml}
        </div>` : `${equipmentWindowHtml}${String(equipmentWindow ? typePillsRowHtml : '')}`)}
      <textarea class="dash-event-desc" data-event-description placeholder="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_aa136ecb65672f","Description") ?? "Description")}">${String(escapeHtml(draft.description || draft.notes || ''))}</textarea>
      `,
      customer:`
      ${String(project?.id && customerPortalOn() ? `<div class="dash-event-customer-panel">
          <div class="dash-event-customer-head">
            <label class="dash-event-customer-share">
              <strong class="dash-event-section-label">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_a043dc814fd7c4","Share with customer") ?? "Share with customer")}</strong>
              <input type="checkbox" data-event-customer-visible ${draft.customer_visible === true ? 'checked' : ''}>
              <span class="dash-event-share-switch" aria-hidden="true"></span>
            </label>
            <button type="button" class="dash-event-customer-details-toggle" data-event-customer-details-toggle aria-expanded="${eventCustomerDetailsOpen ? 'true' : 'false'}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_447a66c6fb0f03","Customer sharing details") ?? "Customer sharing details")}"><i class="fas fa-chevron-${eventCustomerDetailsOpen ? 'up' : 'down'}"></i></button>
          </div>
          <div class="dash-event-customer-options ${eventCustomerDetailsOpen ? 'open' : ''}" data-event-customer-options>
            <label class="dash-event-customer-option"><input type="checkbox" data-event-customer-show-title ${draft.customer_show_title !== false ? 'checked' : ''}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_aa81c572cfc2fb","Show the event title ") ?? "Show the event title ")}<small>${((v5) => globalThis.PlatformLanguage?.htmlText("scheduling","m_8e8f7e1056f5d2",`(turn off to show only “${v5}”)`,{v5}) ?? `(turn off to show only “${v5}”)`)(escapeHtml(typeMeta.label || 'Schedule item'))}</small></span></label>
            <label class="dash-event-customer-option"><input type="checkbox" data-event-customer-show-crew ${draft.customer_show_crew === true ? 'checked' : ''}><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0a4066db1bfb68","Show the assigned crew or team member") ?? "Show the assigned crew or team member")}</span></label>
            <label class="dash-event-customer-note">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_413958fd110fa8","Customer-facing note") ?? "Customer-facing note")}<textarea data-event-customer-description placeholder="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3bfd292017bba4","Add details the customer should see when they open this event") ?? "Add details the customer should see when they open this event")}">${escapeHtml(draft.customer_description || '')}</textarea></label>
          </div>
        </div>` : '')}
      ${String(confirmationEditorHtml(ctx, draft, project))}
      ${String(customerSchedulingEditorHtml(ctx, draft, project))}
      `,
      who:`
      ${String(requirementAlertHtml(draft, { assigneeShown:!!assigneeSectionHtml }))}
      ${String(assigneeSectionHtml)}
      ${String(eventEquipmentSectionHtml(ctx, draft, project))}
      `,
      project:`
      ${String(ctx.kind === 'floating' && !equipmentWindow && !readOnly ? `<div class="dash-event-project-picker"><div class="dash-event-project-picker-row"><input class="dash-event-search" data-event-project-search value="${escapeHtml(eventDraftProjectQuery)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_90a374781263be","Search to assign a project") ?? "Search to assign a project")}" autocomplete="off"><button type="button" class="dash-event-project-create" data-event-project-create aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_89250227eee734","Create a new project") ?? "Create a new project")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_89250227eee734","Create a new project") ?? "Create a new project")}"><i class="fas fa-plus"></i></button></div>
        <div class="dash-event-project-list" data-event-project-results ${clean(eventDraftProjectQuery) ? '' : 'hidden'}>
          ${results.map((project) => `<button type="button" class="dash-event-project-option" data-event-project-id="${escapeHtml(project.id || '')}">
            <strong>${escapeHtml(projectTitle(project))}</strong>
            <span>${escapeHtml([project.address, project.customer_phone || project.phone].map(clean).filter(Boolean).join(' - ') || 'No address')}</span>
          </button>`).join('') || (clean(eventDraftProjectQuery) ? `<div class="dash-empty" style="padding:12px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0e31fa9fe147f8","No matching projects.") ?? "No matching projects.")}</div>` : '')}
        </div></div>` : '')}
      `
    };
    const closeLabel = !readOnly && (ctx.kind === 'floating' || ctx.editorOnly) ? (globalThis.PlatformLanguage?.text("scheduling","m_close_discard","Close without saving") ?? "Close without saving") : (globalThis.PlatformLanguage?.text("scheduling","m_close","Close") ?? "Close");
    const itemLocked = eventIsLocked(draft);
    const editorActions = {
      delete:(button) => deleteEventEditor(ctx, draft, button),
      'view-project':() => viewProjectFromEditor(),
      'lock-toggle':(button) => toggleLockFromEditor(button)
    };
    const pop = playEventEditor(editorFlow, {
      label:(globalThis.PlatformLanguage?.text("scheduling","m_event_editor","Event details") ?? "Event details"),
      parts:partsHtml,
      nav:{
        close:{ label:closeLabel, title:((v4) => globalThis.PlatformLanguage?.text("scheduling","m_29a71fe4dadd97",`${v4} (Esc)`,{v4}) ?? `${v4} (Esc)`)(closeLabel) },
        actions:[
          canDelete && !readOnly ? { id:'delete', tone:'danger', icon:'fa-trash', label:(globalThis.PlatformLanguage?.text("scheduling","m_90e27d705bee80"," Delete") ?? " Delete") } : null,
          project?.id ? { id:'view-project', label:(globalThis.PlatformLanguage?.text("scheduling","m_438062886ff2f5","View Project") ?? "View Project") } : null,
          canToggleLock && !readOnly ? { id:'lock-toggle', icon:`fa-${itemLocked ? 'lock' : 'lock-open'}`, pressed:itemLocked, title:itemLocked ? 'Unlock to allow time changes' : 'Protect the scheduled time from changes', label:itemLocked ? 'Unlock' : 'Lock' } : null
        ].filter(Boolean),
        primary:readOnly ? null : { label:(globalThis.PlatformLanguage?.text("scheduling","m_5bab3e72de1ebf","Save") ?? "Save"), disabled:!canSave }
      },
      handlers:{
        close:() => cancelEventEditor({ restoreFocus:true }),
        next:() => saveEventEditor(eventRecurrenceOptions(pop)),
        action:(id, button) => editorActions[id]?.(button)
      }
    });
    pop.dataset.eventId = String(draft.id || '');
    if (readOnly) pop.classList.add('read-only');
    document.body.appendChild(pop);
    // Phones: on the calendar the editor is the shared bottom tray, and the
    // calendar scrolls so the event clears it (PlatformScheduleView).
    const trayed = isMobileScheduleLayout() && window.PlatformScheduleView?.presentEventTray?.(pop, {
      anchor:anchor || editorAnchorFor(draft.id),
      eventId:draft.id,
      onClose:() => dismissEventEditor()
    }) === true;
    if (!trayed) {
      // The editor may use the whole scheduling body (calendar and rail) so it
      // can sit beside the item it edits instead of covering it.
      const schedulingViewport = rootEl?.querySelector('.dash-body')
        || rootEl?.querySelector('.dash-left')
        || rootEl?.querySelector('#dashEventCalendarView')
        || rootEl;
      const rawContentRect = schedulingViewport?.getBoundingClientRect?.()
        || { left: 8, right: window.innerWidth - 8, top: 8, bottom: window.innerHeight - 8 };
      const contentRect = {
        left:Math.max(0, Number(rawContentRect.left || 0)),
        right:Math.min(window.innerWidth, Number(rawContentRect.right || window.innerWidth)),
        top:Math.max(0, Number(rawContentRect.top || 0)),
        bottom:Math.min(window.innerHeight, Number(rawContentRect.bottom || window.innerHeight))
      };
      // A floating placement banner (bottom of the calendar) stays readable:
      // the editor keeps above it instead of covering its text and Cancel.
      const bannerRect = rootEl?.querySelector?.('[data-placement-banner]')?.getBoundingClientRect?.();
      if (bannerRect && bannerRect.height > 0 && bannerRect.top > contentRect.top + (contentRect.bottom - contentRect.top) / 2) {
        contentRect.bottom = Math.min(contentRect.bottom, bannerRect.top - 6);
      }
      const width = Math.min(420, Math.max(0, Number(contentRect.right || window.innerWidth) - Number(contentRect.left || 0) - 16), window.innerWidth - 16);
      const height = Math.min(620, Math.max(0, Number(contentRect.bottom || window.innerHeight) - Number(contentRect.top || 0) - 16), window.innerHeight - 16);
      pop.style.width = `${width}px`;
      pop.style.height = `${height}px`;
      const minLeft = Math.max(8, Number(contentRect.left || 8) + 8);
      const maxLeft = Math.max(minLeft, Math.min(window.innerWidth - width - 8, Number(contentRect.right || window.innerWidth) - width - 8));
      const minTop = Math.max(8, Number(contentRect.top || 8) + 8);
      const maxTop = Math.max(minTop, Math.min(window.innerHeight - height - 8, Number(contentRect.bottom || window.innerHeight) - height - 8));
      // The visible part of the item (a tall bar can extend past the screen).
      const itemRect = rect ? {
        left:Math.max(0, rect.left), right:Math.min(window.innerWidth, rect.right),
        top:Math.max(0, rect.top), bottom:Math.min(window.innerHeight, rect.bottom)
      } : null;
      const overlapWith = (x, y) => {
        if (!itemRect) return 0;
        const w = Math.max(0, Math.min(x + width, itemRect.right) - Math.max(x, itemRect.left));
        const h = Math.max(0, Math.min(y + height, itemRect.bottom) - Math.max(y, itemRect.top));
        return w * h;
      };
      let left = maxLeft;
      let top = Math.max(minTop, Math.min(maxTop, 90));
      if (itemRect) {
        const centeredTop = Math.max(minTop, Math.min(maxTop, itemRect.top + ((itemRect.bottom - itemRect.top) / 2) - (height / 2)));
        // Beside the item (left first, then right); otherwise the spot that
        // covers the least of it, including above/below it.
        const candidates = [
          { x:itemRect.left - width - 10, y:centeredTop },
          { x:itemRect.right + 10, y:centeredTop },
          { x:minLeft, y:centeredTop },
          { x:maxLeft, y:centeredTop },
          { x:Math.max(minLeft, Math.min(maxLeft, itemRect.left)), y:itemRect.bottom + 10 },
          { x:Math.max(minLeft, Math.min(maxLeft, itemRect.left)), y:itemRect.top - height - 10 }
        ].map((spot) => ({ x:Math.max(minLeft, Math.min(maxLeft, spot.x)), y:Math.max(minTop, Math.min(maxTop, spot.y)) }));
        const best = candidates.reduce((winner, spot) => (overlapWith(spot.x, spot.y) < overlapWith(winner.x, winner.y) ? spot : winner), candidates[0]);
        left = best.x;
        top = best.y;
      }
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    }
    pop.querySelectorAll('[data-event-type]').forEach((btn) => btn.addEventListener('click', () => {
      const id = btn.dataset.eventType || '';
      const meta = eventTypeMeta(id);
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      stageEditorEdit(editCtx || ctx, {
        type_id: id,
        event_type_id: id,
        event_type_default_id: id,
        title: shouldAutoTitle(current) ? meta.title : current.title,
        project_title: current.project_id ? current.project_title : (shouldAutoTitle(current) ? meta.title : current.project_title),
        title_is_custom: current.title_is_custom === true,
        // Leaving an appointment type drops what it gave the event (GP-91).
        ...(clean(current.appointment_preset_id) ? { appointment_preset_id: undefined, department_ids: undefined } : {})
      });
      if (!editorUsesDraftCopy(editCtx || ctx)) render();
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    // GP-91: an appointment type gives the event its name, its departments and its built-in kind; the type's id is
    // kept as appointment_preset_id, as the CRM reads it.
    pop.querySelectorAll('[data-event-appointment-type]').forEach((btn) => btn.addEventListener('click', () => {
      const preset = appointmentTypes().find((entry) => entry.id === btn.dataset.eventAppointmentType);
      if (!preset) return;
      const id = appointmentTypeEventTypeId(preset);
      const title = appointmentTypeTitle(preset);
      const departments = (preset.configuration?.department_ids || []).map(clean).filter(Boolean);
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      const autoTitle = shouldAutoTitle(current);
      stageEditorEdit(editCtx || ctx, {
        type_id: id,
        event_type_id: id,
        event_type_default_id: id,
        appointment_preset_id: preset.id,
        department_ids: departments.length ? departments : undefined,
        title: autoTitle ? title : current.title,
        project_title: current.project_id ? current.project_title : (autoTitle ? title : current.project_title),
        title_is_custom: current.title_is_custom === true
      });
      if (!editorUsesDraftCopy(editCtx || ctx)) render();
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    pop.querySelector('[data-event-title]')?.addEventListener('input', (event) => updateEditorTitle(event.target.value || ''));
    pop.querySelector('[data-event-description]')?.addEventListener('input', (event) => updateEditorDescription(event.target.value || ''));
    bindEventEquipmentSection(pop, draft);
    bindConfirmationEditor(pop, draft);
    bindCustomerSchedulingEditor(pop);
    // Equipment's own dropdown (GP-546) redraws the section's details.
    pop.querySelector('[data-event-equipment-details]')?.addEventListener('click', () => {
      eventEquipmentDetailsOpen = !eventEquipmentDetailsOpen;
      renderEventDraftPopover(editorAnchorFor(draft.id));
      // The redrawn button (still under the pointer, and refocused) would
      // show its tooltip again over the fields it just revealed: keep it
      // quiet until the pointer leaves or focus moves on.
      window.PlatformUI?.hideTooltip?.();
      const next = document.querySelector('.dash-event-popover [data-event-equipment-details]');
      next?.focus({ preventScroll:true });
      const tip = next?.getAttribute('data-fm-tooltip') || next?.getAttribute('title') || '';
      if (next && tip) {
        ['title', 'data-fm-tooltip', 'data-fm-native-title'].forEach((name) => next.removeAttribute(name));
        const restore = () => { if (next.isConnected && !next.hasAttribute('data-fm-tooltip')) next.setAttribute('title', tip); };
        next.addEventListener('mouseleave', restore, { once:true });
        next.addEventListener('blur', restore, { once:true });
      }
    });
    // Every accepted edit re-syncs both fields and the summary line; a cleared
    // or invalid value snaps back to the stored time instead of drifting.
    pop.querySelector('[data-event-start]')?.addEventListener('change', (event) => { updateEditorRange('start', event.target.value || ''); syncEditorTimeFields(pop); });
    pop.querySelector('[data-event-end]')?.addEventListener('change', (event) => { updateEditorRange('end', event.target.value || ''); syncEditorTimeFields(pop); });
    pop.querySelector('[data-event-title]')?.addEventListener('input', (event) => { event.target.classList.toggle('invalid', false); event.target.removeAttribute('aria-invalid'); });
    pop.querySelector('[data-event-allday]')?.addEventListener('change', (event) => {
      const current = eventEditorContext()?.event || draft;
      updateEditorAllDay(event.target.checked === true);
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    });
    // A long assignee row fades at the side that has more to scroll to.
    const assigneeChips = pop.querySelector('[data-event-assignee-chips]');
    const markAssigneeOverflow = () => {
      if (!assigneeChips) return;
      const more = assigneeChips.scrollWidth - assigneeChips.clientWidth;
      assigneeChips.classList.toggle('more-after', more > 1 && assigneeChips.scrollLeft < more - 1);
      assigneeChips.classList.toggle('more-before', more > 1 && assigneeChips.scrollLeft > 1);
    };
    assigneeChips?.addEventListener('scroll', markAssigneeOverflow, { passive:true });
    requestAnimationFrame(markAssigneeOverflow);
    pop.querySelector('[data-event-assign-add]')?.addEventListener('click', (event) => {
      const menu = pop.querySelector('[data-event-assign-menu]');
      if (!menu) return;
      menu.hidden = !menu.hidden;
      event.currentTarget.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
    });
    pop.querySelectorAll('[data-event-assign-id]').forEach((btn) => btn.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft;
      const resource = assignmentResourcesForEvent(current).find((item) => clean(item.id) === clean(btn.dataset.eventAssignId));
      if (!resource) return;
      // Adding appends to the explicit set; groups are one reference each,
      // never fanned out to their members.
      const id = clean(resource.id);
      const crews = eventCrewRefs(current).filter((crew) => crew.id !== id);
      const people = editorAssignmentUserList(current).filter((user) => user.id !== id);
      if (clean(resource.subject_type || resource.resource_kind) === 'organization_user') people.push({ id, name:clean(resource.name) || userDisplayName(id) });
      else crews.push({ id, name:clean(resource.name) || id, kind:clean(resource.resource_kind || resource.subject_type) || 'resource_group' });
      applyEditorPatch(assigneeSetPatch(current, crews, people));
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    pop.querySelectorAll('[data-event-assign-remove]').forEach((btn) => btn.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft;
      const removeId = clean(btn.dataset.eventAssignRemove);
      applyEditorPatch(assigneeSetPatch(current, eventCrewRefs(current).filter((crew) => crew.id !== removeId), editorAssignmentUserList(current).filter((user) => user.id !== removeId)));
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    pop.querySelector('[data-event-customer-visible]')?.addEventListener('change', (event) => {
      updateEditorCustomerSetting('customer_visible', event.target.checked === true);
    });
    pop.querySelector('[data-event-customer-details-toggle]')?.addEventListener('click', (event) => {
      eventCustomerDetailsOpen = !eventCustomerDetailsOpen;
      const button = event.currentTarget;
      button.setAttribute('aria-expanded', eventCustomerDetailsOpen ? 'true' : 'false');
      button.innerHTML = `<i class="fas fa-chevron-${eventCustomerDetailsOpen ? 'up' : 'down'}"></i>`;
      pop.querySelector('[data-event-customer-options]')?.classList.toggle('open', eventCustomerDetailsOpen);
    });
    pop.querySelector('[data-event-customer-show-title]')?.addEventListener('change', (event) => updateEditorCustomerSetting('customer_show_title', event.target.checked === true));
    pop.querySelector('[data-event-customer-show-crew]')?.addEventListener('change', (event) => updateEditorCustomerSetting('customer_show_crew', event.target.checked === true));
    pop.querySelector('[data-event-customer-description]')?.addEventListener('input', (event) => updateEditorCustomerSetting('customer_description', event.target.value || ''));
    const bindProjectResultOptions = () => pop.querySelectorAll('[data-event-project-id]').forEach((btn) => btn.addEventListener('click', () => {
      const selectedProject = projects.find((item) => String(item.id || '') === String(btn.dataset.eventProjectId || ''));
      if (!selectedProject) return;
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      rememberFloatingProjectAssignment(current);
      stageEditorEdit(editCtx || ctx, {
        project_id: selectedProject.id || '',
        project_title: projectTitle(selectedProject),
        project_address: projectAddress(selectedProject, {}),
      });
      eventDraftProjectQuery = '';
      if (!editorUsesDraftCopy(editCtx || ctx)) render();
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    const search = pop.querySelector('[data-event-project-search]');
    search?.addEventListener('input', () => {
      eventDraftProjectQuery = search.value || '';
      const resultList = pop.querySelector('[data-event-project-results]');
      const nextResults = projectSearchResults(eventDraftProjectQuery);
      if (!resultList) return;
      resultList.hidden = !clean(eventDraftProjectQuery);
      resultList.innerHTML = nextResults.map((item) => `<button type="button" class="dash-event-project-option" data-event-project-id="${escapeHtml(item.id || '')}"><strong>${escapeHtml(projectTitle(item))}</strong><span>${escapeHtml([item.address, item.customer_phone || item.phone].map(clean).filter(Boolean).join(' - ') || 'No address')}</span></button>`).join('') || (clean(eventDraftProjectQuery) ? `<div class="dash-empty" style="padding:12px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0e31fa9fe147f8","No matching projects.") ?? "No matching projects.")}</div>` : '');
      bindProjectResultOptions();
    });
    bindProjectResultOptions();
    pop.querySelector('[data-event-project-clear]')?.addEventListener('click', () => {
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      rememberFloatingProjectAssignment(current);
      stageEditorEdit(editCtx || ctx, { project_id:'', project_title:'', project_address:'' });
      eventDraftProjectQuery = '';
      if (!editorUsesDraftCopy(editCtx || ctx)) render();
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    });
    // The project made here becomes this item's project once it is saved
    // (linkCreatedProject, GP-111).
    pop.querySelector('[data-event-project-create]')?.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft;
      closeEventDraftPopover();
      window.dispatchEvent(new CustomEvent('fm:new-project-workflow', { detail:{ workflow:'project', source:'scheduling-event', scheduleEventId:String(current?.id || '') } }));
    });
    // View Project opens the project window on this item's week and closes
    // the editor (it would otherwise stay open underneath and catch Escape).
    async function viewProjectFromEditor(){
      window.PlatformUI?.hideTooltip?.();
      if (!project?.id) return;
      const current = eventEditorContext()?.event || draft;
      const dirty = !readOnly && ((!!eventEditorDraft && String(eventEditorDraft.id || '') === String(current.id || '') && Object.keys(eventEditorDraft.patch || {}).length > 0)
        || (ctx.kind === 'floating' && floatingEventIsDisposableDraft(current)));
      if (dirty && window.PlatformUI?.confirm) {
        const discard = await window.PlatformUI.confirm((globalThis.PlatformLanguage?.text("scheduling","m_305bbbf2643e91","You have unsaved changes to this event. Discard them and open the project?") ?? "You have unsaved changes to this event. Discard them and open the project?"), { title:(globalThis.PlatformLanguage?.text("scheduling","m_b3ebdfc21e717e","Unsaved changes") ?? "Unsaved changes"), okLabel:'Discard and open', cancelLabel:'Keep editing', danger:true, defaultFocus:'cancel' });
        if (!discard) return;
      }
      cancelEventEditor();
      openProjectFromEvent({ ...current, project_id:project.id });
    }
    // Lock/unlock applies to the stored item right away and keeps the editor
    // (and any unsaved edits on its draft) open with the new lock state.
    async function toggleLockFromEditor(button){
      const stored = floatingEvents.find((item) => String(item.id || '') === String(draft.id || ''))
        || allEvents.find((item) => String(item.id || '') === String(draft.id || ''))
        || draft;
      button.disabled = true;
      button.innerHTML = `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${eventIsLocked(stored) ? 'Unlocking…' : 'Locking…'}`;
      await toggleScheduleEventLock(stored);
      if (document.querySelector('.dash-event-popover') === pop || !document.querySelector('.dash-event-popover')) {
        renderEventDraftPopover(editorAnchorFor(draft.id));
      }
    }
    pop.querySelector('[data-event-recurring]')?.addEventListener('change', (event) => {
      const enabled = event.target.checked === true;
      const current = eventEditorContext()?.event || draft;
      if (ctx.kind === 'floating') stageEditorEdit(eventEditorContext() || ctx, { __recurrence_enabled:enabled });
      pop.querySelector('[data-event-recurrence-fields]')?.classList.toggle('open', enabled);
    });
    pop.querySelector('[data-event-occurrence-skip]')?.addEventListener('click', (event) => skipRecurrenceOccurrence(ctx, draft, event.currentTarget));
    pop.querySelector('[data-event-recurrence-end-mode]')?.addEventListener('change', (event) => {
      const mode = clean(event.target.value || 'never');
      const dateField = pop.querySelector('[data-event-recurrence-end-date]');
      const countField = pop.querySelector('[data-event-recurrence-end-count]');
      if (dateField) dateField.hidden = mode !== 'date';
      if (countField) countField.hidden = mode !== 'count';
    });
    if (readOnly) {
      // View-only sessions see every field but can't change any of them.
      pop.querySelectorAll('input,textarea,select').forEach((field) => { field.disabled = true; });
      pop.querySelectorAll('button').forEach((button) => {
        if (!button.matches('[data-event-cancel],[data-event-view-project],[data-event-equipment-details],[data-event-customer-details-toggle]')) button.disabled = true;
      });
      pop.querySelectorAll('[data-equipment-picker]').forEach((picker) => { picker.hidden = true; });
    } else if (lockedTime) {
      pop.querySelectorAll('[data-event-start],[data-event-end],[data-event-allday],[data-event-recurring]').forEach((field) => {
        field.disabled = true;
        field.title = (globalThis.PlatformLanguage?.text("scheduling","m_c3610f5f3af0f8","Unlock this item to change its time.") ?? "Unlock this item to change its time.");
      });
    }
    if (previousScrollTop) pop.scrollTop = previousScrollTop;
    // A freshly opened editor takes keyboard focus (title, or Close when
    // view-only); a re-render keeps whatever field the user was in.
    if (!previousPop && !isMobileScheduleLayout()) {
      (pop.querySelector('[data-event-title]:not(:disabled)') || pop.querySelector('[data-event-cancel]'))?.focus({ preventScroll:true });
    }
    if (saveError && scheduleSaveErrorLines(saveError).length && Array.isArray(saveError?.data?.details?.conflicts)) {
      // Equipment conflicts: bring the equipment list into view next to the
      // server's per-unit explanation.
      requestAnimationFrame(() => pop.querySelector('[data-event-equipment]')?.scrollIntoView?.({ block:'nearest' }));
    }
    if (!isMobileScheduleLayout()) setTimeout(() => {
      if (!pop.isConnected || eventDraftDocHandler) return;
      eventDraftDocHandler = bindOutsidePointerDismiss(pop, dismissEventEditor, [anchor].filter(Boolean));
    }, 0);
    eventDraftKeyHandler = (event) => {
      if (event.key === 'Escape') {
        handleEventEditorEscape(pop, event);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || String(event.key || '').toLowerCase() !== 'z') return;
      if (event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      if (!restoreFloatingProjectAssignment()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', eventDraftKeyHandler, true);
  }
  function formatEventDraftTime(event){
    const start = eventStart(event);
    const dayLabel = (date) => date.toLocaleDateString([], { month:'short', day:'numeric' });
    if (event?.all_day === true || clean(event?.schedule_granularity).toLowerCase() === 'date') {
      const allDayLabel = (globalThis.PlatformLanguage?.text("scheduling","m_42b02bf1587e27","All day") ?? "All day");
      if (!start) return allDayLabel;
      const last = editorDisplayEnd(event) || start;
      return sameDay(start, last) ? `${dayLabel(start)} · ${allDayLabel}` : `${dayLabel(start)} – ${dayLabel(last)} · ${allDayLabel}`;
    }
    const end = eventEnd(event);
    if (!start || !end) return 'New event';
    if (!sameDay(start, end)) return `${dayLabel(start)}, ${fmtTime(start)} – ${dayLabel(end)}, ${fmtTime(end)}`;
    return `${dayLabel(start)}, ${fmtTime(start)} - ${fmtTime(end)}`;
  }
  function openPlacedCalendarEvent(event, meta = {}){
    if (!event?.id) return;
    // Crew mode: an item opens its project in the crew's project window (crew/app.js passes how).
    if (crewMode) {
      const project = eventProject(event);
      if (project?.id) appOptions.openProject?.(project);
      return;
    }
    // Opened from a day list: closing the editor goes back to that list.
    dayListReturn = meta.fromDayList ? { day:String(meta.fromDayList), eventId:String(event.id || '') } : null;
    // A narrow chip is mostly its assignee control; a click there opens the
    // editor (which has the assignee section) instead of the quick menu.
    // View-only sessions never get the quick assign / lock actions.
    if (['assignee', 'lock'].includes(meta.action)) {
      const chip = meta.element?.closest?.('[data-prs-event-id]') || null;
      const chipWidth = chip?.getBoundingClientRect?.().width || 0;
      if (!canEditSchedule() || (meta.action === 'assignee' && ((chipWidth > 0 && chipWidth < 96) || eventIsLocked(event)))) {
        meta = { ...meta, action:'', element:chip || meta.element };
      }
    }
    if (!meta.action && eventEditorDraft && String(eventEditorDraft.id || '') !== String(event.id || '')) discardEventEditorDraft();
    // A placed-but-unsaved rail item is a draft everywhere: its assignee is
    // picked locally, a click opens the draft editor (✓ / Save commit it) and
    // never the stored unscheduled item.
    if (isPlacementDraftEvent(event)) {
      if (meta.action === 'view') { openProjectFromEvent(event); return; }
      if (meta.action === 'assignee' && meta.element && canEditSchedule()) {
        openDraftAssignmentMenu(event, meta.element);
        return;
      }
      if (openPlacementDraftEditor(event, meta.element?.closest?.('[data-prs-event-id]') || meta.element || null)) return;
    }
    if (isMaterialEvent(event) && meta.action === 'lock') {
      toggleScheduleEventLock(event);
      return;
    }
    if (meta.action === 'assignee' && meta.element && !isMaterialEvent(event)) {
      openAssignmentMenu(event, meta.element);
      return;
    }
    if (meta.action === 'view') {
      openProjectFromEvent(event);
      return;
    }
    if (event.floating_event === true || String(event.id || '').startsWith('floating_')) {
      if (String(eventDraftPopoverId || '') !== String(event.id || '')) eventDraftProjectUndo = null;
      eventDraftPopoverId = String(event.id || '');
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      eventCustomerDetailsOpen = false;
      eventEquipmentDetailsOpen = requirementWarningsForEvent(event).length > 0;
      renderEventDraftPopover(meta.element || editorAnchorFor(eventDraftPopoverId));
      return;
    }
    // Opening another item ends the placement: an unsaved placed draft is
    // only dropped after confirmation (as when switching rail items).
    const pendingPlacement = placementWaitingItem();
    if (pendingPlacement?.start && !meta.placementDiscardConfirmed) {
      confirmDiscardPendingPlacement().then((discard) => {
        if (!discard) return;
        vehiclePlacementUnitId = '';
        vehiclePlacementDraft = null;
        clearPlacementSelection();
        render();
        openPlacedCalendarEvent(event, { ...meta, element:editorAnchorFor(event.id) || null, placementDiscardConfirmed:true });
      });
      return;
    }
    eventDraftPopoverId = '';
    eventEditorEventId = String(event.id || '');
    eventDraftProjectQuery = '';
    eventCustomerDetailsOpen = false;
    eventEquipmentDetailsOpen = requirementWarningsForEvent(event).length > 0;
    if (pendingPlacement) {
      // Placing stopped: drop its banner and rail highlight in place (a full
      // render would detach the chip the editor is anchored to).
      rootEl?.querySelector('[data-placement-banner]')?.remove();
      rootEl?.querySelectorAll('.dash-right .selected[aria-pressed]').forEach((node) => { node.classList.remove('selected'); node.setAttribute('aria-pressed', 'false'); });
      placementBannerEnterAt = { key:'', at:0 };
      railSelectedEnterAt = { key:'', at:0 };
      vehiclePlacementUnitId = '';
      vehiclePlacementDraft = null;
    }
    clearPlacementSelection();
    // A project section is edited, never placed: it selects nothing in the
    // rail (no salesperson / crew placement banner).
    if (isProjectSection(event)) {
      // editor only
    } else if (isProductionEvent(event)) {
      productionScheduleProjectId = String(event.project_id || '');
      productionScheduleEventId = String(event.id || '');
    } else if (isMaterialEvent(event)) {
      materialScheduleProjectId = String(event.project_id || '');
      materialScheduleEventId = String(event.id || '');
      productionScheduleProjectId = materialScheduleProjectId;
      productionScheduleEventId = materialScheduleEventId;
    } else {
      appointmentScheduleProjectId = String(event.project_id || '');
      appointmentScheduleEventId = String(event.id || '');
    }
    renderEventDraftPopover(meta.element || editorAnchorFor(event.id));
  }
  /* Renderer callback (onLockedDragAttempt): a refused drag says why. Other
   * renderers in this app can pass the same function. */
  function scheduleLockedDragAttempt(event = {}, detail = {}){
    if (detail.locked === false) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), canEditSchedule() ? 'This item can’t be moved.' : scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return;
    }
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"),
      isMaterialEvent(event) && materialEventIsOrdered(event) ? 'Unlock this ordered delivery before moving it.' : 'Unlock this item before moving it.',
      false
    );
  }
  /* Renderer callback (onReadOnlyDragAttempt): throttled so a drag gesture
   * doesn't stack toasts. */
  function scheduleReadOnlyDragAttempt(){
    const now = Date.now();
    if (now - (scheduleReadOnlyDragAttempt._last || 0) < 2500) return;
    scheduleReadOnlyDragAttempt._last = now;
    showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
  }
  function renderEventCalendarView(){
    notifyDayView();
    const mount = rootEl?.querySelector('#dashEventCalendarView');
    if (!mount || !window.PlatformScheduleView?.renderProjectRangeScheduler || !schedulingConfig) return;
    const draft = selectedEventCalendarDraft();
    const activeDraft = draft?.start && draft.status !== 'scheduled' ? draft : null;
    // View-only sessions get a read-only calendar: no drag-create, no moving
    // or resizing (clicks still open the read-only editor).
    const scheduleEditable = canEditSchedule();
    const allowCreate = scheduleEditable;
    const placementKind = selectedPlacementKind() || scheduleMode;
    const clickPlacement = !!draft && !draft.start && ['materials','production'].includes(placementKind);
    const bundleDrafts = placementKind === 'production' && productionScheduleBundleDrafts.length
      ? productionScheduleBundleDrafts
      : (activeDraft ? [activeDraft] : []);
    // Moving a placement draft only restages it (nothing is saved until ✓ or
    // the editor's Save). A dragged bundle item carries the whole bundle.
    const handlePlacementDraftChange = (rawNext, meta = {}) => {
      let next = meta?.drawn ? placementDrawnRange(rawNext) : placementNaturalRange(rawNext, { drag:true });
      if (placementKind === 'production' && productionScheduleBundleKey && next?.start) {
        const primaryId = clean(productionScheduleDraft?.id || productionScheduleEventId);
        const nextId = clean(next.id || next.event_id);
        if (nextId && primaryId && nextId !== primaryId && productionScheduleDraft?.start) {
          const before = productionScheduleBundleDrafts.find((item) => clean(item.id || item.event_id) === nextId);
          const delta = before?.start ? new Date(next.start).getTime() - new Date(before.start).getTime() : 0;
          const primaryStart = new Date(new Date(productionScheduleDraft.start).getTime() + delta);
          const primaryEnd = productionScheduleDraft.end ? new Date(new Date(productionScheduleDraft.end).getTime() + delta) : null;
          next = { ...productionScheduleDraft, start:primaryStart, ...(primaryEnd ? { end:primaryEnd } : {}) };
        }
      }
      applyEventCalendarDraft(next);
      if (placementKind === 'production' && productionScheduleBundleKey) {
        productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft || next);
        // Related bundle items follow the moved primary draft.
        setTimeout(() => refreshActiveScheduleSurface(), 0);
      } else if (next !== rawNext) setTimeout(() => refreshActiveScheduleSurface(), 0);
      refreshRailDraftLabel();
      refreshPlacementBanner();
      if (document.querySelector('.dash-event-popover')) setTimeout(() => renderEventDraftPopover(editorAnchorFor(next?.id || eventDraftPopoverId)), 0);
    };
    window.PlatformScheduleView.renderProjectRangeScheduler(mount, {
      Scheduling: window.PlatformScheduling,
      config: schedulingConfig,
      project: placementKind === 'production'
        ? (selectedProductionProject() || eventProject(selectedProductionEvent() || {}))
        : placementKind === 'materials'
          ? (selectedMaterialProject() || eventProject(selectedMaterialEvent() || {}))
          : eventProject(selectedScheduleEvent() || {}),
      events: eventCalendarItems(),
      draft: renderedPlacementDraft(activeDraft),
      drafts: bundleDrafts.map(renderedPlacementDraft),
      activeDraftId: activeDraft?.id || '',
      allowCreate,
      allowEdit: scheduleEditable,
      readOnly: !scheduleEditable,
      // Placed events move and resize in place; locked events are refused by the renderer.
      allowEventDrag: scheduleEditable && !clickPlacement,
      placementMode: clickPlacement ? 'click' : 'drag',
      // While placing, a press dragged across days draws the item at that
      // length, previewed as the item (GP-516, as in the project window).
      placementDragPreview: !!placementWaitingItem() && !vehiclePlacementUnitId,
      touchHoldToPlace: isMobileScheduleLayout(),
      touchHoldDelayMs: 360,
      derivePlacementDrafts(primaryDraft, meta = {}){
        // Month rows grow to fit multi-item hover previews, which moves the
        // day under the pointer; month previews only the primary item (the
        // staged draft still shows the whole bundle).
        const placed = meta?.drawn ? placementDrawnRange(primaryDraft) : placementNaturalRange(primaryDraft);
        if (eventCalendarMode() === 'month') return [placed];
        return placementKind === 'production' && productionScheduleBundleKey ? scheduleBundleDrafts(placed) : [placed];
      },
      onPlacementCancel(){
        // Escape inside an open popover or dialog closes only that layer.
        if (placementOverlayOpen() || !placementWaitingItem()) return;
        requestCancelPlacement();
      },
      mode: eventCalendarMode(),
      modes: [eventCalendarMode()],
      showModeSwitch: false,
      showToolbar: false,
      mobileLayout: isMobileScheduleLayout(),
      // Phones: tap to place or select, pinch to zoom, editor as a bottom tray.
      touchControls: isMobileScheduleLayout(),
      date: anchorDate,
      shortRangeDayCount: isMobileScheduleLayout() ? 3 : 4,
      slotMinutes: 15,
      renderSlotMinutes: 60,
      workStartMinute: 0,
      workEndMinute: 24 * 60,
      initialScrollMinute: 8 * 60,
      defaultDraftPayload: eventCalendarDefaultDraftPayload,
      canEditEvent: (event) => !eventIsLocked(event),
      eventIsEditable: (event) => !eventIsLocked(event),
      onEventLockToggle: (event, nextLocked) => toggleScheduleEventLock(event, nextLocked),
      onLockedDragAttempt: scheduleLockedDragAttempt,
      // View-only sessions: a drag or drag-create attempt says why nothing moves.
      onReadOnlyDragAttempt: scheduleReadOnlyDragAttempt,
      // A swipe already moved the page with the finger (FM-472).
      onNavigate(nextDate){
        anchorDate = validDate(nextDate) || anchorDate;
        expandedMonthDates = [];
        // Swipes and in-calendar paging keep date= in step like the header.
        syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-date', ownedKeys:['date'] });
        render();
      },
      expandedMonthDates,
      onMonthExpansionChange(nextDates){ expandedMonthDates = Array.isArray(nextDates) ? nextDates : []; },
      onDayOpen(date, { element } = {}){ openDayModal(`${date}T12:00:00`, { opener:element }); },
      onDraftChange(next, meta = {}){
        if (next?.floating_event === true || String(next?.id || '').startsWith('floating_') || !placementWaitingItem()) {
          applyEventCalendarDraft(next);
          if (document.querySelector('.dash-event-popover')) setTimeout(() => renderEventDraftPopover(editorAnchorFor(next?.id || eventDraftPopoverId)), 0);
          return;
        }
        handlePlacementDraftChange(next, meta);
      },
      onDraftConfirm(rawNext, meta = {}){
        const next = meta?.drawn ? placementDrawnRange(rawNext) : meta?.sourceEvent ? placementNaturalRange(rawNext) : rawNext;
        applyEventCalendarDraft(next);
        const kind = selectedPlacementKind() || scheduleMode;
        // A click in placement mode only stages the item as a draft; the ✓ on
        // the draft saves it. Same draft + ✓ model as sales placement and
        // Routing, so a stray click can never commit a placement.
        if (meta?.sourceEvent) {
          if (kind === 'production' && productionScheduleBundleKey) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft || next);
          render();
          refreshPlacementEditor();
          return;
        }
        if (kind === 'materials') confirmMaterialDraft();
        else if (kind === 'production') {
          if (productionScheduleBundleKey) confirmProductionBundleDraft(next);
          else confirmProductionDraft(next);
        }
        else confirmDashboardDraft();
      },
      onDraftCreateComplete(rawNext, meta = {}){
        if (rawNext?.event_id || placementWaitingItem()) {
          const next = meta?.drawn ? placementDrawnRange(rawNext) : placementNaturalRange(rawNext);
          applyEventCalendarDraft(next);
          if (next !== rawNext && !meta?.drafts) setTimeout(() => refreshActiveScheduleSurface(), 0);
          refreshRailDraftLabel();
          refreshPlacementBanner();
          // A placed sales appointment opens its editor beside the draft (never
          // over it) so a salesperson can be picked before saving.
          if (selectedPlacementKind() === 'sales' && !isMobileScheduleLayout()) {
            eventDraftPopoverId = '';
            eventEditorEventId = '';
            eventCustomerDetailsOpen = false;
            eventEquipmentDetailsOpen = false;
            setTimeout(() => renderEventDraftPopover(editorAnchorFor(next.id) || meta.element), 0);
          }
          return;
        }
        const draft = updateFloatingEvent({ ...rawNext, floating_event: true });
        eventDraftPopoverId = draft.id;
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
        eventCustomerDetailsOpen = false;
        eventEquipmentDetailsOpen = false;
        render();
        setTimeout(() => renderEventDraftPopover(rootEl?.querySelector(`[data-prs-event-id="${window.CSS?.escape ? window.CSS.escape(draft.id) : draft.id}"]`) || meta.element), 0);
      },
      onDraftSelect(draft, meta = {}){
        if (!draft?.id) return;
        if (isPlacementDraftEvent(draft) && openPlacementDraftEditor(draft, meta.element || null)) return;
        eventDraftPopoverId = String(draft.id);
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
        eventCustomerDetailsOpen = false;
        eventEquipmentDetailsOpen = false;
        renderEventDraftPopover(meta.element || editorAnchorFor(draft.id));
      },
      onEventRangeChange(event, range){
        // A placement draft is never saved by a drag, only restaged.
        if (isPlacementDraftEvent(event)) { handlePlacementDraftChange({ ...event, ...range }); return; }
        saveEventCalendarRange(event, range);
      },
      onEventClick(event, meta = {}){
        // While placing, a click on a day that already holds items places the
        // waiting item on that day (as Routing does) instead of opening one.
        if (clickPlacement && !isPlacementDraftEvent(event) && placeOnPointerDay(mount)) return;
        openPlacedCalendarEvent(event, meta);
      }
    });
    if (!mount.__dashPointerTracked) {
      mount.__dashPointerTracked = true;
      mount.addEventListener('pointerdown', (pointerEvent) => { mount.__dashLastPointer = { x:pointerEvent.clientX, y:pointerEvent.clientY }; }, true);
    }
    markDependencyConflicts(mount);
    labelDraftConfirms(mount);
    scrollMonthToToday(mount);
    enableKeyboardPlacement(mount);
  }
  /* A draft's ✓ names what it saves ("Save “Tear-off”") for screen readers
   * and as its tooltip, instead of a generic "Confirm New Event". */
  function labelDraftConfirms(mount){
    mount?.querySelectorAll?.('[data-prs-confirm]').forEach((button) => {
      const chip = button.closest('[data-prs-event-id]');
      const title = clean(chip?.querySelector('.prs-title-text')?.textContent || chip?.querySelector('.prs-title')?.textContent || chip?.getAttribute('aria-label'));
      if (!title) return;
      const label = `Save “${title.slice(0, 80)}”`;
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
    });
  }
  /* Items that start before a dependency allows (left out of order) carry a
   * marker on the calendar too, not only on the Timeline. */
  function markDependencyConflicts(mount){
    const Scheduling = window.PlatformScheduling;
    if (!mount || !Scheduling?.dependencyViolations) return;
    let violations = [];
    try { violations = Scheduling.dependencyViolations(allEvents, { config:schedulingConfig }); } catch (error) { return; }
    if (!violations.length) return;
    const byTarget = new Map();
    violations.forEach((violation) => {
      const id = clean(violation.to);
      if (!id) return;
      const predecessor = allEvents.find((item) => clean(item.id) === clean(violation.from));
      const earliest = validDate(violation.earliest_start);
      const line = `Starts before “${clean(predecessor?.title) || 'a linked item'}” allows${earliest ? ` (earliest ${earliest.toLocaleDateString([], { month:'short', day:'numeric' })})` : ''}.`;
      byTarget.set(id, [...(byTarget.get(id) || []), line]);
    });
    mount.querySelectorAll('[data-prs-event-id]').forEach((chip) => {
      const lines = byTarget.get(clean(chip.dataset.prsEventId));
      if (!lines || chip.querySelector('.dash-dep-conflict-marker')) return;
      chip.classList.add('dash-dep-conflict');
      const marker = document.createElement('span');
      marker.className = 'dash-dep-conflict-marker';
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', `Out of dependency order. ${lines.join(' ')}`);
      marker.title = `Out of dependency order. ${lines.join(' ')} Open the item to fix its dates.`;
      marker.innerHTML = '<i class="fas fa-link-slash" aria-hidden="true"></i>';
      // Inline at the start of the title (like the lock/requirement marks),
      // so it never sits over the crew pill; a click opens the item.
      const title = chip.querySelector('.prs-title');
      if (title) title.insertBefore(marker, title.querySelector('.prs-title-text') || title.firstChild);
      else chip.appendChild(marker);
      marker.addEventListener('pointerdown', (event) => event.stopPropagation());
      marker.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const item = eventCalendarItems().find((entry) => clean(entry.id) === clean(chip.dataset.prsEventId));
        if (item) openPlacedCalendarEvent(item, { element:chip });
      });
    });
  }
  /* Month view (short screens): open with today's week in view the first
   * time a month containing today is shown, without fighting later scrolls. */
  function scrollMonthToToday(mount){
    if (!mount || eventCalendarMode() !== 'month') return;
    const todayKey = routeDate(new Date());
    const key = `${routeDate(monthStart(anchorDate))}`;
    if (scrollMonthToToday._key === key) return;
    scrollMonthToToday._key = key;
    const cell = mount.querySelector(`[data-prs-date="${todayKey}"]`);
    if (!cell) return;
    // The shared helper lands on a row boundary under the weekday header and
    // doesn't move when today's row already shows (R3-MOB-4).
    const reveal = window.PlatformScheduleView?.revealMonthDate;
    if (typeof reveal === 'function') {
      requestAnimationFrame(() => reveal(mount, new Date()));
      return;
    }
    requestAnimationFrame(() => {
      const scroller = cell.closest('.prs-surface') || mount;
      const cellRect = cell.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (cellRect.bottom > scrollerRect.bottom || cellRect.top < scrollerRect.top) {
        scroller.scrollTop += cellRect.top - scrollerRect.top - Math.max(0, (scroller.clientHeight - cellRect.height) / 3);
      }
    });
  }
  // Assignee menu for an unsaved placement draft: the choice is kept on the
  // draft (shown on its chip) and saved with ✓ / Save.
  function openDraftAssignmentMenu(draft = {}, anchor = null){
    const kind = selectedPlacementKind();
    if (kind === 'sales') {
      const event = selectedScheduleEvent();
      if (!event) return;
      openAssignmentMenu({ ...event, ...draft, id:event.id }, anchor, (resource) => {
        appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), assignment:assignmentPayloadForSubject(resource, event), user:resource };
        refreshActiveScheduleSurface();
        refreshRailDraftLabel();
        refreshPlacementBanner();
      });
      return;
    }
    if (kind === 'production') {
      openAssignmentMenu({ ...draft, id:draft.id || productionScheduleEventId || '__production_event_draft' }, anchor, (resource) => {
        productionScheduleDraft = { ...(productionScheduleDraft || draft), ...assignmentPayloadForSubject(resource, Array.isArray(productionScheduleDraft?.resource_refs) ? productionScheduleDraft : draft) };
        if (productionScheduleBundleKey) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft);
        refreshActiveScheduleSurface();
      });
    }
  }
  function scheduleHistoryEntry(event, reason){
    if (!event?.id) return null;
    return {
      id: `history_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      reason: reason || 'schedule_updated',
      changed_at: new Date().toISOString(),
      previous: {
        start_at: event.start_at || event.start || '',
        end_at: event.end_at || event.end || '',
        duration_minutes: Number(event.duration_minutes || 60),
        assigned_user_ids: Array.isArray(event.assigned_user_ids) ? [...event.assigned_user_ids] : [],
        assigned_users: Array.isArray(event.assigned_users) ? event.assigned_users.map((user) => ({ ...user })) : [],
        assigned_user_id: event.assigned_user_id || '',
        assigned_user_name: event.assigned_user_name || '',
        resource_refs: window.PlatformScheduling?.eventResources?.(event) || [],
        status: event.status || '',
      },
    };
  }
  function withScheduleHistory(event, reason){
    const entry = scheduleHistoryEntry(event, reason);
    if (!entry) return event;
    return { ...event, schedule_history: [...(Array.isArray(event.schedule_history) ? event.schedule_history : []), entry] };
  }
  async function confirmDashboardDraftNow(){
    const Scheduling = window.PlatformScheduling;
    const project = selectedScheduleProject();
    if (!Scheduling || !project?.id || !appointmentScheduleDraft?.start) return;
    const existing = selectedScheduleEvent();
    const wasScheduled = !!existing && eventIsScheduled(existing);
    const draftStart = new Date(appointmentScheduleDraft.start);
    const timeChanged = !wasScheduled || eventStart(existing)?.getTime() !== draftStart.getTime();
    if (timeChanged && !(await confirmPastPlacement(draftStart, projectTitle(project, existing || {})))) return;
    captureScheduleScroll();
    const eventType = schedulingConfig?.event_types?.sales_appointment || {};
    // Lane/menu/popover choice, else the appointment keeps its salesperson.
    const assignment = salesDraftAssignment(appointmentScheduleDraft, existing);
    // Exactly what the draft (and its editor) shows: start and end.
    const draftEnd = salesDraftEnd(existing || {});
    const draftMinutes = Math.max(15, Math.round((draftEnd.getTime() - draftStart.getTime()) / 60000));
    const event = existing
      ? {
          ...withScheduleHistory(existing, 'rescheduled_or_assigned'),
          start_at: draftStart.toISOString(),
          start: draftStart.toISOString(),
          end_at: draftEnd.toISOString(),
          end: draftEnd.toISOString(),
          all_day: false,
          schedule_granularity: 'time',
          duration_minutes: draftMinutes,
          ...assignment,
          title: appointmentScheduleDraft.title || existing.title || clean(Scheduling.autoEventTitle?.(schedulingConfig, existing, project)) || 'Sales Appointment',
          project_title: appointmentScheduleDraft.project_title || existing.project_title || projectTitle(project, existing),
          title_is_custom: appointmentScheduleDraft.title_is_custom === true || existing.title_is_custom === true,
          // Notes cleared in the draft editor stay cleared.
          description: (typeof appointmentScheduleDraft.description === 'string' ? appointmentScheduleDraft.description : existing.description) || '',
          notes: (typeof appointmentScheduleDraft.description === 'string' ? appointmentScheduleDraft.description : existing.notes) || '',
          customer_visible: appointmentScheduleDraft.customer_visible === true,
          customer_show_title: appointmentScheduleDraft.customer_show_title !== false,
          customer_show_crew: appointmentScheduleDraft.customer_show_crew === true,
          customer_description: clean(appointmentScheduleDraft.customer_description),
          updated_at: new Date().toISOString(),
        }
      : Scheduling.createProjectEvent(project, 'sales_appointment', {
          id: placementNewItemId(appointmentScheduleDraft),
          start: appointmentScheduleDraft.start,
          durationMinutes: draftMinutes || Number(eventType.duration_minutes || 60),
          ...assignment,
          title: appointmentScheduleDraft.title || clean(Scheduling.autoEventTitle?.(schedulingConfig, { event_type_default_id:'sales_appointment' }, project)) || 'Sales Appointment',
          project_title: appointmentScheduleDraft.project_title || projectTitle(project),
          title_is_custom: appointmentScheduleDraft.title_is_custom === true,
          description: appointmentScheduleDraft.description || '',
          notes: appointmentScheduleDraft.description || '',
          customer_visible: appointmentScheduleDraft.customer_visible === true,
          customer_show_title: appointmentScheduleDraft.customer_show_title !== false,
          customer_show_crew: appointmentScheduleDraft.customer_show_crew === true,
          customer_description: clean(appointmentScheduleDraft.customer_description),
        }, schedulingConfig);
    // Drawn first: the appointment shows where it was placed before the save
    // answers; a failed or refused save puts the calendar back (and gives the
    // draft back when nothing was stored).
    if (eventDraftPopoverId === String(event.id || '') || (!eventEditorEventId && !eventDraftPopoverId)) closeEventDraftPopover();
    const shownPlacement = showPlacementLocally(project, [event]);
    try {
      let saved = null;
      try {
        saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(event), schedulingConfig));
      } catch (error) {
        shownPlacement.putBack();
        if (!isStaleSaveError(error) && (placementSaveTimedOut(error) || placementNetworkFailed(error))) shownPlacement.restageIfWaiting();
        throw error;
      }
      updateLocalCalendarEvent(event.id, saved?.event || event);
      applyRelatedEvents(saved);
      events = visibleEvents();
      refreshActiveScheduleSurface();
      await loadData({ force: true });
      const assigneeName = currentAssignmentId(event) ? salesAssignmentLabel(event) : '';
      const when = fmtDayTime(eventStart(event));
      const overlap = `${assigneeConflictNote(saved)}${blockedChildrenNote(saved)}`;
      showToast(
        wasScheduled ? (timeChanged ? 'Appointment rescheduled' : 'Appointment updated') : (globalThis.PlatformLanguage?.text("scheduling","m_da42e64e20d9f0","Appointment scheduled") ?? "Appointment scheduled"),
        `${when ? `${projectTitle(project, event)} · ${when}.` : 'The appointment was saved.'}${assigneeName ? ` Assigned to ${assigneeName}.` : ' No salesperson assigned yet.'}${overlap}`,
        !overlap
      );
    } catch (error) {
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, event.id); return; }
      if (placementSaveFailureToast(error)) return;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not schedule this appointment.'), false);
    }
  }
  /* One placement commit at a time: the draft's ✓ and its editor's Save both
   * come through these wrappers, so a double-click (or ✓ while Save runs) never
   * saves twice. ✓ badges are disabled at once and the banner says "Saving…"
   * as soon as the save itself starts. */
  // (placementSaveInFlight / placementSavingShown are declared with the other
  // placement state at the top.)
  // A placement drawn before its save answers has nothing left to guard:
  // releasePlacementSave lets the next placement start while it saves.
  let placementSaveRun = 0;
  async function runPlacementSave(task){
    if (placementSaveInFlight) { placementSaveBusy('save'); return undefined; }
    placementSaveInFlight = true;
    const run = ++placementSaveRun;
    rootEl?.classList.add('dash-placement-busy');
    suppressPlacementFollowUpClick();
    try {
      return await task();
    } finally {
      if (run === placementSaveRun) releasePlacementSave();
    }
  }
  function releasePlacementSave(){
    placementSaveInFlight = false;
    placementSavingShown = false;
    rootEl?.classList.remove('dash-placement-busy');
    if (rootEl?.querySelector('[data-placement-banner][data-saving]')) refreshPlacementBanner();
  }
  function showPlacementSaving(){
    placementSavingShown = true;
    const banner = rootEl?.querySelector('[data-placement-banner]');
    const text = banner?.querySelector(':scope > span');
    if (!banner || !text) return;
    banner.dataset.saving = '1';
    banner.setAttribute('aria-busy', 'true');
    text.innerHTML = `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_placement_saving","Saving…") ?? "Saving…")}`;
    const cancel = banner.querySelector('[data-placement-cancel]');
    if (cancel) {
      cancel.setAttribute('disabled', '');
      cancel.title = (globalThis.PlatformLanguage?.text("scheduling","m_e76e4878d86c79","Saving — can’t cancel now") ?? "Saving — can’t cancel now");
      cancel.textContent = (globalThis.PlatformLanguage?.text("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel");
    }
  }
  /* The second click of a double-click on ✓ lands on whatever replaced the
   * draft (the saved chip, a "+N" button after the banner went): swallow it
   * briefly so it doesn't open that item or start a new one. */
  function suppressPlacementFollowUpClick(){
    const scope = rootEl;
    if (!scope) return;
    const until = Date.now() + 900;
    const swallow = (event) => {
      if (Date.now() > until) { stop(); return; }
      if (event.type === 'dblclick' || Number(event.detail || 0) >= 2) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    // The second press of a double-click also starts the calendar's own
    // click-to-create gesture on pointerdown, so presses right after ✓ are
    // swallowed too (a real next action comes later than this).
    const pressUntil = Date.now() + 500;
    const swallowPress = (event) => {
      if (Date.now() > pressUntil) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const stop = () => {
      scope.removeEventListener('click', swallow, true);
      scope.removeEventListener('dblclick', swallow, true);
      scope.removeEventListener('pointerdown', swallowPress, true);
      scope.removeEventListener('mousedown', swallowPress, true);
    };
    scope.addEventListener('click', swallow, true);
    scope.addEventListener('dblclick', swallow, true);
    scope.addEventListener('pointerdown', swallowPress, true);
    scope.addEventListener('mousedown', swallowPress, true);
    setTimeout(stop, 950);
  }
  /* A placement save that gets no answer gives up after a while with a
   * plain message; the draft stays so ✓ can be tried again (a new item keeps
   * its client id, so a late first save and the retry write the same item).
   * A typed timeout error from the platform API is treated the same way. */
  // Backstop only: PlatformScheduling.saveProjectEvent rejects with its own
  // typed timeout (isSaveTimeoutError) after 30 s.
  const PLACEMENT_SAVE_TIMEOUT_MS = 35000;
  function placementSaveRequest(promise){
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).finally(() => clearTimeout(timer)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('The server did not answer in time.'), { code:'save_timeout', placementTimeout:true })), PLACEMENT_SAVE_TIMEOUT_MS); })
    ]);
  }
  function placementSaveTimedOut(error = null){
    if (!error) return false;
    const code = clean(error.code || error.error || error.details?.code).toLowerCase();
    return error.placementTimeout === true || window.PlatformScheduling?.isSaveTimeoutError?.(error) === true || error.timeout === true || /timeout|timed_out/.test(code) || /timeout/i.test(clean(error.name)) || [408, 504].includes(Number(error.status || error.statusCode || 0));
  }
  /* A placement refused as stale: reload, then say whether the item was
   * deleted elsewhere (it is gone after the reload) or changed. */
  async function reloadAfterStalePlacement(error = null, eventId = ''){
    await loadData({ force:true });
    const deleted = error?.deleted === true || (!!eventId && dataLoaded && !scheduleItemExists(eventId));
    if (deleted) {
      if (eventId && placementDraftIds().has(clean(eventId))) { clearPlacementSelection(); render(); }
      deletedElsewhereToast();
    } else changedElsewhereToast(error);
  }
  function placementNetworkFailed(error = null){
    return !!error && (error.name === 'TypeError' || /failed to fetch|networkerror|network request failed|load failed/i.test(clean(error.message)));
  }
  // -> true when the failure was a timeout / lost connection (toast shown).
  function placementSaveFailureToast(error = null){
    if (placementSaveTimedOut(error)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_f916517a1f1eb2","Not saved yet") ?? "Not saved yet"), (globalThis.PlatformLanguage?.text("scheduling","m_58fcdc22aa8983","The server didn’t answer in time. Your draft is kept — check your connection, then click ✓ on it to try again.") ?? "The server didn’t answer in time. Your draft is kept — check your connection, then click ✓ on it to try again."), { tone:'warning', duration:12000 });
      return true;
    }
    if (placementNetworkFailed(error)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_98bdc875e93de4","Not saved") ?? "Not saved"), (globalThis.PlatformLanguage?.text("scheduling","m_52f3cd56e20ee6","Couldn’t reach the server. Your draft is kept — check your connection, then click ✓ on it to try again.") ?? "Couldn’t reach the server. Your draft is kept — check your connection, then click ✓ on it to try again."), { tone:'warning', duration:12000 });
      return true;
    }
    return false;
  }
  /* One stable client id per staged new item: stored on the live draft (and
   * on the object passed in), reused by every save attempt of it. */
  function placementNewItemId(draft = null){
    const holders = [draft, productionScheduleDraft && clean(productionScheduleDraft.id) === clean(draft?.id) ? productionScheduleDraft : null, appointmentScheduleDraft === draft ? appointmentScheduleDraft : null].filter((item) => item && typeof item === 'object');
    const existing = holders.map((item) => clean(item.__new_event_id)).find(Boolean);
    const id = existing || `event_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    holders.forEach((item) => { item.__new_event_id = id; });
    return id;
  }
  function editorFieldsFromDraft(draft = {}){
    return Object.fromEntries(['title', 'title_is_custom', 'description', 'notes', 'customer_visible', 'customer_show_title', 'customer_show_crew', 'customer_description']
      .filter((key) => Object.prototype.hasOwnProperty.call(draft || {}, key) && draft[key] !== undefined && !(key === 'title' && !clean(draft.title)))
      .map((key) => [key, draft[key]]));
  }
  // -> true when the stored project already has work this view doesn't know
  // about (the view is reloaded and the user told; nothing is created).
  async function projectGotWorkElsewhere(project = {}){
    const api = window.PlatformAPI;
    if (!project?.id || !api?.projects?.get) return false;
    let fresh = [];
    try {
      const result = await withTimeout(api.projects.get(orgId(), project.id), 6000, 'Project check');
      fresh = result?.document ? (window.PlatformScheduling?.eventsFromProjects?.([result.document], schedulingConfig || {}) || []) : [];
    } catch (error) { return false; }
    const known = new Set(allEvents.map((item) => clean(item.id)));
    const added = fresh.filter((item) => (isProductionEvent(item) || isMaterialEvent(item)) && !known.has(clean(item.id)) && !['cancelled', 'canceled'].includes(clean(item.status).toLowerCase()));
    if (!added.length) return false;
    clearPlacementSelection();
    await loadData({ force:true });
    render();
    showToast((globalThis.PlatformLanguage?.text("scheduling","m_726e40e486f63a","Already scheduled by someone else") ?? "Already scheduled by someone else"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_a3b2dbc414d7d8",`${v0} got ${v1} while you were placing it. The calendar now shows it — nothing new was created.`,{v0,v1}) ?? `${v0} got ${v1} while you were placing it. The calendar now shows it — nothing new was created.`)(projectTitle(project),scheduleItemNames(added)), STALE_TOAST);
    return true;
  }
  function confirmProductionDraft(draft = productionScheduleDraft){ return runPlacementSave(() => confirmProductionDraftNow(draft)); }
  function confirmProductionBundleDraft(primaryDraft = productionScheduleDraft){ return runPlacementSave(() => confirmProductionBundleDraftNow(primaryDraft)); }
  function confirmMaterialDraft(draft = materialScheduleDraft){ return runPlacementSave(() => confirmMaterialDraftNow(draft)); }
  function confirmDashboardDraft(){ return runPlacementSave(() => confirmDashboardDraftNow()); }
  async function confirmProductionDraftNow(draft = productionScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const project = selectedProductionProject();
    if (!Scheduling || !project?.id || !draft?.start) return;
    const placing = !selectedProductionEvent() || !eventIsScheduled(selectedProductionEvent());
    if (placing && !(await confirmPastPlacement(draft.start, clean(draft.title) || projectTitle(project, draft)))) return;
    captureScheduleScroll();
    const title = draft.title || draft.project_title || projectTitle(project, draft);
    const address = draft.project_address || projectAddress(project, draft);
    const payload = {
      title: title || draft.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
      project_title: draft.project_title || projectTitle(project, draft),
      project_address: address,
      title_is_custom: draft.title_is_custom === true,
      start: new Date(draft.start),
      end: draft.end ? new Date(draft.end) : addDays(new Date(draft.start), 1),
      all_day: draft.all_day !== false,
      schedule_granularity: draft.schedule_granularity || (draft.all_day === false ? 'time' : 'date'),
      description: draft.description || '',
      notes: draft.description || '',
      customer_visible: draft.customer_visible === true,
      customer_show_title: draft.customer_show_title !== false,
      customer_show_crew: draft.customer_show_crew === true,
      customer_description: clean(draft.customer_description)
    };
    const existing = selectedProductionEvent();
    // New work for a sold, unscheduled project: someone else may have placed
    // it meanwhile. Check the stored project first so two people placing the
    // same project don't both create an item.
    if (!existing && await projectGotWorkElsewhere(project)) return;
    // What was typed in the draft editor (title, notes, customer sharing) is
    // saved with the placement, as the bundle path does.
    // The assignees staged for the draft (a lane, the chip menu or the draft
    // editor: any number of groups, companies and people) are saved as that
    // exact set; an item whose draft names none keeps its own. Its equipment
    // stays as it is.
    const staged = [draft, productionScheduleDraft].filter(Boolean);
    const crewSource = staged.find((item) => Array.isArray(item.resource_refs)) || existing || {};
    const peopleSource = staged.find((item) => Array.isArray(item.assigned_user_ids)) || existing || {};
    const assignment = assigneeSetPatch(existing || {}, eventCrewRefs(crewSource), editorAssignmentUserList(peopleSource));
    const event = existing
      ? { ...Scheduling.updateProjectEventRange({ ...existing, ...assignment }, payload), ...editorFieldsFromDraft(draft), ...(placing ? { status:'scheduled' } : {}) }
      // A new item keeps one client id for this placement, so a retried or
      // repeated ✓ writes the same item instead of a second one.
      // Its notes are stored as the description too (not only as notes).
      : { ...Scheduling.createProjectWorkEvent(project, { ...payload, ...assignment, id:placementNewItemId(draft) }, schedulingConfig), ...(clean(payload.description) ? { description:payload.description, notes:payload.description } : {}) };
    // Rescheduling a placed item follows its depends_on links (shared prompt);
    // placing a waiting one checks it against already-scheduled linked work.
    const related = existing && eventIsScheduled(existing)
      ? await resolveRelatedReschedule(existing, { start:payload.start, end:payload.end })
      : (existing ? await resolvePlacementDependencyConflicts(project, [event], title) : null);
    if (related?.cancelled) { refreshActiveScheduleSurface(); return; }
    // Predecessors that have no date yet: the placement can't be checked
    // against them, so say so.
    const waitingPredecessors = existing && Scheduling.eventDependencies
      ? Scheduling.eventDependencies(existing).map((dep) => allEvents.find((item) => String(item.id || '') === String(dep.event_id || ''))).filter((item) => item && !eventIsScheduled(item))
      : [];
    // Drawn first: the draft, banner and rail tile go and the item shows
    // where it was placed (linked items moved too) before the save answers.
    // A failed or refused save puts the calendar back, and a save that got no
    // answer gives the draft back so ✓ can be tried again.
    const shownPlacement = showPlacementLocally(project, [event, ...(related?.changes || [])]);
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(event), schedulingConfig));
    } catch (error) {
      shownPlacement.putBack();
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, existing ? event.id : ''); return; }
      if (placementSaveFailureToast(error)) { shownPlacement.restageIfWaiting(); return; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not schedule this production work.'), false);
      return;
    }
    try {
      // The items under it go where the save put them; linked moves finish
      // behind it.
      updateLocalCalendarEvent(event.id, saved?.event || event);
      applyRelatedEvents(saved);
      events = visibleEvents();
      refreshActiveScheduleSurface();
      const linked = related?.changes?.length ? await saveRelatedRescheduleChanges(project, related.changes) : null;
      // Placing onto an assignee who already has work then says so (the lane
      // also marks both chips double-booked).
      const report = combinedSaveReport(saved, linked);
      const overlap = `${assigneeConflictNote(report)}${blockedChildrenNote(report)}`;
      await loadData({ force: true });
      const when = eventStart(event) ? eventStart(event).toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) : '';
      const movedNote = related?.changes?.length ? ` ${related.changes.length} linked item${related.changes.length === 1 ? ' was' : 's were'} moved too.` : '';
      const waitingNote = waitingPredecessors.length ? ` It follows ${scheduleItemNames(waitingPredecessors)}, which ${waitingPredecessors.length === 1 ? 'has' : 'have'} no date yet.` : '';
      showToast(
        (globalThis.PlatformLanguage?.text("scheduling","m_9e8700da1990da","Work scheduled") ?? "Work scheduled"),
        `${placing ? `“${clean(event.title) || 'The work'}” was placed${when ? ` on ${when}` : ''}.` : (globalThis.PlatformLanguage?.text("scheduling","m_c0406f40f63018","The production schedule was updated.") ?? "The production schedule was updated.")}${movedNote}${waitingNote}${outOfOrderNote(related?.leftOutOfOrder || 0)}${overlap}`,
        !(related?.leftOutOfOrder) && !overlap
      );
    } catch (error) {
      // The work itself was placed; a linked item or the reload failed.
      showToast(error?.relatedFailures ? 'Some linked items were not moved' : (globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), error?.relatedFailures ? error.message : scheduleSaveErrorMessage(error, 'The work was placed, but the schedule could not be refreshed.'), false);
      loadData({ force:true }).catch(() => null);
    }
  }
  /* Shows a placement before its save answers: `items` (the placed item
   * first, then linked items it moves) take their new places on the
   * calendar, a new item is added, and the placement ends. -> { putBack,
   * restageIfWaiting }: putBack returns the calendar to how it was;
   * restageIfWaiting gives the staged draft back when the item is still
   * waiting (nothing was stored). */
  function showPlacementLocally(project = {}, items = [], { focus = false } = {}){
    const list = (Array.isArray(items) ? items : []).filter((item) => clean(item?.id));
    const originals = new Map(list.map((item) => [String(item.id), allEvents.find((event) => String(event.id || '') === String(item.id)) || null]));
    const added = new Set();
    list.forEach((item) => {
      const id = String(item.id);
      if (originals.get(id)) { updateLocalCalendarEvent(id, item); return; }
      // A new item is shown as the calendar reads it from its project.
      let shown = null;
      try { shown = window.PlatformScheduling?.eventsFromProjects?.([{ ...project, events:[item] }], schedulingConfig || {})?.find((event) => String(event.id || '') === id) || null; } catch (error) { shown = null; }
      allEvents = [...allEvents, shown || { ...item, project_id:item.project_id || project?.id || '' }];
      added.add(id);
    });
    events = visibleEvents();
    const staged = placementStateSnapshot();
    if (focus) focusedScheduleEventId = String(list[0]?.id || focusedScheduleEventId || '');
    clearPlacementSelection();
    releasePlacementSave();
    render();
    scheduleHaptic();
    return {
      putBack(){
        allEvents = allEvents
          .filter((event) => !added.has(String(event.id || '')))
          .map((event) => originals.get(String(event.id || '')) || event);
        events = visibleEvents();
        render();
      },
      restageIfWaiting(){
        if (placementWaitingItem()) return;
        applyPlacementHistory(staged);
      }
    };
  }
  // A phone's tick for an action taken (drawn before its save answers).
  function scheduleHaptic(){
    if (typeof window.PlatformScheduleView?.haptic === 'function') window.PlatformScheduleView.haptic();
    else { try { navigator.vibrate?.(8); } catch (error) {} }
  }
  /* Placing a pile saves its primary item only: the server places everything
   * under it and answers with where those items now sit. */
  async function confirmProductionBundleDraftNow(primaryDraft = productionScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const bundle = selectedProductionBundle();
    const project = bundle?.project || selectedProductionProject();
    if (!Scheduling || !bundle?.primary || !project?.id || !primaryDraft?.start) return;
    const primary = bundle.primary;
    const primaryId = String(primary.id || '');
    const drafts = scheduleBundleDrafts(primaryDraft);
    const placedDraft = drafts.find((draft) => String(draft.id || draft.event_id || '') === primaryId);
    if (!placedDraft) return;
    if (!(await confirmPastPlacement(primaryDraft.start, clean(primary.title) || projectTitle(project, primary)))) return;
    captureScheduleScroll();
    if (eventIsLocked(primary)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84d1c4fbb42b86","Bundle scheduling failed") ?? "Bundle scheduling failed"), ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_9223fd1d01ad28",`${v0} is locked and could not be placed. Nothing was placed.`,{v0}) ?? `${v0} is locked and could not be placed. Nothing was placed.`)(primary.title || (globalThis.PlatformLanguage?.text("scheduling","m_ab2a08d55b6265","A schedule item") ?? "A schedule item")), false);
      return;
    }
    // The children as the save will place them: shown at once, never saved.
    const childPreviews = childPreviewPatches(drafts.filter((draft) => draft.__placed_child === true));
    // The primary keeps what was typed in its draft editor and takes the
    // assignees staged for it (a delivery has none).
    const assignment = isMaterialEvent(primary) ? {} : assigneeSetPatch(
      primary,
      eventCrewRefs(Array.isArray(primaryDraft.resource_refs) ? primaryDraft : primary),
      editorAssignmentUserList(Array.isArray(primaryDraft.assigned_user_ids) ? primaryDraft : primary)
    );
    const placed = {
      ...Scheduling.updateProjectEventRange({ ...primary, ...assignment }, {
        start:new Date(placedDraft.start),
        end:new Date(placedDraft.end),
        all_day:placedDraft.all_day !== false,
        schedule_granularity:placedDraft.schedule_granularity || (placedDraft.all_day === false ? 'time' : 'date')
      }),
      ...editorFieldsFromDraft(primaryDraft),
      status:'scheduled'
    };
    // Already-scheduled work outside the pile that the placement puts out of
    // dependency order: ask before placing (move them / place anyway).
    const conflicts = await resolvePlacementDependencyConflicts(project, [placed, ...childPreviews], clean(primary.title) || projectTitle(project, primary));
    if (conflicts.cancelled) { refreshActiveScheduleSurface(); return; }
    const linkedMoves = conflicts.changes;
    const shown = [placed, ...childPreviews, ...linkedMoves];
    const originals = new Map(shown.map((item) => [String(item.id || ''), allEvents.find((event) => String(event.id || '') === String(item.id || '')) || null]));
    const putBack = () => {
      allEvents = allEvents.map((item) => originals.get(String(item.id || '')) || item);
      events = visibleEvents();
    };
    // An assignee picked for the pile goes onto the work under it as well:
    // always onto work nobody holds yet, and onto assigned work when the pick
    // differs from the assignee the primary had.
    const pileAssignee = isMaterialEvent(primary) ? null : workCrewRef(placed);
    const pickedAssignee = !!pileAssignee && pileAssignee.id !== workCrewId(primary);
    // Show the placed pile right away; the save runs behind it, and leaving
    // the page mid-save asks first.
    shown.forEach((next) => updateLocalCalendarEvent(next.id, next));
    events = visibleEvents();
    // Kept so a failed save (nothing stored) can put the staged pile back.
    const stagedPlacement = placementStateSnapshot();
    clearPlacementSelection();
    releasePlacementSave();
    render();
    scheduleHaptic();
    const guardUnload = (event) => { event.preventDefault(); event.returnValue = ''; return ''; };
    window.addEventListener('beforeunload', guardUnload);
    // Stays up (info, not a success tick) until the result toast replaces it.
    showToast((globalThis.PlatformLanguage?.text("scheduling","m_00d4dd1a0bf4b8","Placing schedule") ?? "Placing schedule"), ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_fcd2a4ca25df12",`Saving “${v0}”…`,{v0}) ?? `Saving “${v0}”…`)(clean(placed.title) || 'the item'), { tone:'info', duration:PLACEMENT_SAVE_TIMEOUT_MS });
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(placed), schedulingConfig));
    } catch (error) {
      window.removeEventListener('beforeunload', guardUnload);
      putBack();
      await loadData({ force:true });
      if (isStaleSaveError(error)) { changedElsewhereToast(error); return; }
      // Nothing stored (timeout, lost connection): the staged pile comes back
      // as a draft so ✓ can be tried again.
      if (placementSaveTimedOut(error) || placementNetworkFailed(error)) {
        const bundleStillWaiting = scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent)).some((group) => group.key === stagedPlacement.productionScheduleBundleKey);
        if (bundleStillWaiting && !placementWaitingItem()) applyPlacementHistory(stagedPlacement);
        placementSaveFailureToast(error);
        return;
      }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84d1c4fbb42b86","Bundle scheduling failed") ?? "Bundle scheduling failed"), ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_82ee0192780622",`${v0} Nothing was placed.`,{v0}) ?? `${v0} Nothing was placed.`)(scheduleSaveErrorMessage(error, 'Could not place this schedule item.')), false);
      return;
    }
    try {
      updateLocalCalendarEvent(placed.id, saved?.event || placed);
      const followed = applyRelatedEvents(saved);
      settleChildPreviews(childPreviews, saved, originals);
      refreshActiveScheduleSurface();
      const reports = [saved];
      const unassigned = [];
      for (const child of followed) {
        if (!pileAssignee || isMaterialEvent(child) || workCrewId(child) === pileAssignee.id || (workCrewId(child) && !pickedAssignee)) continue;
        try {
          const assigned = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...child, ...workResourcePayload(pileAssignee, child) }), schedulingConfig);
          if (assigned?.event?.id) updateLocalCalendarEvent(assigned.event.id, assigned.event);
          reports.push(assigned);
        } catch (error) {
          unassigned.push({ item:child, error });
        }
      }
      if (linkedMoves.length) reports.push(await saveRelatedRescheduleChanges(project, linkedMoves));
      await loadData({ force:true });
      const report = combinedSaveReport(...reports);
      const startLabel = eventStart(placed) ? eventStart(placed).toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) : '';
      const followedNote = followed.length ? ` ${followed.length} item${followed.length === 1 ? '' : 's'} under it ${followed.length === 1 ? 'was' : 'were'} placed with it.` : '';
      const movedNote = linkedMoves.length ? ` ${linkedMoves.length} linked item${linkedMoves.length === 1 ? ' was' : 's were'} moved to keep the order.` : '';
      const unassignedNote = unassigned.length ? ` ${scheduleItemNames(unassigned.map((entry) => entry.item))} could not be assigned: ${scheduleSaveErrorMessage(unassigned[0].error, 'Could not save.')}` : '';
      const busyNote = `${assigneeConflictNote(report)}${blockedChildrenNote(report)}`;
      showToast(
        (globalThis.PlatformLanguage?.text("scheduling","m_5f33d082e19857","Project schedule placed") ?? "Project schedule placed"),
        ((v0,v1,v2,v3,v4,v5,v6) => globalThis.PlatformLanguage?.text("scheduling","m_c5570843975337",`“${v0}” was placed${v1}.${v2}${v3}${v4}${v5}${v6}`,{v0,v1,v2,v3,v4,v5,v6}) ?? `“${v0}” was placed${v1}.${v2}${v3}${v4}${v5}${v6}`)(clean(placed.title) || 'The item',startLabel ? ` on ${startLabel}` : '',followedNote,movedNote,outOfOrderNote(conflicts.leftOutOfOrder),busyNote,unassignedNote),
        !conflicts.leftOutOfOrder && !busyNote && !unassignedNote
      );
    } catch (error) {
      // The pile itself was placed; some linked items were not moved (the
      // view reloads the stored state).
      showToast(error?.relatedFailures ? 'Some linked items were not moved' : (globalThis.PlatformLanguage?.text("scheduling","m_84d1c4fbb42b86","Bundle scheduling failed") ?? "Bundle scheduling failed"), error?.relatedFailures ? error.message : scheduleSaveErrorMessage(error, 'The item was placed, but the schedule could not be refreshed.'), false);
    } finally {
      window.removeEventListener('beforeunload', guardUnload);
    }
  }
  /* Dependency links between the items being placed and already-scheduled
   * work that the placement would put out of order. Asks once:
   *   Cancel / Place anyway / Move linked items (scheduled successors that can
   *   move are pushed to the earliest start the link allows).
   * -> { cancelled, changes, leftOutOfOrder } */
  async function resolvePlacementDependencyConflicts(project = {}, placedItems = [], label = 'This item'){
    const Scheduling = window.PlatformScheduling;
    const none = { cancelled:false, changes:[], leftOutOfOrder:0 };
    if (!Scheduling?.dependencyViolations || !project?.id || !placedItems.length) return none;
    const placedById = new Map(placedItems.map((item) => [String(item.id || ''), item]));
    const effective = projectScheduleItems(project.id).map((item) => placedById.get(String(item.id || '')) || item);
    let violations = [];
    try { violations = Scheduling.dependencyViolations(effective, { config:schedulingConfig }); } catch (error) { return none; }
    violations = violations.filter((edge) => placedById.has(String(edge.from || '')) !== placedById.has(String(edge.to || '')));
    if (!violations.length) return none;
    const byId = new Map(effective.map((item) => [String(item.id || ''), item]));
    const fixed = (event) => eventIsLocked(event) || Scheduling.eventIsFixed?.(event) === true || ['completed', 'complete', 'done'].includes(clean(event?.status).toLowerCase());
    const movable = new Map();
    violations.forEach((edge) => {
      const successor = byId.get(String(edge.to || ''));
      if (!successor || placedById.has(String(successor.id || '')) || fixed(successor)) return;
      const earliest = validDate(edge.earliest_start);
      const start = eventStart(successor);
      if (!earliest || !start) return;
      const previous = movable.get(String(successor.id || ''));
      if (previous && validDate(previous.start) >= earliest) return;
      const end = eventEnd(successor) || addDays(start, 1);
      const allDay = successor.all_day === true || clean(successor.schedule_granularity).toLowerCase() === 'date';
      const nextStart = allDay ? (earliest.getHours() || earliest.getMinutes() ? addDays(startOfDay(earliest), 1) : earliest) : earliest;
      movable.set(String(successor.id || ''), { ...Scheduling.updateProjectEventRange(successor, { start:nextStart, end:new Date(nextStart.getTime() + (end.getTime() - start.getTime())), all_day:allDay, schedule_granularity:allDay ? 'date' : 'time' }), status:'scheduled' });
    });
    const describe = violations.slice(0, 3).map((edge) => {
      const from = byId.get(String(edge.from || ''));
      const to = byId.get(String(edge.to || ''));
      return `“${clean(to?.title) || 'An item'}” would start before “${clean(from?.title) || 'the item'}” it follows`;
    });
    const more = violations.length > 3 ? ` and ${violations.length - 3} more` : '';
    const choices = [
      { value:'cancel', label:(globalThis.PlatformLanguage?.text("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel") },
      { value:'anyway', label:(globalThis.PlatformLanguage?.text("scheduling","m_d365ffcceeefb8","Place anyway") ?? "Place anyway") },
      ...(movable.size ? [{ value:'move', label:((v0) => globalThis.PlatformLanguage?.text("scheduling","m_1d65c1825d9900",`Move ${v0} too`,{v0}) ?? `Move ${v0} too`)(movable.size === 1 ? 'it' : 'them'), primary:true }] : [])
    ];
    const message = `Placing “${clean(label) || 'this item'}” puts linked work out of order: ${describe.join('; ')}${more}.${movable.size ? ` Move the ${movable.size === 1 ? 'later item' : `${movable.size} later items`} so the order holds?` : ''}`;
    const choice = window.Portal?.ui?.choose
      ? await window.Portal.ui.choose(message, movable.size ? choices : choices.map((item) => item.value === 'anyway' ? { ...item, danger:true } : item), { title:(globalThis.PlatformLanguage?.text("scheduling","m_f7f2316ad1ab84","Dependency conflict") ?? "Dependency conflict"), defaultFocus:'cancel' })
      : ((await (window.PlatformUI?.confirm?.(message, { title:(globalThis.PlatformLanguage?.text("scheduling","m_f7f2316ad1ab84","Dependency conflict") ?? "Dependency conflict"), okLabel:'Place anyway', cancelLabel:'Cancel', danger:true, defaultFocus:'cancel' }))) ? 'anyway' : 'cancel');
    if (!choice || choice === 'cancel') return { ...none, cancelled:true };
    if (choice === 'move') return { cancelled:false, changes:[...movable.values()], leftOutOfOrder:Math.max(0, violations.length - movable.size) };
    return { cancelled:false, changes:[], leftOutOfOrder:violations.length };
  }
  async function confirmMaterialDraftNow(draft = materialScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const event = selectedMaterialEvent();
    const project = selectedMaterialProject() || eventProject(event || {});
    if (!Scheduling || !event?.id || !project?.id || !draft?.start) return;
    if (eventIsLocked(event)) {
      showToast(
        (globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"),
        materialEventIsOrdered(event)
          ? 'Unlock this ordered delivery before rescheduling it.'
          : 'Unlock this delivery before rescheduling it.',
        false
      );
      return;
    }
    const start = new Date(draft.start);
    if (!eventIsScheduled(event) && !(await confirmPastPlacement(start, materialDeliveryLabel(event)))) return;
    const allDay = draft.all_day !== false;
    const fallbackEnd = allDay ? addDays(start, 1) : new Date(start.getTime() + Math.max(15, Number(event.duration_minutes || 60)) * 60000);
    const next = {
      ...Scheduling.updateProjectEventRange(event, {
        start,
        end: draft.end ? new Date(draft.end) : fallbackEnd,
        all_day: allDay,
        schedule_granularity: draft.schedule_granularity || (allDay ? 'date' : 'time')
      }),
      status: 'scheduled',
      kind: 'material_delivery',
      // Title (when retyped) and notes from the draft editor are saved too.
      ...stagedDraftText(draft),
      customer_visible: draft.customer_visible === true,
      customer_show_title: draft.customer_show_title !== false,
      customer_show_crew: draft.customer_show_crew === true,
      customer_description: clean(draft.customer_description)
    };
    // Drawn first: the delivery shows on its day before the save answers; a
    // failed or refused save puts it back.
    const shownPlacement = showPlacementLocally(project, [next], { focus:true });
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(next), schedulingConfig));
    } catch (error) {
      shownPlacement.putBack();
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, next.id); return; }
      if (placementSaveFailureToast(error)) { shownPlacement.restageIfWaiting(); return; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not schedule this material delivery.'), false);
      await loadData({ force: true });
      return;
    }
    updateLocalCalendarEvent(next.id, saved?.event || next);
    applyRelatedEvents(saved);
    events = visibleEvents();
    refreshActiveScheduleSurface();
    await loadData({ force: true }).catch(() => null);
    const savedNote = `${assigneeConflictNote(saved)}${blockedChildrenNote(saved)}`;
    showToast((globalThis.PlatformLanguage?.text("scheduling","m_0c0a1a5bde2186","Delivery scheduled") ?? "Delivery scheduled"), `${((v0) => globalThis.PlatformLanguage?.text("scheduling","m_ffc8470f2fd563",`${v0} was placed on the calendar.`,{v0}) ?? `${v0} was placed on the calendar.`)(event.title || 'Material delivery')}${savedNote}`, !savedNote);
  }
  async function toggleScheduleEventLock(event, requestedLocked = null){
    const Scheduling = window.PlatformScheduling;
    const project = eventProject(event || {});
    const floating = event?.floating_event === true
      || String(event?.id || '').startsWith('floating_')
      || floatingEvents.some((item) => String(item.id || '') === String(event?.id || ''));
    if (!event?.id || (!floating && (!Scheduling || !project?.id))) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
      return false;
    }
    // Lock the stored item (never an editor's unsaved draft copy), as it is
    // stored right now: only the lock fields change, so a move or edit made
    // elsewhere since this view loaded is never reverted by the lock save.
    const knownEvent = floating
      ? (floatingEvents.find((item) => String(item.id || '') === String(event.id || '')) || event)
      : (allEvents.find((item) => String(item.id || '') === String(event.id || '')) || event);
    const material = isMaterialEvent(knownEvent);
    const locked = eventIsLocked(knownEvent);
    const ordered = material && materialEventIsOrdered(knownEvent);
    const nextLocked = typeof requestedLocked === 'boolean' ? requestedLocked : !locked;
    if (nextLocked === locked) return;
    if (locked && !nextLocked && ordered) {
      const confirmed = await window.Portal?.ui?.confirm?.((globalThis.PlatformLanguage?.text("scheduling","m_ad42d2a999c6f8","This item has already been ordered. Are you sure you want to reschedule?") ?? "This item has already been ordered. Are you sure you want to reschedule?"), {
        title: (globalThis.PlatformLanguage?.text("scheduling","m_7fa4cd849f2943","Unlock material delivery") ?? "Unlock material delivery"),
        okLabel: 'Unlock',
        cancelLabel: 'Keep locked',
        danger: true
      });
      if (!confirmed) return;
    }
    const now = new Date().toISOString();
    const lockFieldsFor = (base = {}) => ({
      locked: nextLocked,
      schedule_locked: nextLocked,
      schedule_lock: {
        ...(base.schedule_lock || {}),
        locked: nextLocked,
        reason: ordered ? 'material_order' : 'manual',
        locked_at: nextLocked ? now : '',
        unlocked_at: nextLocked ? '' : now
      },
      unlock_confirmed: locked && !nextLocked,
      updated_at: now
    });
    // The chip and editor show the new lock state right away; a failed or
    // refused save puts the stored state back.
    const revertLocal = () => {
      if (floating) floatingEvents = [knownEvent, ...floatingEvents.filter((item) => String(item.id || '') !== String(knownEvent.id || ''))];
      else updateLocalCalendarEvent(knownEvent.id, { locked:knownEvent.locked, schedule_locked:knownEvent.schedule_locked, schedule_lock:knownEvent.schedule_lock, unlock_confirmed:knownEvent.unlock_confirmed });
      events = visibleEvents();
      refreshActiveScheduleSurface();
    };
    if (floating) updateFloatingEvent({ ...knownEvent, ...lockFieldsFor(knownEvent) });
    else updateLocalCalendarEvent(knownEvent.id, lockFieldsFor(knownEvent));
    events = visibleEvents();
    refreshActiveScheduleSurface();
    try {
      const lockCheck = await checkStoredScheduleEvent(knownEvent, ['lock']);
      if (lockCheck.conflict) throw staleScheduleError();
      const base = lockCheck.fresh || knownEvent;
      const next = { ...base, ...lockFieldsFor(base) };
      if (floating) {
        const saved = await persistFloatingEvent(decorateFloatingEvent(next));
        updateFloatingEvent({ ...next, ...(saved || {}) });
      } else {
        const saved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(next), schedulingConfig);
        updateLocalCalendarEvent(knownEvent.id, saved?.event ? { locked:saved.event.locked, schedule_locked:saved.event.schedule_locked, schedule_lock:saved.event.schedule_lock } : {});
      }
      events = visibleEvents();
      refreshActiveScheduleSurface();
      focusedScheduleEventId = knownEvent.id;
      loadData({ force: true }).catch(() => null);
      showToast(
        nextLocked ? (material ? 'Delivery locked' : 'Schedule locked') : (material ? 'Delivery unlocked' : 'Schedule unlocked'),
        nextLocked ? 'The scheduled time is protected.' : 'You can move this item now.',
        true
      );
      return true;
    } catch (error) {
      revertLocal();
      if (isStaleSaveError(error)) {
        await reloadAfterStaleChange();
        return false;
      }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_b20cc0a5a8b73a","Lock update failed") ?? "Lock update failed"), scheduleSaveErrorMessage(error, 'Could not update this scheduling lock.'), false);
      return false;
    }
  }
  function routingScaleButtons(scope, active){
    return ("<span class=\"dash-routing-scale\" aria-label=\"" + ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_c2bba87bee1a16",`${v0} schedule detail`,{v0}) ?? `${v0} schedule detail`)(escapeHtml(scope)) + "\">\n      " + String(['daily','hourly'].map((scale) => `<button type="button" class="${active === scale ? 'active' : ''}" data-routing-scale="${scale}" data-routing-scale-scope="${scope.toLowerCase()}">${scale[0].toUpperCase() + scale.slice(1)}</button>`).join('')) + "\n    </span>");
  }
  function routingDateValue(date = anchorDate){
    const value = new Date(date);
    const pad = (part) => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  function routingDateLabel(date = anchorDate){
    return new Date(date).toLocaleDateString([], { weekday:'short', month:'short', day:'numeric', year:'numeric' });
  }
  function routingDayConflicts(scopeId){
    const date = routingDateValue();
    const sameDay = (event) => {
      const start = eventStart(event);
      return start && routingDateValue(start) === date;
    };
    const source = scopeId === 'production'
      ? allEvents.filter((event) => isProductionEvent(event))
      : allEvents.filter(isSalesEvent);
    return source
      .filter((event) => eventIsScheduled(event) && sameDay(event))
      .filter((event) => {
        const assigneeId = currentAssignmentId(event);
        return assigneeId && subjectUnavailableOn(assigneeId, date);
      });
  }
  function routingPane(scope, id, scale){
    const scopeId = scope.toLowerCase();
    const travelOn = scopeId === 'production' ? productionLiveTravel : appointmentScheduleLiveTravel;
    const travelBtn = scale === 'hourly' && travelTimeEnabled()
      ? `<button type="button" class="dash-routing-travel ${String(travelOn ? 'active' : '')}" data-routing-travel="${String(scopeId)}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_b5b71930035fd1","Show live travel time between stops") ?? "Show live travel time between stops")}" aria-pressed="${String(travelOn ? 'true' : 'false')}"><i class="fas fa-route"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_4f79c5c52d9990"," Travel") ?? " Travel")}</button>`
      : '';
    // Auto-route changes assignments, so view-only sessions don't get it. In
    // Production it only orders timed single-crew jobs by travel (crews stay).
    const autoRouteTitle = scopeId === 'production'
      ? 'Order this day’s timed single-crew jobs by travel time. Crews stay as assigned; all-day, multi-crew and unassigned work is left alone.'
      : (globalThis.PlatformLanguage?.text("scheduling","m_de861b5028f734","Assign this day's appointments to the best people by travel time") ?? "Assign this day's appointments to the best people by travel time");
    const autoRouteBtn = scale === 'hourly' && canEditSchedule()
      ? `<button type="button" class="dash-routing-travel" data-routing-optimize="${String(scopeId)}" title="${escapeHtml(autoRouteTitle)}"><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d9a77d0e85805b"," Auto-route") ?? " Auto-route")}</button>`
      : '';
    const conflictCount = scale === 'hourly' ? routingDayConflicts(scopeId).length : 0;
    const overbookedCount = scale === 'hourly' ? Number(routingOverbooked[`${scopeId}:${routingDateValue()}`] || 0) : 0;
    const doubleBookedCount = scale === 'hourly' && scopeId === 'sales' ? routingDoubleBookedIds().size : 0;
    const flagHtml = [
      doubleBookedCount ? `<span class="dash-routing-flag double-booked" title="${escapeHtml(`${doubleBookedCount} appointments overlap another appointment for the same salesperson`)}"><i class="fas fa-user-clock" aria-hidden="true"></i> ${escapeHtml(`${doubleBookedCount} double-booked`)}</span>` : '',
      conflictCount ? `<span class="dash-routing-flag conflict" title="${((v0,v1,v2) => globalThis.PlatformLanguage?.htmlText("scheduling","m_1e000bf8e3efa8",`${v0} appointment${v1} assigned to an unavailable team member and need${v2} rescheduling`,{v0,v1,v2}) ?? `${v0} appointment${v1} assigned to an unavailable team member and need${v2} rescheduling`)(conflictCount,conflictCount === 1 ? ' is' : 's are',conflictCount === 1 ? 's' : '')}"><i class="fas fa-triangle-exclamation"></i>${((v3,v4) => globalThis.PlatformLanguage?.htmlText("scheduling","m_f2fd2f6805fe78",` ${v3} conflict${v4}`,{v3,v4}) ?? ` ${v3} conflict${v4}`)(conflictCount,conflictCount === 1 ? '' : 's')}</span>` : '',
      overbookedCount ? `<span class="dash-routing-flag overbooked" title="${((v0,v1) => globalThis.PlatformLanguage?.htmlText("scheduling","m_6085bc21c921bf",`The day is overbooked: ${v0} appointment${v1} could not be assigned to anyone`,{v0,v1}) ?? `The day is overbooked: ${v0} appointment${v1} could not be assigned to anyone`)(overbookedCount,overbookedCount === 1 ? '' : 's')}"><i class="fas fa-calendar-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_86a7bd113ad386"," Overbooked") ?? " Overbooked")}</span>` : ''
    ].join('');
    const dateLabel = scale === 'hourly'
      ? `<time class="dash-routing-date" datetime="${routingDateValue()}">${escapeHtml(routingDateLabel())}</time>`
      : '';
    const vehicleButton = scopeId === 'production' && equipmentSchedulingOn()
      ? `<button type="button" class="dash-routing-vehicles ${String(productionVehiclesVisible ? 'active' : '')}" data-routing-vehicles aria-pressed="${String(productionVehiclesVisible ? 'true' : 'false')}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_266a463e7e8cbd","Show vehicle assignment lanes") ?? "Show vehicle assignment lanes")}"><i class="fas fa-truck-pickup" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_fc1b55cfc4dfbc","Vehicles") ?? "Vehicles")}</span></button>`
      : '';
    return `<div class="dash-schedule-pane" data-routing-pane="${scopeId}">
      <div class="dash-schedule-pane-title"><span class="dash-schedule-pane-heading"><span>${escapeHtml(scope)}</span>${dateLabel}</span><span class="dash-routing-pane-controls">${flagHtml}${autoRouteBtn}${travelBtn}${vehicleButton}${routingScaleButtons(scope, scale)}</span></div>
      <div id="${id}" class="dash-schedule-view" data-patch-opaque></div>
    </div>`;
  }
  function renderMobileRoutingPlacementDock(scope, hint = 'Tap, then hold a date'){
    const tiles = [];
    if (scope === 'sales') {
      scheduleAppointmentItems().forEach((item) => {
        const project = item.project || {};
        const selected = String(item.event?.id || '') === String(appointmentScheduleEventId || '');
        const missingAddress = !projectAddressValue(project, item.event);
        tiles.push(`<button type="button" class="dash-routing-placement-tile ${missingAddress ? 'missing-address' : ''} ${selected ? 'selected' : ''}" data-routing-dock-tile data-schedule-event-id="${escapeHtml(item.event?.id || '')}" data-schedule-project-id="${escapeHtml(project.id || '')}"><strong>${escapeHtml(projectTitle(project, item.event))}</strong><span>${missingAddress ? 'Missing address' : escapeHtml(hint)}</span></button>`);
      });
    } else {
      scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent)).forEach((bundle) => {
        const primary = bundle.primary;
        const project = bundle.project || eventProject(primary);
        const selected = bundle.key === productionScheduleBundleKey || String(primary?.id || '') === String(productionScheduleEventId || '');
        const missingAddress = !projectAddressValue(project, primary);
        tiles.push(`<button type="button" class="dash-routing-placement-tile ${missingAddress ? 'missing-address' : ''} ${selected ? 'selected' : ''}" data-routing-dock-tile data-production-bundle-primary="${escapeHtml(bundle.key)}" data-production-project-id="${escapeHtml(project.id || primary?.project_id || '')}" data-production-event-id="${escapeHtml(primary?.id || '')}"><strong>${escapeHtml(primary?.title || projectTitle(project, primary))}</strong><span>${missingAddress ? 'Missing address' : escapeHtml(hint)}</span></button>`);
      });
      unscheduledProductionProjects().forEach((project) => {
        const selected = String(project.id || '') === String(productionScheduleProjectId || '') && !productionScheduleEventId;
        const missingAddress = !projectAddressValue(project, {});
        tiles.push(`<button type="button" class="dash-routing-placement-tile ${missingAddress ? 'missing-address' : ''} ${selected ? 'selected' : ''}" data-routing-dock-tile data-production-project-id="${escapeHtml(project.id || '')}"><strong>${escapeHtml(projectTitle(project))}</strong><span>${missingAddress ? 'Missing address' : escapeHtml(hint)}</span></button>`);
      });
    }
    return `<div class="dash-routing-placement-dock"><strong>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2e5bd1a487b333","Projects to place") ?? "Projects to place")}</strong><div class="dash-routing-placement-track">${String(tiles.length ? tiles.join('') : `<div class="dash-routing-placement-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_8b9aa12deed5b3","No projects waiting to be placed.") ?? "No projects waiting to be placed.")}</div>`)}</div></div>`;
  }
  // GP-637: departments other than Sales and Production (and work with no
  // department) get a pane of their own in the Routing split, drawn like the
  // Production pane (one lane per assignee, by day), only while they have
  // scheduled work from the Routing date on (what the pane opens on; it also
  // draws the week before). A department with nothing there draws nothing: no
  // empty calendar under the split.
  const DEPARTMENT_ROUTING_PAST_DAYS = 7;
  const DEPARTMENT_ROUTING_DAYS = 30;
  function departmentRoutingEvents(department, { shownFrom = false } = {}){
    const start = startOfDay(addDays(anchorDate, shownFrom ? 0 : -DEPARTMENT_ROUTING_PAST_DAYS));
    const end = addDays(startOfDay(addDays(anchorDate, -DEPARTMENT_ROUTING_PAST_DAYS)), DEPARTMENT_ROUTING_DAYS);
    return allEvents.filter((event) => {
      if (!eventIsScheduled(event)) return false;
      const departments = eventDepartments(event);
      if (department === 'other' ? departments.length : !departments.includes(department)) return false;
      const from = validDate(eventStart(event));
      const to = validDate(eventEnd(event)) || from;
      return !!from && from < end && to >= start;
    });
  }
  function departmentRoutingPanes(){
    if (crewMode) return [];
    const otherLabel = departmentFiltersOffered() ? (globalThis.PlatformLanguage?.text("scheduling","m_1219b46c201c34","No department") ?? "No department") : (globalThis.PlatformLanguage?.text("scheduling","m_4a04382820d2e1","Other") ?? "Other");
    return [...schedulingDepartments().filter((d) => !['sales','production'].includes(d.id)), { id:'other', label:otherLabel }]
      .filter((d) => departmentVisible(d.id) && departmentRoutingEvents(d.id, { shownFrom:true }).length)
      .map((d) => ({ id:`department:${d.id}`, department:d.id, label:d.label }));
  }
  function departmentRoutingPane(pane){
    return `<div class="dash-schedule-pane" data-routing-pane="${escapeHtml(pane.id)}">
      <div class="dash-schedule-pane-title plain"><span class="dash-schedule-pane-heading"><span>${escapeHtml(pane.label)}</span></span></div>
      <div class="dash-schedule-view" data-department-routing="${escapeHtml(pane.department)}" data-patch-opaque></div>
    </div>`;
  }
  function mountDepartmentRouting(){
    rootEl.querySelectorAll('[data-department-routing]').forEach(mount=>{
      const department=mount.dataset.departmentRouting;
      const events=departmentRoutingEvents(department);
      const resources=new Map();const lanes=[];
      events.forEach(event=>{
        const refs=Array.isArray(event.resource_refs)&&event.resource_refs.length?event.resource_refs:((event.assigned_user_ids||[]).map(id=>({kind:'organization_user',id,name:id})));
        const fallback=currentAssignmentId(event);const assignments=refs.length?refs:fallback?[{kind:'resource',id:fallback,name:clean(event.assigned_user_name)||fallback}]:[];
        if(!assignments.length)lanes.push(event);
        assignments.forEach(ref=>{const id=`${ref.kind}:${ref.id}`;resources.set(id,{id,name:ref.name||ref.id});lanes.push({...event,__departmentLane:id});});
      });
      const render=window.PlatformScheduleView?.renderResourceDayScheduler||window.PlatformScheduleView?.renderProjectRangeScheduler;
      render?.(mount,{Scheduling:window.PlatformScheduling,config:schedulingConfig,events:lanes,resources:[...resources.values()],date:anchorDate,mode:'week',dayCount:DEPARTMENT_ROUTING_DAYS,pastDays:DEPARTMENT_ROUTING_PAST_DAYS,smartScroll:false,showToolbar:false,allowCreate:false,allowEdit:false,resourceIdForItem:event=>event.__departmentLane||'',resourceLabel:workResourceLabel(),resourceHeader:workResourceLabel(),unassignedLabel:'Unassigned',mobileResourceRows:isMobileScheduleLayout(),mobileCompactResourceHeaders:isMobileScheduleLayout(),onEventClick:(event,meta)=>openPlacedCalendarEvent(allEvents.find(e=>e.id===event.id)||event,meta)});
    });
  }
  function renderAppointmentSchedule(){
    const departmentPanes = departmentRoutingPanes();
    const availablePanes = [
      showSalesSchedule ? { id:'sales', label:(globalThis.PlatformLanguage?.text("scheduling","m_2680c31facb03d","Sales") ?? "Sales"), mount:'dashScheduleViewSales', scale:salesRoutingScale } : null,
      showProductionSchedule ? { id:'production', label:(globalThis.PlatformLanguage?.text("scheduling","m_c2e6380e130020","Production") ?? "Production"), mount:'dashScheduleViewProduction', scale:productionRoutingScale } : null,
      ...departmentPanes
    ].filter(Boolean);
    const paneHtml = (pane) => pane.department ? departmentRoutingPane(pane) : routingPane(pane.label, pane.mount, pane.scale);
    if (!availablePanes.length) {
      return '<div class="dash-card dash-schedule-card"></div>';
    }
    if (!isMobileScheduleLayout()) {
      return `<div class="dash-card dash-schedule-card">${placementBannerHtml('routing')}<div class="dash-schedule-split">${availablePanes.map(paneHtml).join('')}</div></div>`;
    }
    if (!availablePanes.some((pane) => pane.id === mobileRoutingPane)) {
      mobileRoutingPane = availablePanes.some((pane) => pane.id === scheduleMode) ? scheduleMode : availablePanes[0].id;
    }
    const activePane = availablePanes.find((pane) => pane.id === mobileRoutingPane) || availablePanes[0];
    const tabs = ("<div class=\"dash-routing-tabs\" role=\"tablist\" aria-label=\"" + (globalThis.PlatformLanguage?.text("scheduling","m_584e2a4849003b","Routing schedule") ?? "Routing schedule") + "\">" + String(availablePanes.map((pane) => `<button type="button" class="dash-routing-tab ${pane.id === activePane.id ? 'active' : ''}" data-mobile-routing-pane="${escapeHtml(pane.id)}" role="tab" aria-selected="${pane.id === activePane.id ? 'true' : 'false'}">${escapeHtml(pane.label)}</button>`).join('')) + "</div>");
    const dock = activePane.department ? '' : renderMobileRoutingPlacementDock(activePane.id);
    return `<div class="dash-card dash-schedule-card">${tabs}${placementBannerHtml('routing')}<div class="dash-schedule-split mobile-routing">${paneHtml(activePane)}</div>${dock}</div>`;
  }
  function renderEventCalendarShell(){
    return `<div class="dash-card dash-schedule-card">${placementBannerHtml('calendar')}<div id="dashEventCalendarView" class="dash-schedule-view" data-patch-opaque></div></div>`;
  }
  // Sales appointments on the Routing day that overlap another appointment
  // of the same salesperson.
  function routingDoubleBookedIds(){
    const day = routingDateValue();
    return doubleBookedEventIds(salesRoutingEvents().filter((event) => {
      const start = eventStart(event);
      return start && routingDateValue(start) === day;
    }));
  }
  // Brings a selected, already-dated appointment into view in the Sales pane.
  function scrollRoutingToEvent(eventId = ''){
    const pane = rootEl?.querySelector('#dashScheduleViewSales');
    const chip = pane?.querySelector(`[data-prs-event-id="${window.CSS?.escape ? window.CSS.escape(String(eventId)) : String(eventId)}"]`);
    const scroll = chip?.closest('.prs-resource-scroll');
    if (!chip || !scroll) return;
    const chipRect = chip.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    const label = scroll.querySelector('.prs-resource-label');
    const labelWidth = label?.getBoundingClientRect?.().width || 0;
    const visibleLeft = scrollRect.left + labelWidth;
    if (chipRect.left < visibleLeft + 8 || chipRect.right > scrollRect.right - 8) {
      scroll.scrollLeft += Math.round(chipRect.left - visibleLeft - Math.max(24, (scrollRect.width - labelWidth - chipRect.width) / 2));
    }
    if (chipRect.top < scrollRect.top || chipRect.bottom > scrollRect.bottom) {
      scroll.scrollTop += Math.round(chipRect.top - scrollRect.top - 40);
    }
    captureScheduleScroll();
  }
  function stackMobileRoutingTimeHeaders(mount){
    if (!isMobileScheduleLayout() || !mount) return;
    mount.querySelectorAll('.psv-hour').forEach((header) => {
      if (header.dataset.mobileTimeStacked === '1') return;
      const parts = clean(header.textContent).split(/\s+/).filter(Boolean);
      if (parts.length !== 2) return;
      header.dataset.mobileTimeStacked = '1';
      header.replaceChildren();
      const time = document.createElement('span');
      time.textContent = parts[0];
      const meridiem = document.createElement('span');
      meridiem.textContent = parts[1];
      header.append(time, meridiem);
    });
  }
  function renderSalesScheduleView(mount){
    if (!mount || !window.PlatformScheduleView || !schedulingConfig) return;
    const selected = selectedScheduleProject();
    const selectedEvent = selectedScheduleEvent();
    const scheduleEditable = canEditSchedule();
    const placementEnabled = scheduleEditable && !!(selected?.id && selectedEvent && (!eventIsScheduled(selectedEvent) || !currentAssignmentId(selectedEvent)));
    const creationEnabled = scheduleEditable && !!(selected?.id && selectedEvent && !eventIsScheduled(selectedEvent));
    // A waiting appointment that is being placed shows as its draft only (the
    // stored copy in "Unassigned" steps aside while the draft is staged).
    const stagedSalesId = placementEnabled && appointmentScheduleDraft?.start ? String(selectedEvent?.id || '') : '';
    const routingEvents = salesRoutingEvents();
    if (stagedSalesId) routingEvents.splice(0, routingEvents.length, ...routingEvents.filter((event) => String(event.id || '') !== stagedSalesId));
    // Dragging the waiting appointment itself (dated but unassigned) stages a
    // draft + ✓ as in Week/Month instead of saving at once.
    const isWaitingSalesItem = (event = {}) => placementEnabled && !!selectedEvent && String(event?.id || '') === String(selectedEvent.id || '') && event?.__draft !== true;
    const stageWaitingSalesMove = (range = {}) => {
      if (!range?.start) return;
      recordPlacementHistory();
      const user = assignableResources.find((resource) => clean(resource.id) === clean(currentAssignmentId(range))) || null;
      const assignment = user ? assignmentPayloadForSubject(user, selectedEvent) : assignmentPayloadForEvent({ ...selectedEvent, ...range });
      appointmentScheduleEventId = String(selectedEvent.id || '');
      appointmentScheduleProjectId = String(selectedEvent.project_id || selected?.id || '');
      appointmentScheduleDraft = { ...salesDraftAtStart(range.start, range.all_day === false ? range.end : null), user, assignment };
      render();
      refreshPlacementEditor();
    };
    const assignableResources = salesResources(selectedEvent || { event_type_default_id:'sales_appointment' });
    const salesResourceId = (event = {}) => currentAssignmentId(event);
    const resourcePayload = (resource = {}, item = null) => assignmentPayloadForSubject(resource, item || selectedEvent || {});
    // Row the draft sits in: a lane chosen for it, else the appointment's own
    // salesperson (never silently "Unassigned").
    const draftAssignment = salesDraftAssignment(appointmentScheduleDraft, selectedEvent);
    const laneAssignment = (next = {}) => {
      const user = assignableResources.find((resource) => clean(resource.id) === clean(currentAssignmentId(next))) || null;
      return { user, assignment:user ? assignmentPayloadForSubject(user, next) : assignmentPayloadForEvent(next) };
    };
    // Lane settings (profile, crew settings) are for schedule managers only.
    const openAssignmentResourceSettings = scheduleEditable ? openScheduleResourceSettings : undefined;
    if (salesRoutingScale === 'daily' && window.PlatformScheduleView.renderResourceDayScheduler) {
      const duration = Number(selectedEvent?.duration_minutes || schedulingConfig?.event_types?.sales_appointment?.duration_minutes || 60);
      const draftStart = appointmentScheduleDraft?.start ? new Date(appointmentScheduleDraft.start) : null;
      // Before it has a day the draft is still passed (without a start) so the
      // hover preview and first placement look like this appointment, not a
      // grey untyped "New Event".
      const draft = draftStart || placementEnabled ? {
        ...(selectedEvent || {}),
        ...(appointmentScheduleDraft || {}),
        id:appointmentScheduleEventId || '__sales_routing_draft',
        event_id:appointmentScheduleEventId || '',
        event_type_default_id:eventTypeId(selectedEvent || {}) || 'sales_appointment',
        type_id:eventTypeId(selectedEvent || {}) || 'sales_appointment',
        title:appointmentScheduleDraft?.title || selectedEvent?.title || (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment"),
        project_title:projectTitle(selected || {}, selectedEvent || {}),
        start:draftStart,
        end:draftStart ? new Date(draftStart.getTime() + duration * 60000) : null,
        all_day:false,
        schedule_granularity:'time',
        ...draftAssignment
      } : null;
      const applyDailyDraft = (next = {}) => {
        if (!next?.start) return;
        const start = new Date(next.start);
        // A day cell only carries the date: keep the draft's (or the
        // appointment's) time of day, else start of the booking window.
        if (next.all_day !== false && next.schedule_granularity !== 'time') {
          const originalStart = appointmentScheduleDraft?.start ? new Date(appointmentScheduleDraft.start) : eventStart(selectedEvent);
          const fallbackMinutes = minutesForClock(appointmentWindowForDate(routeDate(start)).start, 9 * 60);
          start.setHours(originalStart ? originalStart.getHours() : Math.floor(fallbackMinutes / 60), originalStart ? originalStart.getMinutes() : fallbackMinutes % 60, 0, 0);
        }
        const { user, assignment } = laneAssignment(next);
        appointmentScheduleDraft = { ...salesDraftAtStart(start), user, assignment };
        refreshRailDraftLabel();
        refreshPlacementBanner();
        refreshPlacementEditor();
      };
      window.PlatformScheduleView.renderResourceDayScheduler(mount, {
        Scheduling:window.PlatformScheduling,
        config:schedulingConfig,
        project:selected || null,
        events:routingEvents,
        draft:renderedPlacementDraft(draft),
        activeDraftId:draft?.id || '',
        resources:routingLanesForFilter(assignableResources, routingEvents, salesResourceId),
        allowCreate:placementEnabled,
        // View-only sessions can look but not move appointments; every chip
        // (locked ones too) still opens its read-only/locked editor, and the
        // renderer refuses drags of locked chips.
        allowEdit:scheduleEditable,
        canEditEvent:() => true,
        onLockedDragAttempt:scheduleLockedDragAttempt,
        onReadOnlyDragAttempt:scheduleReadOnlyDragAttempt,
        date:anchorDate,
        mode:'week',
        dayCount:180,
        pastDays:14,
        mobileResourceRows:isMobileScheduleLayout(),
        mobileCompactResourceHeaders:isMobileScheduleLayout(),
        smartScroll:false,
        showToolbar:false,
        modeLabel:'Sales daily view',
        resourceHeader:'Assignee',
        unassignedLabel:'Unassigned',
        resourceIdForItem:salesResourceId,
        resourcePayload,
        onResourceSettings:openAssignmentResourceSettings,
        // Paging the lanes keeps date= (and the title) in step.
        onNavigate(nextDate){ anchorDate = validDate(nextDate) || anchorDate; syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'sales-routing-date', ownedKeys:['date'] }); render(); },
        onDraftChange(next){ recordPlacementHistory(); applyDailyDraft(next); },
        // Clicking the staged draft opens its editor beside it (Save = ✓).
        onDraftSelect(draft){ if (isPlacementDraftEvent(draft)) openPlacementDraftEditor(draft); },
        onDraftConfirm(next){ applyDailyDraft(next); return confirmDashboardDraft(); },
        // Moving a placed appointment saves right away like every other view;
        // the renderer keeps its time of day on a day-to-day move. The waiting
        // appointment being placed is staged as a draft instead.
        onEventRangeChange(event, range){
          if (isWaitingSalesItem(event)) { stageWaitingSalesMove(range); return; }
          saveEventCalendarRange(event, range);
        },
        onEventClick(event, meta = {}){ openPlacedCalendarEvent(event, meta); }
      });
      markDoubleBookedChips(mount, doubleBookedEventIds(routingEvents));
      labelDraftConfirms(mount);
      return;
    }
    if (!window.PlatformScheduleView.renderResourceTimeScheduler) return;
    const eventType = schedulingConfig?.event_types?.sales_appointment || {};
    const duration = Number(selectedEvent?.duration_minutes || eventType.duration_minutes || 60);
    const windowForDay = appointmentWindowForDate(anchorDate);
    const workStartMinutes = minutesForClock(windowForDay.start, 8 * 60);
    const workEndMinutes = Math.max(workStartMinutes + 30, minutesForClock(windowForDay.end, 18 * 60));
    const draftStart = appointmentScheduleDraft?.start ? new Date(appointmentScheduleDraft.start) : null;
    const draft = creationEnabled || (placementEnabled && draftStart) ? {
      ...(selectedEvent || {}),
      ...(appointmentScheduleDraft || {}),
      id:appointmentScheduleEventId || selectedEvent?.id || '__sales_routing_draft',
      event_id:selectedEvent?.id || '',
      event_type_default_id:eventTypeId(selectedEvent || {}) || 'sales_appointment',
      title:appointmentScheduleDraft?.title || selectedEvent?.title || (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment"),
      start:draftStart,
      end:draftStart ? salesDraftEnd(selectedEvent || {}) : null,
      all_day:false,
      schedule_granularity:'time',
      ...draftAssignment
    } : null;
    window.PlatformScheduleView.renderResourceTimeScheduler(mount, {
      Scheduling:window.PlatformScheduling,
      config:schedulingConfig,
      project:selected || null,
      events:routingEvents,
      draft:renderedPlacementDraft(draft),
      activeDraftId:draft?.id || '',
      resources:schedulerResourcesForDay(routingLanesForFilter(assignableResources, routingEvents, salesResourceId), routingDateValue()),
      // View-only sessions see availability but can't change it.
      ...(scheduleEditable ? { onResourceAvailabilityToggle(resource, meta = {}){ toggleSubjectAvailability(resource?.id, meta.date || routingDateValue()); } } : {}),
      allowCreate:creationEnabled,
      allowEdit:scheduleEditable,
      canEditEvent:() => true,
      onLockedDragAttempt:scheduleLockedDragAttempt,
      onReadOnlyDragAttempt:scheduleReadOnlyDragAttempt,
      date:anchorDate,
      slotMinutes:30,
      fixedDurationMinutes:creationEnabled ? duration : 0,
      workStartMinutes,
      workEndMinutes,
      liveTravel:appointmentScheduleLiveTravel && travelTimeEnabled(),
      travelTimeCache:dashboardTravelTimeCache(),
      smartScroll:false,
      showToolbar:false,
      modeLabel:'Sales hourly view',
      resourceHeader:'Assignee',
      unassignedLabel:'Unassigned',
      resourceIdForItem:salesResourceId,
      resourcePayload,
      onResourceSettings:openAssignmentResourceSettings,
      onNavigate(nextDate){
        anchorDate = startOfDay(nextDate) || new Date();
        // Paging days keeps the rail selection; a staged draft stays on its day.
        appointmentScheduleMenuEventId = '';
        resetScheduleScrollPersistence();
        syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'sales-routing-date', ownedKeys:['date'] });
        render();
      },
      onEventRangeChange(event, range){
        // The waiting appointment being placed is staged (draft + ✓), as in
        // Week/Month; other appointments save right away.
        if (isWaitingSalesItem(event)) { stageWaitingSalesMove(range); return; }
        saveEventCalendarRange(event, range);
      },
      onEventClick(event, meta = {}){ openPlacedCalendarEvent(event, meta); },
      onTravelTimeResolved(result){ persistTravelTime(result); },
      onDraftSelect(draft){ if (isPlacementDraftEvent(draft)) openPlacementDraftEditor(draft); },
      onDraftChange(selection){
        if (!placementEnabled || !selection?.start) return;
        recordPlacementHistory();
        appointmentScheduleMenuEventId = '';
        const { user, assignment } = laneAssignment(selection);
        appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), ...selection, start:selection.start, user, assignment };
        refreshRailDraftLabel();
        refreshPlacementBanner();
        refreshPlacementEditor();
      },
      onDraftConfirm(draft){
        if (!placementEnabled || !draft?.start) return;
        const { user, assignment } = laneAssignment(draft);
        appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), ...draft, user, assignment };
        return confirmDashboardDraft();
      }
    });
    markDoubleBookedChips(mount, routingDoubleBookedIds());
    labelDraftConfirms(mount);
  }
  function fitRoutingScheduleHeights(){
    const split = rootEl?.querySelector('.dash-schedule-split');
    // GP-696: only the panes on screen. A pane just turned off in Show leaves a fading copy of itself in the split
    // (PlatformScheduleView.animateRowChange, .psv-motion-ghost) for the length of the motion; counted, it kept its
    // share and the panes left stayed short, with blank space below them, until something else fitted again.
    const panes = split ? [...split.children].filter((node) => node.matches('.dash-schedule-pane') && !node.classList.contains('psv-motion-ghost')) : [];
    if (!split || !panes.length) return;
    panes.forEach((pane) => { pane.style.height = ''; });
    if (isMobileScheduleLayout() && split.classList.contains('mobile-routing')) return;
    const available = split.clientHeight;
    if (!available) return;
    const gap = panes.length > 1 ? (parseFloat(getComputedStyle(split).rowGap) || 0) * (panes.length - 1) : 0;
    const usableHeight = Math.max(0, available - gap);
    const desiredHeights = panes.map((pane) => {
      const title = pane.querySelector('.dash-schedule-pane-title');
      const grid = pane.querySelector('.psv-grid,.prs-resource-grid,.prs-resource-time-grid');
      const scroller = pane.querySelector('.psv-scroll,.prs-resource-scroll');
      const scrollbarHeight = scroller ? Math.max(14, scroller.offsetHeight - scroller.clientHeight) : 16;
      return Math.max(120, (title?.offsetHeight || 0) + (grid?.scrollHeight || 0) + scrollbarHeight + 2);
    });
    const heights = Array(panes.length).fill(0);
    let remainingHeight = usableHeight;
    const ordered = desiredHeights.map((height, index) => ({ height, index })).sort((a, b) => a.height - b.height);
    ordered.forEach((item, position) => {
      const remainingPanes = ordered.length - position;
      const height = Math.min(item.height, remainingHeight / remainingPanes);
      heights[item.index] = Math.max(0, height);
      remainingHeight -= height;
    });
    panes.forEach((pane, index) => { pane.style.height = `${Math.floor(heights[index])}px`; });
  }
  function renderScheduleLibraryView(){
    mountDepartmentRouting();
    const splitSales = rootEl?.querySelector('#dashScheduleViewSales');
    const splitProduction = rootEl?.querySelector('#dashScheduleViewProduction');
    // First load: show a loading state rather than empty lanes.
    if (scheduleInitialLoading()) {
      [splitSales, splitProduction].filter(Boolean).forEach((mount) => {
        mount.innerHTML = `<div class="dash-schedule-loading" role="status"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2f05ff9564e552","Loading schedule…") ?? "Loading schedule…")}</div>`;
      });
      requestAnimationFrame(fitRoutingScheduleHeights);
      return;
    }
    if (splitSales) renderSalesScheduleView(splitSales);
    if (splitProduction) renderProductionScheduleView(splitProduction);
    bindScheduleScrollPersistence();
    requestAnimationFrame(fitRoutingScheduleHeights);
  }
  function renderMaterialScheduleView(mount){
    if (!mount || !window.PlatformScheduleView?.renderProjectRangeScheduler || !schedulingConfig) return;
    const selectedEvent = selectedMaterialEvent();
    const selectedProject = selectedMaterialProject() || eventProject(selectedEvent || {});
    const draft = materialScheduleDraft?.start ? {
      ...(selectedEvent || {}),
      ...materialScheduleDraft,
      id: selectedEvent?.id || materialScheduleDraft.id,
      event_id: selectedEvent?.id || materialScheduleDraft.event_id
    } : null;
    window.PlatformScheduleView.renderProjectRangeScheduler(mount, {
      Scheduling: window.PlatformScheduling,
      config: schedulingConfig,
      project: selectedProject || null,
      events: allEvents.filter(isMaterialEvent).filter(eventIsScheduled).map(decorateMaterialEvent),
      draft: renderedPlacementDraft(draft),
      activeDraftId: draft?.id || '',
      allowCreate: !!selectedEvent && !eventIsScheduled(selectedEvent),
      allowEdit: true,
      canEditEvent: (event) => !eventIsLocked(event),
      eventIsEditable: (event) => !eventIsLocked(event),
      onEventLockToggle: (event, nextLocked) => toggleScheduleEventLock(event, nextLocked),
      mode: 'month',
      modes: ['month'],
      showModeSwitch: false,
      showToolbar: false,
      date: anchorDate,
      defaultDraftPayload: (range) => eventCalendarDefaultDraftPayload(range, 'materials'),
      placementMode: selectedEvent && !eventIsScheduled(selectedEvent) ? 'click' : 'drag',
      onPlacementCancel(){ if (!placementOverlayOpen() && placementWaitingItem()) requestCancelPlacement(); },
      onNavigate(nextDate){ anchorDate = nextDate; expandedMonthDates = []; render(); },
      expandedMonthDates,
      onMonthExpansionChange(nextDates){ expandedMonthDates = Array.isArray(nextDates) ? nextDates : []; },
      onDraftChange(next){ applyMaterialScheduleDraft(next); },
      onDraftCreateComplete(next){ applyMaterialScheduleDraft(next); },
      onDraftConfirm(next){ applyMaterialScheduleDraft(next); confirmMaterialDraft(); },
      onEventRangeChange(event, range){ saveEventCalendarRange(event, range); },
      onEventClick(event, meta = {}){ openPlacedCalendarEvent(event, meta); }
    });
    if (focusedScheduleEventId) {
      const escaped = window.CSS?.escape ? window.CSS.escape(String(focusedScheduleEventId)) : String(focusedScheduleEventId).replace(/["\\]/g, '\\$&');
      mount.querySelectorAll(`[data-prs-event-id="${escaped}"]`).forEach((node) => node.classList.add('focused'));
    }
    bindScheduleScrollPersistence();
  }
  function renderProductionScheduleView(mount){
    const Scheduling = window.PlatformScheduling;
    const scheduleEditable = canEditSchedule();
    const selectedProject = selectedProductionProject();
    const selectedEventCandidate = selectedProductionEvent();
    const selectedEvent = isProductionEvent(selectedEventCandidate) || isProjectSection(selectedEventCandidate) ? selectedEventCandidate : null;
    // A delivery picked in the rail is placed into the Materials lane.
    const selectedMaterial = selectedPlacementKind() === 'materials' ? selectedMaterialEvent() : null;
    const placingMaterial = !!selectedMaterial && !eventIsScheduled(selectedMaterial);
    const materialsResourceId = '__materials__';
    const materialsResource = { id:materialsResourceId, name:'Materials', resource_kind:'materials', settings_disabled:true, availability_disabled:true };
    // Crews and teams first, then individual people, each alphabetical.
    const personLane = (resource) => clean(resource?.subject_type || resource?.resource_kind) === 'organization_user' ? 1 : 0;
    const crews = productionWorkResources(productionScheduleDraft?.scope_template_id || selectedEvent?.scope_template_id, productionScheduleDraft || selectedEvent)
      .slice()
      .sort((a, b) => personLane(a) - personLane(b) || clean(a.name).localeCompare(clean(b.name)));
    const vehicleLaneId = (crewId) => `__vehicle__:${clean(crewId)}`;
    // A booking stores the crew it travels with (id + name) and the unit as an
    // equipment ref; the lane's internal "__vehicle__:<crew>" id is only a
    // renderer row id and never saved on the booking.
    const vehicleBookingFields = (item = {}) => {
      const crewId = clean(item?.vehicle_crew_id);
      const crew = crews.find((resource) => clean(resource.id) === crewId) || workforceResources.find((resource) => clean(resource.id) === crewId);
      return { ...(item || {}), vehicle_crew_id:crewId, vehicle_crew_name:clean(crew?.name) || clean(item?.vehicle_crew_name) || crewId };
    };
    // Vehicles travel with crews/teams, so only they get a vehicle lane.
    const vehicleLanes = productionVehiclesVisible && equipmentSchedulingOn()
      ? crews.filter((crew) => !personLane(crew)).map((crew) => ({ id:vehicleLaneId(crew.id), name:`${crew.name || workResourceLabel()} vehicles`, resource_kind:'vehicle_lane', vehicle_crew_id:clean(crew.id), settings_disabled:true, availability_disabled:true }))
      : [];
    const resources = productionVehiclesVisible && equipmentSchedulingOn()
      ? [...crews.flatMap((crew) => [crew, vehicleLanes.find((lane) => lane.vehicle_crew_id === clean(crew.id))].filter(Boolean)), materialsResource]
      : [...crews, materialsResource];
    const vehicleBookings = productionVehiclesVisible && equipmentSchedulingOn()
      ? floatingEvents.filter(isVehicleBooking).filter(eventIsScheduled).map((event) => ({ ...vehicleBookingFields(decorateFloatingEvent(event)), __draft:false, __activeDraft:false }))
      : [];
    // A job worked by several crews shows in each crew's lane.
    const workItems = allEvents.filter(isProductionEvent).filter(eventIsScheduled).map(decorateWorkEvent).flatMap((item) => {
      const refs = eventCrewRefs(item);
      if (refs.length < 2) return [item];
      const label = refs.map((ref) => ref.name).join(' + ');
      // Each copy leads with its own lane's assignee. __lane_crew_id remembers
      // which copy this is (a drop rewrites the copy's assignees to the lane
      // it lands in).
      return refs.map((ref) => ({ ...item, ...workResourcePayload(ref, item), assignee_label:label, __lane_crew_id:ref.id }));
    });
    // The header's person/lead-source/city filter applies here as in Week.
    const productionEvents = [
      ...workItems,
      ...allEvents.filter(isMaterialEvent).filter(eventIsScheduled).map(decorateMaterialEvent),
      ...vehicleBookings
    ].filter(eventMatchesBreakdown);
    const projectForEvent = selectedEvent ? eventProject(selectedEvent) : null;
    const selectedVehicle = equipmentUnits.find((unit) => clean(unit.id) === vehiclePlacementUnitId) || null;
    const vehicleDraft = selectedVehicle ? (vehiclePlacementDraft || {
      id:'__vehicle_draft',
      event_type_default_id:'equipment_booking',
      kind:'equipment_booking',
      vehicle_booking:true,
      title:selectedVehicle.name || selectedVehicle.id,
      all_day:productionRoutingScale !== 'hourly',
      schedule_granularity:productionRoutingScale === 'hourly' ? 'time' : 'date',
      resource_refs:[{ kind:'equipment_unit', id:clean(selectedVehicle.id), name:clean(selectedVehicle.name) || clean(selectedVehicle.id), role:'equipment' }]
    }) : null;
    const materialDraft = placingMaterial ? {
      ...decorateMaterialEvent(selectedMaterial),
      id:selectedMaterial.id,
      event_id:selectedMaterial.id,
      start:materialScheduleDraft?.start || null,
      end:materialScheduleDraft?.end || null,
      all_day:materialScheduleDraft?.all_day ?? selectedMaterial.all_day ?? true,
      schedule_granularity:materialScheduleDraft?.schedule_granularity || selectedMaterial.schedule_granularity || 'date'
    } : null;
    const draft = vehicleDraft || materialDraft || productionScheduleDraft || (selectedEvent ? {
      id: selectedEvent.id,
      event_id: selectedEvent.id,
      event_type_default_id: eventTypeId(selectedEvent) || 'project_work',
      title: selectedEvent.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
      project_title: projectTitle(projectForEvent || {}, selectedEvent),
      project_address: projectAddress(projectForEvent || {}, selectedEvent),
      start: eventStart(selectedEvent),
      end: eventEnd(selectedEvent),
      all_day: selectedEvent.all_day !== false,
      schedule_granularity: selectedEvent.schedule_granularity || (selectedEvent.all_day === false ? 'time' : 'date'),
      ...assignmentPayloadForEvent(selectedEvent)
    } : null);
    // What a drop into a lane changes on the dropped item: a vehicle lane
    // names the crew the vehicle travels with, the Materials row changes
    // nothing, and any other lane becomes the item's primary assignee (its
    // other assignees and its equipment stay).
    const resourcePayload = (resource, item = null) => clean(resource?.resource_kind) === 'vehicle_lane'
      ? { vehicle_crew_id:clean(resource.vehicle_crew_id) }
      : clean(resource?.id) === materialsResourceId ? {} : assignmentPayloadForSubject(resource || {}, item || {});
    const resourceIdForItem = (event) => isVehicleBooking(event)
      ? vehicleLaneId(event.vehicle_crew_id)
      : isMaterialEvent(event) ? materialsResourceId : workCrewId(event || {}) || clean(event?.assigned_user_id || event?.assigned_user_ids?.[0] || event?.assigned_users?.[0]?.id);
    const canPlaceItemInResource = (event, resource) => isVehicleBooking(event) || vehiclePlacementUnitId
      ? clean(resource?.resource_kind) === 'vehicle_lane'
      : isMaterialEvent(event)
      ? clean(resource?.id) === materialsResourceId
      : clean(resource?.id) !== materialsResourceId && clean(resource?.resource_kind) !== 'vehicle_lane';
    const applyDraft = (next) => {
      if (vehiclePlacementUnitId) {
        vehiclePlacementDraft = next?.start ? { ...(vehicleDraft || {}), ...next, vehicle_booking:true, kind:'equipment_booking', event_type_default_id:'equipment_booking', vehicle_crew_id:clean(next.vehicle_crew_id) } : null;
        return;
      }
      if (placingMaterial) {
        if (!next?.start) { materialScheduleDraft = null; return; }
        applyMaterialScheduleDraft({ ...next, id:selectedMaterial.id, event_id:selectedMaterial.id });
        return;
      }
      if (!next?.start) {
        productionScheduleDraft = null;
        return;
      }
      // Moving one item of a staged bundle carries the whole bundle (by the
      // same shift, into the lane it was dropped in): the primary draft moves.
      if (productionScheduleBundleKey && productionScheduleDraft?.start) {
        const primaryId = clean(productionScheduleDraft.id || productionScheduleEventId);
        const nextId = clean(next.id || next.event_id);
        if (nextId && primaryId && nextId !== primaryId) {
          const before = productionScheduleBundleDrafts.find((item) => clean(item.id || item.event_id) === nextId);
          const delta = before?.start ? new Date(next.start).getTime() - new Date(before.start).getTime() : 0;
          const droppedLane = resources.find((resource) => clean(resource.id) === currentAssignmentId(next)) || null;
          next = {
            ...productionScheduleDraft,
            ...(droppedLane || !currentAssignmentId(next) ? assignmentPayloadForSubject(droppedLane, productionScheduleDraft) : {}),
            start:new Date(new Date(productionScheduleDraft.start).getTime() + delta),
            end:productionScheduleDraft.end ? new Date(new Date(productionScheduleDraft.end).getTime() + delta) : null
          };
        }
      }
      const project = selectedProject || eventProject(selectedEvent || {});
      productionScheduleProjectId = String(project?.id || productionScheduleProjectId || '');
      productionScheduleEventId = String(next.event_id || productionScheduleEventId || '');
      const title = projectTitle(project || {}, next);
      const address = projectAddress(project || {}, next);
      const draftResourceId = currentAssignmentId(next);
      const draftResource = resources.find((resource) => clean(resource.id) === draftResourceId);
      const typedAssignment = draftResource ? assignmentPayloadForSubject(draftResource, next) : assignmentPayloadForEvent(next);
      // Notes and customer sharing typed in the draft editor survive a move.
      const { title:_editedTitle, ...editedFields } = clean(productionScheduleDraft?.event_id || productionScheduleDraft?.id) === clean(next.event_id || next.id) ? editorFieldsFromDraft(productionScheduleDraft) : {};
      productionScheduleDraft = {
        ...editedFields,
        ...(productionScheduleDraft?.__new_event_id ? { __new_event_id:productionScheduleDraft.__new_event_id } : {}),
        id: next.id || next.event_id || '__production_draft',
        event_id: next.event_id || productionScheduleEventId || '',
        // Typed like the item it places so the draft keeps its category color.
        event_type_default_id: eventTypeId(selectedEvent || next) || 'project_work',
        // New work for a project with nothing scheduled is titled from the job.
        title: (clean(next.title) && !(!selectedEvent && ['New Event', title].includes(clean(next.title))) ? next.title : '') || (selectedEvent ? (selectedEvent.title || title) : projectWorkTitle(project || {})) || 'New Event',
        project_title: next.project_title || title,
        project_address: next.project_address || address,
        start: next.start,
        end: next.end || addDays(new Date(next.start), 1),
        all_day: next.all_day !== false,
        schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date'),
        ...typedAssignment
      };
    };
    const common = {
      Scheduling,
      config: schedulingConfig,
      project: selectedProject || (selectedMaterial ? eventProject(selectedMaterial) : null) || null,
      events: productionEvents,
      // Only a waiting item being placed is a draft (✓ saves it); an already
      // scheduled item that is merely selected moves and saves directly.
      draft: placementWaitingItem() ? renderedPlacementDraft(draft) : draft,
      drafts:(productionScheduleBundleDrafts.length ? productionScheduleBundleDrafts : (draft ? [draft] : [])).map((item) => placementWaitingItem() ? renderedPlacementDraft(item) : item),
      activeDraftId: draft?.id || '',
      resources:routingLanesForFilter(resources, productionEvents, resourceIdForItem),
      allowCreate: scheduleEditable && (!!vehiclePlacementUnitId || placingMaterial || (!!selectedProject && (!selectedEvent || !eventIsScheduled(selectedEvent)))),
      placementMode: (selectedEvent && !eventIsScheduled(selectedEvent)) || placingMaterial ? 'click' : 'drag',
      derivePlacementDrafts(primaryDraft){ return placingMaterial || vehiclePlacementUnitId ? [primaryDraft] : scheduleBundleDrafts(primaryDraft); },
      onPlacementCancel(){ if (!placementOverlayOpen() && placementWaitingItem()) requestCancelPlacement(); },
      // Clicking a staged draft opens its editor beside it (Save = ✓).
      onDraftSelect(draft){ if (isPlacementDraftEvent(draft) && !vehiclePlacementUnitId) openPlacementDraftEditor(draft); },
      // View-only sessions and locked items still open (read-only / locked
      // editor); moves are refused by allowEdit / the renderer's lock check.
      allowEdit: scheduleEditable,
      canEditEvent:() => true,
      onLockedDragAttempt:scheduleLockedDragAttempt,
      onReadOnlyDragAttempt:scheduleReadOnlyDragAttempt,
      date: anchorDate,
      smartScroll: false,
      showToolbar: false,
      modeLabel: productionRoutingScale === 'hourly' ? 'Production hourly view' : 'Production daily view',
      resourceLabel: workResourceLabel(),
      resourceHeader: workResourceLabel(),
      unassignedLabel: 'Unassigned',
      resourcePayload,
      resourceIdForItem,
      compactResourceIds:[materialsResourceId, ...vehicleLanes.map((lane) => lane.id)],
      mobileResourceRows:isMobileScheduleLayout(),
      mobileCompactResourceHeaders:isMobileScheduleLayout(),
      canPlaceItemInResource,
      // Why a drop into a row is refused, in that row's own terms.
      placementRefusalReason(item = {}, resource = null){
        const laneKind = clean(resource?.resource_kind);
        const intoMaterials = clean(resource?.id) === materialsResourceId;
        if (isVehicleBooking(item) || (vehiclePlacementUnitId && (item?.__draft === true || clean(item?.id) === '__vehicle_draft'))) return 'Vehicles go in a crew’s vehicle lane (the row under the crew).';
        if (isMaterialEvent(item)) return 'Deliveries go in the Materials row.';
        if (intoMaterials) return 'Only deliveries go in the Materials row. Drop work in a crew or person row.';
        if (laneKind === 'vehicle_lane') return 'Vehicle lanes hold vehicle bookings only. Drop work in the crew’s own row.';
        return '';
      },
      ...(scheduleEditable ? { onResourceSettings(resource, meta){ if (clean(resource?.id) !== materialsResourceId) openScheduleResourceSettings(resource, meta); } } : {}),
      onNavigate(nextDate){ anchorDate = validDate(nextDate) || anchorDate; syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'production-routing-date', ownedKeys:['date'] }); render(); },
      onDraftChange(next){
        recordPlacementHistory();
        // A daily-lane cell always stages a whole day. The first placement
        // takes the item's natural span (a timed job keeps its hours, as in
        // Week/Month); a later daily move of a timed draft only changes its day.
        let incoming = next;
        if (next?.start && !vehiclePlacementUnitId && !placingMaterial) {
          const staged = productionScheduleDraft?.start ? productionScheduleDraft : null;
          if (!staged) incoming = placementNaturalRange(next);
          else if (next.all_day !== false && staged.all_day === false) {
            const stagedStart = new Date(staged.start);
            const stagedEnd = new Date(staged.end || stagedStart.getTime() + 60 * 60000);
            const movedStart = startOfDay(new Date(next.start));
            movedStart.setHours(stagedStart.getHours(), stagedStart.getMinutes(), 0, 0);
            incoming = { ...next, start:movedStart, end:new Date(movedStart.getTime() + Math.max(15 * 60000, stagedEnd - stagedStart)), all_day:false, schedule_granularity:'time' };
          }
        }
        applyDraft(incoming);
        if (vehiclePlacementUnitId || placingMaterial) {
          renderScheduleLibraryViewPreserveScroll();
          refreshPlacementBanner();
          // A vehicle that is already booked (or out of service) then is
          // flagged as soon as it is staged, not only at ✓.
          const unit = vehiclePlacementUnitId ? equipmentUnits.find((item) => clean(item.id) === vehiclePlacementUnitId) : null;
          const staged = vehiclePlacementDraft?.start ? { id:'__vehicle_draft', start:new Date(vehiclePlacementDraft.start), end:new Date(vehiclePlacementDraft.end || addDays(new Date(vehiclePlacementDraft.start), 1)) } : null;
          if (unit && staged) {
            const down = typeof equipmentDownDetail === 'function' ? equipmentDownDetail(unit, staged) : null;
            const booked = equipmentUnitConflict(staged, unit.id);
            if (down || booked) showToast((globalThis.PlatformLanguage?.text("scheduling","m_bb8ee09b13e870","Vehicle not free then") ?? "Vehicle not free then"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_7503e4e8892296",`${v0} is ${v1} at that time. Pick another time or vehicle.`,{v0,v1}) ?? `${v0} is ${v1} at that time. Pick another time or vehicle.`)(clean(unit.name) || 'This vehicle',down ? 'out of service' : 'already booked'), { tone:'warning', duration:6000 });
          }
          return;
        }
        productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft || next);
        renderScheduleLibraryViewPreserveScroll();
        refreshPlacementBanner();
        refreshPlacementEditor();
      },
      async onDraftConfirm(next){
        if (vehiclePlacementUnitId) {
          if (next) applyDraft(next);
          const pending = vehiclePlacementDraft;
          const unit = equipmentUnits.find((item) => clean(item.id) === vehiclePlacementUnitId);
          if (!pending?.start || !unit) return;
          // A vehicle is equipment: it can't be booked over another booking,
          // reservation or maintenance window (conflict mode "block"), and
          // otherwise only after confirming the double booking.
          const pendingRange = { id:'__vehicle_draft', start:new Date(pending.start), end:new Date(pending.end || addDays(new Date(pending.start), 1)) };
          const downDetail = typeof equipmentDownDetail === 'function' ? equipmentDownDetail(unit, pendingRange) : null;
          const unitType = equipmentTypes.find((type) => clean(type?.id) === clean(unit.type_id)) || null;
          const conflicted = equipmentUnitConflict(pendingRange, unit.id);
          if ((downDetail && downDetail.blocked) || (conflicted && equipmentConflictMode === 'block' && unitType?.allow_double_booking !== true)) {
            showToast((globalThis.PlatformLanguage?.text("scheduling","m_f9ef6bab2b4dce","Vehicle not scheduled") ?? "Vehicle not scheduled"), downDetail?.blocked ? `${downDetail.reason || `${clean(unit.name) || 'This vehicle'} is out of service then.`} Pick another time or vehicle.` : `${clean(unit.name) || 'This vehicle'} is already booked at that time. Pick another time or vehicle.`, false);
            return;
          }
          if (conflicted || downDetail) {
            const confirmBooking = window.Portal?.ui?.confirm || window.PlatformUI?.confirm;
            if (typeof confirmBooking === 'function' && !(await confirmBooking(`${clean(unit.name) || 'This vehicle'} is ${conflicted ? 'already booked' : 'marked unavailable'} at that time. Book it anyway?`, { title:(globalThis.PlatformLanguage?.text("scheduling","m_d4e0a2cef4011f","Vehicle double-booked") ?? "Vehicle double-booked"), okLabel:'Book anyway', cancelLabel:'Keep editing' }))) return;
          }
          const booking = updateFloatingEvent({
            ...vehicleBookingFields(pending),
            id:floatingEventId(),
            title:unit.name || unit.id,
            kind:'equipment_booking',
            event_type_default_id:'equipment_booking',
            vehicle_booking:true,
            resource_refs:[{ kind:'equipment_unit', id:clean(unit.id), name:clean(unit.name) || clean(unit.id), role:'equipment' }],
            // The staged draft's renderer flags must not be stored with the
            // booking (a stored "__draft" booking is ignored by conflicts).
            __draft:false,
            __activeDraft:false,
            status:'scheduled'
          });
          vehiclePlacementDraft = null;
          vehiclePlacementUnitId = '';
          render();
          try {
            await persistFloatingEvent(booking);
            await loadData({ force:true });
            showToast((globalThis.PlatformLanguage?.text("scheduling","m_b2d1b5ccb88ec2","Vehicle scheduled") ?? "Vehicle scheduled"), ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_db094a7481e01d",`${v0} was added to the crew lane.`,{v0}) ?? `${v0} was added to the crew lane.`)(unit.name || 'Vehicle'), true);
          } catch (error) {
            // Nothing was stored: drop the optimistic booking from the lane.
            floatingEvents = floatingEvents.filter((item) => String(item.id || '') !== String(booking.id || ''));
            renderScheduleLibraryViewPreserveScroll();
            if (isStaleSaveError(error)) { await reloadAfterStaleChange(); return; }
            showToast((globalThis.PlatformLanguage?.text("scheduling","m_f9ef6bab2b4dce","Vehicle not scheduled") ?? "Vehicle not scheduled"), scheduleSaveErrorMessage(error, 'Could not save the vehicle assignment.'), false);
          }
          return;
        }
        if (placingMaterial) {
          if (next) applyDraft(next);
          return confirmMaterialDraft();
        }
        // A bundle is committed from its primary draft whichever item's ✓
        // was clicked.
        if (productionScheduleBundleKey && productionScheduleDraft?.start) return confirmProductionBundleDraft(productionScheduleDraft);
        // The chip copy still carries the stored title; a title typed in the
        // draft editor wins on confirm (drags keep it the same way).
        // The staged draft already holds what the editor set (End, times,
        // title); ✓ confirms it as staged rather than the chip's copy.
        const sameDraft = !!next && !!productionScheduleDraft?.start && clean(productionScheduleDraft?.event_id || productionScheduleDraft?.id) === clean(next.event_id || next.id);
        if (next && !sameDraft) applyDraft(next);
        return productionScheduleBundleKey ? confirmProductionBundleDraft(productionScheduleDraft || next) : confirmProductionDraft(productionScheduleDraft || next);
      },
      // Moving an already-placed item saves right away (as in every other
      // view); only waiting items from the rail are staged as ✓ drafts.
      onEventRangeChange(event, range){
        if (isVehicleBooking(event)) {
          const rangeStart = validDate(range.start || range.start_at);
          const rangeEnd = validDate(range.end || range.end_at);
          // A changed length is a resize; word the toasts to match. The
          // renderer hands over the booking with the new range already on it,
          // so the length is compared with the stored copy.
          const storedBooking = floatingEvents.find((item) => String(item.id || '') === String(event.id || '')) || event;
          const bookedStart = eventStart(storedBooking), bookedEnd = eventEnd(storedBooking);
          const resized = !!(rangeStart && rangeEnd && bookedStart && bookedEnd && Math.abs((rangeEnd - rangeStart) - (bookedEnd - bookedStart)) > 60000);
          const vehicleNotChanged = resized ? 'Vehicle booking not resized' : (globalThis.PlatformLanguage?.text("scheduling","m_fed89027106fe3","Vehicle not moved") ?? "Vehicle not moved");
          // Moving a booking onto a time the vehicle is already booked is
          // refused in "block" mode, like booking it there would be.
          const movedUnitId = clean(eventEquipRefs(event).find((ref) => clean(ref?.kind) === 'equipment_unit')?.id);
          const movedUnit = equipmentUnits.find((item) => clean(item.id) === movedUnitId);
          const movedType = equipmentTypes.find((type) => clean(type?.id) === clean(movedUnit?.type_id)) || null;
          if (movedUnitId && rangeStart && rangeEnd && equipmentConflictMode === 'block' && movedType?.allow_double_booking !== true
            && equipmentUnitConflict({ id:event.id, start:rangeStart, end:rangeEnd }, movedUnitId)) {
            showToast(vehicleNotChanged, ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_31bcae20c663ab",`${v0} is already booked at that time.`,{v0}) ?? `${v0} is already booked at that time.`)(clean(event.title) || 'This vehicle'), false);
            renderScheduleLibraryViewPreserveScroll();
            return;
          }
          const previousBooking = floatingEvents.find((item) => String(item.id || '') === String(event.id || '')) || null;
          const next = updateFloatingEvent(vehicleBookingFields({ ...event, ...range, resource_refs:eventEquipRefs(storedBooking), vehicle_crew_id:clean(range.vehicle_crew_id) || event.vehicle_crew_id, status:'scheduled' }));
          renderScheduleLibraryViewPreserveScroll();
          void persistFloatingEvent(next)
            .then(() => showToast(resized ? 'Vehicle booking resized' : 'Vehicle moved', ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_69878b6870022c",`${v0} booking was updated.`,{v0}) ?? `${v0} booking was updated.`)(clean(next.title) || 'The vehicle'), true))
            .catch(async (error) => {
              // A refused move puts the booking back where it was at once.
              if (previousBooking) floatingEvents = floatingEvents.map((item) => String(item.id || '') === String(previousBooking.id || '') ? previousBooking : item);
              renderScheduleLibraryViewPreserveScroll();
              // Deleted / changed elsewhere: reload and use the same wording
              // as every other surface ("Deleted by someone else").
              const gone = error?.deleted === true || Number(error?.status) === 404 || /not[_\s-]?found/i.test(clean(error?.code || error?.error));
              if (gone) { await reloadAfterStaleChange({ deleted:true }); return; }
              if (isStaleSaveError(error)) { await reloadAfterStaleChange(error); return; }
              showToast(vehicleNotChanged, scheduleSaveErrorMessage(error, 'Could not update the vehicle assignment.'), false);
            });
          return;
        }
        // Timed deliveries keep their time; all-day ones stay all-day. A
        // multi-crew job's drop replaces the crew of the lane it was dragged
        // from (the lane under the pointer when the drag started).
        const startLane = clean(mount.__dashPointerLane);
        const stored = allEvents.find((item) => String(item.id || '') === String(event?.id || '')) || event;
        const dragged = startLane && isProductionEvent(stored) && eventCrewRefs(stored).some((ref) => ref.id === startLane) ? { ...event, __lane_crew_id:startLane } : event;
        saveEventCalendarRange(dragged, range);
      },
      onEventClick(event, meta = {}){
        if (placeIntoOccupiedCell(event)) return;
        openPlacedCalendarEvent(event, meta);
      }
    };
    // While placing, a click on a cell that already holds a job places the
    // waiting item in that cell (as an empty cell would) instead of opening
    // the job that happens to sit there.
    const placeIntoOccupiedCell = (event) => {
      const placing = !!vehiclePlacementUnitId || placingMaterial || (!!placementWaitingItem() && !!selectedProject && (!selectedEvent || !eventIsScheduled(selectedEvent)));
      const pointer = mount.__dashLastPointer;
      if (!placing || !pointer || event?.__draft === true) return false;
      const cell = [...mount.querySelectorAll('.prs-resource-cell[data-prs-resource],.prs-resource-time-cell[data-prs-resource]')].find((node) => {
        const rect = node.getBoundingClientRect();
        return pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;
      });
      if (!cell) return false;
      const resource = resources.find((item) => clean(item.id) === clean(cell.dataset.prsResource)) || { id:'', name:'Unassigned', unassigned:true };
      const base = draft || {};
      if (!canPlaceItemInResource(base, resource)) return false;
      const baseStart = validDate(base.start);
      const baseEnd = validDate(base.end);
      let start;
      let end;
      let allDay = true;
      if (cell.dataset.prsDate) {
        start = new Date(`${cell.dataset.prsDate}T00:00:00`);
        end = addDays(start, baseStart && baseEnd ? Math.max(1, Math.round((baseEnd - baseStart) / 86400000)) : 1);
      } else {
        start = startOfDay(anchorDate) || new Date();
        start.setMinutes(Number(cell.dataset.prsMinute || 0));
        const timedSpan = baseStart && baseEnd && base.all_day === false ? Math.max(30 * 60000, baseEnd - baseStart) : 60 * 60000;
        end = new Date(start.getTime() + timedSpan);
        allDay = false;
      }
      common.onDraftChange({ ...base, ...resourcePayload(resource, base), id:base.id || '__draft', start, end, all_day:allDay, schedule_granularity:allDay ? 'date' : 'time' });
      return true;
    };
    if (!mount.__dashPointerTracked) {
      mount.__dashPointerTracked = true;
      mount.addEventListener('pointerdown', (pointerEvent) => {
        mount.__dashLastPointer = { x:pointerEvent.clientX, y:pointerEvent.clientY };
        // The lane (row) a drag starts in: a multi-crew job is drawn once per
        // crew, and a drop replaces only the crew whose copy was dragged.
        const x = pointerEvent.clientX;
        const y = pointerEvent.clientY;
        const cell = [...mount.querySelectorAll('.prs-resource-cell[data-prs-resource],.prs-resource-time-cell[data-prs-resource]')].find((node) => {
          const rect = node.getBoundingClientRect();
          return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        });
        mount.__dashPointerLane = cell ? clean(cell.dataset.prsResource) : null;
      }, true);
    }
    if (viewMode === 'appointment_schedule' && productionRoutingScale === 'hourly' && window.PlatformScheduleView.renderResourceTimeScheduler) {
      window.PlatformScheduleView.renderResourceTimeScheduler(mount, {
        ...common,
        resources: schedulerResourcesForDay(resources, routingDateValue()),
        // Materials and vehicle lanes are not people or crews: no availability.
        ...(scheduleEditable ? { onResourceAvailabilityToggle(resource, meta = {}){ if (resource?.availability_disabled !== true) toggleSubjectAvailability(resource?.id, meta.date || routingDateValue()); } } : {}),
        slotMinutes:30,
        liveTravel: productionLiveTravel && travelTimeEnabled(),
        travelTimeCache: dashboardTravelTimeCache(),
        onLiveTravelToggle(next){ productionLiveTravel = !!next; persistSchedulePreference({ production_live_travel: !!next }); renderScheduleLibraryViewPreserveScroll(); },
        onTravelTimeResolved(result){ persistTravelTime(result); }
      });
    } else if (viewMode === 'appointment_schedule' && window.PlatformScheduleView.renderResourceDayScheduler) {
      window.PlatformScheduleView.renderResourceDayScheduler(mount, { ...common, mode:'week', dayCount:180, pastDays:14 });
    }
    // Flag lanes that are double-booked: a crew/person on two overlapping
    // jobs, or one vehicle booked twice at the same time.
    const vehicleUnitId = (event) => clean(eventEquipRefs(event).find((ref) => clean(ref?.kind) === 'equipment_unit')?.id);
    const crewBooked = doubleBookedEventIds(workItems.filter((item) => !['completed', 'complete', 'done'].includes(clean(item.status).toLowerCase())), (item) => workCrewId(item) || clean(item?.assigned_user_id || item?.assigned_user_ids?.[0]));
    const vehicleBooked = doubleBookedEventIds(vehicleBookings, vehicleUnitId);
    markDoubleBookedChips(mount, new Set([...crewBooked, ...vehicleBooked]), 'Double-booked: this crew or vehicle has another booking at the same time');
    labelDraftConfirms(mount);
    // A staged vehicle draft on a time its unit is already taken stays
    // flagged (not only by the passing toast): marked chip, and its ✓ says why.
    if (selectedVehicle && vehiclePlacementDraft?.start) {
      const staged = { id:'__vehicle_draft', start:new Date(vehiclePlacementDraft.start), end:new Date(vehiclePlacementDraft.end || addDays(new Date(vehiclePlacementDraft.start), 1)) };
      const down = equipmentDownDetail(selectedVehicle, staged);
      const booked = equipmentUnitConflict(staged, selectedVehicle.id);
      if (down || booked) {
        const reason = `${clean(selectedVehicle.name) || 'This vehicle'} is ${down ? 'out of service' : 'already booked'} then. Drag the draft to a free time or pick another vehicle.`;
        mount.querySelectorAll(railAttrSelector('data-prs-event-id', vehiclePlacementDraft.id || '__vehicle_draft')).forEach((chip) => {
          chip.classList.add('dash-double-booked', 'dash-vehicle-draft-conflict');
          chip.setAttribute('title', reason);
          chip.querySelectorAll('[data-prs-confirm]').forEach((check) => { check.setAttribute('title', reason); check.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_ff7a9cdc44bd95",`Can't book: ${v0}`,{v0}) ?? `Can't book: ${v0}`)(reason)); });
        });
      }
    }
    bindScheduleScrollPersistence();
  }
  // Timeline collapse state is remembered per viewer and organization.
  let ganttCollapsedRestored = false;
  // A work item/section added from the Timeline stays local until the editor
  // saves it; closing the editor any other way discards it.
  let ganttPendingNewItem = null;
  function ganttCollapseStorageKey(){
    return `fm.scheduling.timeline.collapsed:${orgId() || 'org'}`;
  }
  function restoreGanttCollapsed(){
    if (ganttCollapsedRestored) return;
    ganttCollapsedRestored = true;
    try {
      const saved = JSON.parse(window.localStorage?.getItem(ganttCollapseStorageKey()) || '[]');
      if (Array.isArray(saved)) ganttCollapsedGroups = [...new Set([...ganttCollapsedGroups, ...saved.map((id) => String(id || '')).filter(Boolean)])];
    } catch (error) {}
  }
  function persistGanttCollapsed(){
    try { window.localStorage?.setItem(ganttCollapseStorageKey(), JSON.stringify(ganttCollapsedGroups.slice(-300))); } catch (error) {}
  }
  function ganttCanEdit(){
    return typeof canEditSchedule === 'function' ? canEditSchedule() : true;
  }
  // Legacy items without an all_day flag: an off-midnight start lasting
  // under a day is timed (same inference as the calendar renderers).
  function ganttItemIsTimed(event = {}){
    const granularity = clean(event.schedule_granularity).toLowerCase();
    if (typeof event.all_day === 'boolean' || granularity) return event.all_day === false || granularity === 'time';
    const start = eventStart(event);
    if (!start) return false;
    const end = eventEnd(event);
    const minutes = end && end > start ? (end.getTime() - start.getTime()) / 60000 : Number(event.duration_minutes || 0);
    return (start.getHours() !== 0 || start.getMinutes() !== 0) && minutes > 0 && minutes < 1440;
  }
  // Rows keep a stable order across saves and reloads: projects by name,
  // items in creation order (the server may re-append a saved item).
  function ganttStableOrder(list = []){
    const position = new Map(list.map((event, index) => [String(event.id || ''), index]));
    const created = (event) => Date.parse(event.created_at || '') || 0;
    return [...list].sort((a, b) => (created(a) - created(b)) || (position.get(String(a.id || '')) - position.get(String(b.id || ''))));
  }
  function ganttVisibleEvents(){
    const Scheduling = window.PlatformScheduling;
    const kindFor = (event) => {
      if (isMaterialEvent(event) || productionResourceType(event) === 'material') return 'deliveries';
      if (productionResourceType(event) === 'equipment' || eventKind(event) === 'equipment') return 'equipment';
      if (isProductionEvent(event) || productionResourceType(event) === 'labor') return 'labor';
      if (isSalesEvent(event) || isSalesFollowUpEvent(event)) return 'sales';
      return 'other';
    };
    const visibleItems = allEvents.filter((event) => {
      if (Scheduling?.eventIsSpan?.(event) || !eventMatchesMode(event) || !eventMatchesBreakdown(event)) return false;
      const kind = kindFor(event);
      return !['labor', 'equipment', 'deliveries'].includes(kind) || ganttVisibleKinds.has(kind);
    });
    const visibleIds = new Set(visibleItems.map((event) => String(event.id || '')));
    const visibleParentIds = new Set(visibleItems.map((event) => String(Scheduling?.eventParentId?.(event) || event.parent_event_id || '')).filter(Boolean));
    // A section with nothing in it yet (e.g. just added) still shows, so work
    // can be added to it; sections whose items are all filtered out do not.
    const parentIds = new Set(allEvents.map((event) => String(Scheduling?.eventParentId?.(event) || event.parent_event_id || '')).filter(Boolean));
    const emptySection = (event) => !parentIds.has(String(event.id || ''))
      && !['cancelled', 'canceled'].includes(clean(event.status).toLowerCase())
      && eventMatchesBreakdown(event)
      && (scheduleTypeActive('production') || eventMatchesMode(event));
    const projectItems = allEvents.filter((event) => visibleIds.has(String(event.id || '')) || (Scheduling?.eventIsSpan?.(event) && (visibleParentIds.has(String(event.id || '')) || emptySection(event))));
    // Company and equipment calendar events (no project) share the board, as
    // they do in the calendar views.
    const calendarItems = floatingEvents
      .filter((event) => !isVehicleBooking(event) && eventIsScheduled(event) && eventMatchesMode(event) && eventMatchesBreakdown(event))
      .map(decorateFloatingEvent)
      .sort((a, b) => (eventStart(a)?.getTime() || 0) - (eventStart(b)?.getTime() || 0) || String(a.id || '').localeCompare(String(b.id || '')));
    return [...ganttStableOrder(projectItems), ...calendarItems];
  }
  function ganttResourceLanes(){
    const workforceKeys = new Set(workforceResources.map((resource) => `${clean(resource.subject_type || resource.resource_kind) || 'resource_group'}:${clean(resource.id)}`));
    // People who hold visible appointments get their own lane even when they
    // are not workforce resources (sales reps), instead of piling into Unassigned.
    const assignedUserIds = new Set(ganttVisibleEvents().flatMap((event) => (Array.isArray(event.assigned_user_ids) ? event.assigned_user_ids : []).map(clean)).filter(Boolean));
    const peopleLanes = users
      .filter((user) => assignedUserIds.has(clean(user.id)) && !workforceKeys.has(`organization_user:${clean(user.id)}`))
      .map((user) => ({ kind:'organization_user', id:clean(user.id), name:clean(user.name || user.email) || clean(user.id), icon:'fa-user' }));
    return [
      ...workforceResources.map((resource) => ({
        kind: clean(resource.subject_type || resource.resource_kind) || 'resource_group',
        id: resource.id,
        name: resource.name,
        icon: clean(resource.icon)
      })),
      ...peopleLanes,
      ...equipmentUnits.map((unit) => ({
        kind: 'equipment_unit',
        id: clean(unit.id),
        name: clean(unit.name),
        icon: clean(unit.icon) || 'fa-truck-pickup'
      }))
    ];
  }
  function renderGanttShell(){
    // GP-639: placing from the To place column (or, on a phone, the same dock Routing has) shows the banner here.
    return `<div class="dash-card dash-schedule-card">${placementBannerHtml('gantt')}<div id="dashGanttView" class="dash-schedule-view dash-gantt-view" data-patch-opaque></div>${ganttMobilePlacementDock()}</div>`;
  }
  function ganttMobilePlacementDock(){
    if (!isMobileScheduleLayout() || crewMode || !canEditSchedule()) return '';
    const scope = selectedPlacementKind() === 'sales' ? 'sales' : scheduleTypeActive('production') ? 'production' : scheduleTypeActive('sales') ? 'sales' : '';
    return scope ? renderMobileRoutingPlacementDock(scope, 'Tap, then tap a day') : '';
  }
  /* GP-639: placing on the Timeline. The To place selection, its staged drafts and the writers are the ones
   * Calendar and Routing use (applyEventCalendarDraft, confirmProductionDraft, confirmDashboardDraft, ...): a click
   * on a day stages the draft there, the banner's Save commits it. */
  function ganttPlacementActive(){
    const item = placementWaitingItem();
    return !!item && item.kind !== 'vehicle' && canEditSchedule() && !scheduleInitialLoading();
  }
  // The staged drafts drawn on the Timeline, as bars flagged __draft.
  function ganttPlacementDrafts(){
    if (!ganttPlacementActive()) return [];
    const ids = placementDraftIds();
    const kind = selectedPlacementKind();
    const draft = selectedEventCalendarDraft();
    const list = kind === 'production' && productionScheduleBundleDrafts.length
      ? productionScheduleBundleDrafts
      : (draft?.start ? [draft] : []);
    return list
      .filter((entry) => entry?.start && (ids.has(clean(entry.id)) || ids.has(clean(entry.event_id))))
      .map((entry) => {
        const stored = allEvents.find((event) => String(event.id || '') === String(entry.id || entry.event_id || ''));
        const project = eventProject(stored || entry);
        return { ...(stored || {}), ...draftWithIsoRange(entry), project_id:clean(entry.project_id || stored?.project_id || project?.id), status:'scheduled', __draft:true };
      });
  }
  // How many days the ghost under the pointer spans: the waiting item's natural length.
  function ganttPlacementDays(){
    const today = startOfDay(new Date());
    const placed = placementNaturalRange({ ...eventCalendarDefaultDraftPayload({ start:today, end:addDays(today, 1), allDay:true }), start:today, end:addDays(today, 1), all_day:true, schedule_granularity:'date' });
    const start = validDate(placed?.start), end = validDate(placed?.end);
    if (!start || !end || placed.all_day === false) return 1;
    return Math.max(1, Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / 86400000));
  }
  // The resource a Timeline row stands for, as the subject the assignment writers take (null: keep the draft's own).
  function ganttRowSubject(resource = null){
    const kind = clean(resource?.kind);
    const id = clean(resource?.id);
    if (!kind || !id || kind === 'equipment_unit') return null;
    if (kind === 'organization_user') {
      const user = users.find((entry) => clean(entry.id) === id);
      return { ...(user || {}), id, name:clean(user?.name || user?.email || resource.name) || id, subject_type:'organization_user' };
    }
    const workforce = workforceResources.find((entry) => clean(entry.id) === id && clean(entry.subject_type || entry.resource_kind || 'resource_group') === kind);
    return workforce ? { ...workforce, subject_type:kind } : null;
  }
  function ganttPlacementAssigneeNote(){
    const kind = selectedPlacementKind();
    if (ganttGroupBy !== 'resource') return '';
    const label = kind === 'sales'
      ? clean(salesAssignmentLabel(salesDraftAssignment(appointmentScheduleDraft, selectedScheduleEvent())))
      : kind === 'production' ? clean(workCrewName(productionScheduleDraft || {})) : '';
    return label && label !== 'Unassigned' ? ` for ${escapeHtml(label)}` : '';
  }
  function placeOnGanttDay(day, meta = {}){
    if (!ganttPlacementActive()) return false;
    if (placementSaveInFlight) { placementSaveBusy('save'); return false; }
    const start = startOfDay(validDate(day));
    if (!start) return false;
    const end = addDays(start, 1);
    const base = eventCalendarDefaultDraftPayload({ start, end, allDay:true });
    const next = placementNaturalRange({ ...base, start, end, all_day:true, schedule_granularity:'date' });
    applyEventCalendarDraft(next);
    const kind = selectedPlacementKind();
    const subject = ganttRowSubject(meta?.resource);
    if (subject && kind === 'production' && productionScheduleDraft) {
      productionScheduleDraft = { ...productionScheduleDraft, ...assignmentPayloadForSubject(subject, productionScheduleDraft) };
      const label = workCrewName(productionScheduleDraft);
      if (label) productionScheduleDraft.assignee_label = label;
    } else if (subject && kind === 'sales' && subject.subject_type === 'organization_user') {
      const event = selectedScheduleEvent();
      appointmentScheduleDraft = { ...(appointmentScheduleDraft || {}), assignment:assignmentPayloadForSubject(subject, event || {}), user:subject };
    }
    if (kind === 'production' && productionScheduleBundleKey) productionScheduleBundleDrafts = scheduleBundleDrafts(productionScheduleDraft || next);
    render();
    refreshPlacementEditor();
    return true;
  }
  // The banner's Save: the same writers as the calendar draft's ✓.
  function confirmGanttPlacement(){
    const item = placementWaitingItem();
    if (!item?.start || item.kind === 'vehicle') return;
    const kind = selectedPlacementKind() || scheduleMode;
    if (kind === 'materials') return confirmMaterialDraft();
    if (kind === 'production') return productionScheduleBundleKey ? confirmProductionBundleDraft() : confirmProductionDraft();
    return confirmDashboardDraft();
  }
  function renderGanttScheduleView(){
    const mount = rootEl?.querySelector('#dashGanttView');
    if (!mount || !window.PlatformScheduleView?.renderGanttScheduler || !schedulingConfig) return;
    restoreGanttCollapsed();
    const canEdit = ganttCanEdit();
    // GP-639: staged placement drafts replace their stored (unscheduled) item, or add a row (new project work).
    const placementDrafts = ganttPlacementDrafts();
    const draftById = new Map(placementDrafts.map((draft) => [String(draft.id || ''), draft]));
    const shownEvents = ganttVisibleEvents();
    const ganttEvents = [
      ...shownEvents.map((event) => draftById.get(String(event.id || '')) || event),
      ...placementDrafts.filter((draft) => !shownEvents.some((event) => String(event.id || '') === String(draft.id || '')))
    ];
    const placingItem = ganttPlacementActive() ? placementWaitingItem() : null;
    const projectIds = new Set(ganttEvents.map((event) => String(event.project_id || '')));
    const ganttProjects = projects
      .filter((project) => projectIds.has(String(project.id || '')))
      .map((project) => ({ ...project, display_name:projectTitle(project) }))
      .sort((a, b) => String(a.display_name || '').localeCompare(String(b.display_name || ''), undefined, { sensitivity:'base' }) || String(a.id || '').localeCompare(String(b.id || '')));
    window.PlatformScheduleView.renderGanttScheduler(mount, {
      Scheduling: window.PlatformScheduling,
      config: schedulingConfig,
      projects: ganttProjects,
      groupBy: ganttGroupBy === 'resource' ? 'resource' : '',
      resources: ganttGroupBy === 'resource' ? ganttResourceLanes() : undefined,
      // GP-639: while placing, every crew, person and unit has a row to place onto (empty ones included).
      showEmptyResources: ganttGroupBy === 'resource' && !!placingItem,
      resourceHeader: ganttGroupBy === 'resource' ? 'Resource' : 'Work Item',
      events: ganttEvents,
      date: anchorDate,
      pxPerDay: ganttZoomPxPerDay || undefined,
      collapsedGroupIds: ganttCollapsedGroups,
      modeLabel: window.Portal?.terminology?.get?.('scheduling.gantt_view', 'Timeline') || 'Timeline',
      // GP-645: zoom, Group by and Items shown live in the Scheduling header; the timeline runs edge to edge under it.
      showToolbar:false,
      surface:'flush',
      stateKey:`scheduling:${ganttGroupBy}`,
      showTodayButton:false,
      readOnly: !canEdit,
      onReadOnlyDragAttempt: scheduleReadOnlyDragAttempt,
      // GP-639: placing the To place selection: a click (tap) on a day stages it; nothing else moves meanwhile.
      placement: placingItem ? { title:placingItem.label, days:ganttPlacementDays(), lockItems:true, onPlace:(day, meta) => placeOnGanttDay(day, meta) } : null,
      otherEventsLabel: (globalThis.PlatformLanguage?.text("scheduling","m_timeline_other_events","Company & equipment events") ?? "Company & equipment events"),
      emptyLabel: activeScheduleTypes().length ? 'Nothing matches the schedules shown. Turn on more schedule types above.' : 'Turn on Sales, Production, or Other above to see the timeline.',
      onViewportChange(range){
        ganttVisibleRange = range;
        const title = rootEl?.querySelector('.dash-toolbar .dash-title');
        if (title && viewMode === 'gantt') { title.textContent = visibleTitle(); title.title = title.textContent; }
        // The phone header's month button follows the scrolled Timeline too.
        const phoneMonth = rootEl?.querySelector('[data-mobile-month-menu] > span');
        const rangeStart = validDate(range?.start);
        const rangeEnd = validDate(range?.end);
        if (phoneMonth && viewMode === 'gantt' && rangeStart && rangeEnd) {
          phoneMonth.textContent = new Date((rangeStart.getTime() + rangeEnd.getTime()) / 2).toLocaleDateString([], { month:'long', year:'numeric' });
        }
        // Wheel/scrollbar scrolling keeps date= in step like Prev/Next.
        if (viewMode === 'gantt') syncGanttRouteDate({ moveAnchor:false });
      },
      onZoomChange(next){
        ganttZoomPxPerDay = Number(next) || 0;
        ganttFitActive = ganttControls()?.fitActive?.() === true;
        syncGanttZoomControls();
        clearTimeout(ganttZoomPersistTimer);
        ganttZoomPersistTimer = setTimeout(() => persistSchedulePreference({ gantt_zoom:ganttZoomPxPerDay }), 350);
      },
      onGroupToggle(groupId, isCollapsed){
        ganttCollapsedGroups = isCollapsed
          ? [...new Set([...ganttCollapsedGroups, String(groupId)])]
          : ganttCollapsedGroups.filter((id) => id !== String(groupId));
        persistGanttCollapsed();
      },
      onEventClick(event, meta = {}){
        if (isPlacementDraftEvent(event) && event.__draft === true) { openPlacementDraftEditor(event, meta.element || null); return; }
        if (event.__project_rollup === true) openGanttProject(event);
        // A section is named and filled in its own dialog; its bar sets its
        // dates.
        else if (window.PlatformScheduling?.eventIsSpan?.(event) && event.floating_event !== true) openGanttSectionEditor(event, meta);
        else {
          openPlacedCalendarEvent(event, meta);
          returnFocusAfterEditor(event.id);
        }
      },
      onEventRangeChange(event, range, meta = {}){
        if (event.__project_rollup === true) saveGanttProjectRange(event, range, meta);
        else saveGanttEventRange(event, range, meta);
      },
      onEventSchedule(event, range){ saveGanttEventRange(event, range, { action:'schedule' }); },
      // A click/drag on a waiting item's lane: past days ask first, linked
      // work is checked, and the toast offers Undo (saveGanttEventRange).
      onUnscheduledLaneSchedule(event, range, meta = {}){ saveGanttEventRange(event, range, { action:'schedule', source:meta.source || '' }); },
      onDependencyCreate(fromEvent, toEvent){ createGanttDependency(fromEvent, toEvent); },
      onDependencyRemove(event, dependency){ removeGanttDependency(event, dependency); },
      ...(canEdit ? {
        onProjectAddItem(project, meta){ createGanttProjectItem(project, meta, false); },
        onProjectAddGroup(project, meta){ createGanttSection(project, meta); }
      } : {})
    });
  }
  /* GP-645: the Timeline's settings in the Scheduling header. */
  const GANTT_SHOWN_OPTIONS = [['labor', 'Labor', 'fa-helmet-safety'], ['equipment', 'Equipment', 'fa-truck-pickup'], ['deliveries', 'Deliveries', 'fa-truck-ramp-box']];
  function ganttZoomControlHtml(){
    const view = window.PlatformScheduleView;
    if (!window.PlatformScheduleHeader?.zoomHtml || !view?.ganttSliderFromZoom) return '';
    return window.PlatformScheduleHeader.zoomHtml({
      value:view.ganttSliderFromZoom(ganttZoomPxPerDay || 60),
      label:globalThis.PlatformLanguage?.text("platform-schedule-view","m_2e8f0246df6a69","Timeline zoom") ?? "Timeline zoom",
      sliderAttrs:'data-gantt-zoom-slider',
      fit:{ label:(globalThis.PlatformLanguage?.text("scheduling","m_2d8510904d5879","Fit") ?? "Fit"), title:(globalThis.PlatformLanguage?.text("scheduling","m_99c5499a328704","Fit all scheduled work") ?? "Fit all scheduled work"), on:ganttFitActive, attrs:'data-gantt-fit' }
    });
  }
  // Group by and Items shown, one dropdown; on a phone or a narrow header the zoom goes in it too.
  function ganttOptionsMenuHtml(phone = false){
    const header = window.PlatformScheduleHeader;
    if (!header?.menuHtml) return '';
    const groupTitle = globalThis.PlatformLanguage?.text("scheduling","m_8b0eeec3c3b8c8","Group by") ?? "Group by";
    const shownTitle = globalThis.PlatformLanguage?.text("scheduling","m_80fdf3a3a8501b","Items shown") ?? "Items shown";
    const productionDetailAvailable = scheduleTypeActive('production');
    const shownFiltered = productionDetailAvailable && ganttVisibleKinds.size !== GANTT_SHOWN_OPTIONS.length;
    const body = [
      `<div${phone ? '' : ' class="psh-when-narrow"'}><div class="psh-pop-head">${escapeHtml(globalThis.PlatformLanguage?.text("platform-schedule-view","m_2e8f0246df6a69","Timeline zoom") ?? "Timeline zoom")}</div><div class="psh-pop-row">${ganttZoomControlHtml()}</div></div>`,
      header.menuSectionHtml({ title:groupTitle, radio:true, items:[
        { label:(globalThis.PlatformLanguage?.text("scheduling","m_aaebd7ccba0b30","Project") ?? "Project"), icon:'fa-folder', on:ganttGroupBy !== 'resource', attrs:'data-gantt-group-by="project"' },
        { label:(globalThis.PlatformLanguage?.text("scheduling","m_3b6f930315dd91","Resource") ?? "Resource"), icon:'fa-users', on:ganttGroupBy === 'resource', attrs:'data-gantt-group-by="resource"', title:(globalThis.PlatformLanguage?.text("scheduling","m_b1ff370fe0ed2e","One row per crew, person or unit. Dragging a bar changes its dates; open the item to change who it is assigned to.") ?? "One row per crew, person or unit. Dragging a bar changes its dates; open the item to change who it is assigned to.") }
      ] }),
      productionDetailAvailable ? header.menuSectionHtml({ title:shownTitle, items:GANTT_SHOWN_OPTIONS.map(([id, label, icon]) => ({ label, icon, on:ganttVisibleKinds.has(id), attrs:`data-gantt-kind="${id}"` })) }) : ''
    ].join('');
    const groupLabel = ganttGroupBy === 'resource' ? 'By resource' : 'By project';
    return header.menuHtml({
      key:'scheduling-timeline-options',
      label:`${groupTitle} · ${shownTitle}`,
      summary:shownFiltered ? `${groupLabel} · ${ganttVisibleKinds.size}/${GANTT_SHOWN_OPTIONS.length}` : groupLabel,
      icon:'fa-bars-staggered',
      active:shownFiltered,
      phone,
      body
    });
  }
  // A zoom from the timeline itself (pinch, Ctrl+wheel, Fit) moves the header's slider with it, without a redraw.
  function syncGanttZoomControls(){
    const view = window.PlatformScheduleView;
    rootEl?.querySelectorAll('[data-gantt-zoom-slider]').forEach((slider) => {
      if (document.activeElement !== slider && view?.ganttSliderFromZoom) slider.value = String(view.ganttSliderFromZoom(ganttZoomPxPerDay || 60));
    });
    rootEl?.querySelectorAll('[data-gantt-fit]').forEach((button) => button.setAttribute('aria-pressed', ganttFitActive ? 'true' : 'false'));
  }
  function bindGanttHeaderControls(bound){
    bound.all('[data-gantt-zoom-slider]').forEach((slider) => {
      let frame = 0;
      slider.addEventListener('input', () => {
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          frame = 0;
          const view = window.PlatformScheduleView;
          if (view?.ganttZoomFromSlider) ganttControls()?.setZoom?.(view.ganttZoomFromSlider(slider.value));
        });
      });
    });
    bound.all('[data-gantt-fit]').forEach((button) => button.addEventListener('click', () => ganttControls()?.fit?.()));
    bound.all('[data-gantt-group-by]').forEach((button) => button.addEventListener('click', () => {
      const next = clean(button.dataset.ganttGroupBy) === 'resource' ? 'resource' : 'project';
      if (next === ganttGroupBy) return;
      ganttGroupBy = next;
      persistSchedulePreference({ gantt_group_by:ganttGroupBy });
      render();
    }));
    bound.all('[data-gantt-kind]').forEach((button) => button.addEventListener('click', () => {
      const kind = clean(button.dataset.ganttKind);
      if (ganttVisibleKinds.has(kind)) ganttVisibleKinds.delete(kind);
      else ganttVisibleKinds.add(kind);
      render();
    }));
  }
  /* When the editor opened from a Timeline bar closes (Save, Cancel, Esc,
   * outside click), keyboard focus goes back to that bar instead of <body>. */
  function returnFocusAfterEditor(eventId = ''){
    const id = String(eventId || '');
    if (!id || !document.querySelector('.dash-event-popover')) return;
    const escaped = window.CSS?.escape ? window.CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
    const observer = new MutationObserver(() => {
      if (document.querySelector('.dash-event-popover')) return;
      observer.disconnect();
      setTimeout(() => {
        // Re-rendered (not closed): keep watching.
        if (document.querySelector('.dash-event-popover')) { returnFocusAfterEditor(id); return; }
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        const target = rootEl?.querySelector(`[data-psv-gantt-open="${escaped}"],[data-psv-gantt-bar="${escaped}"],[data-prs-event-id="${escaped}"]`);
        try { target?.focus?.({ preventScroll:true }); } catch (error) {}
      }, 60);
    });
    observer.observe(document.body, { childList:true });
    setTimeout(() => observer.disconnect(), 10 * 60 * 1000);
  }
  /* Adds one action button (e.g. Undo) to the toast that was just shown; the
   * next toast replaces the text and with it the button. */
  function appendToastAction(label, onAction){
    const holder = document.getElementById('fmToastT2');
    if (!holder || typeof onAction !== 'function') return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dash-toast-action';
    button.textContent = label;
    button.style.cssText = 'margin-left:8px;border:0;background:none;padding:0;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-weight:950;text-decoration:underline;cursor:pointer';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      button.disabled = true;
      window.PlatformUI?.hideToast?.();
      document.getElementById('fmToast')?.classList.remove('show');
      onAction();
    }, { once:true });
    holder.appendChild(button);
  }
  /* The project title bar opens the project on its own Timeline, at its next
   * upcoming work (or its first item when everything is in the past). */
  function openGanttProject(rollup = {}){
    const project = projects.find((candidate) => String(candidate.id || '') === String(rollup.project_id || '')) || eventProject(rollup);
    if (!project?.id) return;
    const Scheduling = window.PlatformScheduling;
    const today = startOfDay(new Date());
    const items = allEvents
      .filter((item) => String(item.project_id || '') === String(project.id) && eventIsScheduled(item) && !Scheduling?.eventIsSpan?.(item))
      .sort((a, b) => (eventStart(a)?.getTime() || 0) - (eventStart(b)?.getTime() || 0));
    const next = items.find((item) => (eventEnd(item) || eventStart(item)) > today) || items[0] || null;
    const start = next ? eventStart(next) : today;
    const pad = (value) => String(value).padStart(2, '0');
    const options = { tab:'schedule', projectScheduleView:'gantt', projectScheduleDate:`${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}` };
    if (window.Portal.modules?.request?.openProject) window.Portal.modules.request.openProject(project, options);
    else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, ...options } }));
  }
  /* A section (a span) is a named item with other items under it. Its dates
   * are its own, set on the Timeline; this dialog names it and chooses what
   * sits under it. */
  async function openGanttSectionEditor(group = {}, meta = {}){
    const Scheduling = window.PlatformScheduling;
    const stored = allEvents.find((item) => String(item.id || '') === String(group.id || '')) || group;
    const project = eventProject(stored);
    const focusBack = () => focusGanttRow(stored.id, meta.element);
    const members = allEvents.filter((item) => String(Scheduling?.eventParentId?.(item) || item.parent_event_id || '') === String(stored.id || ''));
    const itemCount = members.length;
    const scheduledCount = members.filter(eventIsScheduled).length;
    // The section's own bar sets its dates; the items under it move with it.
    const datesNote = eventIsScheduled(stored)
      ? (itemCount
        ? `Drag or resize the section bar to change its dates; its ${itemCount} item${itemCount === 1 ? '' : 's'} move${itemCount === 1 ? 's' : ''} with it.`
        : 'Drag or resize the section bar to change its dates. It has no items yet.')
      : (itemCount
        ? `It has no dates yet. Click its row on the Timeline to schedule it; its ${itemCount} item${itemCount === 1 ? '' : 's'}${scheduledCount ? '' : ' with a set place in it'} ${itemCount === 1 ? 'is' : 'are'} placed with it.`
        : 'It has no dates and no items yet. Click its row on the Timeline to schedule it.');
    if (!ganttCanEdit() || !project?.id) {
      showToast(clean(stored.title) || 'Section', `${datesNote}${ganttCanEdit() ? '' : ` ${typeof scheduleReadOnlyMessage === 'function' ? scheduleReadOnlyMessage() : 'View only.'}`}`, { tone:'info' });
      focusBack();
      return;
    }
    const result = await openGanttSectionDialog(stored, project, datesNote);
    focusGanttRow(stored.id, meta.element);
    if (!result) return;
    if (result.action === 'delete') {
      // Focus goes to the row that takes the deleted section's place (the
      // next row, else the one before it), not to <body>.
      const rowIds = [...(rootEl?.querySelectorAll('#dashGanttView [data-psv-gantt-open]') || [])].map((node) => String(node.dataset.psvGanttOpen || ''));
      const index = rowIds.indexOf(String(stored.id));
      const neighborId = index >= 0 ? (rowIds.slice(index + 1).find((id) => id && id !== String(stored.id)) || rowIds.slice(0, index).reverse().find(Boolean) || '') : '';
      const deleted = typeof deleteScheduleSection === 'function' && await deleteScheduleSection(stored, project, { confirmed:result.confirmed === true });
      if (deleted) {
        renderGanttScheduleView();
        focusGanttRow(neighborId);
      } else focusGanttRow(stored.id);
      return;
    }
    const title = clean(result.title);
    const renamed = title && title !== clean(stored.title);
    // Items put into (or taken out of) this section: parent_event_id links
    // them. An item put in goes without a placement, so the server stores
    // where it sits relative to the section and it moves with it from then
    // on; an item taken out no longer follows anything.
    const moved = result.changes.map(({ item, inSection }) => {
      const { placement, ...rest } = item;
      return {
        ...rest,
        ...(inSection ? {} : { placement:null }),
        parent_event_id:inSection ? String(stored.id) : '',
        updated_at:new Date().toISOString()
      };
    });
    if (!renamed && !moved.length) return;
    const next = renamed ? { ...stored, title, title_is_custom:true, updated_at:new Date().toISOString() } : stored;
    const previous = new Map([stored, ...result.changes.map(({ item }) => item)].map((item) => [String(item.id || ''), item]));
    const applied = new Map([next, ...moved].map((item) => [String(item.id || ''), item]));
    allEvents = allEvents.map((item) => applied.get(String(item.id || '')) || item);
    events = visibleEvents();
    renderGanttScheduleView();
    focusGanttRow(stored.id);
    const saveKeepingRevision = async (item) => {
      const version = beginEventRangeSave(item.id);
      const saved = await Scheduling.saveProjectEvent(orgId(), project, item, schedulingConfig);
      mergeSavedCalendarEvent(saved, item, version);
    };
    try {
      if (renamed) await saveKeepingRevision(next);
      for (const item of moved) await saveKeepingRevision(item);
      renderGanttScheduleView();
      focusGanttRow(stored.id);
      const added = result.changes.filter((change) => change.inSection).length;
      const removed = result.changes.length - added;
      const parts = [
        renamed ? `The section is now “${title}”.` : '',
        added ? `${added} item${added === 1 ? '' : 's'} moved into it.` : '',
        removed ? `${removed} item${removed === 1 ? '' : 's'} taken out of it.` : ''
      ].filter(Boolean);
      showToast(renamed && !moved.length ? 'Section renamed' : 'Section updated', parts.join(' '), true);
    } catch (error) {
      allEvents = allEvents.map((item) => previous.get(String(item.id || '')) || item);
      events = visibleEvents();
      renderGanttScheduleView();
      if (isStaleSaveError(error)) { await reloadAfterStaleChange(); return; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_53ae351f59cfcf","Section not saved") ?? "Section not saved"), scheduleSaveErrorMessage(error, 'Could not save the section.'), false);
      scheduleLoad();
    }
  }
  /* Keyboard focus goes back to a Timeline row after its dialog closes (the
   * row is looked up again: a re-render replaces the element). */
  function focusGanttRow(eventId = '', fallback = null){
    const id = String(eventId || '');
    const find = () => {
      const escaped = window.CSS?.escape ? window.CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
      return id ? rootEl?.querySelector(`[data-psv-gantt-open="${escaped}"],[data-psv-gantt-bar="${escaped}"]`) : null;
    };
    const focus = () => { try { (find() || (fallback?.isConnected ? fallback : null))?.focus?.({ preventScroll:true }); } catch (error) {} };
    focus();
    requestAnimationFrame(focus);
  }
  /* The Timeline section dialog: name, which of the project's work items are
   * in the section, and Delete section.
   * -> null (cancel) | { action:'delete' } | { action:'save', title, changes:[{ item, inSection }] } */
  function openGanttSectionDialog(section = {}, project = {}, datesNote = ''){
    const Scheduling = window.PlatformScheduling;
    const sectionId = String(section.id || '');
    const parentOf = (item) => String(Scheduling?.eventParentId?.(item) || item.parent_event_id || '');
    const candidates = projectScheduleItems(project.id)
      // Sections group production work (and its deliveries), not appointments.
      .filter((item) => !Scheduling?.eventIsSpan?.(item) && (isProductionEvent(item) || isMaterialEvent(item)) && String(item.id || '') !== sectionId && !['cancelled', 'canceled'].includes(clean(item.status).toLowerCase()))
      .sort((a, b) => (eventStart(a)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (eventStart(b)?.getTime() ?? Number.MAX_SAFE_INTEGER) || clean(a.title).localeCompare(clean(b.title)));
    const sectionTitle = (id) => clean(allEvents.find((item) => String(item.id || '') === id)?.title) || 'another section';
    const when = (item) => eventIsScheduled(item) ? formatEventDraftTime(item) : 'Unscheduled';
    const rows = candidates.map((item) => {
      const parent = parentOf(item);
      const elsewhere = parent && parent !== sectionId ? ` · now in “${escapeHtml(sectionTitle(parent))}”` : '';
      return `<label class="dash-section-item"><input type="checkbox" value="${escapeHtml(item.id)}" ${parent === sectionId ? 'checked' : ''}><span><strong>${escapeHtml(clean(item.title) || 'Untitled item')}</strong><small>${escapeHtml(when(item))}${elsewhere}</small></span></label>`;
    }).join('');
    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'dash-modal-backdrop';
      backdrop.dataset.ganttSectionDialog = '1';
      backdrop.innerHTML = `
        <div class="dash-modal dash-section-modal" role="dialog" aria-modal="true" aria-labelledby="dashSectionDialogTitle">
          <div class="dash-modal-head"><h3 id="dashSectionDialogTitle">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_373593db262784","Edit section") ?? "Edit section")}</h3><button type="button" class="dash-modal-close" data-section-cancel aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>
          <div class="dash-modal-body">
            <label class="dash-section-name"><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_59ef362ab40231","Section name") ?? "Section name")}</span><input type="text" data-section-name value="${escapeHtml(clean(section.title))}" autocomplete="off"></label>
            <p class="dash-section-note">${escapeHtml(datesNote)}</p>
            <div class="dash-section-items-head">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_02e5d73573e1b7","Work items in this section") ?? "Work items in this section")}</div>
            <div class="dash-section-items" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_02e5d73573e1b7","Work items in this section") ?? "Work items in this section")}">${rows || '<div class="dash-section-empty">This project has no work items yet. Add work items to the project first.</div>'}</div>
            <div class="dash-modal-status" data-section-status role="alert"></div>
            <div class="dash-modal-actions">
              <button type="button" class="dash-btn dash-section-delete" data-section-delete><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_97ea26e2b745cd"," Delete section") ?? " Delete section")}</button>
              <div class="dash-modal-actions-right">
                <button type="button" class="dash-btn" data-section-cancel>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
                <button type="button" class="dash-btn active" data-section-save>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_5bab3e72de1ebf","Save") ?? "Save")}</button>
              </div>
            </div>
          </div>
        </div>`;
      const finish = (value) => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        resolve(value);
      };
      const save = () => {
        const title = clean(backdrop.querySelector('[data-section-name]')?.value);
        if (!title) {
          const status = backdrop.querySelector('[data-section-status]');
          if (status) status.textContent = (globalThis.PlatformLanguage?.text("scheduling","m_05a530a278e186","A section needs a name.") ?? "A section needs a name.");
          backdrop.querySelector('[data-section-name]')?.focus();
          return;
        }
        const checked = new Set([...backdrop.querySelectorAll('.dash-section-items input[type="checkbox"]')].filter((box) => box.checked).map((box) => box.value));
        const changes = candidates
          .filter((item) => (parentOf(item) === sectionId) !== checked.has(String(item.id || '')))
          .map((item) => ({ item, inSection:checked.has(String(item.id || '')) }));
        finish({ action:'save', title, changes });
      };
      const onKey = (keyEvent) => {
        if (!backdrop.isConnected || document.querySelector('.fm-dialog-backdrop')) return;
        if (keyEvent.key === 'Escape') { keyEvent.preventDefault(); keyEvent.stopPropagation(); finish(null); return; }
        if (keyEvent.key === 'Enter' && keyEvent.target?.matches?.('[data-section-name]')) { keyEvent.preventDefault(); save(); return; }
        if (keyEvent.key === 'Tab') {
          const focusable = [...backdrop.querySelectorAll('button,input')].filter((node) => !node.disabled && node.getClientRects().length);
          if (!focusable.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (keyEvent.shiftKey && document.activeElement === first) { keyEvent.preventDefault(); last.focus(); }
          else if (!keyEvent.shiftKey && document.activeElement === last) { keyEvent.preventDefault(); first.focus(); }
        }
      };
      backdrop.addEventListener('click', (clickEvent) => {
        if (clickEvent.target === backdrop || clickEvent.target.closest('[data-section-cancel]')) { finish(null); return; }
        if (clickEvent.target.closest('[data-section-save]')) { save(); return; }
        const deleteButton = clickEvent.target.closest('[data-section-delete]');
        if (deleteButton) {
          // Asked over this dialog: "Keep section" returns to it with the
          // edits intact; only a confirmed delete closes it.
          const confirmDelete = window.PlatformUI?.confirm || window.Portal?.ui?.confirm;
          if (typeof confirmDelete !== 'function') { finish({ action:'delete' }); return; }
          deleteButton.disabled = true;
          Promise.resolve(confirmDelete(sectionDeleteMessage(section), { title:(globalThis.PlatformLanguage?.text("scheduling","m_7b78fd90e05b38","Delete section") ?? "Delete section"), okLabel:'Delete section', cancelLabel:'Keep section', danger:true, defaultFocus:'cancel' }))
            .then((approved) => {
              if (!backdrop.isConnected) return;
              if (approved) { finish({ action:'delete', confirmed:true }); return; }
              deleteButton.disabled = false;
              try { deleteButton.focus({ preventScroll:true }); } catch (error) {}
            });
        }
      });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(backdrop);
      const input = backdrop.querySelector('[data-section-name]');
      input?.focus();
      input?.select?.();
    });
  }
  async function createGanttSection(project, meta = {}){
    const Scheduling = window.PlatformScheduling;
    if (!Scheduling?.createScheduleGroupEvent || !Scheduling?.saveProjectEvent || !project?.id) return;
    if (!ganttCanEdit()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), typeof scheduleReadOnlyMessage === 'function' ? scheduleReadOnlyMessage() : 'You do not have permission to change the schedule.', VIEW_ONLY_TOAST);
      return;
    }
    const prompt = window.PlatformUI?.prompt || window.Portal?.ui?.prompt;
    const name = typeof prompt === 'function'
      ? await prompt((globalThis.PlatformLanguage?.text("scheduling","m_135d97ee2b122e","Name the new section. Put work items in it, then set its dates on the Timeline: the items move with it.") ?? "Name the new section. Put work items in it, then set its dates on the Timeline: the items move with it."), 'New Section', { title:(globalThis.PlatformLanguage?.text("scheduling","m_29c41c89d5fb81","Add section") ?? "Add section"), okLabel:'Add section', cancelLabel:'Cancel' })
      : 'New Section';
    try { meta.element?.focus?.({ preventScroll:true }); } catch (error) {}
    if (name == null) return;
    const title = clean(name) || 'New Section';
    const item = Scheduling.createScheduleGroupEvent(project, { title, title_is_custom:true, status:'unscheduled', all_day:true, schedule_granularity:'date' }, schedulingConfig);
    allEvents = [...allEvents, item];
    projects = projects.map((candidate) => String(candidate.id || '') === String(project.id || '')
      ? { ...candidate, events:[...(Array.isArray(candidate.events) ? candidate.events : []), item] }
      : candidate);
    events = visibleEvents();
    renderGanttScheduleView();
    // Keyboard focus lands on the new section's row.
    try { rootEl?.querySelector(`[data-psv-gantt-open="${window.CSS?.escape ? window.CSS.escape(String(item.id)) : item.id}"]`)?.focus?.({ preventScroll:false }); } catch (error) {}
    try {
      // Keep the stored copy (with its revision) so the next edit of the new
      // section is not refused as stale.
      const version = beginEventRangeSave(item.id);
      const saved = await Scheduling.saveProjectEvent(orgId(), project, item, schedulingConfig);
      mergeSavedCalendarEvent(saved, item, version);
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_7e40041cb4b04d","Section added") ?? "Section added"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_33c913b12ba42f",`“${v0}” was added to ${v1}.`,{v0,v1}) ?? `“${v0}” was added to ${v1}.`)(title,projectTitle(project)), true);
    } catch (error) {
      removeLocalGanttItem(item.id, project.id);
      renderGanttScheduleView();
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_8f7bd25fc8e34c","Section not added") ?? "Section not added"), scheduleSaveErrorMessage(error, 'Could not save the section.'), false);
    }
  }
  function removeLocalGanttItem(itemId = '', projectId = ''){
    const id = String(itemId || '');
    allEvents = allEvents.filter((event) => String(event.id || '') !== id);
    projects = projects.map((candidate) => String(candidate.id || '') === String(projectId || '')
      ? { ...candidate, events:(Array.isArray(candidate.events) ? candidate.events : []).filter((event) => String(event.id || '') !== id) }
      : candidate);
    events = visibleEvents();
  }
  function settleGanttPendingItem({ discard = false } = {}){
    const pending = ganttPendingNewItem;
    if (!pending) return;
    ganttPendingNewItem = null;
    pending.stop();
    if (!discard) return;
    removeLocalGanttItem(pending.id, pending.projectId);
    if (String(eventEditorEventId || '') === pending.id && !document.querySelector('.dash-event-popover')) eventEditorEventId = '';
    renderGanttScheduleView();
  }
  // Watches the editor opened for a Timeline-added item: Save persists it
  // (the editor's own save), any other close discards the local draft.
  function watchGanttPendingItem(pending){
    const editorOpen = () => !!document.querySelector(`.dash-event-popover[data-event-id="${window.CSS?.escape ? window.CSS.escape(pending.id) : pending.id}"]`);
    let seen = false;
    let timer = 0;
    const onClick = (clickEvent) => {
      if (clickEvent.target?.closest?.('.dash-event-popover [data-event-save]') && editorOpen()) pending.saving = true;
    };
    const check = () => {
      if (ganttPendingNewItem !== pending) return;
      if (editorOpen()) { seen = true; pending.saving = false; return; }
      if (!seen) return;
      settleGanttPendingItem({ discard:!pending.saving });
    };
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(check, 80);
    });
    observer.observe(document.body, { childList:true });
    document.addEventListener('click', onClick, true);
    pending.stop = () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('click', onClick, true);
    };
    setTimeout(check, 0);
  }
  function createGanttProjectItem(project, meta = {}, group = false){
    const Scheduling = window.PlatformScheduling;
    if (!Scheduling?.createProjectWorkEvent || !Scheduling?.saveProjectEvent || !project?.id) return;
    if (!ganttCanEdit()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), typeof scheduleReadOnlyMessage === 'function' ? scheduleReadOnlyMessage() : 'You do not have permission to change the schedule.', VIEW_ONLY_TOAST);
      return;
    }
    settleGanttPendingItem({ discard:true });
    const factory = group && Scheduling.createScheduleGroupEvent ? Scheduling.createScheduleGroupEvent : Scheduling.createProjectWorkEvent;
    const item = factory(project, {
      title:group ? 'New Section' : 'New Work Item',
      status:'unscheduled',
      all_day:true,
      schedule_granularity:'date'
    }, schedulingConfig);
    // Local draft only: the editor's Save persists it, Cancel/close drops it.
    allEvents = [...allEvents, item];
    projects = projects.map((candidate) => String(candidate.id || '') === String(project.id || '')
      ? { ...candidate, events:[...(Array.isArray(candidate.events) ? candidate.events : []), item] }
      : candidate);
    events = visibleEvents();
    const pending = { id:String(item.id || ''), projectId:String(project.id || ''), saving:false, stop(){} };
    ganttPendingNewItem = pending;
    renderGanttScheduleView();
    const escapedId = window.CSS?.escape ? window.CSS.escape(String(item.id)) : String(item.id);
    const anchor = rootEl?.querySelector?.(`[data-psv-gantt-open="${escapedId}"]`);
    anchor?.scrollIntoView?.({ block:'nearest' });
    openPlacedCalendarEvent(item, { element:anchor || meta.element });
    watchGanttPendingItem(pending);
  }
  async function saveGanttProjectRange(rollup, range, meta = {}){
    const Scheduling = window.PlatformScheduling;
    if (!ganttCanEdit()) { renderGanttScheduleView(); return; }
    const previousStart = eventStart(rollup);
    const nextStart = validDate(range?.start);
    if (!Scheduling?.updateProjectEventRange || !previousStart || !nextStart) return;
    // Whole calendar days (DST-safe): every item keeps its time of day.
    const days = Math.round(Number(meta?.dayDelta) || ((nextStart.getTime() - previousStart.getTime()) / 86400000));
    if (!days) { renderGanttScheduleView(); return; }
    const childIds = new Set((rollup.__project_child_ids || []).map(String));
    const fixed = (event) => eventIsLocked(event) || Scheduling.eventIsFixed?.(event) === true || ['completed', 'complete', 'done'].includes(clean(event.status).toLowerCase());
    const placed = allEvents.filter((event) => childIds.has(String(event.id || '')) && eventIsScheduled(event));
    const children = placed.filter((event) => !fixed(event));
    const stayed = placed.length - children.length;
    // An item placed against a parent that is moving too follows it: the
    // parent's save places it, so it is shown moved and not saved itself.
    const movingIds = new Set(children.map((event) => String(event.id || '')));
    const followsParent = (event) => !!Scheduling.normalizePlacement?.(event.placement) && movingIds.has(clean(Scheduling.eventParentId?.(event)));
    if (!children.length) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_520e15b9c887fd","Project not moved") ?? "Project not moved"), (globalThis.PlatformLanguage?.text("scheduling","m_d7e76eafafa320","Every scheduled item in this project is locked or completed.") ?? "Every scheduled item in this project is locked or completed."), false);
      renderGanttScheduleView();
      return;
    }
    const changes = children.map((event) => {
      const start = eventStart(event);
      const end = eventEnd(event) && eventEnd(event) > start ? eventEnd(event) : addDays(start, 1);
      const timed = ganttItemIsTimed(event);
      return Scheduling.updateProjectEventRange(event, {
        start:addDays(start, days),
        end:addDays(end, days),
        all_day:!timed,
        schedule_granularity:timed ? 'time' : 'date'
      });
    });
    const previousById = new Map(children.map((event) => [String(event.id || ''), event]));
    const byId = new Map(changes.map((event) => [String(event.id || ''), event]));
    allEvents = allEvents.map((event) => byId.get(String(event.id || '')) || event);
    events = visibleEvents();
    renderGanttScheduleView();
    const project = projects.find((candidate) => String(candidate.id || '') === String(rollup.project_id || '')) || eventProject(changes[0]);
    const stayedNote = stayed ? ` ${stayed} locked or completed item${stayed === 1 ? '' : 's'} stayed in place.` : '';
    try {
      const toSave = changes.filter((change) => !followsParent(previousById.get(String(change.id || '')) || change));
      if (toSave.length > 1) showToast((globalThis.PlatformLanguage?.text("scheduling","m_aeee8bdaefab0d","Moving project") ?? "Moving project"), ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_e905f3d5f84abc",`Saving ${v0} work items…`,{v0}) ?? `Saving ${v0} work items…`)(toSave.length), true);
      const reports = [];
      for (const change of toSave) {
        const changeProject = eventProject(change)?.id ? eventProject(change) : project;
        if (!changeProject?.id) continue;
        const version = beginEventRangeSave(change.id);
        const saved = await queueEventRangeSave(change.id, () => Scheduling.saveProjectEvent(orgId(), changeProject, projectEventSavePayload(change), schedulingConfig));
        mergeSavedCalendarEvent(saved, change, version);
        reports.push(saved);
      }
      const report = combinedSaveReport(...reports);
      const reportNote = `${assigneeConflictNote(report)}${blockedChildrenNote(report)}`;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_77017e64d76f74","Project moved") ?? "Project moved"), `${((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_c2ee34769a4c38",`${v0} work item${v1} moved together.`,{v0,v1}) ?? `${v0} work item${v1} moved together.`)(changes.length,changes.length === 1 ? '' : 's')}${stayedNote}${reportNote}`, !reportNote);
      renderGanttScheduleView();
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_520e15b9c887fd","Project not moved") ?? "Project not moved"), scheduleSaveErrorMessage(error, 'Could not move all project work items.'), false);
      allEvents = allEvents.map((event) => previousById.get(String(event.id || '')) || event);
      events = visibleEvents();
      renderGanttScheduleView();
      scheduleLoad();
    }
  }
  async function saveGanttEventRange(event, range, meta = {}){
    const Scheduling = window.PlatformScheduling;
    const floating = event?.floating_event === true || String(event?.id || '').startsWith('floating_');
    const currentEvent = floating ? event : (allEvents.find((item) => String(item.id || '') === String(event?.id || '')) || event);
    if (!ganttCanEdit()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), typeof scheduleReadOnlyMessage === 'function' ? scheduleReadOnlyMessage() : 'You do not have permission to change the schedule.', VIEW_ONLY_TOAST);
      renderGanttScheduleView();
      return;
    }
    if (eventIsLocked(currentEvent)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"), (globalThis.PlatformLanguage?.text("scheduling","m_0233f74e9faf1e","Unlock this item before moving it.") ?? "Unlock this item before moving it."), false);
      renderGanttScheduleView();
      return;
    }
    if (!currentEvent?.id || !range?.start || ['cancelled', 'canceled'].includes(clean(currentEvent.status).toLowerCase())) return;
    // Placed items and company events take the shared reschedule path, so
    // the items under them, linked items and locked successors behave
    // exactly as in the calendar views.
    if (floating) {
      const saving = saveEventCalendarRange(currentEvent, range);
      renderGanttScheduleView();
      await saving;
      renderGanttScheduleView();
      return;
    }
    if (eventIsScheduled(currentEvent)) {
      await saveEventCalendarRange(currentEvent, range);
      return;
    }
    // Scheduling an unplaced item from its lane.
    const project = eventProject(currentEvent);
    if (!Scheduling?.updateProjectEventRange || !project?.id) return;
    // Same protections as placing from the rail: a past day asks first, and
    // linked work the placement puts out of order is flagged before saving.
    const itemLabel = clean(currentEvent.title) || 'This item';
    // A single click books an all-day item for its planned length (a 2-day
    // job, or a section whose scope template gave it a length, gets those
    // days), not just the clicked day; a drag keeps the days it covered.
    if (meta.source === 'lane-click' && range.all_day !== false) {
      const days = Math.round(Number(currentEvent.duration_minutes || 0) / 1440);
      if (days > 1) {
        const dayStart = startOfDay(range.start);
        range = { ...range, start:dayStart, end:addDays(dayStart, days), all_day:true, schedule_granularity:'date' };
      }
    }
    // (On touch the renderer only schedules a lane after a touch-and-hold.)
    const quotedLabel = clean(currentEvent.title) ? `“${clean(currentEvent.title)}”` : 'This item';
    if (!(await confirmPastPlacement(range.start, quotedLabel))) { renderGanttScheduleView(); return; }
    const next = { ...Scheduling.updateProjectEventRange(currentEvent, range), status:'scheduled' };
    // The items under it are placed with it (previews until the save answers).
    const placedChildren = childPreviewPatches(scheduledRelationshipRescheduleImpact(currentEvent, { start:eventStart(next), end:eventEnd(next), all_day:next.all_day === true }).children);
    const conflicts = await resolvePlacementDependencyConflicts(project, [next, ...placedChildren], itemLabel);
    if (conflicts.cancelled) { renderGanttScheduleView(); return; }
    // Linked items "Move it too" pushes later: Undo puts them back as well.
    const linkedBefore = conflicts.changes
      .map((change) => ({ change, original:allEvents.find((item) => String(item.id || '') === String(change.id || '')) }))
      .filter((entry) => entry.original);
    if (ganttPendingNewItem?.id === String(currentEvent.id || '')) settleGanttPendingItem();
    const previous = currentEvent;
    const shownById = new Map([next, ...placedChildren].map((item) => [String(item.id || ''), item]));
    const previousById = new Map(allEvents.filter((item) => shownById.has(String(item.id || ''))).map((item) => [String(item.id || ''), item]));
    const putBack = () => {
      allEvents = allEvents.map((item) => previousById.get(String(item.id || '')) || item);
      events = visibleEvents();
    };
    allEvents = allEvents.map((item) => shownById.has(String(item.id || '')) ? { ...item, ...shownById.get(String(item.id || '')) } : item);
    events = visibleEvents();
    renderGanttScheduleView();
    const version = beginEventRangeSave(next.id);
    try {
      const saved = await queueEventRangeSave(next.id, () => Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(next), schedulingConfig));
      mergeSavedCalendarEvent(saved, next, version);
      settleChildPreviews(placedChildren, saved, previousById);
      const linked = conflicts.changes.length ? await saveRelatedRescheduleChanges(project, conflicts.changes) : null;
      const report = combinedSaveReport(saved, linked);
      const reportNote = `${assigneeConflictNote(report)}${blockedChildrenNote(report)}`;
      const followed = Array.isArray(saved?.related_events) ? saved.related_events.length : 0;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_a1da9bcb050cbb","Schedule updated") ?? "Schedule updated"), ((v0,v1,v2,v3,v4,v5) => globalThis.PlatformLanguage?.text("scheduling","m_19b0fb98166c35",`“${v0}” is scheduled for ${v1}.${v2}${v3}${v4}${v5}`,{v0,v1,v2,v3,v4,v5}) ?? `“${v0}” is scheduled for ${v1}.${v2}${v3}${v4}${v5}`)(clean(next.title) || 'Item',formatEventDraftTime(next),followed ? ` ${followed} item${followed === 1 ? '' : 's'} under it ${followed === 1 ? 'was' : 'were'} placed with it.` : '',conflicts.changes.length ? ` ${conflicts.changes.length} linked item${conflicts.changes.length === 1 ? ' was' : 's were'} moved too.` : '',outOfOrderNote(conflicts.leftOutOfOrder),reportNote), !conflicts.leftOutOfOrder && !reportNote);
      // A single click placed it: offer a one-click undo in the toast.
      appendToastAction('Undo', async () => {
        const stored = allEvents.find((item) => String(item.id || '') === String(next.id || ''));
        if (!stored || eventStart(stored)?.getTime() !== eventStart(next)?.getTime()) return;
        // Back to exactly how it was: no date (every start/end alias
        // cleared, or the scheduler re-derives a date from a leftover one).
        // Built on the copy just saved (its current revision), with the
        // schedule fields put back.
        const restored = {
          ...stored,
          all_day:previous.all_day,
          schedule_granularity:previous.schedule_granularity || '',
          start:previous.start || '', end:previous.end || '',
          start_at:previous.start_at || '', end_at:previous.end_at || '',
          status:clean(previous.status) || 'unscheduled',
          updated_at:new Date().toISOString()
        };
        allEvents = allEvents.map((item) => String(item.id || '') === String(restored.id || '') ? restored : item);
        events = visibleEvents();
        renderGanttScheduleView();
        // Linked items moved with it go back to where they were (only those
        // still where this placement put them).
        const linkedRestores = linkedBefore.map(({ change, original }) => {
          const current = allEvents.find((item) => String(item.id || '') === String(change.id || ''));
          if (!current || eventStart(current)?.getTime() !== eventStart(change)?.getTime()) return null;
          return {
            ...current,
            all_day:original.all_day,
            schedule_granularity:original.schedule_granularity || '',
            start:original.start || '', end:original.end || '',
            start_at:original.start_at || '', end_at:original.end_at || '',
            duration_minutes:original.duration_minutes,
            status:original.status,
            updated_at:new Date().toISOString()
          };
        }).filter(Boolean);
        linkedRestores.forEach((item) => { allEvents = allEvents.map((event) => String(event.id || '') === String(item.id || '') ? item : event); });
        events = visibleEvents();
        renderGanttScheduleView();
        try {
          const undoVersion = beginEventRangeSave(restored.id);
          const undone = await queueEventRangeSave(restored.id, () => Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(restored), schedulingConfig));
          mergeSavedCalendarEvent(undone, restored, undoVersion);
          for (const item of linkedRestores) {
            const linkedVersion = beginEventRangeSave(item.id);
            const saved = await queueEventRangeSave(item.id, () => Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(item), schedulingConfig));
            mergeSavedCalendarEvent(saved, item, linkedVersion);
          }
          showToast((globalThis.PlatformLanguage?.text("scheduling","m_bfdc1fdb3f0455","Scheduling undone") ?? "Scheduling undone"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_8efc96f3923e56",`“${v0}” is waiting to be scheduled again.${v1}`,{v0,v1}) ?? `“${v0}” is waiting to be scheduled again.${v1}`)(clean(restored.title) || 'Item',linkedRestores.length ? ` ${linkedRestores.length} linked item${linkedRestores.length === 1 ? ' was' : 's were'} moved back.` : ''), true);
        } catch (undoError) {
          if (isStaleSaveError(undoError)) changedElsewhereToast(undoError);
          else showToast((globalThis.PlatformLanguage?.text("scheduling","m_08791bb06c9b3b","Undo failed") ?? "Undo failed"), scheduleSaveErrorMessage(undoError, 'Could not undo the scheduling.'), false);
          scheduleLoad();
        }
        renderGanttScheduleView();
      });
      renderGanttScheduleView();
    } catch (error) {
      if (isStaleSaveError(error)) {
        putBack();
        await reloadAfterStaleChange();
        return;
      }
      if (error?.relatedFailures) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_55fc0d3f9b2c46","Some linked items were not moved") ?? "Some linked items were not moved"), error.message, false);
        return;
      }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_84ef35ed03b1c5","Scheduling failed") ?? "Scheduling failed"), scheduleSaveErrorMessage(error, 'Could not update this schedule item.'), false);
      if (eventRangeSaveVersions.get(String(next.id || '')) === version) {
        putBack();
        renderGanttScheduleView();
      }
    }
  }
  function ganttDependencyWouldCycle(fromEvent, toEvent){
    const Scheduling = window.PlatformScheduling;
    if (!Scheduling?.scheduleGraph) return false;
    const graph = Scheduling.scheduleGraph(allEvents);
    const visited = new Set();
    const queue = [String(toEvent.id || '')];
    while (queue.length) {
      const currentId = queue.shift();
      if (currentId === String(fromEvent.id || '')) return true;
      (graph.dependentsOf.get(currentId) || []).forEach((edge) => {
        if (!visited.has(edge.to)) { visited.add(edge.to); queue.push(edge.to); }
      });
    }
    return false;
  }
  async function createGanttDependency(fromEvent, toEvent){
    const Scheduling = window.PlatformScheduling;
    const scheduledChildren = (rollup) => allEvents.filter((item) => (rollup?.__project_child_ids || []).map(String).includes(String(item.id || '')) && !Scheduling?.eventIsSpan?.(item) && eventIsScheduled(item));
    const source = fromEvent?.__project_rollup === true
      ? scheduledChildren(fromEvent).sort((a, b) => (eventEnd(b)?.getTime() || 0) - (eventEnd(a)?.getTime() || 0))[0]
      : fromEvent;
    // A project bar as the target resolves to its first item that can still
    // move (not a completed or locked one).
    const fixedItem = (item) => eventIsLocked(item) || Scheduling?.eventIsFixed?.(item) === true || ['completed', 'complete', 'done'].includes(clean(item?.status).toLowerCase());
    const targetCandidates = toEvent?.__project_rollup === true
      ? scheduledChildren(toEvent).sort((a, b) => (eventStart(a)?.getTime() || Number.MAX_SAFE_INTEGER) - (eventStart(b)?.getTime() || Number.MAX_SAFE_INTEGER))
      : [];
    const resolvedTarget = toEvent?.__project_rollup === true
      ? (targetCandidates.find((item) => !fixedItem(item)) || targetCandidates[0])
      : toEvent;
    const target = allEvents.find((item) => String(item.id || '') === String(resolvedTarget?.id || '')) || resolvedTarget;
    if (!Scheduling || !target?.id || !source?.id || !ganttCanEdit()) return;
    const existing = Scheduling.eventDependencies ? Scheduling.eventDependencies(target) : [];
    if (existing.some((dep) => dep.event_id === String(source.id || ''))) return;
    if (ganttDependencyWouldCycle(source, target)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_574bea457bf625","Circular link") ?? "Circular link"), (globalThis.PlatformLanguage?.text("scheduling","m_1fda2b3dbe4011","That link would make these items depend on each other.") ?? "That link would make these items depend on each other."), false);
      return;
    }
    const nextDeps = [...existing, {
      id:`dep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      event_id:String(source.id),
      type:'finish_to_start',
      lag_minutes:0
    }];
    // A link that is already out of order (the later item starts before the
    // earlier one finishes) is flagged before it is saved.
    const sourceEnd = eventEnd(source) || eventStart(source);
    const targetStart = eventStart(target);
    const targetEnd = eventEnd(target) || targetStart;
    const outOfOrder = eventIsScheduled(source) && eventIsScheduled(target) && sourceEnd && targetStart && targetStart < sourceEnd;
    let moveTarget = null;
    if (outOfOrder) {
      const sourceLabel = `“${clean(source.title) || 'the first item'}”`;
      const targetLabel = `“${clean(target.title) || 'the second item'}”`;
      const canMove = !fixedItem(target);
      const crossProject = String(source.project_id || '') !== String(target.project_id || '');
      const message = `${targetLabel} starts before ${sourceLabel} finishes, so this link would be out of order right away.${fixedItem(target) ? ` ${targetLabel} is locked or completed and can't move.` : ''}${crossProject ? ' The two items belong to different projects.' : ''}`;
      const choice = window.Portal?.ui?.choose
        ? await window.Portal.ui.choose(message, [
          { value:'cancel', label:(globalThis.PlatformLanguage?.text("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel") },
          { value:'link', label:(globalThis.PlatformLanguage?.text("scheduling","m_d8055d301e18f0","Link anyway") ?? "Link anyway"), primary:!canMove },
          ...(canMove ? [{ value:'move', label:((v0) => globalThis.PlatformLanguage?.text("scheduling","m_6251178cdf890f",`Link and move ${v0} later`,{v0}) ?? `Link and move ${v0} later`)(clean(target.title) || 'it'), primary:true }] : [])
        ], { title:(globalThis.PlatformLanguage?.text("scheduling","m_392c706a57bff2","Link out of order") ?? "Link out of order") })
        : ((await window.PlatformUI?.confirm?.(message, { title:(globalThis.PlatformLanguage?.text("scheduling","m_392c706a57bff2","Link out of order") ?? "Link out of order"), okLabel:'Link anyway', cancelLabel:'Cancel' })) ? 'link' : 'cancel');
      if (!choice || choice === 'cancel') { renderGanttScheduleView(); return; }
      if (choice === 'move' && targetStart && targetEnd) {
        const allDay = !ganttItemIsTimed(target);
        // The shared dependency layout: whole days start on the next free
        // day, timed work keeps its own time of day (never midnight).
        const span = Scheduling.scheduleItemSpan?.(target) || null;
        const laidOut = span && Scheduling.dependencyEarliestStart
          ? validDate(Scheduling.dependencyEarliestStart({ type:'finish_to_start', lag_minutes:0 }, { start:eventStart(source), end:sourceEnd }, span, { config:schedulingConfig }))
          : null;
        const nextStart = laidOut || (allDay && (sourceEnd.getHours() || sourceEnd.getMinutes()) ? addDays(startOfDay(sourceEnd), 1) : new Date(sourceEnd));
        const nextEnd = span?.allDay ? addDays(nextStart, Math.max(1, span.days)) : new Date(nextStart.getTime() + (targetEnd.getTime() - targetStart.getTime()));
        moveTarget = { start:nextStart, end:nextEnd, all_day:allDay, schedule_granularity:allDay ? 'date' : 'time' };
      }
    }
    await saveGanttDependencies(target, nextDeps, 'Items linked', outOfOrder && !moveTarget);
    if (moveTarget) {
      const linked = allEvents.find((item) => String(item.id || '') === String(target.id || '')) || { ...target, depends_on:nextDeps };
      await saveEventCalendarRange(linked, moveTarget);
      renderGanttScheduleView();
    }
  }
  async function removeGanttDependency(event, dependency){
    const Scheduling = window.PlatformScheduling;
    const target = allEvents.find((item) => String(item.id || '') === String(event?.id || '')) || event;
    if (!Scheduling || !target?.id) return;
    if (!ganttCanEdit()) return;
    const existing = Scheduling.eventDependencies ? Scheduling.eventDependencies(target) : [];
    // Unlinking is explicit: a stray click on a connector must not drop it.
    const source = allEvents.find((item) => String(item.id || '') === String(dependency?.event_id || ''));
    const message = `Remove the link so “${clean(target.title) || 'this item'}” no longer follows “${clean(source?.title) || 'its predecessor'}”?`;
    const approved = window.PlatformUI?.confirm
      ? await window.PlatformUI.confirm(message, { title:(globalThis.PlatformLanguage?.text("scheduling","m_20e20e12123c05","Remove dependency") ?? "Remove dependency"), okLabel:'Unlink', cancelLabel:'Keep link', danger:true })
      : (await window.Portal?.ui?.choose?.(message, [{ value:'cancel', label:(globalThis.PlatformLanguage?.text("scheduling","m_e4eb7cc1c4acdc","Keep link") ?? "Keep link") }, { value:'unlink', label:(globalThis.PlatformLanguage?.text("scheduling","m_9fcf53a8fbd1f1","Unlink") ?? "Unlink"), primary:true }], { title:(globalThis.PlatformLanguage?.text("scheduling","m_20e20e12123c05","Remove dependency") ?? "Remove dependency") })) === 'unlink';
    if (!approved) return;
    await saveGanttDependencies(target, existing.filter((dep) => dep.id !== dependency?.id), 'Items unlinked');
  }
  async function saveGanttDependencies(target, dependsOn, label, outOfOrder = false){
    const project = eventProject(target);
    if (!project?.id || !window.PlatformScheduling?.saveProjectEvent) return;
    const next = { ...target, depends_on: dependsOn, updated_at: new Date().toISOString() };
    allEvents = allEvents.map((item) => String(item.id || '') === String(next.id || '') ? { ...item, depends_on: dependsOn } : item);
    renderGanttScheduleView();
    try {
      await window.PlatformScheduling.saveProjectEvent(orgId(), project, next, schedulingConfig);
      showToast(label, label === 'Items linked' ? `The item now follows the one you connected it to.${outOfOrder ? ' The link is out of order until one of them moves.' : ''}` : 'The dependency was removed.', !outOfOrder);
    } catch (error) {
      if (isStaleSaveError(error)) { await reloadAfterStaleChange(); return; }
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_250f0841a2c9ea","Link not saved") ?? "Link not saved"), error?.message || 'Could not update the dependency.', false);
      scheduleLoad();
    }
  }
  function renderGroups(){
    return renderSchedulingRail();
    const groups = window.PlatformAPI.dashboard.getDashboardProjectGroups({ projects, events, dashboardConfig, schedulingConfig, now: new Date() })
      .map((group) => {
        if (Array.isArray(group.items) && group.items.length) return group;
        const key = String(group.preset || group.id || group.label || '').toLowerCase();
        const targetDay = key.includes('today') ? new Date() : key.includes('tomorrow') ? addDays(new Date(), 1) : null;
        if (!targetDay) return group;
        const items = events
          .filter((event) => sameDay(eventStart(event), targetDay))
          .sort((a, b) => eventStart(a) - eventStart(b))
          .map((event) => {
            const project = eventProject(event);
            return { event, project, salesperson: assignedLabel(event), start_at: eventStart(event)?.toISOString() || '' };
          });
        return items.length ? { ...group, items } : group;
      });
    return `<div class="dash-groups">${groups.map((group) => {
      const collapsed = collapsedGroups[group.id] ?? group.collapsed_by_default;
      return `<div class="dash-group ${collapsed ? 'collapsed' : ''}" data-group-id="${escapeHtml(group.id)}" data-collapsed="${collapsed ? '1' : '0'}">
        <button type="button" class="dash-group-head" data-toggle-group="${escapeHtml(group.id)}">
          <strong>${escapeHtml(group.label || 'Appointments')}</strong>
          <span>${group.items.length} <i class="fas fa-chevron-${collapsed ? 'down' : 'up'}"></i></span>
        </button>
        <div class="dash-group-body">${group.items.length ? group.items.map(appointmentTile).join('') : `<div class="dash-empty" style="padding:16px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2c20082e994482","No appointments.") ?? "No appointments.")}</div>`}</div>
      </div>`;
    }).join('')}</div>`;
  }
  function toolbarHtml(){
    const routingLabel = routingViewLabel();
    // GP-638: the views offered here (a view pinned on its own is left out; one standing alone is the only one).
    const calendarShown = scheduleSurfaceShown('calendar');
    // Category filters are checkable chips, visually distinct from the view
    // switch, and shown in every view so the header never shifts.
    const typeChip = (type, label, on) => `<button type="button" class="dash-type-chip ${type} ${on ? 'active' : ''}" data-schedule-type-toggle="${type}" aria-pressed="${on ? 'true' : 'false'}"><span class="dash-type-chip-box" aria-hidden="true"><i class="fas fa-check"></i></span>${escapeHtml(label)}</button>`;
    const departmentChips=departmentFiltersHtml();
    const displayButtons = ENABLE_CALENDAR_DISPLAY_SWITCH ? `
      <span class="dash-control-group">
        <span class="dash-control-label">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2b8e4c9b866e80","View") ?? "View")}</span>
        ${String([['summary','Summary'], ['events','Events']].map(([id, label]) => `<button class="dash-btn segment ${calendarDisplayMode === id ? 'active' : ''}" data-calendar-display="${id}">${escapeHtml(label)}</button>`).join(''))}
      </span>` : '';
    const today = new Date();
    const mobileViewChoices = [
      ...(scheduleSurfaceShown('appointment_schedule') ? [['appointment_schedule', routingLabel, 'fa-route']] : []),
      ...(scheduleSurfaceShown('gantt') ? [['gantt', window.Portal?.terminology?.get?.('scheduling.gantt_view', 'Timeline') || 'Timeline', 'fa-chart-gantt']] : []),
      ...(calendarShown ? [
        ['day', window.Portal?.terminology?.get?.('scheduling.day_view', 'Day') || 'Day', 'fa-calendar-day'],
        ['4day', isMobileScheduleLayout() ? '3 Day' : (window.Portal?.terminology?.get?.('scheduling.four_day_view', '4 Day') || '4 Day'), 'fa-calendar-week'],
        ['week', window.Portal?.terminology?.get?.('scheduling.week_view', 'Week') || 'Week', 'fa-table-columns'],
        ['month', window.Portal?.terminology?.get?.('scheduling.month_view', 'Month') || 'Month', 'fa-calendar-days']
      ] : [])
    ];
    const setupPending = appointmentSetupPending();
    const appointmentButton = canEditSchedule() && window.Portal?.appFlags?.has?.('scheduling', 'appointment_slots') !== false;
    const settingsLabel = escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_scheduling_settings","Scheduling settings") ?? "Scheduling settings");
    const settingsButton = canOpenSchedulingSettings() ? `<span class="dash-segmented dash-settings-group"><button type="button" class="has-icon" data-schedule-settings aria-label="${settingsLabel}" title="${settingsLabel}"><i class="fas fa-gear" aria-hidden="true"></i></button></span>` : '';
    // GP-479: the phone form of the shared header: the same controls after the phone toolbar, in the same order.
    const mobileViewOnly = `${canEditSchedule() || crewMode ? '' : `<button type="button" class="dash-mobile-view-only" data-view-only-info aria-label="${escapeHtml(`${(globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only")}: ${scheduleReadOnlyMessage()}`)}" title="${escapeHtml(scheduleReadOnlyMessage())}"><i class="fas fa-eye" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_view_short","View") ?? "View")}</span></button>`}`;
    const mobileDepartments = `${departmentChips || scheduleLayerToggles().length || appointmentTypeFilterItems().length ? `<span class="dash-mobile-menu-wrap"><button type="button" class="dash-mobile-control dash-mobile-show" data-mobile-schedule-menu aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2ea71a7fc7dec5","Choose schedules to show") ?? "Choose schedules to show")}" aria-expanded="${String(mobileScheduleMenuOpen ? 'true' : 'false')}"><i class="fas fa-sliders"></i><i class="fas fa-chevron-down" style="font-size:8px"></i></button>${String(mobileScheduleMenuOpen ? `<div class="dash-mobile-popover schedules" role="menu" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_92e47dd97f2a57","Schedules to show") ?? "Schedules to show")}"><button type="button" class="${showSalesSchedule ? 'active' : ''}" data-schedule-type-toggle="sales" role="menuitemcheckbox" aria-checked="${showSalesSchedule ? 'true' : 'false'}"><i class="fas fa-handshake"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2680c31facb03d","Sales") ?? "Sales")}</button><button type="button" class="${showProductionSchedule ? 'active' : ''}" data-schedule-type-toggle="production" role="menuitemcheckbox" aria-checked="${showProductionSchedule ? 'true' : 'false'}"><i class="fas fa-helmet-safety"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c2e6380e130020","Production") ?? "Production")}</button><button type="button" class="${showOtherSchedule ? 'active' : ''}" data-schedule-type-toggle="other" role="menuitemcheckbox" aria-checked="${showOtherSchedule ? 'true' : 'false'}"${viewMode === 'appointment_schedule' ? ` disabled aria-disabled="true" title="${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_other_not_in_routing","Routing shows sales and production lanes only") ?? "Routing shows sales and production lanes only")}"` : ''}><i class="fas fa-calendar-plus"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_4a04382820d2e1","Other") ?? "Other")}</button></div>` : '')}</span>` : ''}`;
    const mobileToolbarExtras = window.PlatformScheduleHeader?.phoneToolsHtml?.({
      departmentsHtml:mobileDepartments,
      extraHtml:`${mobileViewOnly}${viewMode === 'gantt' ? ganttOptionsMenuHtml(true) : ''}`,
      column:crewMode ? null : { open:mobileTrayOpen, attrs:'data-mobile-tray-open' },
      settings:canOpenSchedulingSettings() ? { label:settingsLabel, attrs:'data-schedule-settings' } : null,
      newEvent:appointmentButton ? { attrs:`data-new-appointment${setupPending ? ' data-setup-pending' : ''}`, title:setupPending ? appointmentSetupText() : '', html:setupPending ? appointmentSetupTagHtml() : '' } : null
    }) || '';
    const mobileToolbar = window.PlatformScheduleView?.mobileCalendarToolbarHtml?.({
      view: viewMode,
      date: anchorDate,
      viewChoices: mobileViewChoices,
      viewMenuOpen: mobileViewMenuOpen,
      monthMenuOpen: mobileMonthMenuOpen,
      pickerMonth: mobilePickerMonth,
      pickerYear: mobilePickerYear,
      years: mobileYearChoices(),
      trailingHtml: mobileToolbarExtras,
      attributes: {
        root:'data-app-header',
        viewMenu:'data-mobile-view-menu',
        view:'data-dash-view',
        monthMenu:'data-mobile-month-menu',
        month:'data-mobile-picker-month',
        year:'data-mobile-picker-year',
        today:'data-dash-today',
        nav:'data-dash-nav'
      }
    }) || '';
    // The phone toolbar exists only at phone width, and only once the shared
    // schedule styles are on the page (they install with the first calendar
    // render in this same pass), so it never flashes as unstyled buttons.
    const mobileToolbarReady = isMobileScheduleLayout() && (document.getElementById('platform_schedule_view_css') || (dataLoaded && schedulingConfig));
    const mobileToolbarMarkup = isMobileScheduleLayout() ? (mobileToolbarReady ? mobileToolbar : '<div class="dash-mobile-toolbar-placeholder" data-app-header aria-hidden="true"></div>') : '';
    // Links can carry a person/lead-source/city filter (scheduleGroup +
    // scheduleResource). Its controls are hidden, so show what is applied
    // and let it be cleared.
    // View-only sessions (no manage_schedule) see why nothing can be moved.
    // A focusable button: keyboard and touch users get the explanation too
    // (click/tap shows it), not only a mouse hover tooltip.
    const viewOnlyNote = canEditSchedule() || crewMode ? '' : `<button type="button" class="dash-view-only-note" data-view-only-info aria-label="${escapeHtml(`${(globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only")}: ${scheduleReadOnlyMessage()}`)}" title="${escapeHtml(scheduleReadOnlyMessage())}"><i class="fas fa-eye" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_view_only","View only") ?? "View only")}</button>`;
    const filterText = breakdownValue !== 'all' ? `${(FILTER_TYPES[breakdownMode]?.label || 'Filter')}: ${breakdownMode === 'user' ? (!dataLoaded || !users.length || users.some((user) => clean(user.id) === clean(breakdownValue)) ? userDisplayName(breakdownValue) : 'Unknown person') : breakdownValue}` : '';
    // A background refresh of data already on screen: a quiet hint (it only
    // fades in when the refresh takes a moment), never a loading state.
    const refreshingNote = loading && dataLoaded ? `<span class="dash-refreshing" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_refreshing","Refreshing…") ?? "Refreshing…")}"><i class="fas fa-rotate fa-spin" aria-hidden="true"></i><span class="dash-refreshing-text">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_refreshing","Refreshing…") ?? "Refreshing…")}</span></span>` : '';
    const filterIndicator = breakdownValue !== 'all'
      ? `<span class="dash-filter-indicator" role="status" title="${escapeHtml(filterText)}"><span>${escapeHtml(filterText)}</span><button type="button" data-clear-schedule-filter aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_clear_filter","Clear filter") ?? "Clear filter")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_clear_filter","Clear filter") ?? "Clear filter")}"><i class="fas fa-xmark"></i></button></span>`
      : '';
    // GP-479: one header for this tab and the project window's Schedule tab (PlatformScheduleHeader). Every
    // control keeps its data attribute, bound below as before.
    const terminology = (key, fallback) => window.Portal?.terminology?.get?.(key, fallback) || fallback;
    if (CALENDAR_VIEWS.includes(viewMode)) { lastCalendarView = viewMode; calendarRangeSeen = true; }
    // The view switch is Scheduling's sub-tabs (GP-638), in the person's order; it is drawn with more than one.
    const surfaces = scheduleSurfaceItems().filter((item) => scheduleSurfaceShown(item.id)).map((item) => ({
      id:item.id === 'appointment_schedule' ? 'routing' : item.id,
      label:item.title,
      icon:item.icon,
      active:scheduleSurfaceOf(viewMode) === item.id,
      attrs:`data-dash-view="${escapeHtml(item.id === 'calendar' ? lastCalendarView : item.id)}"`
    }));
    // Standing alone from its pin, the view is titled with its name (Routing's title already starts with it).
    const alone = standaloneScheduleSurface();
    const aloneItem = alone ? scheduleSurfaceItems().find((item) => item.id === alone) : null;
    const shownTitle = visibleTitle();
    const headerHtml = window.PlatformScheduleHeader?.html?.({
      className:'dash-toolbar',
      attributes:'data-app-header',
      ...(aloneItem ? { icon:aloneItem.icon } : {}),
      title:aloneItem && !shownTitle.startsWith(aloneItem.title) ? `${aloneItem.title} · ${shownTitle}` : shownTitle,
      titleClass:'dash-title',
      statusHtml:`${viewOnlyNote}${filterIndicator}${refreshingNote}`,
      headingHtml:viewMode === 'gantt' ? ganttZoomControlHtml() : '',
      nav:{ prev:'data-dash-nav="-1"', today:'data-dash-today', next:'data-dash-nav="1"' },
      views:(calendarShown ? [
        ['day', terminology('scheduling.day_view', 'Day'), 'D'],
        ['4day', terminology('scheduling.four_day_view', '4 Day'), '4D'],
        ['week', terminology('scheduling.week_view', 'Week'), 'W'],
        ['month', terminology('scheduling.month_view', 'Month'), 'M']
      ] : []).map(([id, label, short]) => ({ id, label, short, active:viewMode === id, attrs:`data-dash-view="${id}"` })),
      extraHtml:viewMode === 'gantt' ? ganttOptionsMenuHtml() : viewMode !== 'appointment_schedule' ? displayButtons : '',
      surfaces,
      filters:{
        key:'scheduling-show',
        label:globalThis.PlatformLanguage?.text("scheduling","m_6290719711de40","Show") ?? "Show",
        title:globalThis.PlatformLanguage?.text("scheduling","m_92e47dd97f2a57","Schedules to show") ?? "Schedules to show",
        sections:[
          { title:globalThis.PlatformLanguage?.text("scheduling","m_570d421382fbed","Departments") ?? "Departments", items:departmentFilterItems(), html:departmentGroupButtonsHtml() },
          { title:(globalThis.PlatformLanguage?.text("scheduling","m_4b99865b7d9e8d","Appointment types") ?? "Appointment types"), items:appointmentTypeFilterItems() },
          { items:scheduleLayerToggles() }
        ].filter((section) => section.items.length)
      },
      newEvent:appointmentButton ? { attrs:`data-new-appointment${setupPending ? ' data-setup-pending' : ''}`, title:setupPending ? appointmentSetupText() : '', html:setupPending ? appointmentSetupTagHtml() : '' } : null,
      column:!crewMode ? { open:!schedulingRailFolded(), count:schedulingRailCount(), attrs:'data-rail-toggle' } : null,
      settings:canOpenSchedulingSettings() ? { label:settingsLabel, attrs:'data-schedule-settings' } : null
    }) || '';
    return `${String(mobileToolbarMarkup)}${headerHtml}`;
  }
  /* The day's own window (libraries/day-view, docs/architecture/dashboards.md "The day window"): the day as a
   * dashboard of widgets (everything on it by time, who's on, its numbers), opened from a day's button in every
   * calendar view and from a month's date number. Its route is day=YYYY-MM-DD, as the day list's was; the list
   * (openDayListModal) is what shows if the window cannot load. */
  const DAY_VIEW_FILES = ['/libraries/platform-dashboard/dashboard.js?v=20261227-gp743b', '/libraries/day-view/day-view.js?v=20261221-pw'];
  const dayViewSubscribers = new Set();
  let dayViewNotify = 0;
  function notifyDayView(){
    if (!dayViewSubscribers.size || dayViewNotify) return;
    dayViewNotify = requestAnimationFrame(() => { dayViewNotify = 0; dayViewSubscribers.forEach((fn) => { try { fn(); } catch (_) {} }); });
  }
  function dayEventsOn(day){
    const dayStart = startOfDay(day);
    const dayEnd = addDays(dayStart, 1);
    const touchesDay = (event) => {
      const start = eventStart(event);
      if (!start || !eventIsScheduled(event)) return false;
      const end = eventEnd(event) || start;
      return start < dayEnd && (end > dayStart || (end.getTime() === start.getTime() && start >= dayStart));
    };
    const vehicleBookings = showProductionSchedule
      ? floatingEvents.filter((event) => isVehicleBooking(event) && !['cancelled', 'canceled'].includes(clean(event.status).toLowerCase())).map(decorateFloatingEvent)
      : [];
    return [...eventCalendarItems(), ...vehicleBookings].filter(touchesDay);
  }
  function dayItemFor(event, day){
    const dayStart = startOfDay(day);
    const dayEnd = addDays(dayStart, 1);
    const start = eventStart(event);
    const end = eventEnd(event) || start;
    const allDay = event.all_day === true || clean(event.schedule_granularity) === 'date' || start < dayStart || end > dayEnd;
    const time = event.all_day === true || clean(event.schedule_granularity) === 'date'
      ? (globalThis.PlatformLanguage?.text("scheduling","m_42b02bf1587e27","All day") ?? "All day")
      : start < dayStart && end > dayEnd ? (globalThis.PlatformLanguage?.text("scheduling","m_all_day_continues","All day (continues)") ?? "All day (continues)")
      : start < dayStart ? `${(globalThis.PlatformLanguage?.text("scheduling","m_until","Until") ?? "Until")} ${fmtTime(end)}`
      : end > dayEnd ? `${fmtTime(start)} ${(globalThis.PlatformLanguage?.text("scheduling","m_onward","onward") ?? "onward")}`
      : `${fmtTime(start)} – ${fmtTime(end)}`;
    const project = event.project_id ? eventProject(event) : {};
    const meta = isVehicleBooking(event)
      ? eventEquipRefs(event).map((ref) => clean(ref.name || equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name)).filter((name) => name && name !== clean(event.title))
      : [project?.id ? projectTitle(project, event) : '', event.assignee_label || (currentAssignmentId(event) ? assignedLabel(event) : '')].map(clean).filter((value) => value && value !== 'Assign later' && !(value === 'Unassigned' && !event.assignee_label));
    const category = isVehicleBooking(event) ? 'other' : calendarEventCategory(event);
    return {
      id: String(event.id || ''),
      title: clean(event.title) || eventTypeMeta(eventTypeId(event)).title,
      start, end, allDay, time, meta: meta.join(' · '),
      color: clean(event.color) || ({ sales:'#16a34a', production:'#d97706' }[category] || '#64748b'),
      event
    };
  }
  function dayViewHost(){
    return {
      items: (date) => { const day = new Date(`${date}T12:00:00`); return dayEventsOn(day).map((event) => dayItemFor(event, day)); },
      openItem: (item) => {
        const dayKey = activeDayModal?.day || '';
        closeDayView({ skipFocusReturn:true });
        window.PlatformUI?.hideTooltip?.();
        openPlacedCalendarEvent(item.event, { element:editorAnchorFor(item.event.id), fromDayList:dayKey });
      },
      statChoices: () => statDefs(),
      stats: (date) => {
        const start = startOfDay(new Date(`${date}T12:00:00`));
        const values = statsFor(start, addDays(start, 1));
        return { defs: statDefs(), format: (id) => statValueText({ id }, values) };
      },
      subscribe: (fn) => { dayViewSubscribers.add(fn); return () => dayViewSubscribers.delete(fn); }
    };
  }
  function closeDayView(closeOptions = {}){
    const view = activeDayModal;
    if (!view) return;
    activeDayModal = null;
    view.view?.close?.({ quiet:true });
    if (!closeOptions.skipFocusReturn) {
      pendingDayNumberFocus = view.day;
      focusPendingDayNumber();
      setTimeout(() => { pendingDayNumberFocus = ''; }, 1500);
    }
    if (!closeOptions.fromRoute && !window.Portal?.navigation?.applying) {
      window.Portal?.navigation?.backOrClose?.(['day'], { day:null }, { source:'schedule-day-close' });
    }
  }
  function openDayModal(dayIso, options = {}){
    const day = new Date(dayIso);
    if (!Number.isFinite(day.getTime())) return;
    const dayKey = routeDate(day);
    if (activeDayModal?.day === dayKey && (activeDayModal.pending || activeDayModal.element?.isConnected)) return;
    activeDayModal?.close?.({ fromRoute:true });
    const opener = options.opener || null;
    const handle = { day:dayKey, pending:true, element:null, view:null, close:(closeOptions = {}) => { if (activeDayModal === handle) closeDayView(closeOptions); else handle.view?.close?.({ quiet:true }); } };
    activeDayModal = handle;
    if (!options.fromRoute) syncScheduleRoute({ day:dayKey }, { history:'push', source:'schedule-day-open', ownedKeys:['day'] });
    // The window's files load the first time a day is opened (lazy-apps.md: the runtime's one loader).
    const ready = window.FirstMateDayView?.open ? Promise.resolve() : (window.FirstMateEmbeddableApps?.ensureFiles?.(DAY_VIEW_FILES) || Promise.reject(new Error('unavailable')));
    Promise.resolve(ready).catch(() => null).then(() => window.FirstMateDayView?.open?.({
      orgId: orgId(),
      date: dayKey,
      host: dayViewHost(),
      opener,
      onClose: () => { if (activeDayModal === handle) closeDayView({ skipFocusReturn:!!opener }); },
      onDate: (date) => {
        handle.day = date;
        syncScheduleRoute({ day:date }, { history:'replace', source:'schedule-day-open', ownedKeys:['day'] });
      }
    })).then((view) => {
      handle.pending = false;
      if (activeDayModal !== handle) { view?.close?.({ quiet:true }); return; }
      if (!view) { activeDayModal = null; openDayListModal(dayIso, { ...options, fromRoute:true }); return; }
      handle.view = view;
      handle.element = view.element;
    });
  }
  function openDayListModal(dayIso, options = {}){
    const day = new Date(dayIso);
    if (!Number.isFinite(day.getTime())) return;
    const dayKey = routeDate(day);
    if (activeDayModal?.day === dayKey && activeDayModal.element?.isConnected) return;
    activeDayModal?.close?.({ fromRoute:true });
    // Everything on the calendar that touches this day: timed and all-day
    // items, multi-day items passing through it, and company calendar items.
    const dayStart = startOfDay(day);
    const dayEnd = addDays(dayStart, 1);
    const touchesDay = (event) => {
      const start = eventStart(event);
      if (!start || !eventIsScheduled(event)) return false;
      const end = eventEnd(event) || start;
      return start < dayEnd && (end > dayStart || (end.getTime() === start.getTime() && start >= dayStart));
    };
    // Vehicle bookings live only in Routing's vehicle lanes, but they are
    // part of the day too.
    const vehicleBookings = showProductionSchedule
      ? floatingEvents.filter((event) => isVehicleBooking(event) && !['cancelled', 'canceled'].includes(clean(event.status).toLowerCase())).map(decorateFloatingEvent)
      : [];
    const dayEvents = [...eventCalendarItems(), ...vehicleBookings]
      .filter(touchesDay)
      .sort((a, b) => {
        const allDayA = a.all_day === true || clean(a.schedule_granularity) === 'date' || eventStart(a) < dayStart;
        const allDayB = b.all_day === true || clean(b.schedule_granularity) === 'date' || eventStart(b) < dayStart;
        if (allDayA !== allDayB) return allDayA ? -1 : 1;
        return (eventStart(a)?.getTime() || 0) - (eventStart(b)?.getTime() || 0);
      });
    const itemTime = (event) => {
      const start = eventStart(event);
      const end = eventEnd(event) || start;
      if (event.all_day === true || clean(event.schedule_granularity) === 'date') return (globalThis.PlatformLanguage?.text("scheduling","m_42b02bf1587e27","All day") ?? "All day");
      if (start < dayStart && end > dayEnd) return 'All day (continues)';
      if (start < dayStart) return `Until ${fmtTime(end)}`;
      if (end > dayEnd) return `${fmtTime(start)} onward`;
      return `${fmtTime(start)} – ${fmtTime(end)}`;
    };
    const itemRow = (event) => {
      const project = event.project_id ? eventProject(event) : {};
      const vehicleCrew = isVehicleBooking(event) ? (clean(event.vehicle_crew_name) || clean(workforceResources.find((resource) => clean(resource.id) === clean(event.vehicle_crew_id))?.name)) : '';
      const meta = isVehicleBooking(event)
        // The title already names the vehicle: the meta line adds the crew.
        ? [eventEquipRefs(event).map((ref) => clean(ref.name || equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name)).filter((name) => name && name !== clean(event.title)).join(', '), vehicleCrew ? `Booked for ${vehicleCrew}` : ''].filter(Boolean)
        : [project?.id ? projectTitle(project, event) : '', event.assignee_label || (currentAssignmentId(event) ? assignedLabel(event) : '')].map(clean).filter((value) => value && value !== 'Assign later' && !(value === 'Unassigned' && !event.assignee_label));
      const kind = isEquipmentWindowEvent(event) ? eventTypeMeta(eventTypeId(event) || eventKind(event)).label : calendarEventCategory(event) === 'sales' ? eventTypeMeta(eventKind(event) === 'sales_follow_up' ? 'sales_follow_up' : 'sales_appointment').label : isMaterialEvent(event) ? eventTypeMeta('delivery').label : isProductionEvent(event) ? eventTypeMeta(eventTypeId(event) || 'project_work').label : eventTypeMeta(eventTypeId(event)).label;
      return `<button type="button" class="dash-list-event" data-day-event-id="${escapeHtml(event.id)}"><span class="dash-list-time">${escapeHtml(itemTime(event))}</span><span><span class="dash-list-title">${escapeHtml(clean(event.title) || eventTypeMeta(eventTypeId(event)).title)}</span><span class="dash-list-meta">${escapeHtml(meta.join(' · '))}</span></span><span class="dash-stage-pill">${escapeHtml(kind)}</span></button>`;
    };
    const back = document.createElement('div');
    back.className = 'dash-modal-backdrop';
    back.innerHTML = `
      <div class="dash-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(day.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' }))}">
        <div class="dash-modal-head">
          <div><h3>${String(escapeHtml(day.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })))}</h3><div class="dash-sub">${escapeHtml(`${dayEvents.length} scheduled item${dayEvents.length === 1 ? '' : 's'}`)}</div></div>
          <button type="button" class="dash-modal-close" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_close","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="dash-modal-body">
          ${String(topStatsHtmlForDay(day))}
          <div class="dash-day-list">${String(dayEvents.length ? dayEvents.map(itemRow).join('') : `<div class="dash-empty">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_nothing_scheduled_day","Nothing is scheduled on this day.") ?? "Nothing is scheduled on this day.")}</div>`)}</div>
        </div>
      </div>
    `;
    let modalHandle = null;
    // Focus moves into the list and returns to the date that opened it.
    const returnFocusDate = dayKey;
    const close = (closeOptions = {}) => {
      modalHandle?.unregister?.();
      modalHandle = null;
      const hadFocus = back.contains(document.activeElement);
      back.remove();
      if (activeDayModal?.element === back) activeDayModal = null;
      if (!closeOptions.skipFocusReturn && (hadFocus || document.activeElement === document.body)) {
        // Closing may navigate back and redraw the calendar; the redraw
        // (render) puts focus back on this date's number.
        pendingDayNumberFocus = returnFocusDate;
        focusPendingDayNumber();
        setTimeout(() => { pendingDayNumberFocus = ''; }, 1500);
      }
      if (!closeOptions.fromRoute && !window.Portal?.navigation?.applying) {
        window.Portal?.navigation?.backOrClose?.(['day'], { day:null }, { source:'schedule-day-close' });
      }
    };
    back.querySelector('.dash-modal-close')?.addEventListener('click', close);
    back.querySelectorAll('[data-day-event-id]').forEach((node) => node.addEventListener('click', () => {
      const event = dayEvents.find((item) => String(item.id || '') === String(node.dataset.dayEventId || ''));
      if (!event) return;
      // Leaving the list clears day= so the modal doesn't come back. Focus
      // goes into the editor (not back to the date number and its tooltip);
      // closing the editor with Cancel / × / Escape returns to this list.
      close({ skipFocusReturn:true });
      window.PlatformUI?.hideTooltip?.();
      openPlacedCalendarEvent(event, { element:editorAnchorFor(event.id), fromDayList:dayKey });
      requestAnimationFrame(() => {
        const pop = document.querySelector('.dash-event-popover');
        if (!pop || pop.contains(document.activeElement)) return;
        (pop.querySelector('[data-event-title]:not([disabled])') || pop.querySelector('input:not([disabled]),textarea:not([disabled]),select:not([disabled]),button:not([disabled])'))?.focus?.({ preventScroll:true });
        window.PlatformUI?.hideTooltip?.();
      });
    }));
    document.body.appendChild(back);
    activeDayModal = { day:dayKey, element:back, close };
    if (!options.fromRoute) syncScheduleRoute({ day:dayKey }, { history:'push', source:'schedule-day-open', ownedKeys:['day'] });
    modalHandle = window.Portal?.modals?.register?.(back, {
      id: 'schedule-day',
      closeOnEscape: true,
      closeOnBackdrop: true,
      onClose: close
    }) || null;
    back.querySelectorAll('[data-stat-tip]').forEach((node) => {
      node.addEventListener('mouseenter', () => showStatTooltip(node));
      node.addEventListener('mousemove', () => showStatTooltip(node));
      node.addEventListener('mouseleave', hideStatTooltip);
      node.addEventListener('focus', () => showStatTooltip(node));
      node.addEventListener('blur', hideStatTooltip);
    });
    // Keyboard focus stays inside the dialog while it is open.
    back.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const focusable = [...back.querySelectorAll('button:not([disabled]),[href],[tabindex]:not([tabindex="-1"])')].filter((node) => node.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      else if (!back.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
    });
    (back.querySelector('.dash-list-event') || back.querySelector('.dash-modal-close'))?.focus?.({ preventScroll:true });
  }
  let pendingDayNumberFocus = '';
  // { day, eventId } while an editor opened from a day list is open.
  let dayListReturn = null;
  function focusPendingDayNumber(){
    if (!pendingDayNumberFocus || activeDayModal?.element?.isConnected) return;
    const dateNumber = rootEl?.querySelector(`#dashEventCalendarView [data-prs-date="${pendingDayNumberFocus}"] .prs-day-num`);
    if (!dateNumber) return;
    // It becomes its week's Tab stop (month date numbers use a roving stop).
    dateNumber.closest('.prs-month-week')?.querySelectorAll('.prs-day-num[tabindex="0"]').forEach((node) => node.setAttribute('tabindex', '-1'));
    if (dateNumber.hasAttribute('tabindex')) dateNumber.setAttribute('tabindex', '0');
    bind._monthFocusDate = pendingDayNumberFocus;
    dateNumber.focus({ preventScroll:true });
  }
  function topStatsHtmlForDay(day){
    if (!SHOW_CALENDAR_STATS) return '';
    const start = startOfDay(day);
    const end = addDays(day, 1);
    const stats = statsFor(start, end);
    const defs = statDefs();
    return `<div class="dash-stats" style="grid-template-columns:repeat(${Math.max(1, defs.length)},minmax(100px,1fr));">${defs.map((stat) => `
      <div class="dash-stat" data-stat-tip="${escapeHtml(stat.label || stat.id)}" data-stat-id="${escapeHtml(stat.id)}" data-stat-start="${start.toISOString()}" data-stat-end="${end.toISOString()}" tabindex="0"><i class="fas ${escapeHtml(stat.icon || 'fa-chart-simple')}"></i><div><small>${escapeHtml(stat.label || stat.id)}</small><strong>${statValueHtml(stat, stats)}</strong></div></div>
    `).join('')}</div>`;
  }
  function showStatTooltip(target){
    const text = String(target?.dataset?.statTip || '').trim();
    if (!text) return;
    const statId = String(target?.dataset?.statId || '').trim();
    const stat = statDefs().find((entry) => entry.id === statId) || { id: statId, label: text };
    const start = new Date(target?.dataset?.statStart || '');
    const end = new Date(target?.dataset?.statEnd || '');
    const html = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())
      ? statTipHtml(stat, start, end)
      : escapeHtml(text);
    window.PlatformUI?.showTooltip?.(target, { html });
  }
  function hideStatTooltip(){
    window.PlatformUI?.hideTooltip?.();
  }
  /* GP-400: a background patch binds only the nodes it inserted; bind(null)
   * after a render binds the whole app. A scope node is matched itself too. */
  function bindingScope(nodes){
    if (!nodes) return { scopes:[rootEl], one:(selector) => rootEl.querySelector(selector), all:(selector) => rootEl.querySelectorAll(selector) };
    const all = (selector) => nodes.flatMap((node) => [...(node.matches?.(selector) ? [node] : []), ...(node.querySelectorAll?.(selector) || [])]);
    return { scopes:nodes, one:(selector) => all(selector)[0] || null, all };
  }
  function bind(scopes = null){
    const bound = bindingScope(scopes);
    bound.one('[data-rail-toggle]')?.addEventListener('click', () => toggleSchedulingRail());
    const mobileDepartments=rootEl.querySelector('.dash-mobile-popover.schedules');
    if(mobileDepartments)mobileDepartments.innerHTML=departmentFiltersHtml()+scheduleLayerChipsHtml();
    bound.all('[data-appointment-department]').forEach(button=>button.onclick=()=>{
      toggleScheduleParent(`department:${button.dataset.appointmentDepartment}`);
      rememberScheduleVisibility();
      renderWithRowMotion();
    });
    bound.all('[data-schedule-layer]').forEach(button=>button.onclick=()=>toggleScheduleLayer(button.dataset.scheduleLayer));
    bound.all('[data-schedule-type]').forEach(button=>button.onclick=()=>{
      toggleScheduleType(button.dataset.scheduleType,button.dataset.scheduleTypeParent||'');
      renderWithRowMotion();
    });
    bound.all('[data-department-group]').forEach(button=>button.onclick=()=>{
      const members=schedulingDepartments().filter(d=>d.group_id===button.dataset.departmentGroup);const hide=members.every(d=>departmentVisible(d.id));
      members.forEach(d=>{if(d.id==='sales')showSalesSchedule=!hide;else if(d.id==='production')showProductionSchedule=!hide;else if(hide)hiddenAppointmentDepartments.add(d.id);else hiddenAppointmentDepartments.delete(d.id);});rememberShownSchedules();render();
    });
    bound.one('[data-mobile-view-menu]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      mobileViewMenuOpen = !mobileViewMenuOpen;
      mobileMonthMenuOpen = false;
      mobileScheduleMenuOpen = false;
      render();
    });
    bound.one('[data-mobile-month-menu]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      mobileMonthMenuOpen = !mobileMonthMenuOpen;
      if (mobileMonthMenuOpen) {
        mobilePickerYear = anchorDate.getFullYear();
        mobilePickerMonth = anchorDate.getMonth();
      }
      mobileViewMenuOpen = false;
      mobileScheduleMenuOpen = false;
      render();
    });
    bound.one('[data-mobile-schedule-menu]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      mobileScheduleMenuOpen = !mobileScheduleMenuOpen;
      mobileViewMenuOpen = false;
      mobileMonthMenuOpen = false;
      render();
    });
    bound.all('[data-mobile-picker-month]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.stopPropagation();
      mobilePickerMonth = Number(btn.dataset.mobilePickerMonth || 0);
      anchorDate = new Date(mobilePickerYear, mobilePickerMonth, 1);
      expandedMonthDates = [];
      // Picking a month completes the choice; the year list only adjusts it.
      mobileMonthMenuOpen = false;
      syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-month', ownedKeys:['date'] });
      render();
    }));
    bound.all('[data-mobile-picker-year]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.stopPropagation();
      mobilePickerYear = Number(btn.dataset.mobilePickerYear || anchorDate.getFullYear());
      anchorDate = new Date(mobilePickerYear, mobilePickerMonth, 1);
      expandedMonthDates = [];
      syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-month', ownedKeys:['date'] });
      render();
    }));
    // Keyboard: one date number per week is a Tab stop (arrow keys move
    // between dates), so Tab reaches each week's items right after its date
    // instead of passing all seven date numbers first.
    const monthDayNums = [...bound.all('#dashEventCalendarView .prs-month .prs-day-num')];
    const todayKey = routeDate(new Date());
    monthDayNums.forEach((node) => {
      const date = parseRouteDate(node.closest('[data-prs-date]')?.dataset?.prsDate);
      if (!date) return;
      node.setAttribute('role', 'button');
      node.setAttribute('tabindex', '-1');
      node.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("scheduling","m_7b687eb499330d",`Show everything on ${v0}`,{v0}) ?? `Show everything on ${v0}`)(date.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' })));
      node.title = (globalThis.PlatformLanguage?.text("scheduling","m_c13764a781fee4","Show everything on this day") ?? "Show everything on this day");
    });
    bound.all('#dashEventCalendarView .prs-month-week').forEach((week) => {
      const nums = [...week.querySelectorAll('.prs-day-num')];
      const keyOf = (node) => node.closest('[data-prs-date]')?.dataset?.prsDate || '';
      const stop = nums.find((node) => keyOf(node) === bind._monthFocusDate) || nums.find((node) => keyOf(node) === todayKey) || nums[0];
      stop?.setAttribute('tabindex', '0');
    });
    monthDayNums.forEach((node, index) => node.addEventListener('keydown', (event) => {
      const step = { ArrowRight:1, ArrowLeft:-1, ArrowDown:7, ArrowUp:-7 }[event.key];
      if (!step) return;
      const target = monthDayNums[index + step];
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      const week = node.closest('.prs-month-week');
      const targetWeek = target.closest('.prs-month-week');
      if (week === targetWeek) node.setAttribute('tabindex', '-1');
      targetWeek?.querySelectorAll('.prs-day-num[tabindex="0"]').forEach((other) => other.setAttribute('tabindex', '-1'));
      target.setAttribute('tabindex', '0');
      bind._monthFocusDate = target.closest('[data-prs-date]')?.dataset?.prsDate || '';
      target.focus();
    }));
    // Open month/year lists start at the current choice, not January/-12y.
    bound.all('.prs-mobile-month-picker section').forEach((section) => {
      const active = section.querySelector('button.active');
      if (active) section.scrollTop = Math.max(0, active.getBoundingClientRect().top - section.getBoundingClientRect().top + section.scrollTop - section.clientHeight / 2 + active.offsetHeight / 2);
    });
    bound.one('[data-clear-schedule-filter]')?.addEventListener('click', () => {
      breakdownValue = 'all';
      syncScheduleRoute({ scheduleGroup:null, scheduleResource:null }, { history:'replace', source:'schedule-filter', ownedKeys:['scheduleGroup','scheduleResource'] });
      render();
      // The cleared chip is gone: keep keyboard focus in the toolbar.
      rootEl.querySelector('.dash-toolbar [data-dash-today]')?.focus({ preventScroll:true });
    });
    bound.one('[data-mobile-tray-open]')?.addEventListener('click', () => {
      openMobileTray();
      mobileViewMenuOpen = false;
      mobileMonthMenuOpen = false;
      mobileScheduleMenuOpen = false;
      render();
    });
    bound.one('[data-mobile-tray-close]')?.addEventListener('click', () => {
      closeMobileTray();
      render();
    });
    bound.one('[data-mobile-tray-backdrop]')?.addEventListener('click', (event) => {
      if (event.target !== event.currentTarget) return;
      closeMobileTray();
      render();
    });
    bound.all('.dash-mobile-tray [data-schedule-project-id],.dash-mobile-tray [data-production-project-id],.dash-mobile-tray [data-production-bundle-primary],.dash-mobile-tray [data-production-event-id],.dash-mobile-tray [data-material-event-id]').forEach((node) => node.addEventListener('click', () => {
      closeMobileTray();
    }));
    if (bind._mobileControlsDocHandler) document.removeEventListener('pointerdown', bind._mobileControlsDocHandler, true);
    bind._mobileControlsDocHandler = (event) => {
      // The shared mobile toolbar renders prs-* menus; taps inside them must
      // reach their buttons instead of closing and re-rendering first.
      if (!event.target.closest('.dash-mobile-popover,.dash-mobile-control,.prs-mobile-popover,.prs-mobile-control,[data-mobile-tray-open],.dash-mobile-tray')) {
        if (!mobileViewMenuOpen && !mobileMonthMenuOpen && !mobileScheduleMenuOpen && !mobileTrayOpen) return;
        mobileViewMenuOpen = false;
        mobileMonthMenuOpen = false;
        mobileScheduleMenuOpen = false;
        closeMobileTray();
        render();
      }
    };
    document.addEventListener('pointerdown', bind._mobileControlsDocHandler, true);
    bound.all('[data-mobile-routing-pane]').forEach((btn) => btn.addEventListener('click', () => {
      const nextPane = clean(btn.dataset.mobileRoutingPane) || 'sales';
      if (nextPane === mobileRoutingPane) return;
      mobileRoutingPane = nextPane;
      resetScheduleScrollPersistence();
      render();
    }));
    bound.all('[data-routing-travel]').forEach((btn) => btn.addEventListener('click', () => {
      const scope = btn.dataset.routingTravel === 'production' ? 'production' : 'sales';
      if (scope === 'production') {
        productionLiveTravel = !productionLiveTravel;
        persistSchedulePreference({ production_live_travel: productionLiveTravel });
      } else {
        appointmentScheduleLiveTravel = !appointmentScheduleLiveTravel;
        persistSchedulePreference({ live_travel: appointmentScheduleLiveTravel });
      }
      render();
    }));
    bound.all('[data-routing-optimize]').forEach((btn) => btn.addEventListener('click', async () => {
      const scope = btn.dataset.routingOptimize === 'production' ? 'production' : 'sales';
      const eventTypeId = scope === 'production' ? 'project_work' : 'sales_appointment';
      const id = orgId();
      if (!id || btn.disabled) return;
      if (!canEditSchedule()) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_4bf3626be3cad1","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST); return; }
      // Sales auto-route reassigns the day's appointments (including ones
      // already assigned), so it asks first.
      if (scope === 'sales') {
        const ask = window.Portal?.ui?.confirm || window.PlatformUI?.confirm;
        const go = typeof ask === 'function'
          ? await ask(`Reassign the sales appointments on ${routingDateLabel()} to cut travel? Appointments that are already assigned can move to another salesperson.`, { title:(globalThis.PlatformLanguage?.text("scheduling","m_6ec55d8773a9d1","Auto-route sales appointments?") ?? "Auto-route sales appointments?"), okLabel:'Auto-route', cancelLabel:'Cancel', defaultFocus:'cancel' })
          : true;
        if (!go || btn.disabled) return;
      }
      btn.disabled = true;
      const originalHtml = btn.innerHTML;
      const salesOwnersBefore = new Map(allEvents.filter((item) => !isProductionEvent(item) && !isMaterialEvent(item)).map((item) => [String(item.id || ''), clean(currentAssignmentId(item))]));
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Routing…';
      const startsBefore = new Map(allEvents.filter(isProductionEvent).map((item) => [String(item.id || ''), eventStart(item)?.getTime() || 0]));
      try {
        const result = await window.PlatformAPI.routing.optimize(id, {
          event_type_id: eventTypeId,
          date: routingDateValue(),
          apply: true
        });
        let routed = Number(result?.applied_count || 0);
        const unrouted = Array.isArray(result?.unassigned) ? result.unassigned.length : 0;
        const missingAddress = Number(result?.skipped_missing_address_count || result?.skipped_missing_address?.length || 0);
        const travelTotal = Number(result?.total_travel_minutes || 0);
        const cleared = Number(result?.cleared_count || 0);
        const clearedNote = cleared ? ` ${cleared} previously assigned appointment${cleared === 1 ? ' was' : 's were'} moved back to Unassigned.` : '';
        const missingAddressNote = missingAddress ? ` ${missingAddress} project${missingAddress === 1 ? ' was' : 's were'} skipped because ${missingAddress === 1 ? 'it has' : 'they have'} no address.` : '';
        if (scope === 'production' || clean(result?.mode) === 'sequence_only') {
          // Production only re-orders timed single-crew jobs; crews stay put.
          const skipped = Array.isArray(result?.skipped_production) ? result.skipped_production.length : 0;
          const skippedNote = skipped ? ` ${skipped} item${skipped === 1 ? ' was' : 's were'} left as scheduled (all-day, several crews, no crew, or assigned to a person).` : '';
          // Say what actually moved: the server counts every job it sequenced,
          // including ones already in the best order.
          await loadData({ force: true });
          const moved = allEvents.filter((item) => isProductionEvent(item) && startsBefore.has(String(item.id || '')) && startsBefore.get(String(item.id || '')) !== (eventStart(item)?.getTime() || 0));
          const movedNames = moved.slice(0, 3).map((item) => clean(item.title) || 'Job').join(', ') + (moved.length > 3 ? ` +${moved.length - 3} more` : '');
          showToast(
            moved.length ? 'Jobs re-timed by travel' : 'Nothing to reorder',
            `${moved.length ? `${moved.length} job${moved.length === 1 ? '' : 's'} re-timed to cut travel (${movedNames}); crews unchanged.` : (routed ? 'Timed jobs are already in the best order; nothing moved.' : 'No timed single-crew jobs needed reordering.')}${skippedNote}${missingAddressNote}`,
            true
          );
          return;
        }
        // Count what actually changed hands: the server counts every
        // appointment it routed, including ones that kept their salesperson.
        await loadData({ force: true });
        routed = allEvents.filter((item) => salesOwnersBefore.has(String(item.id || '')) && clean(currentAssignmentId(item)) && salesOwnersBefore.get(String(item.id || '')) !== clean(currentAssignmentId(item))).length;
        const overbookedKey = `${scope}:${routingDateValue()}`;
        if (unrouted) routingOverbooked[overbookedKey] = unrouted; else delete routingOverbooked[overbookedKey];
        if (unrouted) {
          showToast(
            (globalThis.PlatformLanguage?.text("scheduling","m_1a3086087f3e32","Auto-route: day is overbooked") ?? "Auto-route: day is overbooked"),
            ((v0,v1,v2,v3,v4,v5) => globalThis.PlatformLanguage?.text("scheduling","m_968883a1455a5e",`${v0} appointment${v1} assigned (${v2} min total travel), but the day is overbooked — ${v3} could not fit anyone's schedule.${v4}${v5}`,{v0,v1,v2,v3,v4,v5}) ?? `${v0} appointment${v1} assigned (${v2} min total travel), but the day is overbooked — ${v3} could not fit anyone's schedule.${v4}${v5}`)(routed,routed === 1 ? '' : 's',travelTotal,unrouted,missingAddressNote,clearedNote).replace(travelTotal > 0 ? '' : ' (0 min total travel)', travelTotal > 0 ? '' : ' (no travel times available)'),
            false
          );
        } else if (!routed && !cleared) {
          showToast((globalThis.PlatformLanguage?.text("scheduling","m_bf4010451a9318","Already routed") ?? "Already routed"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_16a303a7c9343f",`Every appointment on ${v0} already has the salesperson with the least travel; nothing changed.${v1}`,{v0,v1}) ?? `Every appointment on ${v0} already has the salesperson with the least travel; nothing changed.${v1}`)(routingDateLabel(),missingAddressNote), !missingAddress);
        } else {
          showToast(
            missingAddress ? 'Auto-route complete with skipped projects' : 'Auto-route complete',
            ((v0,v1,v2,v3) => globalThis.PlatformLanguage?.text("scheduling","m_bcfe6241b8a874",`${v0} appointment${v1} assigned (${v2} min total travel).${v3}`,{v0,v1,v2,v3}) ?? `${v0} appointment${v1} assigned (${v2} min total travel).${v3}`)(routed,routed === 1 ? '' : 's',travelTotal,missingAddressNote).replace(travelTotal > 0 ? '' : ' (0 min total travel)', travelTotal > 0 ? '' : ' (no travel times available)'),
            !missingAddress
          );
        }
      } catch (error) {
        const message = error?.data?.error === 'routing_no_events'
          ? (scope === 'production'
            ? `No timed single-crew jobs are scheduled on ${routingDateLabel()}, so there is nothing to order. All-day and multi-crew work is never re-routed.`
            : `No ${scope} appointments are scheduled on ${routingDateLabel()}. Use the pane's arrows to move to the day you want to route.`)
          : (error?.message || 'Could not optimize this day.');
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_7e3392260e8172","Auto-route failed") ?? "Auto-route failed"), message, false);
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
    }));
    bound.all('[data-routing-scale]').forEach((btn) => btn.addEventListener('click', () => {
      const scale = btn.dataset.routingScale === 'daily' ? 'daily' : 'hourly';
      if (btn.dataset.routingScaleScope === 'production') productionRoutingScale = scale;
      else salesRoutingScale = scale;
      resetScheduleScrollPersistence();
      render();
    }));
    bound.one('[data-routing-vehicles]')?.addEventListener('click', () => {
      productionVehiclesVisible = !productionVehiclesVisible;
      persistSchedulePreference({ production_vehicles: productionVehiclesVisible });
      if (!productionVehiclesVisible) {
        vehiclePlacementUnitId = '';
        vehiclePlacementDraft = null;
      }
      resetScheduleScrollPersistence();
      render();
    });
    bound.all('[data-vehicle-bank-unit]').forEach((btn) => btn.addEventListener('click', async () => {
      const unitId = clean(btn.dataset.vehicleBankUnit);
      const deselecting = vehiclePlacementUnitId === unitId;
      if (!canEditSchedule()) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_4bf3626be3cad1","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST); return; }
      if (!(await confirmDiscardPendingPlacement())) return;
      if (placementSaveBusy()) return;
      clearPlacementSelection();
      vehiclePlacementUnitId = deselecting ? '' : unitId;
      vehiclePlacementDraft = null;
      // The bank's hover tooltip must not stay behind after the re-render.
      window.PlatformUI?.hideTooltip?.();
      render();
      focusRailControl(railAttrSelector('data-vehicle-bank-unit', unitId));
      // Picking a vehicle brings the crews' vehicle lanes into view (on short
      // screens the Production pane may be scrolled to the people rows).
      if (!deselecting) requestAnimationFrame(() => revealVehicleLanes());
    }));
    bound.all('[data-breakdown-mode]').forEach((btn) => btn.addEventListener('click', () => {
      breakdownMode = btn.dataset.breakdownMode || 'user';
      breakdownValue = 'all';
      filterMenuOpen = false;
      modeMenuOpen = false;
      syncScheduleRoute({ scheduleGroup:breakdownMode, scheduleResource:null }, { history:'replace', source:'schedule-filter' });
      render();
    }));
    bound.one('[data-mode-menu-toggle]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      modeMenuOpen = !modeMenuOpen;
      filterMenuOpen = false;
      render();
    });
    bound.one('[data-filter-menu-toggle]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      filterMenuOpen = !filterMenuOpen;
      modeMenuOpen = false;
      render();
    });
    bound.all('[data-breakdown-value]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.stopPropagation();
      breakdownValue = btn.dataset.breakdownValue || 'all';
      filterMenuOpen = false;
      modeMenuOpen = false;
      syncScheduleRoute({ scheduleResource:breakdownValue === 'all' ? null : breakdownValue }, { history:'replace', source:'schedule-filter' });
      render();
    }));
    bound.all('[data-schedule-settings]').forEach((btn) => btn.addEventListener('click', () => openSchedulingSettings()));
    bindGanttHeaderControls(bound);
    bound.all('[data-dash-view]').forEach((btn) => btn.addEventListener('click', () => {
      const nextView = scheduleViewFromRoute(btn.dataset.dashView || 'week');
      if (!scheduleViewAllowed(nextView)) return;
      const enteringSchedule = viewMode !== 'appointment_schedule' && nextView === 'appointment_schedule';
      viewMode = nextView;
      // Every view (Routing included) keeps the date being looked at.
      if (enteringSchedule) resetScheduleScrollPersistence();
      if (viewMode === 'gantt') pendingGanttScrollDate = { date:anchorDate, fraction:0.25 };
      // Entering Month shows today's week again (a fresh Month view).
      if (nextView === 'month') scrollMonthToToday._key = '';
      scheduleStateTouched = true;
      // The calendar's range is remembered for Calendar (GP-638); a view standing alone from its pin is never
      // remembered as the view Scheduling opens on.
      persistSchedulePreference({ ...(standaloneScheduleSurface() ? {} : { view:viewMode }), ...(CALENDAR_VIEWS.includes(viewMode) ? { calendar_view:viewMode } : {}) });
      mobileViewMenuOpen = false;
      mobileMonthMenuOpen = false;
      mobileScheduleMenuOpen = false;
      syncScheduleRoute({ scheduleView:viewMode, date:routeDate() }, { history:'push', source:'schedule-view', ownedKeys:['scheduleView'] });
      render();
    }));
    bound.all('[data-schedule-type-toggle]').forEach((btn) => btn.addEventListener('click', async () => {
      const next = btn.dataset.scheduleTypeToggle || 'sales';
      // Hiding the type being placed ends the placement: a placed draft is
      // only discarded after confirmation (Keep it leaves the chip on).
      const placing = placementWaitingItem();
      const turningOff = next === 'production' ? showProductionSchedule : next === 'other' ? showOtherSchedule : showSalesSchedule;
      const hidesPlacement = !!placing && turningOff && (next === 'sales' ? placing.kind === 'sales' : next === 'production' ? ['production', 'materials', 'vehicle'].includes(placing.kind) : false);
      if (hidesPlacement && !(await confirmDiscardPendingPlacement())) return;
      if (next === 'production') showProductionSchedule = !showProductionSchedule;
      else if (next === 'other') showOtherSchedule = !showOtherSchedule;
      else showSalesSchedule = !showSalesSchedule;
      scheduleMode = showSalesSchedule ? 'sales' : (showProductionSchedule ? 'production' : 'sales');
      const typesValue = scheduleTypeRouteValue();
      scheduleStateTouched = true;
      // '' = every chip on; 'none' = all off.
      persistSchedulePreference({ types:typesValue || '' });
      appointmentScheduleMenuEventId = '';
      if (hidesPlacement || !placing) {
        clearPlacementSelection();
        vehiclePlacementUnitId = '';
        vehiclePlacementDraft = null;
        if (hidesPlacement) closeEventDraftPopover();
      }
      eventEditorEventId = '';
      // A person/lead-source/city filter is independent of the Show chips: it
      // stays applied (on screen and in the URL) while types are toggled.
      // The phone Schedules menu stays open so several types can be toggled.
      // The URL records exactly which chips are on (and survives reloads);
      // toggling a filter replaces the entry instead of stacking history.
      syncScheduleRoute({ scheduleType:typesValue }, { history:'replace', source:'schedule-type', ownedKeys:['scheduleType'] });
      renderWithRowMotion();
    }));
    bound.all('[data-new-appointment]').forEach(button => button.addEventListener('click', async (event) => {
      if (!canEditSchedule()) return;
      try { await startNewAppointment(event); }
      catch (error) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_5d03d08c601e54","Appointment booking") ?? "Appointment booking"), error.message, false); }
    }));
    bound.all('[data-calendar-display]').forEach((btn) => btn.addEventListener('click', () => {
      calendarDisplayMode = ENABLE_CALENDAR_DISPLAY_SWITCH ? (btn.dataset.calendarDisplay || 'events') : 'events';
      render();
    }));
    bound.all('[data-dash-nav]').forEach((btn) => btn.addEventListener('click', () => nav(Number(btn.dataset.dashNav) || 0)));
    bound.all('[data-dash-today]').forEach((btn) => btn.addEventListener('click', goToToday));
    bound.all('[data-view-only-info]').forEach((btn) => btn.addEventListener('click', () => {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
    }));
    bound.all('[data-schedule-retry]').forEach((btn) => btn.addEventListener('click', () => {
      if (loading) return;
      loadData({ force:true }).catch(() => null);
    }));
    bound.all('[data-event-id]').forEach((node) => node.addEventListener('click', () => {
      const event = events.find((item) => item.id === node.dataset.eventId);
      if (event) openProjectFromEvent(event);
    }));
    bound.scopes.forEach((scope) => bindPlacementBanner(scope));
    // Rail group heads collapse/expand their group.
    bound.all('[data-toggle-group]').forEach((node) => node.addEventListener('click', () => {
      const id = node.dataset.toggleGroup || '';
      if (!id) return;
      collapsedGroups[id] = node.getAttribute('aria-expanded') !== 'false';
      persistRailCollapsed();
      render();
      focusRailControl(railAttrSelector('data-toggle-group', id));
    }));
    /* Selecting a waiting item starts placement mode (banner + previews). The
     * editor is not opened over the calendar: it opens beside the placed
     * draft, or beside the appointment when it already has a time. An unsaved
     * draft is only discarded after confirmation. */
    const beginRailSelection = async () => {
      if (!canEditSchedule()) {
        showToast((globalThis.PlatformLanguage?.text("scheduling","m_4bf3626be3cad1","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST);
        return false;
      }
      // A placement being saved can't be switched away from mid-save.
      if (placementSaveBusy()) return false;
      if (!(await confirmDiscardPendingPlacement())) return false;
      if (placementSaveBusy()) return false;
      closeAssignmentMenu();
      if (!eventEditorEventId) closeEventDraftPopover();
      clearPlacementSelection();
      vehiclePlacementUnitId = '';
      vehiclePlacementDraft = null;
      eventDraftPopoverId = '';
      eventEditorEventId = '';
      eventDraftProjectQuery = '';
      eventCustomerDetailsOpen = false;
      eventEquipmentDetailsOpen = false;
      return true;
    };
    bound.all('[data-schedule-project-id]').forEach((node) => node.addEventListener('click', async () => {
      const event = events.find((item) => String(item.id || '') === String(node.dataset.scheduleEventId || ''));
      if (!event) return;
      const focusSelector = railAttrSelector('data-schedule-event-id', event.id);
      const deselecting = String(appointmentScheduleEventId || '') === String(event.id || '') && selectedPlacementKind() === 'sales';
      if (!(await beginRailSelection())) return;
      if (deselecting) { render(); focusRailControl(focusSelector); return; }
      appointmentScheduleProjectId = String(event.project_id || eventProject(event).id || '');
      appointmentScheduleEventId = String(event.id || '');
      appointmentScheduleDraft = { description: event.description || event.notes || '' };
      // Jump to the appointment's day so the selection is visible.
      const scheduledStart = eventIsScheduled(event) ? eventStart(event) : null;
      if (scheduledStart) anchorDate = startOfDay(scheduledStart) || anchorDate;
      render();
      if (node.closest('.dash-routing-placement-dock')) return;
      focusRailControl(focusSelector);
      if (viewMode === 'appointment_schedule') {
        if (scheduledStart) requestAnimationFrame(() => scrollRoutingToEvent(event.id));
        return;
      }
      // Already dated but unassigned: nothing to place, so open its editor
      // beside it on the calendar to pick a salesperson.
      // (Not on phones: the full-screen editor would cover the calendar and
      // the banner; the chip there can be dragged or tapped instead.)
      if (scheduledStart && viewMode !== 'gantt' && !isMobileScheduleLayout()) {
        setTimeout(() => {
          const anchor = editorAnchorFor(event.id);
          if (anchor) renderEventDraftPopover(anchor);
        }, 0);
      }
    }));
    bound.all('[data-production-project-id]:not([data-production-event-id])').forEach((node) => node.addEventListener('click', async () => {
      const projectId = String(node.dataset.productionProjectId || '');
      const focusSelector = `[data-production-project-id="${window.CSS?.escape ? window.CSS.escape(projectId) : projectId}"]:not([data-production-event-id])`;
      const deselecting = productionScheduleProjectId === projectId && !productionScheduleEventId && selectedPlacementKind() === 'production';
      if (!(await beginRailSelection())) return;
      if (deselecting) { render(); focusRailControl(focusSelector); return; }
      productionScheduleProjectId = projectId;
      productionScheduleEventId = '';
      const project = selectedProductionProject();
      productionScheduleDraft = {
        id: '__production_event_draft',
        event_id: '',
        event_type_default_id: 'project_work',
        type_id: 'project_work',
        title: projectWorkTitle(project || {}),
        project_id: project?.id || productionScheduleProjectId || '',
        project_title: projectTitle(project || {}),
        project_address: projectAddress(project || {}, {}),
        description: ''
      };
      render();
      if (!node.closest('.dash-routing-placement-dock')) focusRailControl(focusSelector);
    }));
    const cancelRailPlacement = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (placementSaveBusy()) return;
      cancelPlacement();
    };
    bound.all('[data-production-bundle-cancel]').forEach((node) => node.addEventListener('click', cancelRailPlacement));
    bound.all('[data-bundle-child-cancel]').forEach((node) => node.addEventListener('click', cancelRailPlacement));
    bound.all('[data-production-bundle-toggle]').forEach((node) => node.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const key = String(node.dataset.productionBundleToggle || '');
      if (!key) return;
      if (collapsedProductionBundles.has(key)) collapsedProductionBundles.delete(key);
      else collapsedProductionBundles.add(key);
      render();
      focusRailControl(railAttrSelector('data-production-bundle-toggle', key));
    }));
    const selectMaterialForPlacement = (event) => {
      materialScheduleProjectId = String(event.project_id || '');
      materialScheduleEventId = String(event.id || '');
      materialScheduleDraft = null;
      productionScheduleDraft = null;
      focusedScheduleEventId = String(event.id || '');
    };
    bound.all('[data-rail-days]').forEach((pill) => pill.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = String(pill.dataset.railDays || '');
      const item = allEvents.find((entry) => String(entry.id || '') === id);
      if (item) window.PlatformScheduleView?.openDayCountMenu?.(pill, railItemDayCount(item), (count) => setRailItemDays(id, count));
    }));
    bound.all('[data-rail-drag]').forEach(bindRailDrag);
    // The click that ends a drag from the rail never toggles the item it started on.
    if (rootEl && !rootEl.__railDragClickGuard) {
      rootEl.__railDragClickGuard = true;
      rootEl.addEventListener('click', (event) => {
        if (Date.now() < railDragClickGuardUntil && event.isTrusted && event.target.closest?.('[data-rail-drag],[data-rail-days]')) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      }, true);
    }
    bound.all('[data-production-bundle-primary]').forEach((node) => node.addEventListener('click', async () => {
      const bundleKey = String(node.dataset.productionBundlePrimary || '');
      const bundle = scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent)).find((item) => item.key === bundleKey);
      if (!bundle?.primary) return;
      const primary = bundle.primary;
      // A lone delivery is placed as a delivery, not as a work bundle.
      const loneDelivery = isMaterialEvent(primary) && !bundle.dependents.length;
      const deselecting = loneDelivery ? materialScheduleEventId === String(primary.id || '') : productionScheduleBundleKey === bundleKey;
      if (!(await beginRailSelection())) return;
      const focusSelector = railAttrSelector('data-production-bundle-primary', bundleKey);
      if (deselecting) { render(); focusRailControl(focusSelector); return; }
      if (loneDelivery) {
        selectMaterialForPlacement(primary);
      } else {
        productionScheduleBundleKey = bundleKey;
        productionScheduleProjectId = String(primary.project_id || bundle.project?.id || '');
        productionScheduleEventId = String(primary.id || '');
        productionScheduleDraft = {
          ...primary,
          id:primary.id,
          event_id:primary.id,
          title:primary.title || projectTitle(bundle.project, primary),
          project_title:projectTitle(bundle.project, primary),
          project_address:projectAddress(bundle.project, primary),
          start:null,
          end:null,
          all_day:true,
          schedule_granularity:'date'
        };
        productionScheduleBundleDrafts = [];
      }
      render();
      if (!node.closest('.dash-routing-placement-dock')) focusRailControl(focusSelector);
    }));
    // Bundle children place by their real kind: work as production work,
    // deliveries as deliveries.
    bound.all('[data-production-bundle-child]').forEach((node) => node.addEventListener('click', async () => {
      const eventId = String(node.dataset.productionBundleChild || '');
      const event = allEvents.find((item) => String(item.id || '') === eventId);
      if (!event) return;
      const deselecting = bundleChildIsSelected(event);
      if (!(await beginRailSelection())) return;
      const focusSelector = railAttrSelector('data-production-bundle-child', eventId);
      if (deselecting) { render(); focusRailControl(focusSelector); return; }
      if (isMaterialEvent(event)) {
        selectMaterialForPlacement(event);
      } else {
        productionScheduleProjectId = String(node.dataset.bundleChildProjectId || event.project_id || '');
        productionScheduleEventId = eventId;
        productionScheduleDraft = {
          id: event.id,
          event_id: event.id,
          event_type_default_id: eventTypeId(event) || 'project_work',
          type_id: eventTypeId(event) || 'project_work',
          title: event.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
          start: null,
          end: null,
          all_day: event.all_day !== false,
          schedule_granularity: event.schedule_granularity || (event.all_day === false ? 'time' : 'date'),
          resource_refs: window.PlatformScheduling?.eventResources?.(event) || []
        };
      }
      render();
      focusRailControl(focusSelector);
    }));
    bound.all('[data-day]').forEach((node) => node.addEventListener('click', () => openDayModal(node.dataset.day)));
    bound.all('[data-stat-tip]').forEach((node) => {
      node.addEventListener('mouseenter', () => showStatTooltip(node));
      node.addEventListener('mousemove', () => showStatTooltip(node));
      node.addEventListener('mouseleave', hideStatTooltip);
      node.addEventListener('focus', () => showStatTooltip(node));
      node.addEventListener('blur', hideStatTooltip);
    });
  }
  /* The app's markup without the calendars, which draw themselves into their
   * mounts (data-patch-opaque) afterwards. */
  function scheduleShellHtml(){
    // Until the first load settles, show loading states instead of an empty
    // calendar and a false "nothing waiting" rail.
    const showLoading = !dataLoaded;
    const loadingText = (globalThis.PlatformLanguage?.htmlText("scheduling","m_loading_schedule","Loading schedule…") ?? "Loading schedule…");
    const loadNotice = scheduleLoadNoticeHtml();
    const firstLoadFailed = showLoading && !!scheduleLoadError;
    const main = firstLoadFailed
      ? loadNotice
      : showLoading
      ? `<div class="dash-loading-state" role="status" aria-live="polite"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${loadingText}</div>`
      : viewMode === 'appointment_schedule'
        ? renderAppointmentSchedule()
        : viewMode === 'gantt'
          ? renderGanttShell()
          : (calendarDisplayMode === 'events' ? renderEventCalendarShell() : viewMode === 'month' ? renderMonth() : viewMode === 'day' ? renderDay() : renderWeek());
    const allTypesHidden = !activeScheduleTypes().length;
    const hiddenHint = allTypesHidden && !showLoading
      ? `<div class="dash-empty-hint" role="status">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_all_types_hidden","Every schedule is hidden. Turn on Sales, Production or Other to see items here.") ?? "Every schedule is hidden. Turn on Sales, Production or Other to see items here.")}</div>`
      : '';
    const railHtml = showLoading
      ? `<div class="dash-groups"><div class="dash-rail-title">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_waiting_title","Waiting to be scheduled") ?? "Waiting to be scheduled")}</div><div class="dash-loading-rail" role="status">${firstLoadFailed ? `<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_schedule_load_error","Couldn't load the schedule") ?? "Couldn't load the schedule")}` : `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${loadingText}`}</div></div>`
      : renderGroups();
    // Calendar views explain an empty grid when every Show chip is off
    // (Routing and Timeline render their own empty messages).
    const calendarHint = ['appointment_schedule', 'gantt'].includes(viewMode) ? '' : hiddenHint;
    // GP-479: the phone's waiting list is the shared bottom sheet (the project window's Schedule tab uses it too).
    const mobileTray = mobileTrayOpen ? (window.PlatformScheduleHeader?.sheetHtml?.({
      closing:mobileTrayClosing,
      className:'dash-mobile-tray',
      title:(globalThis.PlatformLanguage?.text("scheduling","m_e9f71e12236d72","Projects to Schedule") ?? "Projects to Schedule"),
      label:(globalThis.PlatformLanguage?.text("scheduling","m_8f66eeaac51322","Projects to schedule") ?? "Projects to schedule"),
      backdropAttrs:'data-mobile-tray-backdrop',
      closeAttrs:'data-mobile-tray-close',
      body:railHtml
    }) || '') : '';
    // GP-479: a folded column takes no width; it opens again from the header's toggle.
    const railFolded = schedulingRailFolded();
    const railAside = railFolded ? '' : `<aside class="dash-right">${railHtml}</aside>`;
    return `<div class="dash-shell">${toolbarHtml()}<div class="dash-body ${['appointment_schedule','gantt'].includes(viewMode) ? 'schedule-mode' : ''} ${viewMode === 'gantt' ? 'gantt-mode' : ''} ${!['appointment_schedule','gantt'].includes(viewMode) && calendarDisplayMode === 'events' ? 'events-mode' : ''} ${railFolded ? 'rail-folded' : ''}" aria-busy="${showLoading && !firstLoadFailed ? 'true' : 'false'}"><div class="dash-left">${topStatsHtml()}${firstLoadFailed ? '' : loadNotice}${calendarHint}${main}</div>${railAside}</div>${mobileTray}</div>`;
  }
  /* The page's own state for rules outside the app (the compact toast's width): classes on <body>, not
   * body:has(.dash-body), which makes every style recalculation in the document slower (GP-440). */
  function syncDocumentClasses(){
    const body = rootEl?.isConnected ? rootEl.querySelector(':scope > .dash-shell > .dash-body') : null;
    const page = (rootEl?.ownerDocument || document).body;
    page.classList.toggle('dash-open', !!body);
    page.classList.toggle('dash-schedule-mode', !!body?.classList.contains('schedule-mode'));
  }
  /* GP-645: turning Sales, Production or a department off or on in the Timeline or Routing: the rows that go fade and
   * fold away, the rest slide into place and new rows fade in (PlatformScheduleView.animateRowChange). */
  function renderWithRowMotion(){
    const animate = window.PlatformScheduleView?.animateRowChange;
    if (!['gantt', 'appointment_schedule'].includes(viewMode) || typeof animate !== 'function' || !dataLoaded) { render(); return; }
    if (viewMode === 'gantt') { animate(() => rootEl?.querySelector('#dashGanttView'), () => render()); return; }
    // Routing: one pane per schedule (Sales, Production, each department).
    animate(() => rootEl?.querySelector('.dash-schedule-split'), () => render(), {
      units:(split) => split ? { content:split, units:[...split.children].filter((node) => node.dataset.routingPane).map((node) => ({ key:node.dataset.routingPane, node })) } : null
    });
  }
  function render(){
    if (!rootEl) return;
    syncAppWidth();
    if (!ENABLE_CALENDAR_DISPLAY_SWITCH) calendarDisplayMode = 'events';
    const skipScheduleScrollCapture = scheduleScrollResetPending;
    if (viewMode === 'appointment_schedule' && !skipScheduleScrollCapture) captureScheduleScroll();
    events = visibleEvents();
    // Keyboard users keep their place: the control that had focus is found
    // again (by its data attribute) after the markup is rebuilt.
    const focusSelector = scheduleFocusSelector(document.activeElement);
    const showLoading = !dataLoaded;
    const shellHtml = scheduleShellHtml();
    rootEl.innerHTML = shellHtml;
    appliedSchedule = { html:shellHtml, data:loadedScheduleKey, view:scheduleViewKey() };
    syncDocumentClasses();
    watchAppWidth();
    if (!showLoading) {
      if (viewMode === 'appointment_schedule') renderScheduleLibraryView();
      else if (viewMode === 'gantt') {
        renderGanttScheduleView();
        if (pendingGanttScrollDate && ganttControls()?.scrollToTime) {
          const target = pendingGanttScrollDate;
          pendingGanttScrollDate = null;
          ganttControls().scrollToTime(target.date.getTime(), target.fraction);
        }
      }
      else if (calendarDisplayMode === 'events') renderEventCalendarView();
    }
    bind();
    if (skipScheduleScrollCapture) scheduleScrollResetPending = false;
    if (focusSelector) {
      const target = rootEl.querySelector(focusSelector);
      if (target && typeof target.focus === 'function') target.focus({ preventScroll:true });
    }
    focusPendingDayNumber();
  }
  function scheduleFocusSelector(element){
    if (!element || !rootEl?.contains?.(element) || element === document.body) return '';
    if (!element.matches?.('button,[tabindex],a,input,select,textarea')) return '';
    const attribute = [...(element.attributes || [])].find((attr) => attr.name.startsWith('data-') && !attr.name.startsWith('data-prs-') && !attr.name.startsWith('data-psv-'));
    if (!attribute) return '';
    const value = window.CSS?.escape ? window.CSS.escape(attribute.value) : String(attribute.value).replace(/["\\]/g, '\\$&');
    return attribute.value ? `[${attribute.name}="${value}"]` : `[${attribute.name}]`;
  }
  function withTimeout(promise, ms, label){
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`${label || 'Dashboard request'} timed out.`)), ms))
    ]);
  }
  async function settleValue(promise, fallback, label){
    try {
      const value = await withTimeout(promise, 8000, label);
      return value ?? fallback;
    } catch (error) {
      console.warn(label || 'Dashboard request failed', error);
      return fallback;
    }
  }
  /* The schedule itself (projects, company calendar items): a failed or slow
   * request is reported as a failure, never as "no items", so the caller
   * keeps the last good data. A slow server gets a generous wait. */
  async function settleScheduleSource(promise, label, deadline = 0){
    try {
      const value = await withTimeout(promise, deadline ? Math.max(1000, deadline - Date.now()) : 45000, label);
      if (value == null) throw new Error(`${label || 'Schedule request'} returned nothing.`);
      return { ok:true, value };
    } catch (error) {
      console.warn(label || 'Schedule request failed', error);
      return { ok:false, error };
    }
  }
  function scheduleLoadErrorMessage(error){
    const text = `${clean(error?.message)} ${clean(error?.cause?.message)}`;
    if ((typeof navigator !== 'undefined' && navigator.onLine === false) || /failed to fetch|networkerror|load failed/i.test(text)) return (globalThis.PlatformLanguage?.text("scheduling","m_schedule_load_offline","The server could not be reached. Check your connection.") ?? "The server could not be reached. Check your connection.");
    if (/timed out/i.test(text)) return (globalThis.PlatformLanguage?.text("scheduling","m_schedule_load_slow","The server is taking too long to respond.") ?? "The server is taking too long to respond.");
    return (globalThis.PlatformLanguage?.text("scheduling","m_schedule_load_failed","The server could not return the schedule.") ?? "The server could not return the schedule.");
  }
  /* A refresh that fails at once is usually a server restarting, which lasts
   * seconds: it is tried again quietly, and the notice shows only when the
   * tries run out. Offline, a server that never answers, or a notice already
   * on screen says so straight away. */
  const QUIET_REFRESH_TRIES_MS = [3000, 8000, 15000];
  function noteRefreshOutcome(error){
    clearTimeout(quietRefreshTimer);
    if (!error) {
      quietRefreshTries = 0;
      scheduleRefreshFailedAt = 0;
      return;
    }
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (scheduleRefreshFailedAt || offline || /timed out/i.test(clean(error.message)) || quietRefreshTries >= QUIET_REFRESH_TRIES_MS.length) {
      scheduleRefreshFailedAt = Date.now();
      return;
    }
    quietRefreshTimer = setTimeout(() => backgroundScheduleLoad({ whenIdle:true }), QUIET_REFRESH_TRIES_MS[quietRefreshTries++]);
  }
  function scheduleLoadNoticeHtml(){
    const retry = `<button type="button" class="dash-load-retry" data-schedule-retry ${loading ? 'disabled aria-busy="true"' : ''}>${loading ? `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_retrying","Retrying…") ?? "Retrying…")}` : (globalThis.PlatformLanguage?.htmlText("scheduling","m_retry","Retry") ?? "Retry")}</button>`;
    if (!dataLoaded && scheduleLoadError) {
      return `<div class="dash-load-error" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><strong>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_schedule_load_error","Couldn't load the schedule") ?? "Couldn't load the schedule")}</strong><span>${escapeHtml(scheduleLoadError)}</span>${retry}</div>`;
    }
    if (!scheduleRefreshFailedAt) return '';
    const shownAt = lastDataRefreshAt ? fmtTime(new Date(lastDataRefreshAt)) : '';
    return `<div class="dash-refresh-notice" role="status"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(shownAt ? `Couldn't refresh — showing the schedule as of ${shownAt}.` : "Couldn't refresh the schedule.")}</span>${retry}</div>`;
  }
  function storedScheduleFocus(){
    try { return JSON.parse(sessionStorage.getItem('fm:scheduling:focus') || 'null'); } catch (error) { return null; }
  }
  function applyScheduleFocus(payload = pendingScheduleFocus || storedScheduleFocus()){
    const eventId = clean(payload?.event_id || payload?.eventId);
    const projectId = clean(payload?.project_id || payload?.projectId);
    const materialListId = clean(payload?.material_list_id || payload?.materialListId);
    if (!eventId && !projectId && !materialListId) return false;
    let event = eventId ? allEvents.find((item) => String(item.id || '') === eventId) : null;
    if (!event && materialListId) event = allEvents.find((item) => isMaterialEvent(item) && eventMaterialListId(item) === materialListId);
    if (!event && projectId) event = allEvents.find((item) => String(item.project_id || '') === projectId && isMaterialEvent(item));
    if (!event) return false;
    breakdownValue = 'all';
    focusedScheduleEventId = String(event.id || '');
    clearPlacementSelection();
    if (isMaterialEvent(event)) {
      showMaterialSchedule = false;
      showSalesSchedule = false;
      showProductionSchedule = true;
      scheduleMode = 'production';
      materialScheduleProjectId = String(event.project_id || projectId || '');
      materialScheduleEventId = String(event.id || '');
      productionScheduleProjectId = materialScheduleProjectId;
      productionScheduleEventId = materialScheduleEventId;
      productionScheduleDraft = null;
      materialScheduleDraft = null;
    } else if (isProductionEvent(event)) {
      showProductionSchedule = true;
      scheduleMode = 'production';
      productionScheduleProjectId = String(event.project_id || projectId || '');
      productionScheduleEventId = String(event.id || '');
    } else {
      showSalesSchedule = true;
      scheduleMode = 'sales';
      appointmentScheduleProjectId = String(event.project_id || projectId || '');
      appointmentScheduleEventId = String(event.id || '');
    }
    const start = eventStart(event);
    if (start) anchorDate = new Date(start);
    if (!['day','4day','week','month'].includes(viewMode)) viewMode = 'week';
    pendingScheduleFocus = null;
    try { sessionStorage.removeItem('fm:scheduling:focus'); } catch (error) {}
    return true;
  }
  /* A refresh redraws every chip, so one that lands between a press and the
   * drag threshold (the window focus handler fires on that very press when
   * focus was in the project window) would drop the drag. Refreshes wait
   * for the release instead. */
  let schedulePointerPressedAt = 0;
  let loadAfterRelease = false;
  let renderAfterRelease = false;
  let patchAfterRelease = false;
  function schedulePointerHeld(){
    return !!schedulePointerPressedAt && Date.now() - schedulePointerPressedAt < 30000;
  }
  document.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && rootEl?.contains?.(event.target)) schedulePointerPressedAt = Date.now();
  }, true);
  const releaseSchedulePointer = () => {
    if (!schedulePointerPressedAt) return;
    schedulePointerPressedAt = 0;
    // After the drag's own pointerup handlers have committed it.
    setTimeout(() => {
      if (schedulePointerHeld()) return;
      if (loadAfterRelease) {
        loadAfterRelease = false;
        renderAfterRelease = false;
        patchAfterRelease = false;
        runQueuedScheduleLoad();
      } else if (renderAfterRelease) {
        renderAfterRelease = false;
        patchAfterRelease = false;
        render();
      } else if (patchAfterRelease) {
        patchAfterRelease = false;
        applyBackgroundSchedule();
      }
    }, 0);
  };
  window.addEventListener('pointerup', releaseSchedulePointer, true);
  window.addEventListener('pointercancel', releaseSchedulePointer, true);
  /* GP-400: background refreshes patch, never redraw
   * (docs/architecture/incremental-refresh.md). The data key is everything a
   * load read, without what changes on every read and means nothing: URL
   * signatures and read times. */
  const SCHEDULE_VOLATILE_KEYS = new Set(['fetched_at', 'loaded_at', 'read_at', 'served_at', 'server_time']);
  function scheduleDataKey(){
    try {
      return JSON.stringify([projects, floatingEvents, users, workforceResources, workforceTerminology, equipmentUnits, equipmentTypes, schedulingConfig, dashboardConfig, branchProjectConfig], (key, value) => {
        if (SCHEDULE_VOLATILE_KEYS.has(key)) return undefined;
        return typeof value === 'string' && /^(https?:)?\/[^\s?]*\?/.test(value) ? value.split('?')[0] : value;
      });
    } catch (error) {
      return `unkeyed:${Date.now()}`;
    }
  }
  // What the calendars show besides the data; a load can move it (a focus request).
  function scheduleViewKey(){
    return [viewMode, calendarDisplayMode, routeDate(anchorDate), scheduleTypeRouteValue(), breakdownMode, breakdownValue, scheduleMode,
      focusedScheduleEventId, isMobileScheduleLayout(), ganttGroupBy, ganttZoomPxPerDay, productionVehiclesVisible,
      appointmentScheduleLiveTravel, productionLiveTravel].join('|');
  }
  // Rows are matched by their id wherever they moved; the calendar mounts by element id.
  function schedulePatchKey(node){
    if (node.id) return `#${node.id}`;
    const ids = [...node.attributes].filter((attribute) => /^data-.+-(id|primary)$/.test(attribute.name)).map((attribute) => `${attribute.name}=${attribute.value}`);
    return ids.length ? ids.join('|') : null;
  }
  // A menu, a placement in progress or a save: the patch waits for it.
  function schedulingInUse(){
    return filterMenuOpen || modeMenuOpen || !!rootEl?.querySelector('details[data-psh-menu="scheduling-timeline-options"][open]') || mobileViewMenuOpen || mobileMonthMenuOpen || mobileScheduleMenuOpen
      || mobileTrayClosing || railMoving || placementSaveInFlight || !!placementWaitingItem();
  }
  /* A background load changes only what changed. Nothing differs: no DOM
   * work at all. Otherwise the app's markup is patched in place (open menus,
   * scroll, hover and focus stay), only inserted nodes are bound, and the
   * calendars draw again (keeping their scroll) only when their data or view
   * changed. */
  function applyBackgroundSchedule(){
    if (!rootEl?.isConnected) return;
    events = visibleEvents();
    const html = scheduleShellHtml();
    const view = scheduleViewKey();
    const surfaceChanged = appliedSchedule.data !== loadedScheduleKey || appliedSchedule.view !== view;
    if (html === appliedSchedule.html && !surfaceChanged) return;
    if (schedulingInUse() || !schedulingSurfaceIdle()) {
      // Patched once the menu, editor or placement is done; off screen, the next read does it.
      if (!schedulingShown()) scheduleRefreshOwed = true;
      else if (!applyBackgroundSchedule.retry) applyBackgroundSchedule.retry = setTimeout(() => {
        applyBackgroundSchedule.retry = null;
        if (!loading) applyBackgroundSchedule();
      }, 1500);
      return;
    }
    const mounts = () => [...rootEl.querySelectorAll('[data-patch-opaque]')];
    const mountsBefore = new Set(mounts());
    const { added } = window.PlatformUI.patchChildren(rootEl, html, { key:schedulePatchKey });
    appliedSchedule = { html, data:loadedScheduleKey, view };
    syncDocumentClasses();
    const redraw = surfaceChanged || mounts().some((mount) => !mountsBefore.has(mount));
    if (redraw) refreshActiveScheduleSurface();
    else if (viewMode === 'appointment_schedule') fitRoutingScheduleHeights();
    const scopes = [...new Set([...added, ...(redraw ? mounts() : [])])];
    const outermost = scopes.filter((node) => !scopes.some((other) => other !== node && other.contains(node)));
    if (outermost.length) bind(outermost);
  }
  function queueScheduleLoad(background){
    loadQueuedBackground = (loadQueued ? loadQueuedBackground : true) && background;
    loadQueued = true;
  }
  function runQueuedScheduleLoad(){
    const background = loadQueuedBackground;
    loadQueued = false;
    loadQueuedBackground = true;
    loadData({ background }).catch(() => null);
  }
  /* `background`: a refresh nobody asked for (focus, the timer, another
   * app's fm:* event). It shows no loading state and patches what changed
   * (applyBackgroundSchedule) instead of drawing the app again. */
  /* Crew mode reads the person's own assigned work from /crew/me/projects (the server checks crew.schedule.view and
   * returns only their, or their group's, work events) as projects the calendar draws like any other. */
  async function crewAssignedProjects(id){
    if (typeof window.CrewAPI?.me?.projects !== 'function') throw new Error('The crew schedule is unavailable.');
    const result = await window.CrewAPI.me.projects(id, { limit:1000 });
    if (!Array.isArray(result?.projects)) throw new Error('Your schedule could not be read.');
    return result.projects.map((row) => {
      const project = row.project && typeof row.project === 'object' ? row.project : {};
      return window.PlatformScheduling.normalizeProject({
        ...project,
        id:clean(project.id || row.project_id || row.id),
        contacts:Array.isArray(row.contacts) ? row.contacts : [],
        events:Array.isArray(row.assigned_events) ? row.assigned_events : []
      }, schedulingConfig);
    }).filter((project) => project.id);
  }
  async function loadData({ force = false, background = false } = {}){
    if (!rootEl) return;
    if (loading) {
      queueScheduleLoad(background);
      return;
    }
    if (!force && schedulePointerHeld()) {
      queueScheduleLoad(background);
      loadAfterRelease = true;
      return;
    }
    if (!force && lastLoadFailedAt && Date.now() - lastLoadFailedAt < 1500) {
      queueScheduleLoad(background);
      if (!loadTimer) {
        loadTimer = setTimeout(() => {
          loadTimer = null;
          if (loadQueued) runQueuedScheduleLoad();
        }, 1500);
      }
      return;
    }
    // Until something is on screen there is nothing to patch.
    const patchOnly = background && dataLoaded && !!appliedSchedule.html;
    const Scheduling = window.PlatformScheduling;
    const Dashboard = window.PlatformAPI?.dashboard;
    const id = orgId();
    if (!Scheduling || !Dashboard || !id) return;
    // Who is on each event and its warnings are read again for what this load shows.
    window.PlatformScheduleView?.roster?.configure?.({ orgId:id });
    window.PlatformScheduleView?.roster?.invalidate?.();
    loadQueued = false;
    loadQueuedBackground = true;
    loading = true;
    if (!patchOnly) render();
    try {
      // Every source is requested at once (the ones that need the scheduling
      // config right after it) under one deadline, so a slow server reports
      // "Couldn't refresh" after one wait, not the sum of them.
      const scheduleDeadline = Date.now() + 45000;
      // Same failure contract as projects: a failed list rejects, it never
      // reads as "no company items".
      // Crew mode: company calendar items are not anyone's assigned work.
      const floatingPromise = settleScheduleSource(
        crewMode ? Promise.resolve([]) : typeof Scheduling.listCalendarEvents === 'function'
          ? Promise.resolve().then(() => Scheduling.listCalendarEvents(id, { branch_id: branchId(), branchId: branchId() }))
          : (window.PlatformAPI?.calendarEvents?.list ? window.PlatformAPI.calendarEvents.list(id, { branch_id: branchId(), branchId: branchId() }) : Promise.resolve([])),
        'Dashboard floating events',
        scheduleDeadline
      );
      const [loadedSchedulingConfig, confirmationSettings, loadedDashboardConfig, loadedProjectConfig] = await Promise.all([
        settleValue(
          // Crew only read the configuration (seeding its defaults is the office's), without the workforce directory.
          Scheduling.loadBranchConfig(id, branchId(), crewMode ? { departments:false } : { ensureDefaults: true }),
          schedulingConfig || {},
          'Dashboard scheduling config'
        ),
        // Confirmation settings drive both the visibility gate and the editor
        // defaults; a failure here just leaves the feature invisible.
        !crewMode && window.PlatformAPI?.appointments?.settings && Scheduling.setConfirmationSettings
          ? settleValue(
            Promise.resolve().then(() => window.PlatformAPI.appointments.settings(id, branchId())).then((result) => result?.settings || {}),
            Scheduling.confirmationSettings?.() || {},
            'Appointment confirmation settings'
          )
          : Promise.resolve(null),
        crewMode ? Promise.resolve(dashboardConfig || Dashboard.normalizeConfig?.({}) || {}) : settleValue(
          Dashboard.loadConfig(id, branchId(), { ensureDefaults: true }),
          dashboardConfig || Dashboard.normalizeConfig?.({}) || {},
          'Dashboard config'
        ),
        settleValue(
          window.Portal?.branchModules?.get
            ? window.Portal.branchModules.get('project_configuration')
            : window.PlatformAPI?.branchModules?.get?.(id, branchId(), 'project_configuration'),
          branchProjectConfig,
          'Scheduling project title configuration'
        )
      ]);
      schedulingConfig = loadedSchedulingConfig;
      if (!crewMode) {
        void loadAppointmentSetupStatus();
        void loadAppointmentTypes();
        void loadSalesTeam();
      }
      if (confirmationSettings) Scheduling.setConfirmationSettings(confirmationSettings);
      dashboardConfig = loadedDashboardConfig;
      branchProjectConfig = normalizeProjectConfig(loadedProjectConfig?.data || loadedProjectConfig || {});
      // The org user directory is an admin list; sessions without user-admin
      // permission read people from the assignable-resources list below
      // instead of triggering a 403 on every load.
      const canListUsers = !crewMode && sessionHasPermission('manage_company_users|manage_company_user_permissions|manage_users|manage_sales_users');
      const usersPromise = canListUsers ? settleValue(
        Scheduling.listUsers(id, schedulingConfig),
        users,
        'Dashboard users'
      ) : Promise.resolve([]);
      const projectsPromise = settleScheduleSource(
        Promise.resolve().then(() => crewMode ? crewAssignedProjects(id) : Scheduling.listProjects(id, schedulingConfig)).then(async (value) => {
          if (!Array.isArray(value)) throw new Error('Projects could not be read.');
          // The list helper rejects on failure (ScheduleSourceError). An older
          // helper turned a failure into "no projects": confirm an empty list
          // before showing an empty schedule.
          if (!value.length && typeof Scheduling.isScheduleSourceError !== 'function' && window.PlatformAPI?.projects?.list) {
            const check = await window.PlatformAPI.projects.list(id);
            const docs = check?.documents || check?.projects || check;
            if (!Array.isArray(docs) || docs.length) throw new Error('Projects could not be read.');
          }
          return value;
        }),
        'Dashboard projects',
        scheduleDeadline
      );
      // Schedule editors may read equipment types and the conflict mode too,
      // so reserved/down units are flagged before saving instead of by a 409.
      const canReadEquipment = !crewMode && sessionHasPermission('equipment.view|equipment.manage|equipment.service|manage_company_settings|manage_schedule');
      const [loadedUsers, projectsResult, loadedWorkforce, loadedWorkforceConfiguration, loadedEquipmentTypes, equipmentSettings, floatingResult] = await Promise.all([
        usersPromise,
        projectsPromise,
        // Crew mode has no workforce directory: names come from each item's own assignee refs.
        crewMode ? Promise.resolve({ resources:workforceResources, equipment_units:equipmentUnits }) : settleValue(
          window.PlatformAPI?.workforce?.assignableResources ? window.PlatformAPI.workforce.assignableResources(id, branchId()) : Promise.resolve({ resources:[] }),
          { resources:workforceResources, equipment_units:equipmentUnits },
          'Dashboard work resources'
        ),
        crewMode ? Promise.resolve({ configuration:{ terminology:workforceTerminology } }) : settleValue(
          window.PlatformAPI?.workforce?.configuration ? window.PlatformAPI.workforce.configuration(id, branchId()) : Promise.resolve({ configuration:{} }),
          { configuration:{ terminology:workforceTerminology } },
          'Dashboard workforce terminology'
        ),
        settleValue(
          equipmentSchedulingOn() && canReadEquipment && window.EquipmentAPI?.types ? window.EquipmentAPI.types(id) : Promise.resolve({ types:[] }),
          { types:equipmentTypes },
          'Dashboard equipment types'
        ),
        equipmentSchedulingOn() && canReadEquipment && !equipmentConflictMode && window.EquipmentAPI?.settings
          ? settleValue(window.EquipmentAPI.settings(id), null, 'Equipment settings')
          : Promise.resolve(null),
        floatingPromise
      ]);
      if (equipmentSettings) equipmentConflictMode = clean(equipmentSettings?.settings?.conflict_mode || equipmentSettings?.conflict_mode) || '';
      const loadedFloatingEvents = floatingResult.ok ? floatingResult.value : null;
      users = Array.isArray(loadedUsers) ? loadedUsers : [];
      if (!users.length && Array.isArray(loadedWorkforce?.users)) {
        users = loadedWorkforce.users
          .map((entry) => entry?.user && typeof entry.user === 'object'
            ? { ...entry.user, id:clean(entry.user.id || entry.id), ...(Array.isArray(entry.role_ids) && !Array.isArray(entry.user.role_ids) ? { role_ids:entry.role_ids } : {}) }
            : { id:clean(entry?.id), name:clean(entry?.name), status:clean(entry?.status), role_ids:Array.isArray(entry?.role_ids) ? entry.role_ids : [] })
          .filter((user) => user.id)
          .map((user) => (Scheduling.normalizeUser ? Scheduling.normalizeUser(user, schedulingConfig) : user));
      }
      // Crew mode reads no people directory: the person's own name labels their own items.
      if (crewMode && !users.length) {
        const me = currentUserDoc();
        const meId = clean(me?.id || me?.user_id);
        if (meId) users = [{ ...me, id:meId, name:clean(me.name || me.display_name || window.__APP?.userName) }];
      }
      const scheduleSourceFailure = !projectsResult.ok ? projectsResult.error : (!floatingResult.ok ? floatingResult.error : null);
      if (scheduleSourceFailure && !dataLoaded) {
        // Nothing good to show yet: an error state with Retry, never an
        // empty calendar that looks like "no work scheduled".
        scheduleLoadError = scheduleLoadErrorMessage(scheduleSourceFailure);
        lastLoadFailedAt = Date.now();
        return;
      }
      if (projectsResult.ok) projects = projectsResult.value;
      scheduleLoadError = '';
      noteRefreshOutcome(scheduleSourceFailure);
      const workforceConfiguration = loadedWorkforceConfiguration?.configuration || loadedWorkforceConfiguration || loadedWorkforce?.configuration || {};
      workforceTerminology = workforceConfiguration?.terminology || workforceTerminology;
      workforceGroupKinds = Array.isArray(workforceConfiguration?.resource_group_kinds)
        ? workforceConfiguration.resource_group_kinds
        : (Array.isArray(loadedWorkforce?.configuration?.resource_group_kinds) ? loadedWorkforce.configuration.resource_group_kinds : workforceGroupKinds);
      workforceResources = normalizeWorkforceResources(loadedWorkforce, workforceGroupKinds);
      equipmentUnits = Array.isArray(loadedWorkforce?.equipment_units) ? loadedWorkforce.equipment_units : [];
      equipmentTypes = Array.isArray(loadedEquipmentTypes?.types) && loadedEquipmentTypes.types.length ? loadedEquipmentTypes.types : equipmentTypes;
      if (!equipmentTypes.length && equipmentUnits.length) {
        // Without equipment-admin access, the unit list still names each type.
        const seenTypes = new Map();
        equipmentUnits.forEach((unit) => {
          const typeId = clean(unit.type_id);
          if (typeId && !seenTypes.has(typeId)) seenTypes.set(typeId, { id:typeId, name:equipmentTypeLabel(unit, null), icon:clean(unit.icon) });
        });
        equipmentTypes = [...seenTypes.values()];
      }
      if (floatingResult.ok) {
        const loadedFloatingList = normalizeFloatingEventList(loadedFloatingEvents);
        floatingEvents = loadedFloatingEvents?.missing && !loadedFloatingList.length ? floatingEvents : loadedFloatingList;
      }
      allEvents = Scheduling.eventsFromProjects(projects, schedulingConfig || {}).sort((a, b) => (eventStart(a)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (eventStart(b)?.getTime() ?? Number.MAX_SAFE_INTEGER));
      events = visibleEvents();
      applyUserSchedulePreferences();
      if (!defaultViewApplied) {
        defaultViewApplied = true;
        const configuredDefault = String(schedulingConfig?.scheduling?.default_view || '').trim();
        if (!routeSpecifiedView && scheduleViewAllowed(configuredDefault)) {
          viewMode = configuredDefault;
        }
      }
      applyScheduleFocus();
      loadedScheduleKey = scheduleDataKey();
      lastLoadFailedAt = scheduleSourceFailure ? Date.now() : 0;
      if (!scheduleSourceFailure) lastDataRefreshAt = Date.now();
    } catch (error) {
      lastLoadFailedAt = Date.now();
      if (!dataLoaded) scheduleLoadError = scheduleLoadErrorMessage(error);
      else noteRefreshOutcome(error);
      // The error state / "Couldn't refresh" notice on screen reports it.
      console.warn('Scheduling load failed', error);
    } finally {
      loading = false;
      if (!scheduleLoadError) dataLoaded = true;
      if (dataLoaded) openQueuedScheduleEvents();
      if (schedulePointerHeld()) {
        if (patchOnly) patchAfterRelease = true;
        else renderAfterRelease = true;
      } else if (patchOnly) applyBackgroundSchedule();
      else render();
      if (pendingRouteDay && dataLoaded) {
        const day = pendingRouteDay;
        pendingRouteDay = '';
        openDayModal(`${day}T12:00:00`, { fromRoute:true });
      }
      if (loadQueued) runQueuedScheduleLoad();
    }
  }
  function mount(el){
    rootEl = el;
    if (!crewMode) {
      // An appointment's editor opened from outside the calendar (the assistant's flows_play) opens here.
      window.FirstMateScheduleEvent = { open:(eventId, options = {}) => openScheduleEventEditor(eventId, options) };
      void eventEditorFlow.load().catch(() => {});
    }
    void loadAppointmentSetupStatus(true);
    syncAppWidth();
    mobileLayout = isMobileScheduleLayout();
    if (mount._placementKeyHandler) document.removeEventListener('keydown', mount._placementKeyHandler);
    mount._placementKeyHandler = (event) => {
      if (viewMode !== 'appointment_schedule' || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const panel = rootEl?.closest?.('.fm-tabpanel');
      if (panel && !panel.classList.contains('active')) return;
      if (event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      const key = String(event.key || '').toLowerCase();
      const redo = key === 'y' || (key === 'z' && event.shiftKey);
      if (key !== 'z' && key !== 'y') return;
      if (redo ? !placementRedoStack.length : !placementUndoStack.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (redo) redoPlacement();
      else undoPlacement();
    };
    document.addEventListener('keydown', mount._placementKeyHandler);
    if (mount._escapeHandler) document.removeEventListener('keydown', mount._escapeHandler);
    // Escape closes the topmost scheduling layer that has no handler of its
    // own: a quick assignee menu, the phone menus, then the phone tray.
    mount._escapeHandler = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const panel = rootEl?.closest?.('.fm-tabpanel');
      if (panel && !panel.classList.contains('active')) return;
      if (document.querySelector('.dash-event-popover') || document.querySelector('fm-date-time-picker') || document.querySelector('.fm-dialog-backdrop')) return;
      if (document.querySelector('.dash-assignee-popover')) {
        closeAssignmentMenu();
      } else if (mobileViewMenuOpen || mobileMonthMenuOpen || mobileScheduleMenuOpen) {
        mobileViewMenuOpen = false;
        mobileMonthMenuOpen = false;
        mobileScheduleMenuOpen = false;
        render();
      } else if (mobileTrayOpen) {
        closeMobileTray();
        render();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', mount._escapeHandler, true);
    if (!rootEl.__dayListBound) {
      // Month view: the date number opens that day's full list (day modal).
      rootEl.__dayListBound = true;
      const dayNumberFrom = (target) => eventCalendarMode() === 'month' && !['appointment_schedule','gantt'].includes(viewMode)
        ? target?.closest?.('#dashEventCalendarView .prs-day-num')
        : null;
      const openFromDayNumber = (event) => {
        const node = dayNumberFrom(event.target);
        const date = node?.closest?.('[data-prs-date]')?.dataset?.prsDate;
        if (!date) return;
        event.preventDefault();
        event.stopPropagation();
        // While placing, the date number is part of the day: a click there
        // places the waiting item on that day (the day list waits).
        const placingItem = placementWaitingItem();
        if (placingItem && placingItem.kind !== 'vehicle' && canEditSchedule() && event.type === 'click' && !placementSaveInFlight) {
          placeOnCalendarCell(node.closest('[data-prs-date]'));
          return;
        }
        openDayModal(`${date}T12:00:00`);
      };
      rootEl.addEventListener('pointerdown', (event) => { if (dayNumberFrom(event.target)) event.stopPropagation(); }, true);
      rootEl.addEventListener('click', openFromDayNumber, true);
      rootEl.addEventListener('keydown', (event) => {
        // An open day list owns the keyboard; Enter behind it never stacks a second one.
        if (activeDayModal?.element?.isConnected) return;
        if (event.key === 'Enter' || event.key === ' ') openFromDayNumber(event);
      }, true);
    }
    const route = window.Portal?.navigation?.read?.() || {};
    let restoredFromPreference = false;
    const prefs = schedulePreferences();
    if (typeof prefs.rail_open === 'boolean' && railChoice === null) railChoice = prefs.rail_open;
    restoreHiddenDepartments(prefs);
    restoreHiddenLayers(prefs);
    restoreHiddenTypes(prefs);
    loadScheduleLayers();
    const routeNamedValue = scheduleViewFromRoute(route.scheduleView);
    routeNamedView = scheduleViewAllowed(routeNamedValue);
    if (routeNamedView) {
      viewMode = routeNamedValue;
      routeSpecifiedView = true;
    } else {
      // No view in the link: reopen the view this person used last.
      const remembered = clean(prefs.view);
      if (scheduleViewAllowed(remembered)) {
        viewMode = remembered;
        routeSpecifiedView = true;
        restoredFromPreference = true;
      } else if (isMobileScheduleLayout()) {
        // Nothing chosen yet: a phone starts on three days.
        viewMode = '4day';
      }
      // A view pinned on its own, or one standing alone from its pin, decides what is shown (GP-638).
      if (!scheduleViewAllowed(viewMode)) {
        viewMode = fallbackScheduleView();
        routeSpecifiedView = true;
      }
    }
    const routeDateValue = parseRouteDate(route.date);
    if (routeDateValue) {
      anchorDate = routeDateValue;
      if (viewMode === 'gantt') pendingGanttScrollDate = { date:routeDateValue, fraction:0 };
    }
    const routeTypes = scheduleTypesFromRoute(route.scheduleType);
    routeNamedTypes = !!routeTypes;
    const rememberedTypes = routeTypes ? null : rememberedScheduleTypes(prefs);
    if (routeTypes) applyScheduleTypes(routeTypes);
    else if (rememberedTypes) {
      applyScheduleTypes(rememberedTypes);
      restoredFromPreference = true;
    }
    // Only known filter kinds apply; an unknown scheduleGroup is ignored.
    breakdownMode = FILTER_TYPES[clean(route.scheduleGroup)] ? clean(route.scheduleGroup) : 'user';
    breakdownValue = !clean(route.scheduleGroup) || FILTER_TYPES[clean(route.scheduleGroup)] ? (clean(route.scheduleResource) || 'all') : 'all';
    pendingRouteDay = parseRouteDate(route.day) ? route.day : '';
    render();
    normalizeScheduleRoute(route);
    if (restoredFromPreference) syncScheduleRoute({ scheduleView:viewMode, date:routeDate(), scheduleType:scheduleTypeRouteValue() }, { history:'replace', source:'schedule-preferences', ownedKeys:['scheduleView','date','scheduleType'] });
    loadData();
  }

  let scheduleLoadBackground = true;
  function scheduleLoad({ background = false } = {}){
    scheduleLoadBackground = (loadTimer ? scheduleLoadBackground : true) && background;
    if (loadTimer) return;
    loadTimer = setTimeout(() => {
      loadTimer = null;
      const backgroundLoad = scheduleLoadBackground;
      scheduleLoadBackground = true;
      loadData({ background:backgroundLoad }).catch(() => null);
    }, 120);
  }
  /* Coming back through the left nav lands on bare ?tab=scheduling: put the
   * view/date/types on screen back into the URL so it matches. */
  function restoreScheduleRouteIfBare(){
    if (!rootEl) return;
    setTimeout(() => {
      const route = window.Portal?.navigation?.read?.() || {};
      if (route.tab !== SCHEDULE_TAB || clean(route.scheduleView)) return;
      syncScheduleRoute({ scheduleView:viewMode, date:routeDate(), scheduleType:scheduleTypeRouteValue() }, { history:'replace', source:'schedule-restore', ownedKeys:['scheduleView','date','scheduleType'] });
    }, 0);
  }
  let tabRegistered = false;
  async function syncSchedulingTab(){
    if (window.Portal?.appFlags?.load) await window.Portal.appFlags.load().catch(() => null);
    // An offered Scheduling page holds its switch off until started; it stays registered so the runtime shows its welcome.
    const offered = (window.Portal?.currentUser?.appEntitlements || []).some?.((app) => app?.id === 'portal.scheduling' && app.offered === true);
    const enabled = offered || (window.Portal?.appFlags?.has ? window.Portal.appFlags.has('platform', 'scheduling') : false);
    if (!enabled) {
      if (tabRegistered) {
        tabRegistered = false;
        window.Portal?.apps?.unregisterPortalApp?.('scheduling');
      }
      return;
    }
    if (!tabRegistered) {
      tabRegistered = true;
      window.Portal.apps.registerPortalApp({ id: 'portal.scheduling', tabId: 'scheduling', title: (globalThis.PlatformLanguage?.text("scheduling","m_4249990706c50e","Scheduling") ?? "Scheduling"), icon: 'fa-calendar-days', order: 18, fullBleed: true, mount, onShow: () => { restoreScheduleRouteIfBare(); loadData({ background:true }); } });
      window.Portal.tabs.renderTabs?.();
    }
  }
  window.Portal?.navigation?.registerHandler?.(crewMode ? 'crew-schedule-route' : 'scheduling-route', {
    priority:crewMode ? 410 : 400,
    immediate:true,
    apply:async (route, context = {}) => {
      if (route.tab !== SCHEDULE_TAB || !rootEl) { rememberScheduleNavDepth(); return; }
      const bareRoute = !['scheduleView', 'date', 'scheduleType', 'day', 'scheduleGroup', 'scheduleResource'].some((key) => clean(route[key]));
      if (bareRoute) {
        // Returning through the left nav (?tab=scheduling): keep what is on
        // screen and put it back in the URL.
        activeDayModal?.close?.({ fromRoute:true });
        // The view on screen may be pinned on its own now (opening Scheduling itself leaves a pinned view): GP-638.
        if (!scheduleViewAllowed(viewMode)) viewMode = fallbackScheduleView();
        setTimeout(() => syncScheduleRoute({ scheduleView:viewMode, date:routeDate(), scheduleType:scheduleTypeRouteValue() }, { history:'replace', source:'schedule-restore', ownedKeys:['scheduleView','date','scheduleType'] }), 0);
        render();
        return;
      }
      const shownBefore = `${viewMode}|${routeDate(shownScheduleDate())}`;
      const routeNamed = scheduleViewFromRoute(route.scheduleView);
      const routeViewValid = ['day','4day','week','month','appointment_schedule','gantt'].includes(routeNamed) && scheduleViewAllowed(routeNamed);
      const routeView = routeViewValid ? routeNamed : (clean(route.scheduleView) ? (scheduleViewAllowed('week') ? 'week' : fallbackScheduleView()) : (scheduleViewAllowed(viewMode) ? viewMode : fallbackScheduleView()));
      const nextRouteDate = parseRouteDate(route.date);
      // Back/Forward with unsaved edits in the editor asks BEFORE the
      // calendar moves; "Keep editing" puts the history back on the range
      // the editor belongs to and nothing else changes.
      if (context?.source === 'popstate' && `${routeView}|${routeDate(nextRouteDate || anchorDate)}` !== shownBefore && !(await confirmRouteLeavesEditor())) return;
      viewMode = routeView;
      if (routeViewValid) routeSpecifiedView = true;
      if (nextRouteDate) {
        // Back/Forward always scroll the Timeline to the entry's date (the
        // anchor alone can't tell whether the Timeline was scrolled since).
        if (viewMode === 'gantt' && (context?.source === 'popstate' || routeDate(nextRouteDate) !== routeDate(anchorDate))) {
          pendingGanttScrollDate = { date:nextRouteDate, fraction:0 };
          ganttRouteSyncHoldUntil = Date.now() + 1200;
        }
        anchorDate = nextRouteDate;
      }
      // An entry without scheduleType shows the remembered chips, exactly as
      // a reload of that entry would.
      applyScheduleTypes(scheduleTypesFromRoute(route.scheduleType) || rememberedScheduleTypes() || SCHEDULE_TYPE_KEYS);
      breakdownMode = FILTER_TYPES[clean(route.scheduleGroup)] ? clean(route.scheduleGroup) : 'user';
      breakdownValue = !clean(route.scheduleGroup) || FILTER_TYPES[clean(route.scheduleGroup)] ? (clean(route.scheduleResource) || 'all') : 'all';
      const day = parseRouteDate(route.day) ? route.day : '';
      if (!day) activeDayModal?.close?.({ fromRoute:true });
      else if (loading) pendingRouteDay = day;
      else openDayModal(`${day}T12:00:00`, { fromRoute:true });
      render();
      rememberScheduleNavDepth();
      normalizeScheduleRoute(route);
      if (`${viewMode}|${routeDate(anchorDate)}` !== shownBefore) settleEditorAfterRouteChange().catch(() => null);
    }
  });
  document.addEventListener('keydown', placementEscapeHandler);
  /* Keep the schedule current without a manual reload: refetch when the tab
   * comes back into view or the window regains focus, and every couple of
   * minutes while it stays open and idle. Never while an editor is open or
   * a drag is running, so in-progress work is not disturbed. */
  function schedulingShown(){
    if (!rootEl?.isConnected || document.hidden) return false;
    const panel = rootEl.closest?.('.fm-tabpanel');
    return !panel || panel.classList.contains('active');
  }
  function schedulingSurfaceIdle(){
    if (!schedulingShown()) return false;
    if (document.querySelector('.dash-event-popover,.dash-assignee-popover,.fm-dialog-backdrop,fm-date-time-picker')) return false;
    if (rootEl.querySelector('.prs-work-chip.dragging,.prs-work-chip.moving,.live-preview')) return false;
    // A first load that failed retries with the same triggers.
    return !loading && (dataLoaded || !!scheduleLoadError);
  }
  /* GP-400: every refresh nobody asked for (focus, the timer, another app's
   * fm:* event) is a background load: it patches what changed and never
   * draws the app again. While Scheduling is not on screen it is owed: the
   * next focus or tick reads it (showing the tab reads anyway). Focus and the
   * timer also wait while an editor is open or a drag runs, as before. */
  function backgroundScheduleLoad({ whenIdle = false } = {}){
    if (!schedulingShown() || (whenIdle && !schedulingSurfaceIdle())) {
      scheduleRefreshOwed = true;
      return;
    }
    scheduleRefreshOwed = false;
    scheduleLoad({ background:true });
  }
  function refreshScheduleIfStale(maxAgeMs = 20000){
    if (!scheduleRefreshOwed && Date.now() - lastDataRefreshAt < maxAgeMs) return;
    backgroundScheduleLoad({ whenIdle:true });
  }
  window.addEventListener('focus', () => refreshScheduleIfStale());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshScheduleIfStale(); });
  // Paused while nobody sees this document (GP-441); shown again, it catches up once.
  if (window.PlatformAttention) window.PlatformAttention.every(30000, () => refreshScheduleIfStale(110000)); else setInterval(() => refreshScheduleIfStale(110000), 30000);
  window.addEventListener('fm:calendar:refresh', () => backgroundScheduleLoad());
  window.addEventListener('fm:dashboard:refresh', () => backgroundScheduleLoad());
  window.addEventListener('fm:projects:refresh', () => backgroundScheduleLoad());
  if (!crewMode) window.addEventListener('fm:project-created', (event) => { linkCreatedProject(event?.detail || {}).catch((error) => console.warn('The new project could not be linked to its event', error)); });
  window.addEventListener('fm:project-config:updated', (event) => {
    branchProjectConfig = normalizeProjectConfig(event?.detail || {});
    if (!dataLoaded || !appliedSchedule.html) return;
    loadedScheduleKey = scheduleDataKey();
    applyBackgroundSchedule();
  });
  window.addEventListener('fm:workforce:updated', () => backgroundScheduleLoad());
  if (!crewMode) {
    window.FirstMateTeamsSetup = () => playTeamsSetup(null);
    document.addEventListener('click', (event) => {
      const button = event.target?.closest?.('[data-event-teams-setup]');
      if (!button) return;
      event.preventDefault(); event.stopPropagation();
      playTeamsSetup(button);
    });
    document.addEventListener('click', (event) => {
      const button = event.target?.closest?.('[data-event-sales-setup]');
      if (!button) return;
      event.preventDefault(); event.stopPropagation();
      playSalesTeamSetup(button);
    });
    window.addEventListener('fm:guides:ended', (event) => { if (event.detail?.id === SALES_TEAM_SETUP_GUIDE) void loadSalesTeam(true); });
  }
  window.addEventListener('fm:organization-connections:updated', () => backgroundScheduleLoad());
  window.addEventListener('resize', () => onLayoutResize());
  function onLayoutResize(){
    const nextMobileLayout = isMobileScheduleLayout();
    if (rootEl && nextMobileLayout !== mobileLayout) {
      mobileLayout = nextMobileLayout;
      mobileViewMenuOpen = false;
      mobileMonthMenuOpen = false;
      mobileScheduleMenuOpen = false;
      mobileTrayOpen = false;
      mobileTrayClosing = false;
      if (mobileTrayCloseTimer) window.clearTimeout(mobileTrayCloseTimer);
      mobileTrayCloseTimer = null;
      render();
    }
    if (viewMode === 'appointment_schedule') requestAnimationFrame(fitRoutingScheduleHeights);
    // A Month view made shorter keeps today's week in view (the reveal
    // leaves the scroll alone when that row already shows).
    if (rootEl && eventCalendarMode() === 'month') {
      clearTimeout(scrollMonthToToday._resizeTimer);
      scrollMonthToToday._resizeTimer = setTimeout(() => {
        const mount = rootEl?.querySelector('#dashEventCalendarView');
        if (!mount || eventCalendarMode() !== 'month') return;
        scrollMonthToToday._key = '';
        scrollMonthToToday(mount);
      }, 250);
    }
  }
  if (crewMode) {
    // The crew tab is registered by crew/app.js (portal.crew_schedule); this instance only draws into it.
    return {
      mount(el){ mount(el); return { destroy(){ if (rootEl === el) rootEl = null; el.innerHTML = ''; } }; },
      onShow(){ restoreScheduleRouteIfBare(); loadData({ background:true }); }
    };
  }
  window.addEventListener('fm:scheduling:focus', (event) => {
    pendingScheduleFocus = event?.detail || storedScheduleFocus();
    if (allEvents.length && applyScheduleFocus(pendingScheduleFocus)) render();
    else scheduleLoad();
  });
  // GP-638: a view pinned or unpinned, or opened from or left for its pin: leave a view that is not offered here now
  // for one that is, and redraw the switch.
  if (!crewMode) window.addEventListener('fm:app-subviews:updated', () => {
    if (!rootEl?.isConnected || window.Portal?.navigation?.read?.()?.tab !== SCHEDULE_TAB) return;
    const before = viewMode;
    if (!scheduleViewAllowed(viewMode)) viewMode = fallbackScheduleView();
    if (viewMode === 'gantt' && before !== 'gantt') pendingGanttScrollDate = { date:anchorDate, fraction:0.25 };
    if (viewMode !== before || standaloneScheduleSurface() === 'calendar') syncScheduleRoute({ scheduleView:viewMode }, { history:'replace', source:'schedule-pins', ownedKeys:['scheduleView'] });
    render();
  });
  window.addEventListener('fm:app-flags:updated', () => syncSchedulingTab().catch(() => null));
  window.addEventListener('fm:capabilities:updated', () => syncSchedulingTab().catch(() => null));
  document.addEventListener('DOMContentLoaded', () => syncSchedulingTab().catch(() => null));
  syncSchedulingTab().catch(() => null);
  return { mount };
  }

  createSchedulingApp();
  // Crew's Schedule tab: one crew instance for the page, made when the tab is first opened.
  let crewSchedulingApp = null;
  let crewSchedulingOpenProject = (project) => window.Portal?.modules?.request?.openProject?.(project, { tab:'crew_overview' });
  window.FirstMateScheduling = {
    mountCrew(root, options = {}){
      if (typeof options.openProject === 'function') crewSchedulingOpenProject = options.openProject;
      crewSchedulingApp ||= createSchedulingApp({ crew:true, openProject:(project) => crewSchedulingOpenProject(project) });
      return crewSchedulingApp.mount(root);
    },
    showCrew(){ crewSchedulingApp?.onShow?.(); }
  };
})();
