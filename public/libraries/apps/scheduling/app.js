/* public/libraries/apps/scheduling/app.js
 * Dashboard tab: calendar plus branch-configurable appointment groups.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  if (!window.Portal) return;
  // The app's stylesheet is in the page (portal/index.php); a page without it gets it with this file, before anything mounts.
  if (!document.querySelector('link[href*="/apps/scheduling/scheduling.css"]')) {
    const here = document.currentScript?.src || new URL('/libraries/apps/scheduling/app.js', location.href).href;
    document.head.append(Object.assign(document.createElement('link'), { rel:'stylesheet', href:`${new URL('scheduling.css', here).href}${new URL(here).search}` }));
  }
  /* GP-564: one calendar, two tabs. The office Scheduling tab is the instance made at the end of this file; Crew's
   * Schedule tab (portal.crew_schedule, crew/app.js) makes its own with { crew:true } through
   * FirstMateScheduling.mountCrew: the same calendar, read-only, showing only the person's own assigned work as
   * /crew/me/projects returns it (the server checks crew.schedule.view and keeps it to their assignments). Crew mode
   * offers no creating, no waiting column or tray, no settings, no schedule filters and no Team or Timeline.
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
  const { escapeHtml } = window.Portal.util;
  const portalShowToast = window.Portal.ui.showToast;
  // Scheduling toasts are compact (as wide as the rail at desktop widths), so
  // one waiting to be dismissed never covers grid cells or the placement
  // banner's Cancel.
  function showToast(title, message, ok = true){
    const options = ok && typeof ok === 'object' ? ok : { tone:ok === false ? 'error' : (ok === true || ok === undefined ? 'success' : ok) };
    return portalShowToast(title, message, { ...options, compact:true });
  }
  const SHOW_CALENDAR_STATS = false;

  let rootEl = null;
  let viewMode = 'week';
  let anchorDate = new Date();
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
  // Team or Timeline on screen: { id, mount, handle } (schedule-views).
  let libraryView = null;
  // The calendar range the Calendar button goes back to from Team or Timeline.
  let lastCalendarView = 'week';
  // GP-354: the app's own width (px), measured from the page, not the window.
  let appWidth = 0;
  let appWidthObserver = null;
  let filterMenuOpen = false;
  let modeMenuOpen = false;
  let appointmentScheduleDraft = null;
  let appointmentScheduleProjectId = '';
  let appointmentScheduleEventId = '';
  let schedulePrefsApplied = false;
  // GP-494: the link named the view / Show chips, or the person changed
  // view, chips or the waiting column since the tab opened; the account copy
  // read after load then leaves them alone.
  let routeNamedView = false;
  let routeNamedTypes = false;
  let scheduleStateTouched = false;
  let routeSpecifiedView = false;
  let defaultViewApplied = false;
  let productionScheduleDraft = null;
  let productionScheduleBundleKey = '';
  let productionScheduleBundleDrafts = [];
  // Jobs whose items the person folded in the rail (shown by default, GP-516).
  const collapsedProductionBundles = new Set();
  // One placement commit at a time (see runPlacementSave); the banner keeps
  // "Saving…" through re-renders while it runs.
  let placementSaveInFlight = false;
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

  /* The parts of this app that live in files of their own, loaded ahead of it: each is handed the functions and the
   * state it works with (state as get/set, so there is one copy, here) and gives back what the rest of the app calls. */
  const {
    STALE_TOAST, assigneeSetPatch, changedElsewhereToast, checkStoredScheduleEvent, closeEventDraftPopover,
    confirmRouteLeavesEditor, deletedElsewhereToast, discardEventEditorDraft, editorAnchorFor,
    editorAssignmentUserList, eventEditorContext, eventEditorFlow, floatingEventIsDisposableDraft,
    formatEventDraftTime, groupMemberIds, isStaleSaveError, linkCreatedProject, normalizeScheduleRoute,
    openQueuedScheduleEvents, openScheduleEventEditor, projectEventSavePayload, recurrencePayloadForEvent,
    reloadAfterStaleChange, rememberScheduleNavDepth, renderEventDraftPopover, scheduleItemExists,
    settleEditorAfterRouteChange, shownScheduleDate, staleScheduleError, updateLocalCalendarEvent
  } = window.FirstMateSchedulingEventEditor({
    addDays, applyRelatedEvents, appointmentTypeTitle, appointmentTypes, assigneeConflictNote,
    assignmentResourcesForEvent, bindOutsidePointerDismiss, blockedChildrenNote, branchId, canEditSchedule, clean,
    closeAssignmentMenu, combinedSaveReport, crewMode, decorateFloatingEvent, defaultEventTitle, equipmentIconClass,
    equipmentSchedulingOn, equipmentTypeLabel, escapeHtml, eventCalendarItems, eventChangeGroups, eventCrewRefs,
    eventEnd, eventEquipRefs, eventIsLocked, eventIsScheduled, eventKind, eventProject, eventStart, eventTypeId,
    eventTypeMeta, fmtTime, isEquipmentWindowEvent, isMaterialEvent, isMobileScheduleLayout, isProductionEvent,
    isProjectSection, isSalesEvent, isSalesFollowUpEvent, isVehicleBooking, loadData, materialEventIsOrdered,
    mergeEventChanges, norm, openDayModal, openPlacedCalendarEvent, openProjectFromEvent, orgId, outOfOrderNote,
    parseRouteDate, persistFloatingEvent, projectAddress, projectScheduleItems, projectTitle, projectWorkTitle,
    refreshActiveScheduleSurface, render, requirementWarningsForEvent, resolveRelatedReschedule, routeDate, sameDay,
    saveRelatedRescheduleChanges, scheduleReadOnlyMessage, scheduleSaveErrorLines, scheduleSaveErrorMessage,
    scheduleTypeRouteValue, scheduleTypesFromRoute, shouldAutoTitle, showToast, standaloneScheduleSurface,
    startOfDay, syncScheduleRoute, toggleScheduleEventLock, updateFloatingEvent, userDisplayName, validDate,
    visibleEvents, visibleProjects, withTimeout,
    get CALENDAR_VIEWS(){ return CALENDAR_VIEWS; },
    get SALES_TEAM_SETUP_GUIDE(){ return SALES_TEAM_SETUP_GUIDE; },
    get VIEW_ONLY_TOAST(){ return VIEW_ONLY_TOAST; },
    get allEvents(){ return allEvents; }, set allEvents(value){ allEvents = value; },
    get anchorDate(){ return anchorDate; }, set anchorDate(value){ anchorDate = value; },
    get appointmentScheduleDraft(){ return appointmentScheduleDraft; }, set appointmentScheduleDraft(value){ appointmentScheduleDraft = value; },
    get appointmentScheduleEventId(){ return appointmentScheduleEventId; },
    get clearPlacementSelection(){ return clearPlacementSelection; },
    get confirmDashboardDraft(){ return confirmDashboardDraft; },
    get confirmMaterialDraft(){ return confirmMaterialDraft; },
    get confirmProductionBundleDraft(){ return confirmProductionBundleDraft; },
    get confirmProductionDraft(){ return confirmProductionDraft; },
    get dataLoaded(){ return dataLoaded; },
    get dayListReturn(){ return dayListReturn; }, set dayListReturn(value){ dayListReturn = value; },
    get draftWithIsoRange(){ return draftWithIsoRange; },
    get equipmentConflictMode(){ return equipmentConflictMode; },
    get equipmentTypes(){ return equipmentTypes; },
    get equipmentUnits(){ return equipmentUnits; },
    get eventCustomerDetailsOpen(){ return eventCustomerDetailsOpen; }, set eventCustomerDetailsOpen(value){ eventCustomerDetailsOpen = value; },
    get eventDraftPopoverId(){ return eventDraftPopoverId; }, set eventDraftPopoverId(value){ eventDraftPopoverId = value; },
    get eventDraftProjectQuery(){ return eventDraftProjectQuery; }, set eventDraftProjectQuery(value){ eventDraftProjectQuery = value; },
    get eventDraftProjectUndo(){ return eventDraftProjectUndo; }, set eventDraftProjectUndo(value){ eventDraftProjectUndo = value; },
    get eventEditorDraft(){ return eventEditorDraft; }, set eventEditorDraft(value){ eventEditorDraft = value; },
    get eventEditorEventId(){ return eventEditorEventId; }, set eventEditorEventId(value){ eventEditorEventId = value; },
    get eventEquipmentDetailsOpen(){ return eventEquipmentDetailsOpen; }, set eventEquipmentDetailsOpen(value){ eventEquipmentDetailsOpen = value; },
    get events(){ return events; }, set events(value){ events = value; },
    get floatingEvents(){ return floatingEvents; }, set floatingEvents(value){ floatingEvents = value; },
    get materialScheduleDraft(){ return materialScheduleDraft; }, set materialScheduleDraft(value){ materialScheduleDraft = value; },
    get materialScheduleEventId(){ return materialScheduleEventId; },
    get placementDraftEdited(){ return placementDraftEdited; },
    get placementDraftIds(){ return placementDraftIds; },
    get placementSaveBusy(){ return placementSaveBusy; },
    get placementWaitingItem(){ return placementWaitingItem; },
    get productionScheduleBundleKey(){ return productionScheduleBundleKey; },
    get productionScheduleDraft(){ return productionScheduleDraft; }, set productionScheduleDraft(value){ productionScheduleDraft = value; },
    get productionScheduleEventId(){ return productionScheduleEventId; },
    get projects(){ return projects; }, set projects(value){ projects = value; },
    get rootEl(){ return rootEl; },
    get scheduleMode(){ return scheduleMode; },
    get scheduleRefreshFailedAt(){ return scheduleRefreshFailedAt; },
    get schedulingConfig(){ return schedulingConfig; },
    get selectedEventCalendarDraft(){ return selectedEventCalendarDraft; },
    get selectedMaterialEvent(){ return selectedMaterialEvent; },
    get selectedMaterialProject(){ return selectedMaterialProject; },
    get selectedPlacementKind(){ return selectedPlacementKind; },
    get selectedProductionEvent(){ return selectedProductionEvent; },
    get selectedProductionProject(){ return selectedProductionProject; },
    get selectedScheduleEvent(){ return selectedScheduleEvent; },
    get viewMode(){ return viewMode; },
    get workforceResources(){ return workforceResources; }
  });
  const {
    applyEventCalendarDraft, bindPlacementBanner, cancelPlacement, clearPlacementSelection, confirmDashboardDraft,
    confirmDiscardPendingPlacement, confirmMaterialDraft, confirmPastPlacement, confirmProductionBundleDraft,
    confirmProductionDraft, draftWithIsoRange, enableKeyboardPlacement, eventCalendarDefaultDraftPayload,
    isPlacementDraftEvent, openDraftAssignmentMenu, openPlacementDraftEditor, placeOnCalendarCell, placeOnPointerDay,
    placementBannerHtml, placementDateIsPast, placementDefaultDurationMs, placementDraftEdited, placementDraftIds,
    placementDrawnRange, placementEscapeHandler, placementNaturalRange, placementOverlayOpen, placementSaveBusy,
    placementWaitingItem, refreshPlacementBanner, refreshPlacementEditor, refreshRailDraftLabel,
    renderedPlacementDraft, requestCancelPlacement, salesAssignmentLabel, salesDraftAssignment, salesOverlapWarning,
    scheduleBundleDrafts, selectWaiting, selectedEventCalendarDraft, selectedMaterialEvent, selectedMaterialProject,
    selectedPlacementKind, selectedProductionEvent, selectedProductionProject, selectedScheduleEvent,
    settlePlacementSelectionAfterSave
  } = window.FirstMateSchedulingPlacement({
    addDays, applyRelatedEvents, assignedLabel, assigneeConflictNote, assigneeSetPatch, assignmentPayloadForEvent,
    blockedChildrenNote, canEditSchedule, changedElsewhereToast, childPreviewPatches, clean, closeAssignmentMenu,
    closeEventDraftPopover, combinedSaveReport, currentAssignmentId, decorateMaterialEvent, deletedElsewhereToast,
    discardEventEditorDraft, editorAnchorFor, editorAssignmentUserList, escapeHtml, eventCalendarMode, eventCrewRefs,
    eventEditorContext, eventEnd, eventIsLocked, eventIsScheduled, eventProject, eventStart, eventTypeId,
    eventTypeMeta, floatingEventId, floatingEventIsDisposableDraft, fmtDayTime, fmtTime, focusRailControl,
    isMaterialEvent, isMobileScheduleLayout, isProductionEvent, isSalesEvent, isStaleSaveError, loadData, markEnter,
    materialDeliveryLabel, materialDeliveryTitle, materialEventIsOrdered, openAssignmentMenu, orgId, outOfOrderNote,
    parseRouteDate, projectAddress, projectEventSavePayload, projectScheduleItems, projectTitle, projectWorkTitle,
    railAttrSelector, refreshActiveScheduleSurface, render, renderEventDraftPopover, resolveRelatedReschedule,
    routeDate, saveRelatedRescheduleChanges, scheduleFocusSelector, scheduleHaptic, scheduleInitialLoading,
    scheduleItemExists, scheduleItemNames, scheduleReadOnlyMessage, scheduleSaveErrorMessage, settleChildPreviews,
    showToast, startOfDay, syncScheduleRoute, updateFloatingEvent, updateLocalCalendarEvent, validDate,
    visibleEvents, visibleProjects, withScheduleHistory, withScheduleUndo, withTimeout, workCrewId, workCrewName,
    workCrewRef,
    get STALE_TOAST(){ return STALE_TOAST; },
    get VIEW_ONLY_TOAST(){ return VIEW_ONLY_TOAST; },
    get allEvents(){ return allEvents; }, set allEvents(value){ allEvents = value; },
    get anchorDate(){ return anchorDate; }, set anchorDate(value){ anchorDate = value; },
    get appointmentScheduleDraft(){ return appointmentScheduleDraft; }, set appointmentScheduleDraft(value){ appointmentScheduleDraft = value; },
    get appointmentScheduleEventId(){ return appointmentScheduleEventId; }, set appointmentScheduleEventId(value){ appointmentScheduleEventId = value; },
    get appointmentScheduleProjectId(){ return appointmentScheduleProjectId; }, set appointmentScheduleProjectId(value){ appointmentScheduleProjectId = value; },
    get bundleChildIsSelected(){ return bundleChildIsSelected; },
    get dataLoaded(){ return dataLoaded; },
    get eventCustomerDetailsOpen(){ return eventCustomerDetailsOpen; }, set eventCustomerDetailsOpen(value){ eventCustomerDetailsOpen = value; },
    get eventDraftPopoverId(){ return eventDraftPopoverId; }, set eventDraftPopoverId(value){ eventDraftPopoverId = value; },
    get eventDraftProjectQuery(){ return eventDraftProjectQuery; }, set eventDraftProjectQuery(value){ eventDraftProjectQuery = value; },
    get eventEditorEventId(){ return eventEditorEventId; }, set eventEditorEventId(value){ eventEditorEventId = value; },
    get eventEquipmentDetailsOpen(){ return eventEquipmentDetailsOpen; }, set eventEquipmentDetailsOpen(value){ eventEquipmentDetailsOpen = value; },
    get events(){ return events; }, set events(value){ events = value; },
    get floatingEvents(){ return floatingEvents; },
    get focusedScheduleEventId(){ return focusedScheduleEventId; }, set focusedScheduleEventId(value){ focusedScheduleEventId = value; },
    get isLibraryView(){ return isLibraryView; },
    get isWaitingWorkEvent(){ return isWaitingWorkEvent; },
    get materialScheduleDraft(){ return materialScheduleDraft; }, set materialScheduleDraft(value){ materialScheduleDraft = value; },
    get materialScheduleEventId(){ return materialScheduleEventId; }, set materialScheduleEventId(value){ materialScheduleEventId = value; },
    get materialScheduleProjectId(){ return materialScheduleProjectId; }, set materialScheduleProjectId(value){ materialScheduleProjectId = value; },
    get placementBannerEnterAt(){ return placementBannerEnterAt; }, set placementBannerEnterAt(value){ placementBannerEnterAt = value; },
    get placementSaveInFlight(){ return placementSaveInFlight; }, set placementSaveInFlight(value){ placementSaveInFlight = value; },
    get productionScheduleBundleDrafts(){ return productionScheduleBundleDrafts; }, set productionScheduleBundleDrafts(value){ productionScheduleBundleDrafts = value; },
    get productionScheduleBundleKey(){ return productionScheduleBundleKey; }, set productionScheduleBundleKey(value){ productionScheduleBundleKey = value; },
    get productionScheduleDraft(){ return productionScheduleDraft; }, set productionScheduleDraft(value){ productionScheduleDraft = value; },
    get productionScheduleEventId(){ return productionScheduleEventId; }, set productionScheduleEventId(value){ productionScheduleEventId = value; },
    get productionScheduleProjectId(){ return productionScheduleProjectId; }, set productionScheduleProjectId(value){ productionScheduleProjectId = value; },
    get projects(){ return projects; },
    get railSelectedEnterAt(){ return railSelectedEnterAt; }, set railSelectedEnterAt(value){ railSelectedEnterAt = value; },
    get rootEl(){ return rootEl; },
    get salesRailPillText(){ return salesRailPillText; },
    get salesRailWhenHtml(){ return salesRailWhenHtml; },
    get scheduleAppointmentItems(){ return scheduleAppointmentItems; },
    get scheduleBundleGroups(){ return scheduleBundleGroups; },
    get scheduleMode(){ return scheduleMode; },
    get schedulingConfig(){ return schedulingConfig; },
    get unscheduledEvents(){ return unscheduledEvents; }
  });
  const {
    bindRailDrag, bundleChildIsSelected, isWaitingWorkEvent, persistRailCollapsed, railDragJustEnded,
    railItemDayCount, renderSchedulingRail, salesRailPillText, salesRailWhenHtml, scheduleAppointmentItems,
    scheduleBundleGroups, schedulingRailCount, schedulingRailFolded, setRailItemDays, toggleSchedulingRail,
    unscheduledEvents, unscheduledProductionProjects
  } = window.FirstMateSchedulingWaitingColumn({
    addDays, assignedLabel, bind, canEditSchedule, clean, crewMode, currentAssignmentId, escapeHtml, eventIsLocked,
    eventIsScheduled, eventMatchesBreakdown, eventProject, eventStart, fmtDayTime, isMaterialEvent,
    isMobileScheduleLayout, isProductionEvent, isProjectSection, isSalesEvent, materialDeliveryTitle,
    materialEventIsOrdered, norm, orgId, persistSchedulePreference, placementDefaultDurationMs, placementWaitingItem,
    projectAddress, projectAddressValue, projectEventSavePayload, projectLifecycle, projectScheduleItems,
    projectTitle, render, salesAssignmentLabel, salesDraftAssignment, scheduleBundleDrafts, scheduleInitialLoading,
    schedulePatchKey, schedulePreferences, scheduleShellHtml, scheduleTypeActive, showToast, startOfDay,
    updateLocalCalendarEvent, validDate, visibleProjects,
    get allEvents(){ return allEvents; },
    get appliedSchedule(){ return appliedSchedule; }, set appliedSchedule(value){ appliedSchedule = value; },
    get appointmentScheduleDraft(){ return appointmentScheduleDraft; },
    get appointmentScheduleEventId(){ return appointmentScheduleEventId; },
    get breakdownValue(){ return breakdownValue; },
    get collapsedGroups(){ return collapsedGroups; },
    get collapsedProductionBundles(){ return collapsedProductionBundles; },
    get dataLoaded(){ return dataLoaded; },
    get isLibraryView(){ return isLibraryView; },
    get libraryView(){ return libraryView; },
    get materialScheduleEventId(){ return materialScheduleEventId; },
    get productionScheduleBundleDrafts(){ return productionScheduleBundleDrafts; }, set productionScheduleBundleDrafts(value){ productionScheduleBundleDrafts = value; },
    get productionScheduleBundleKey(){ return productionScheduleBundleKey; },
    get productionScheduleDraft(){ return productionScheduleDraft; }, set productionScheduleDraft(value){ productionScheduleDraft = value; },
    get productionScheduleEventId(){ return productionScheduleEventId; },
    get productionScheduleProjectId(){ return productionScheduleProjectId; },
    get railChoice(){ return railChoice; }, set railChoice(value){ railChoice = value; },
    get railMoving(){ return railMoving; }, set railMoving(value){ railMoving = value; },
    get rootEl(){ return rootEl; },
    get scheduleSource(){ return scheduleSource; },
    get scheduleStateTouched(){ return scheduleStateTouched; }, set scheduleStateTouched(value){ scheduleStateTouched = value; },
    get schedulingConfig(){ return schedulingConfig; }
  });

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
    // View and Show chips were chosen at mount from what was known then; the
    // account copy read since (another device's choice) replaces them unless
    // the link named them or the person has already changed them here.
    if (!scheduleStateTouched) {
      const view = scheduleViewFromRoute(prefs.view);
      if (!routeNamedView && scheduleViewAllowed(view) && view !== viewMode) {
        viewMode = view;
        routeSpecifiedView = true;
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
  const viewSwitchOn = (key) => {
    if (crewMode) return false;
    const has = window.Portal?.appFlags?.has;
    return typeof has === 'function' ? has('scheduling', key) !== false : true;
  };
  /* GP-638: Calendar, Team and Timeline are Scheduling's sub-tabs (docs/architecture/app-groups-and-headers.md):
   * More apps lists them under Scheduling, to open or pin each to the left column. A sub-tab's id is its scheduleView
   * value; `calendar` opens the calendar at the person's last range (day, 4 day, week or month). A view pinned on its
   * own is its own app (left-column-pins.js, GP-474): opened from its pin Scheduling shows it alone, titled with its
   * name and with no view switch; otherwise Scheduling leaves it out of the switch, its default and its remembered
   * view until it is unpinned. Crew's Schedule tab has no sub-tabs. */
  const SCHEDULING_APP_ID = 'portal.scheduling';
  const CALENDAR_VIEWS = ['day', '4day', 'week', 'month'];
  // GP-775: Team and Timeline are schedule views (libraries/schedule-views, docs/architecture/schedule-views.md): this
  // app is their source and draws the header; they draw themselves. `flag` is the organization's switch.
  const LIBRARY_VIEWS = {
    team:{ flag:'routing', icon:'fa-user-group', title:() => scheduleTerm('scheduling.team_view', 'Team') },
    jobs:{ flag:'gantt', icon:'fa-chart-gantt', title:() => scheduleTerm('scheduling.gantt_view', 'Timeline') }
  };
  // What the views were called in links and remembered choices.
  const VIEW_ALIASES = { appointment_schedule:'team', routing:'team', gantt:'jobs', timeline:'jobs' };
  const isLibraryView = (view = viewMode) => Object.prototype.hasOwnProperty.call(LIBRARY_VIEWS, view);
  const SCHEDULE_SURFACES = ['calendar', ...Object.keys(LIBRARY_VIEWS)];
  let calendarRangeSeen = false;
  const leftColumnPins = () => window.FirstMateLeftColumnPins;
  const scheduleTerm = (key, fallback) => window.Portal?.terminology?.get?.(key, fallback) || fallback;
  function scheduleSurfaceOf(view){ return isLibraryView(view) ? view : 'calendar'; }
  function scheduleSurfaceEnabled(surface){ return surface === 'calendar' || (isLibraryView(surface) && viewSwitchOn(LIBRARY_VIEWS[surface].flag)); }
  // Scheduling's views as sub-tabs, in the order the person gave them in More apps.
  function scheduleSurfaceItems(){
    const items = [
      { id:'calendar', title:scheduleTerm('scheduling.calendar_view', 'Calendar'), icon:'fa-calendar-days' },
      ...Object.entries(LIBRARY_VIEWS).map(([id, view]) => ({ id, title:view.title(), icon:view.icon }))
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
    const view = VIEW_ALIASES[clean(value)] || clean(value);
    return view === 'calendar' ? calendarRange() : view;
  }
  // The view to show when the one asked for is not offered here: the standalone view, else the remembered view, else
  // the first view the switch shows.
  function fallbackScheduleView(){
    const alone = standaloneScheduleSurface();
    if (alone) return alone === 'calendar' ? calendarRange() : alone;
    const remembered = scheduleViewFromRoute(schedulePreferences().view);
    if (scheduleViewAllowed(remembered)) return remembered;
    const first = scheduleSurfaceItems().find((item) => scheduleSurfaceShown(item.id))?.id || 'calendar';
    return first === 'calendar' ? calendarRange() : first;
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
    return (CALENDAR_VIEWS.includes(view) || (isLibraryView(view) && scheduleSurfaceEnabled(view)))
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
  function eventMaterialListId(event = {}){
    return clean(window.PlatformScheduling?.materialListId?.(event)
      || event.source_ref?.id
      || event.source?.id);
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
    if (isLibraryView()) return libraryView?.handle?.title?.() || LIBRARY_VIEWS[viewMode].title();
    if (viewMode === 'day') return anchorDate.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric', year:'numeric' });
    if (viewMode === 'month') return anchorDate.toLocaleDateString([], { month:'long', year:'numeric' });
    const start = viewMode === '4day' ? startOfDay(anchorDate) : weekStart(anchorDate);
    const end = addDays(start, viewMode === '4day' ? 3 : 6);
    return `${start.toLocaleDateString([], { month:'short', day:'numeric' })} - ${end.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' })}`;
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
    if (viewMode === 'month') return [monthStart(anchorDate), monthEnd(anchorDate)];
    if (viewMode === 'day') return [startOfDay(anchorDate), addDays(anchorDate, 1)];
    if (viewMode === '4day') return [startOfDay(anchorDate), addDays(startOfDay(anchorDate), 4)];
    const start = weekStart(anchorDate);
    return [start, addDays(start, 7)];
  }
  function nav(delta){
    if (isLibraryView()) {
      const next = libraryView?.handle?.step(delta);
      if (next) showLibraryDate(next, { direction:delta });
      return;
    }
    if (viewMode === 'month') anchorDate = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + delta, 1);
    else anchorDate = addDays(anchorDate, viewMode === 'week' ? delta * 7 : (viewMode === '4day' ? delta * 4 : delta));
    // Paging keeps a rail selection (and its staged draft) like production
    // placement does; the banner keeps saying where the draft sits.
    // Each page is its own history entry: Back returns to the previous
    // range instead of leaving Scheduling.
    syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-date', ownedKeys:['date'] });
    render();
  }
  function goToToday(){
    anchorDate = startOfDay(new Date()) || new Date();
    if (isLibraryView() && libraryView) { showLibraryDate(anchorDate, { direction:0 }); return; }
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
  // The first load has not produced any data yet: rail and Routing show a
  // loading state instead of "0 / nothing waiting".
  function scheduleInitialLoading(){
    return !dataLoaded;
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
  function focusRailControl(selector = ''){
    if (!selector) return;
    try { rootEl?.querySelector(selector)?.focus?.({ preventScroll:true }); } catch (error) {}
  }
  function railAttrSelector(attr, value){
    const escaped = window.CSS?.escape ? window.CSS.escape(String(value || '')) : String(value || '').replace(/["\\]/g, '\\$&');
    return `[${attr}="${escaped}"]`;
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
  /* Re-render whichever scheduling surface is on screen.  */
  function refreshActiveScheduleSurface(){
    if (isLibraryView()) renderLibraryView();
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
      return await withScheduleUndo((globalThis.PlatformLanguage?.text("scheduling","m_undo_move","Move") ?? "Move"), [event?.id], () => saveEventCalendarRangeNow(event, range));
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
    // A schedule view hands over the whole new assignee set.
    if (range.__exact) { const { __exact, ...exact } = range; return exact; }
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
  // options.toggle: add/remove this one crew or person and keep the others
  // (the picker of an item with several assignees); otherwise the pick
  // replaces the whole assignment.
  function saveAssignmentChange(event, resourceId = '', options = {}){
    return withScheduleUndo((globalThis.PlatformLanguage?.text("scheduling","m_undo_assign","Assignment") ?? "Assignment"), [event?.id], () => saveAssignmentChangeNow(event, resourceId, options));
  }
  async function saveAssignmentChangeNow(event, resourceId = '', options = {}){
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
  /* --- Equipment on events (equipment.scheduling capability) ------------- */
  function equipmentSchedulingOn(){
    const has = window.Portal?.appFlags?.has || window.PlatformAPI?.appFlags?.has;
    return typeof has === 'function' && has('apps', 'equipment') === true && has('equipment', 'scheduling') === true;
  }
  function eventEquipRefs(event = {}){
    return window.PlatformScheduling?.eventEquipment?.(event) || [];
  }
  function equipmentTypeLabel(unit = {}, type = null){
    const typeId = clean(unit?.type_id);
    const candidates = [type?.name, unit?.type_name].map(clean).filter((value) => value && value !== typeId);
    if (candidates.length) return candidates[0];
    return typeId ? typeId.replace(/^eqt_/, '').replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase()) : 'Equipment';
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
      placementDragPreview: !!placementWaitingItem(),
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
  // A phone's tick for an action taken (drawn before its save answers).
  function scheduleHaptic(){
    if (typeof window.PlatformScheduleView?.haptic === 'function') window.PlatformScheduleView.haptic();
    else { try { navigator.vibrate?.(8); } catch (error) {} }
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
  function renderEventCalendarShell(){
    return `<div class="dash-card dash-schedule-card">${placementBannerHtml('calendar')}<div id="dashEventCalendarView" class="dash-schedule-view" data-patch-opaque></div></div>`;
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
  function renderGroups(){ return renderSchedulingRail(); }
  /* ---- Team and Timeline (GP-775) ----
   * docs/architecture/schedule-views.md. The views live in libraries/schedule-views and know nothing of this app: they
   * are given `scheduleSource` below and hand back what the shared header shows. */
  const VIEW_FILES = '/libraries/schedule-views/core.js?v=20261230-gp775';
  let libraryLoading = null;
  function loadScheduleViews(){
    if (window.FirstMateScheduleViews) return Promise.resolve(window.FirstMateScheduleViews);
    return libraryLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = VIEW_FILES;
      script.onload = () => resolve(window.FirstMateScheduleViews);
      script.onerror = () => { libraryLoading = null; script.remove(); reject(new Error('Could not load the view.')); };
      document.head.append(script);
    });
  }
  const viewMemory = (id) => schedulePreferences().views?.[id] || {};
  function rememberView(id, patch){
    const saved = schedulePreferences().views || {};
    persistSchedulePreference({ views:{ ...saved, [id]:{ ...saved[id], ...patch } } });
  }
  function libraryShellHtml(){
    return `<div class="dash-card dash-schedule-card">${placementBannerHtml()}<div id="dashLibraryView" class="dash-library-view" data-schedule-view="${escapeHtml(viewMode)}" data-patch-opaque></div></div>`;
  }
  function closeLibraryView(){
    libraryView?.handle?.destroy();
    libraryView = null;
  }
  function renderLibraryView(){
    const mount = rootEl?.querySelector('#dashLibraryView');
    if (!mount || !dataLoaded) return;
    if (libraryView?.id === viewMode && libraryView.mount === mount) {
      if (libraryView.handle && !sameDay(libraryView.handle.date, anchorDate)) libraryView.handle.set({ date:anchorDate });
      notifyScheduleSource();
      return;
    }
    closeLibraryView();
    const entry = libraryView = { id:viewMode, mount, handle:null };
    const memory = viewMemory(entry.id);
    loadScheduleViews().then(async (Views) => {
      await Views.load(entry.id);
      if (libraryView !== entry || !mount.isConnected) return;
      entry.handle = Views.mount(entry.id, mount, {
        source:scheduleSource,
        date:anchorDate,
        range:memory.range,
        state:memory.state,
        phone:isMobileScheduleLayout,
        onChange:(patch) => {
          if (patch.range || patch.state) rememberView(entry.id, { range:entry.handle.range, state:entry.handle.state });
          if (patch.date) { anchorDate = startOfDay(patch.date) || anchorDate; syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-date', ownedKeys:['date'] }); }
          render();
        },
        onHeader:() => { if (libraryView === entry) render(); }
      });
      render();
      if (focusedScheduleEventId) entry.handle.reveal(focusedScheduleEventId);
    }).catch((error) => {
      if (libraryView !== entry) return;
      libraryView = null;
      mount.innerHTML = `<div class="dash-empty" role="alert">${escapeHtml(error.message)}</div>`;
    });
  }
  function showLibraryDate(next, { direction = 0 } = {}){
    anchorDate = startOfDay(next) || anchorDate;
    syncScheduleRoute({ date:routeDate() }, { history:'push', source:'scheduling-date', ownedKeys:['date'] });
    libraryView?.handle?.set({ date:anchorDate }, { direction });
    render();
  }
  function libraryRanges(){
    return (libraryView?.handle?.ranges() || []).map((range) => ({ ...range, attrs:`data-library-range="${escapeHtml(range.id)}"` }));
  }
  /* What the view adds to the header: its action buttons and one menu of its own options. On a phone the ranges go into
   * that menu. */
  function libraryOptionsHtml(phone = false){
    const Header = window.PlatformScheduleHeader;
    if (!isLibraryView() || !libraryView?.handle || !Header) return '';
    const { actions = [], options = [] } = libraryView.handle.header();
    const button = (action) => {
      const label = escapeHtml(action.label), title = escapeHtml(action.title || action.label);
      const icon = `<i class="fas ${action.busy ? 'fa-spinner fa-spin' : escapeHtml(action.icon || 'fa-bolt')}" aria-hidden="true"></i>`;
      const common = `data-library-action="${escapeHtml(action.id)}" aria-label="${title}" title="${title}"${action.busy || action.disabled ? ' disabled' : ''}${action.on === undefined ? '' : ` aria-pressed="${action.on ? 'true' : 'false'}"`}`;
      return phone ? `<button type="button" class="psh-phone-btn" ${common}>${icon}</button>` : `<button type="button" class="${action.primary ? 'psh-new' : 'psh-btn labelled'}" ${common}>${icon}<span class="${action.primary ? 'psh-new-label' : 'psh-label'}">${label}</span></button>`;
    };
    const ranges = phone ? libraryRanges() : [];
    const sections = [
      ...(ranges.length > 1 ? [{ radio:true, items:ranges.map((range) => ({ label:range.label, on:range.active, attrs:range.attrs })) }] : []),
      ...options.map((section, index) => ({ ...section, items:section.items.map((item, position) => ({ ...item, attrs:`data-library-option="${index}:${position}"` })) }))
    ].filter((section) => section.items.length);
    const menu = sections.length ? Header.menuHtml({
      key:'scheduling-view-options', phone, icon:'fa-sliders',
      label:(globalThis.PlatformLanguage?.text("scheduling","m_view_options","View options") ?? "View options"),
      summary:(globalThis.PlatformLanguage?.text("scheduling","m_view_options_short","View") ?? "View"),
      body:sections.map((section) => Header.menuSectionHtml(section)).join('')
    }) : '';
    return `${menu}${actions.map(button).join('')}`;
  }
  function bindLibraryHeader(bound){
    bound.all('[data-library-range]').forEach((button) => button.addEventListener('click', () => {
      libraryView?.handle?.set({ range:button.dataset.libraryRange });
      if (libraryView?.handle) rememberView(libraryView.id, { range:libraryView.handle.range });
      render();
    }));
    bound.all('[data-library-action]').forEach((button) => button.addEventListener('click', () => {
      libraryView?.handle?.header().actions?.find((action) => action.id === button.dataset.libraryAction)?.run?.();
    }));
    bound.all('[data-library-option]').forEach((button) => button.addEventListener('click', () => {
      const [section, item] = button.dataset.libraryOption.split(':').map(Number);
      libraryView?.handle?.header().options?.[section]?.items?.[item]?.run?.();
    }));
  }

  /* ---- The source: this app's schedule in the shape every schedule view reads ---- */
  const LANE_KINDS = { organization_user:'person', resource_group:'group', organization_connection:'company' };
  const laneKey = (kind, id) => `${kind || 'resource_group'}:${id}`;
  let sourceItems = new WeakMap();
  let sourceLanes = null;
  const sourceListeners = new Set();
  // Everything derived is made again after a load; until then an unchanged event is the same item object.
  function resetScheduleSource(){ sourceItems = new WeakMap(); sourceLanes = null; }
  function itemKindOf(event){
    if (isMaterialEvent(event)) return 'delivery';
    if (isVehicleBooking(event) || isEquipmentWindowEvent(event)) return 'equipment';
    if (isProductionEvent(event) || isProjectSection(event)) return 'job';
    return isSalesEvent(event) || isSalesFollowUpEvent(event) || clean(event.project_id) ? 'visit' : 'other';
  }
  function sourceItem(event){
    if (sourceItems.has(event)) return sourceItems.get(event);
    const floating = event.floating_event === true;
    const kind = itemKindOf(event);
    const shown = floating ? event : kind === 'delivery' ? decorateMaterialEvent(event) : kind === 'job' ? decorateWorkEvent(event) : decorateSalesEvent(event);
    const project = eventProject(event);
    const look = window.PlatformScheduling?.eventPresentation?.(shown) || {};
    const start = eventStart(event), end = eventEnd(event);
    const allDay = window.PlatformScheduling?.eventIsAllDay?.(event) ?? event.all_day !== false;
    const people = kind === 'delivery' ? [] : [...eventCrewRefs(event), ...eventAssignedPeople(event).map((user) => ({ ...user, kind:'organization_user' }))];
    const item = {
      // `span`: a job other items sit under; its dates hold theirs.
      id:String(event.id), kind, span:isProjectSection(event), type_id:eventTypeId(event),
      type:eventTypeMeta(eventTypeId(event)).label,
      title:kind === 'delivery' ? materialDeliveryLabel(event) : clean(shown.title) || clean(shown.project_title),
      project_id:clean(event.project_id), project_title:clean(event.project_id) ? projectTitle(project, event) : '',
      address:clean(event.project_id) ? projectAddressValue(project, event) : clean(event.location || event.project_address),
      place:projectPlace(project),
      department_ids:eventDepartments(event),
      start:eventIsScheduled(event) ? start : null, end:eventIsScheduled(event) ? end : null, all_day:allDay,
      minutes:Number(event.duration_minutes) || (start && end ? Math.round((end - start) / 60000) : 0),
      parent_id:clean(window.PlatformScheduling?.eventParentId?.(event)),
      depends_on:(window.PlatformScheduling?.eventDependencies?.(event) || []).map((link) => ({ id:String(link.event_id || ''), type:link.type || '', lag:Number(link.lag_days || link.lag || 0) })),
      assignees:people.map((ref) => ({ key:laneKey(ref.kind, ref.id), kind:ref.kind, id:ref.id, name:ref.name, unit_id:ref.unit_id || '' })),
      equipment:eventEquipRefs(event).map((ref) => ({ key:laneKey('equipment', ref.id || ref.unit_id), id:clean(ref.id || ref.unit_id), name:clean(ref.name) })),
      color:look.color || (kind === 'delivery' ? '#0f766e' : ''), icon:look.icon || '',
      locked:eventIsLocked(event), floating,
      done:['completed', 'complete', 'done'].includes(clean(event.status).toLowerCase()),
      cancelled:['cancelled', 'canceled'].includes(clean(event.status).toLowerCase()),
      confirmation:window.PlatformScheduling?.visibleConfirmationState?.(event) || null,
      warnings:requirementWarningsForEvent(event),
      raw:event
    };
    sourceItems.set(event, item);
    return item;
  }
  // The project's own map point, when it has one.
  function projectPlace(project = {}){
    const point = project.location || project.coordinates || project.address_location || {};
    const lat = Number(point.lat ?? point.latitude ?? project.latitude ?? project.lat), lng = Number(point.lng ?? point.longitude ?? project.longitude ?? project.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : null;
  }
  function shownScheduleItems(){
    return [...allEvents, ...floatingEvents].filter((event) => event?.id && eventMatchesMode(event) && eventMatchesBreakdown(event)
      && !['cancelled', 'canceled'].includes(clean(event.status).toLowerCase()));
  }
  function buildLanes(){
    const sales = new Set(salesResources().map((subject) => clean(subject.id)));
    const production = new Set(productionWorkResources().map((subject) => clean(subject.id)));
    const people = users.filter((user) => user?.id && clean(user.status || 'active') !== 'disabled').map((user) => ({
      key:laneKey('organization_user', user.id), kind:'person', id:clean(user.id), name:clean(user.name || user.email),
      photo:clean(user.photo_url || user.avatar_url || user.picture), color:clean(user.color), department_ids:(user.department_ids || []).map(clean),
      member_ids:[], raw:user
    }));
    const teams = workforceResources.filter((subject) => clean(subject.resource_kind || subject.subject_type) !== 'organization_user').map((subject) => {
      const kind = clean(subject.resource_kind || subject.subject_type) || 'resource_group';
      return {
        key:laneKey(kind, subject.id), kind:LANE_KINDS[kind] || 'group', id:clean(subject.id), name:clean(subject.name),
        photo:clean(subject.logo_url || subject.photo_url), color:clean(subject.color), icon:subject.icon || subject.group_kind_icon || '',
        type:subject.group_kind_name || '', department_ids:(subject.department_ids || []).map(clean),
        member_ids:groupMemberIds(subject.id), raw:subject
      };
    });
    return [...people, ...teams].filter((lane) => lane.name).map((lane) => ({ ...lane, works:{ sales:sales.has(lane.id), production:production.has(lane.id) } }));
  }
  function equipmentLanes(){
    if (!equipmentSchedulingOn()) return [];
    return equipmentUnits.filter((unit) => clean(unit.status).toLowerCase() !== 'retired').map((unit) => ({
      key:laneKey('equipment', unit.id), kind:'equipment', id:clean(unit.id), name:clean(unit.name || unit.id), photo:clean(unit.photo_url),
      icon:equipmentIconClass(unit), type:equipmentTypeLabel(unit), department_ids:[], member_ids:[], works:{ sales:false, production:true }, raw:unit
    }));
  }
  /* What waits for a date or a person, as the column beside the views lists it. */
  function waitingItems(){
    const rows = [];
    const add = (id, event, project, extra = {}) => rows.push({
      id, event_id:clean(event?.id), project_id:clean(project?.id), kind:event ? itemKindOf(event) : 'job',
      title:event ? sourceItem(event).title : projectWorkTitle(project), project_title:projectTitle(project || {}, event || {}),
      days:event ? railItemDayCount(event) : 1, start:event && eventIsScheduled(event) ? eventStart(event) : null, children:[], ...extra
    });
    if (scheduleTypeActive('sales')) scheduleAppointmentItems().forEach(({ event, project }) => add(`event:${event.id}`, event, project));
    if (scheduleTypeActive('production')) {
      scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent)).forEach((bundle) => add(`bundle:${bundle.key}`, bundle.primary, bundle.project, { children:bundle.dependents.map((event) => ({ id:`child:${event.id}`, event_id:clean(event.id), kind:itemKindOf(event), title:sourceItem(event).title })) }));
      unscheduledProductionProjects().forEach((project) => add(`project:${project.id}`, null, project));
    }
    return rows;
  }
  const scheduleEventById = (id) => allEvents.find((event) => String(event.id || '') === String(id)) || floatingEvents.find((event) => String(event.id || '') === String(id)) || null;
  const laneByKey = (key) => scheduleSource.lanes({ equipment:true }).find((lane) => lane.key === key) || null;
  /* An item's assignees after `from` hands over to `to` (either may be null): the others stay. */
  function reassignedPatch(event, from, to){
    const refOf = (key) => { const at = String(key).indexOf(':'); return { kind:String(key).slice(0, at), id:String(key).slice(at + 1), name:laneByKey(key)?.name || '' }; };
    let crews = eventCrewRefs(event), people = eventAssignedPeople(event);
    if (from) { const { id } = refOf(from); crews = crews.filter((ref) => ref.id !== id); people = people.filter((user) => user.id !== id); }
    if (to) {
      const ref = refOf(to);
      if (ref.kind === 'organization_user') { if (!people.some((user) => user.id === ref.id)) people = [...people, { id:ref.id, name:ref.name }]; }
      else if (!crews.some((crew) => crew.id === ref.id)) crews = [...crews, ref];
    }
    return assigneeSetPatch(event, crews, people);
  }
  const scheduleSource = {
    orgId, canEdit:canEditSchedule,
    escape:escapeHtml,
    subscribe(listener){ sourceListeners.add(listener); return () => sourceListeners.delete(listener); },
    /** One day's weather where a job is, or null: off (`weather.forecast`), too far ahead, or not read yet (`weather` says when it is).
     *  { condition, high_f, low_f, rain_chance, rain_in, gust_mph, night, alerts, limits } */
    forecast(place, day){ return null; }, // filled when the forecast read (GP-777) is live
    /** Scheduled items that touch [from, until), under the header's filters. */
    items({ from, until } = {}){
      return shownScheduleItems().filter(eventIsScheduled).map(sourceItem)
        .filter((item) => item.start && (!until || item.start < until) && (!from || (item.end || item.start) > from || +item.start === +from))
        .sort((a, b) => a.start - b.start);
    },
    item:(id) => { const event = scheduleEventById(id); return event ? sourceItem(event) : null; },
    /** Everything on a project, dated or not, whatever the filters say. */
    projectItems:(projectId) => allEvents.filter((event) => clean(event.project_id) === clean(projectId)).map(sourceItem).filter((item) => !item.cancelled),
    project:(id) => { const project = projects.find((entry) => clean(entry.id) === clean(id)); return project ? { id:clean(id), title:projectTitle(project), address:projectAddressValue(project), place:projectPlace(project), raw:project } : null; },
    /** Who (and with `equipment`, what) can hold work. `works` says for which side; departments are the record's own. */
    lanes({ equipment = false } = {}){ sourceLanes ||= buildLanes(); return equipment ? [...sourceLanes, ...equipmentLanes()] : sourceLanes; },
    departments:() => schedulingDepartments().map((department) => ({ id:clean(department.id), name:clean(department.name || department.label), shown:departmentVisible(department.id) })),
    typesShown:() => ({ sales:showSalesSchedule, production:showProductionSchedule, other:showOtherSchedule }),
    /** An assignee's day: the availability row, null when nothing limits it, undefined while it loads. */
    availability:(key, day) => (window.FirstMateAvailability && orgId() ? window.FirstMateAvailability.rowOn(orgId(), key, day, renderWhenAvailabilityLands) : null),
    waiting:waitingItems,
    /** What is picked to be placed: { label, start } or null. A click in a view then calls actions.place(). */
    placing:() => placementWaitingItem(),
    /** Two of one assignee's things at the same time: a Set of item ids. */
    doubleBooked:doubleBookedItems,
    warnings:(item) => scheduleOverlapNote(item.raw),
    actions:{
      /** change: { start, end, all_day, from, to } — new times, and who hands over to whom (assignee keys). */
      move(id, change = {}){
        const event = scheduleEventById(id);
        if (!event) return Promise.resolve();
        const start = validDate(change.start) || eventStart(event), end = validDate(change.end) || eventEnd(event);
        const allDay = change.all_day ?? (window.PlatformScheduling?.eventIsAllDay?.(event) ?? true);
        const assign = 'from' in change || 'to' in change ? { ...reassignedPatch(event, change.from, change.to), __exact:true } : {};
        return saveEventCalendarRange(event, { start, end, all_day:allDay, schedule_granularity:allDay ? 'date' : 'time', ...assign });
      },
      /** Many moves as one: saved one after the other, undone together. */
      async moveAll(changes, label){
        return withScheduleUndo(label || (globalThis.PlatformLanguage?.text("scheduling","m_undo_many","Schedule change") ?? "Schedule change"), changes.map((change) => change.id), async () => {
          for (const { id, ...change } of changes) await scheduleSource.actions.move(id, change);
        });
      },
      select:(waitingId) => selectWaiting(waitingId),
      /** Places the picked (or named) waiting item and saves it. target: { start, end, all_day, assignee } */
      async place(target = {}, waitingId = ''){
        if (waitingId && !(await selectWaiting(waitingId))) return;
        if (!placementWaitingItem() || !canEditSchedule()) return;
        const allDay = target.all_day !== false;
        const start = validDate(target.start);
        const next = placementNaturalRange({ ...(selectedEventCalendarDraft() || {}), start, end:validDate(target.end) || addDays(start, 1), all_day:allDay, schedule_granularity:allDay ? 'date' : 'time' });
        applyEventCalendarDraft(next);
        if (target.assignee) {
          const kind = selectedPlacementKind();
          const draft = kind === 'sales' ? appointmentScheduleDraft : productionScheduleDraft;
          const patch = reassignedPatch(kind === 'sales' ? selectedScheduleEvent() || {} : selectedProductionEvent() || {}, null, target.assignee);
          if (draft && kind !== 'materials') Object.assign(draft, patch);
        }
        const kind = selectedPlacementKind();
        if (kind === 'materials') return confirmMaterialDraft();
        if (kind === 'production') return productionScheduleBundleKey ? confirmProductionBundleDraft(productionScheduleDraft) : confirmProductionDraft(productionScheduleDraft);
        return confirmDashboardDraft();
      },
      cancelPlacing:() => cancelPlacement(),
      unschedule:(id) => unscheduleItem(id),
      open:(id, element = null) => { const event = scheduleEventById(id); if (event) openPlacedCalendarEvent(event, { element }); },
      openAssignees:(id, element) => { const event = scheduleEventById(id); if (event) openPlacedCalendarEvent(event, { action:'assignee', element }); },
      openProject:(id) => { const project = projects.find((entry) => clean(entry.id) === clean(id)); if (project) openProjectFromEvent({ project_id:project.id }); },
      openDay:(day, element) => openDayModal(`${day}T12:00:00`, { opener:element }),
      /** A new event at a time (and for an assignee), opened in the editor. */
      create(target = {}, element = null){
        if (!canEditSchedule()) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), VIEW_ONLY_TOAST); return; }
        const allDay = target.all_day !== false;
        const range = { start:validDate(target.start), end:validDate(target.end) || addDays(target.start, 1), all_day:allDay, schedule_granularity:allDay ? 'date' : 'time' };
        const payload = eventCalendarDefaultDraftPayload(range) || {};
        const draft = updateFloatingEvent({ ...payload, ...range, id:payload.id || floatingEventId(), ...(target.assignee ? reassignedPatch(payload, null, target.assignee) : {}), floating_event:true });
        eventDraftPopoverId = draft.id;
        eventEditorEventId = '';
        eventDraftProjectQuery = '';
        eventCustomerDetailsOpen = false;
        eventEquipmentDetailsOpen = false;
        render();
        renderEventDraftPopover(editorAnchorFor(draft.id) || element);
      },
      lock:(id, locked) => { const event = scheduleEventById(id); return event ? toggleScheduleEventLock(event, locked) : null; },
      toggleAvailability:(key, day) => toggleSubjectAvailability(key, day),
      /** Links two items of one project: `id` starts after `afterId`; or takes the link off. */
      link:(id, afterId, on = true) => linkScheduleItems(id, afterId, on),
      reload:() => loadData({ force:true, background:true })
    }
  };
  const notifyScheduleSource = () => sourceListeners.forEach((listener) => { try { listener(); } catch (error) { console.error(error); } });

  function doubleBookedItems(items = []){
    const ids = new Set(), byLane = new Map();
    items.forEach((item) => { if (item.start) item.assignees.forEach(({ key }) => { if (!byLane.has(key)) byLane.set(key, []); byLane.get(key).push(item); }); });
    // An item never overlaps its own parent or the items under it.
    const family = (a, b) => a.parent_id === b.id || b.parent_id === a.id || (!!a.parent_id && a.parent_id === b.parent_id && a.all_day !== b.all_day);
    byLane.forEach((list) => {
      list.sort((a, b) => a.start - b.start);
      list.forEach((item, index) => {
        for (let at = index + 1; at < list.length && list[at].start < item.end; at += 1) if (!family(item, list[at])) { ids.add(item.id); ids.add(list[at].id); }
      });
    });
    return ids;
  }

  /* ---- Undo: every saved change to the schedule can be taken back (Ctrl+Z, or Undo in its message) ----
   * What an item held before is compared with what it holds after the save, for the items named and the ones that moved
   * with them; undoing writes the old values back through the same save, so a conflict is refused like any other. */
  const UNDO_FIELDS = ['start', 'start_at', 'end', 'end_at', 'all_day', 'schedule_granularity', 'duration_minutes', 'status', 'resource_refs', 'assigned_user_ids', 'assigned_users', 'assigned_user_id', 'assigned_user_name', 'depends_on'];
  let undoDepth = 0;
  const heldKey = (event) => (event ? JSON.stringify([eventIsScheduled(event) ? [eventStart(event)?.getTime(), eventEnd(event)?.getTime(), event.all_day !== false] : null,
    eventAssigneeIds(event).sort(), eventEquipRefs(event).map((ref) => clean(ref.id || ref.unit_id)).sort(), (window.PlatformScheduling?.eventDependencies?.(event) || []).map((link) => clean(link.event_id)).sort()]) : '');
  const heldFields = (event) => Object.fromEntries(UNDO_FIELDS.map((key) => [key, event[key] === undefined ? null : structuredClone(event[key])]));
  const isStoredItem = (event) => !!event && !(event.floating_event === true && floatingEventIsDisposableDraft(event));
  async function withScheduleUndo(label, ids, task, projectId = ''){
    if (undoDepth || !window.PlatformUndo?.record) return task();
    const named = new Set([].concat(ids).map(String));
    const projectIds = new Set([projectId, ...[...named].map((id) => clean(scheduleEventById(id)?.project_id))].filter(Boolean));
    const inScope = () => [...allEvents.filter((event) => named.has(String(event.id)) || projectIds.has(clean(event.project_id))), ...floatingEvents.filter((event) => named.has(String(event.id)))].filter(isStoredItem);
    const before = new Map(inScope().map((event) => [String(event.id), event]));
    undoDepth += 1;
    let result;
    try { result = await task(); } finally { undoDepth -= 1; }
    const after = new Map(inScope().map((event) => [String(event.id), event]));
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((id) => heldKey(before.get(id)) !== heldKey(after.get(id)))
      // What only followed its parent goes back with it.
      .filter((id, _, all) => !all.includes(clean(window.PlatformScheduling?.eventParentId?.(after.get(id) || before.get(id) || {}))));
    if (!changed.length) return result;
    const side = (map) => changed.map((id) => { const event = map.get(id), any = event || before.get(id) || after.get(id); return { id, project_id:clean(any.project_id), floating:any.floating_event === true, fields:event ? heldFields(event) : null, event:any }; });
    const past = side(before), next = side(after);
    window.PlatformUndo.record({ label, scope:'scheduling', undo:() => restoreScheduleItems(past), redo:() => restoreScheduleItems(next) });
    appendToastAction((globalThis.PlatformLanguage?.text("scheduling","m_undo","Undo") ?? "Undo"), () => window.PlatformUndo.undo());
    return result;
  }
  async function restoreScheduleItems(list){
    const Scheduling = window.PlatformScheduling;
    const shown = new Map(list.map((entry) => [entry.id, scheduleEventById(entry.id)]));
    const put = (entry, event) => {
      const swap = (all) => { const rest = all.filter((item) => String(item.id) !== entry.id); return event ? [...rest, event] : rest; };
      if (entry.floating) floatingEvents = swap(floatingEvents); else allEvents = swap(allEvents);
    };
    const target = (entry) => (entry.fields ? { ...(shown.get(entry.id) || entry.event), ...entry.fields } : null);
    // Shown at once; a refused save puts the schedule back as it is stored.
    list.forEach((entry) => put(entry, target(entry)));
    events = visibleEvents();
    refreshActiveScheduleSurface();
    try {
      for (const entry of list) {
        const next = target(entry);
        const project = projects.find((item) => clean(item.id) === entry.project_id);
        if (entry.floating) {
          if (next) put(entry, { ...next, ...(await persistFloatingEvent(next) || {}) });
          else await window.PlatformAPI.calendarEvents.remove(orgId(), entry.id);
        } else if (next) put(entry, (await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(next), schedulingConfig))?.event || next);
        else await Scheduling.removeProjectEvent(orgId(), project, entry.id, schedulingConfig);
      }
    } finally {
      await loadData({ force:true, background:true }).catch(() => null);
      render();
    }
  }
  async function unscheduleItem(id){
    const event = scheduleEventById(id);
    if (!event || !canEditSchedule()) return;
    if (eventIsLocked(event)) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"), 'Unlock this item before moving it.', false); return; }
    await withScheduleUndo((globalThis.PlatformLanguage?.text("scheduling","m_undo_unschedule","Take off the schedule") ?? "Take off the schedule"), [id], async () => {
      await restoreScheduleItems([{ id:String(id), project_id:clean(event.project_id), floating:event.floating_event === true, event, fields:{ ...heldFields(event), start:null, start_at:null, end:null, end_at:null, status:'unscheduled' } }]);
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_unscheduled_toast","Waiting to be scheduled again") ?? "Waiting to be scheduled again"), sourceItem(event).title, true);
    });
  }
  async function linkScheduleItems(id, afterId, on){
    const event = scheduleEventById(id), Scheduling = window.PlatformScheduling;
    if (!event?.project_id || !canEditSchedule() || String(id) === String(afterId)) return false;
    const links = Scheduling.eventDependencies(event).filter((link) => String(link.event_id) !== String(afterId));
    if (on) {
      const reaches = (from, seen = new Set()) => String(from) === String(id) || (!seen.has(from) && !!seen.add(from) && Scheduling.eventDependencies(scheduleEventById(from) || {}).some((link) => reaches(String(link.event_id), seen)));
      if (reaches(String(afterId))) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_link_circle","These would wait on each other") ?? "These would wait on each other"), '', false); return false; }
      links.push({ event_id:String(afterId), type:'finish_to_start' });
    }
    await withScheduleUndo((globalThis.PlatformLanguage?.text("scheduling","m_undo_link","Link") ?? "Link"), [id], async () => {
      await restoreScheduleItems([{ id:String(id), project_id:clean(event.project_id), floating:false, event, fields:{ ...heldFields(event), depends_on:links } }]);
      showToast(on ? (globalThis.PlatformLanguage?.text("scheduling","m_linked","Linked") ?? "Linked") : (globalThis.PlatformLanguage?.text("scheduling","m_unlinked","Link removed") ?? "Link removed"), '', true);
    });
    return true;
  }
  function toolbarHtml(){
    // GP-638: the views offered here (a view pinned on its own is left out; one standing alone is the only one).
    const calendarShown = scheduleSurfaceShown('calendar');
    // Category filters are checkable chips, visually distinct from the view
    // switch, and shown in every view so the header never shifts.
    const departmentChips=departmentFiltersHtml();
    const mobileViewChoices = [
      ...scheduleSurfaceItems().filter((item) => item.id !== 'calendar' && scheduleSurfaceShown(item.id)).map((item) => [item.id, item.title, item.icon]),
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
    // GP-479: the phone form of the shared header: the same controls after the phone toolbar, in the same order.
    const mobileViewOnly = `${canEditSchedule() || crewMode ? '' : `<button type="button" class="dash-mobile-view-only" data-view-only-info aria-label="${escapeHtml(`${(globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only")}: ${scheduleReadOnlyMessage()}`)}" title="${escapeHtml(scheduleReadOnlyMessage())}"><i class="fas fa-eye" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_view_short","View") ?? "View")}</span></button>`}`;
    const mobileDepartments = `${departmentChips || scheduleLayerToggles().length || appointmentTypeFilterItems().length ? `<span class="dash-mobile-menu-wrap"><button type="button" class="dash-mobile-control dash-mobile-show" data-mobile-schedule-menu aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2ea71a7fc7dec5","Choose schedules to show") ?? "Choose schedules to show")}" aria-expanded="${String(mobileScheduleMenuOpen ? 'true' : 'false')}"><i class="fas fa-sliders"></i><i class="fas fa-chevron-down" style="font-size:8px"></i></button>${String(mobileScheduleMenuOpen ? `<div class="dash-mobile-popover schedules" role="menu" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_92e47dd97f2a57","Schedules to show") ?? "Schedules to show")}"><button type="button" class="${showSalesSchedule ? 'active' : ''}" data-schedule-type-toggle="sales" role="menuitemcheckbox" aria-checked="${showSalesSchedule ? 'true' : 'false'}"><i class="fas fa-handshake"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_2680c31facb03d","Sales") ?? "Sales")}</button><button type="button" class="${showProductionSchedule ? 'active' : ''}" data-schedule-type-toggle="production" role="menuitemcheckbox" aria-checked="${showProductionSchedule ? 'true' : 'false'}"><i class="fas fa-helmet-safety"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c2e6380e130020","Production") ?? "Production")}</button><button type="button" class="${showOtherSchedule ? 'active' : ''}" data-schedule-type-toggle="other" role="menuitemcheckbox" aria-checked="${showOtherSchedule ? 'true' : 'false'}"${viewMode === 'appointment_schedule' ? ` disabled aria-disabled="true" title="${escapeHtml(globalThis.PlatformLanguage?.text("scheduling","m_other_not_in_routing","Routing shows sales and production lanes only") ?? "Routing shows sales and production lanes only")}"` : ''}><i class="fas fa-calendar-plus"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_4a04382820d2e1","Other") ?? "Other")}</button></div>` : '')}</span>` : ''}`;
    const mobileToolbarExtras = window.PlatformScheduleHeader?.phoneToolsHtml?.({
      departmentsHtml:mobileDepartments,
      extraHtml:`${mobileViewOnly}${libraryOptionsHtml(true)}`,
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
      id:item.id,
      label:item.title,
      icon:item.icon,
      active:scheduleSurfaceOf(viewMode) === item.id,
      attrs:`data-dash-view="${escapeHtml(item.id === 'calendar' ? lastCalendarView : item.id)}"`
    }));
    // Standing alone from its pin, the view is titled with its name (unless its title already starts with it).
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
      nav:{ prev:'data-dash-nav="-1"', today:'data-dash-today', next:'data-dash-nav="1"' },
      views:isLibraryView() ? libraryRanges() : (calendarShown ? [
        ['day', terminology('scheduling.day_view', 'Day'), 'D'],
        ['4day', terminology('scheduling.four_day_view', '4 Day'), '4D'],
        ['week', terminology('scheduling.week_view', 'Week'), 'W'],
        ['month', terminology('scheduling.month_view', 'Month'), 'M']
      ] : []).map(([id, label, short]) => ({ id, label, short, active:viewMode === id, attrs:`data-dash-view="${id}"` })),
      extraHtml:libraryOptionsHtml(),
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
      render();
    });
    bound.all('[data-schedule-layer]').forEach(button=>button.onclick=()=>toggleScheduleLayer(button.dataset.scheduleLayer));
    bound.all('[data-schedule-type]').forEach(button=>button.onclick=()=>{
      toggleScheduleType(button.dataset.scheduleType,button.dataset.scheduleTypeParent||'');
      render();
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
    bindLibraryHeader(bound);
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
    bound.all('[data-dash-view]').forEach((btn) => btn.addEventListener('click', () => {
      const nextView = scheduleViewFromRoute(btn.dataset.dashView || 'week');
      if (!scheduleViewAllowed(nextView)) return;
      viewMode = nextView;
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
      const hidesPlacement = !!placing && turningOff && (next === 'sales' ? placing.kind === 'sales' : next === 'production' ? ['production', 'materials'].includes(placing.kind) : false);
      if (hidesPlacement && !(await confirmDiscardPendingPlacement())) return;
      if (next === 'production') showProductionSchedule = !showProductionSchedule;
      else if (next === 'other') showOtherSchedule = !showOtherSchedule;
      else showSalesSchedule = !showSalesSchedule;
      scheduleMode = showSalesSchedule ? 'sales' : (showProductionSchedule ? 'production' : 'sales');
      const typesValue = scheduleTypeRouteValue();
      scheduleStateTouched = true;
      // '' = every chip on; 'none' = all off.
      persistSchedulePreference({ types:typesValue || '' });
        if (hidesPlacement || !placing) {
        clearPlacementSelection();
        if (hidesPlacement) closeEventDraftPopover();
      }
      eventEditorEventId = '';
      // A person/lead-source/city filter is independent of the Show chips: it
      // stays applied (on screen and in the URL) while types are toggled.
      // The phone Schedules menu stays open so several types can be toggled.
      // The URL records exactly which chips are on (and survives reloads);
      // toggling a filter replaces the entry instead of stacking history.
      syncScheduleRoute({ scheduleType:typesValue }, { history:'replace', source:'schedule-type', ownedKeys:['scheduleType'] });
      render();
    }));
    bound.all('[data-new-appointment]').forEach(button => button.addEventListener('click', async (event) => {
      if (!canEditSchedule()) return;
      try { await startNewAppointment(event); }
      catch (error) { showToast((globalThis.PlatformLanguage?.text("scheduling","m_5d03d08c601e54","Appointment booking") ?? "Appointment booking"), error.message, false); }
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
    const picks = (selector, waitingId, focus) => bound.all(selector).forEach((node) => node.addEventListener('click', async () => {
      if (await selectWaiting(waitingId(node), { toggle:true }) !== null) focusRailControl(focus(node));
    }));
    picks('[data-schedule-project-id]', (node) => `event:${node.dataset.scheduleEventId || ''}`, (node) => railAttrSelector('data-schedule-event-id', node.dataset.scheduleEventId || ''));
    picks('[data-production-project-id]:not([data-production-event-id])', (node) => `project:${node.dataset.productionProjectId || ''}`, (node) => `${railAttrSelector('data-production-project-id', node.dataset.productionProjectId || '')}:not([data-production-event-id])`);
    picks('[data-production-bundle-primary]', (node) => `bundle:${node.dataset.productionBundlePrimary || ''}`, (node) => railAttrSelector('data-production-bundle-primary', node.dataset.productionBundlePrimary || ''));
    picks('[data-production-bundle-child]', (node) => `child:${node.dataset.productionBundleChild || ''}`, (node) => railAttrSelector('data-production-bundle-child', node.dataset.productionBundleChild || ''));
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
        if (railDragJustEnded() && event.isTrusted && event.target.closest?.('[data-rail-drag],[data-rail-days]')) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      }, true);
    }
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
      : isLibraryView()
        ? libraryShellHtml()
        : renderEventCalendarShell();
    const allTypesHidden = !activeScheduleTypes().length;
    const hiddenHint = allTypesHidden && !showLoading
      ? `<div class="dash-empty-hint" role="status">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_all_types_hidden","Every schedule is hidden. Turn on Sales, Production or Other to see items here.") ?? "Every schedule is hidden. Turn on Sales, Production or Other to see items here.")}</div>`
      : '';
    const railHtml = showLoading
      ? `<div class="dash-groups"><div class="dash-rail-title">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_waiting_title","Waiting to be scheduled") ?? "Waiting to be scheduled")}</div><div class="dash-loading-rail" role="status">${firstLoadFailed ? `<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_schedule_load_error","Couldn't load the schedule") ?? "Couldn't load the schedule")}` : `<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>${loadingText}`}</div></div>`
      : renderGroups();
    // Calendar views explain an empty grid when every Show chip is off
    // (Team and Timeline show their own).
    const calendarHint = isLibraryView() ? '' : hiddenHint;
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
    return `<div class="dash-shell">${toolbarHtml()}<div class="dash-body ${isLibraryView() ? 'schedule-mode' : ''} ${!isLibraryView() ? 'events-mode' : ''} ${railFolded ? 'rail-folded' : ''}" aria-busy="${showLoading && !firstLoadFailed ? 'true' : 'false'}"><div class="dash-left">${topStatsHtml()}${firstLoadFailed ? '' : loadNotice}${calendarHint}${main}</div>${railAside}</div>${mobileTray}</div>`;
  }
  /* The page's own state for rules outside the app (the compact toast's width): classes on <body>, not
   * body:has(.dash-body), which makes every style recalculation in the document slower (GP-440). */
  function syncDocumentClasses(){
    const body = rootEl?.isConnected ? rootEl.querySelector(':scope > .dash-shell > .dash-body') : null;
    const page = (rootEl?.ownerDocument || document).body;
    page.classList.toggle('dash-open', !!body);
    page.classList.toggle('dash-schedule-mode', !!body?.classList.contains('schedule-mode'));
  }
  const SHELL_PATCH = { key:(node) => schedulePatchKey(node), preserve:['style'] };
  const shellMode = () => `${viewMode}|${isMobileScheduleLayout()}|${dataLoaded}|${scheduleLoadError}`;
  /* Draws the app. While the same view stays on screen its markup is patched, so open menus, scroll, focus and anything
   * still moving stay as they are; another view is drawn new. */
  function render(){
    if (!rootEl) return;
    syncAppWidth();
    events = visibleEvents();
    // Keyboard users keep their place: the control that had focus is found
    // again (by its data attribute) after the markup is rebuilt.
    const focusSelector = scheduleFocusSelector(document.activeElement);
    if (libraryView && !isLibraryView()) closeLibraryView();
    const mode = shellMode();
    const html = scheduleShellHtml();
    const patched = appliedSchedule.mode === mode && appliedSchedule.root === rootEl && !!rootEl.firstElementChild && !!window.PlatformUI?.patchChildren;
    const mounts = () => [...rootEl.querySelectorAll('[data-patch-opaque]')];
    const mountsBefore = patched ? new Set(mounts()) : null;
    let added = [];
    if (patched) { if (html !== appliedSchedule.html) added = window.PlatformUI.patchChildren(rootEl, html, SHELL_PATCH).added; }
    else { closeLibraryView(); rootEl.innerHTML = html; }
    appliedSchedule = { html, data:loadedScheduleKey, view:scheduleViewKey(), mode, root:rootEl };
    syncDocumentClasses();
    watchAppWidth();
    if (dataLoaded) refreshActiveScheduleSurface();
    if (patched) bindOutermost([...added, ...mounts().filter((mount) => !mountsBefore.has(mount))]);
    else bind();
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
      showSalesSchedule = false;
      showProductionSchedule = true;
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
    return [viewMode, routeDate(anchorDate), scheduleTypeRouteValue(), breakdownMode, breakdownValue, scheduleMode,
      focusedScheduleEventId, isMobileScheduleLayout()].join('|');
  }
  // Rows are matched by their id wherever they moved; the calendar mounts by element id.
  function schedulePatchKey(node){
    if (node.id) return `#${node.id}`;
    const ids = [...node.attributes].filter((attribute) => /^data-.+-(id|primary)$/.test(attribute.name)).map((attribute) => `${attribute.name}=${attribute.value}`);
    return ids.length ? ids.join('|') : null;
  }
  // A menu, a placement in progress or a save: the patch waits for it.
  function schedulingInUse(){
    return filterMenuOpen || modeMenuOpen || !!rootEl?.querySelector('.psh-menu[open]') || mobileViewMenuOpen || mobileMonthMenuOpen || mobileScheduleMenuOpen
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
    const { added } = window.PlatformUI.patchChildren(rootEl, html, SHELL_PATCH);
    appliedSchedule = { ...appliedSchedule, html, data:loadedScheduleKey, view };
    syncDocumentClasses();
    const redraw = surfaceChanged || mounts().some((mount) => !mountsBefore.has(mount));
    if (redraw) refreshActiveScheduleSurface();
    bindOutermost([...added, ...(redraw ? mounts() : [])]);
  }
  function bindOutermost(nodes){
    const scopes = [...new Set(nodes)];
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
      resetScheduleSource();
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
      const dayNumberFrom = (target) => eventCalendarMode() === 'month' && !isLibraryView()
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
      const remembered = scheduleViewFromRoute(prefs.view);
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
      const routeViewValid = scheduleViewAllowed(routeNamed);
      const routeView = routeViewValid ? routeNamed : (clean(route.scheduleView) ? (scheduleViewAllowed('week') ? 'week' : fallbackScheduleView()) : (scheduleViewAllowed(viewMode) ? viewMode : fallbackScheduleView()));
      const nextRouteDate = parseRouteDate(route.date);
      // Back/Forward with unsaved edits in the editor asks BEFORE the
      // calendar moves; "Keep editing" puts the history back on the range
      // the editor belongs to and nothing else changes.
      if (context?.source === 'popstate' && `${routeView}|${routeDate(nextRouteDate || anchorDate)}` !== shownBefore && !(await confirmRouteLeavesEditor())) return;
      viewMode = routeView;
      if (routeViewValid) routeSpecifiedView = true;
      if (nextRouteDate) {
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
    if (viewMode !== before || standaloneScheduleSurface() === 'calendar') syncScheduleRoute({ scheduleView:viewMode }, { history:'replace', source:'schedule-pins', ownedKeys:['scheduleView'] });
    render();
  });
  window.addEventListener('fm:app-flags:updated', () => syncSchedulingTab().catch(() => null));
  window.addEventListener('fm:capabilities:updated', () => syncSchedulingTab().catch(() => null));
  document.addEventListener('DOMContentLoaded', () => syncSchedulingTab().catch(() => null));
  syncSchedulingTab().catch(() => null);
  return { mount, source:scheduleSource };
  }

  const officeSchedulingApp = createSchedulingApp();
  // Crew's Schedule tab: one crew instance for the page, made when the tab is first opened.
  let crewSchedulingApp = null;
  let crewSchedulingOpenProject = (project) => window.Portal?.modules?.request?.openProject?.(project, { tab:'crew_overview' });
  window.FirstMateScheduling = {
    /** The Scheduling tab's schedule as schedule views read it (docs/architecture/schedule-views.md). */
    source:officeSchedulingApp?.source || null,
    mountCrew(root, options = {}){
      if (typeof options.openProject === 'function') crewSchedulingOpenProject = options.openProject;
      crewSchedulingApp ||= createSchedulingApp({ crew:true, openProject:(project) => crewSchedulingOpenProject(project) });
      return crewSchedulingApp.mount(root);
    },
    showCrew(){ crewSchedulingApp?.onShow?.(); }
  };
})();
