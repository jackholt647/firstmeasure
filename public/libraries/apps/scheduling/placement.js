/* libraries/apps/scheduling/placement.js
 * Placing work on the schedule: what is picked, where it would land, the bar that says so, and the save.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;

  window.FirstMateSchedulingPlacement = function FirstMateSchedulingPlacement(app){
  // The calendar's own functions; its state is read and written as app.<name>.
  const {
    T, addDays, applyRelatedEvents, assignedLabel, assigneeConflictNote, assigneeSetPatch, assignmentPayloadForEvent,
    blockedChildrenNote, canEditSchedule, changedElsewhereToast, childPreviewPatches, clean, closeAssignmentMenu,
    closeEventDraftPopover, combinedSaveReport, currentAssignmentId, decorateMaterialEvent, deletedElsewhereToast,
    editorAnchorFor, editorAssignmentUserList, escapeHtml, eventCalendarMode, eventCrewRefs, eventEnd, eventIsLocked,
    eventIsScheduled, eventProject, eventStart, eventTypeId, eventTypeMeta, floatingEventId,
    floatingEventIsDisposableDraft, fmtTime, focusRailControl, isMaterialEvent, isMobileScheduleLayout,
    isProductionEvent, isSalesEvent, isStaleSaveError, loadData, markEnter, materialDeliveryLabel,
    materialDeliveryTitle, orgId, outOfOrderNote, parseRouteDate, projectAddress, projectEventSavePayload,
    projectScheduleItems, projectTitle, projectWorkTitle, railAttrSelector, refreshActiveScheduleSurface, render,
    resolveRelatedReschedule, routeDate, saveRelatedRescheduleChanges, scheduleHaptic, scheduleInitialLoading,
    scheduleItemExists, scheduleItemNames, scheduleReadOnlyMessage, scheduleSaveErrorMessage, settleChildPreviews,
    shortWhen, showToast, startOfDay, syncScheduleRoute, updateFloatingEvent, updateLocalCalendarEvent, validDate,
    visibleEvents, visibleProjects, withScheduleHistory, withScheduleUndo, withTimeout, workCrewId, workCrewName,
    workCrewRef
  } = app;

  function dayNumber(dateValue){
    const date = new Date(`${dateValue}T12:00:00`);
    return Number.isFinite(date.getTime()) ? date.getDay() : new Date().getDay();
  }
  function appointmentWindowForDate(dateValue){
    const availability = app.schedulingConfig?.availability || app.schedulingConfig?.scheduling?.availability || {};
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
  function selectedProductionBundle(){
    if (!app.productionScheduleBundleKey) return null;
    return app.scheduleBundleGroups(app.unscheduledEvents(app.isWaitingWorkEvent))
      .find((group) => group.key === app.productionScheduleBundleKey) || null;
  }
  /* What placing a pile's primary item at the staged range shows: the primary
   * itself, then the items under it where its save will put them. Those are
   * previews (flagged __placed_child): the server places children when their
   * parent is saved, so they are shown and never saved from here. */
  function scheduleBundleDrafts(primaryDraft = app.productionScheduleDraft){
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
      ? (Scheduling.relatedScheduleRescheduleImpact(primary, projectScheduleItems(project?.id || primary.project_id), { start, end, all_day:allDay }, project || {}, { config:app.schedulingConfig }).children || [])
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
  function selectedScheduleProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(app.appointmentScheduleProjectId));
    if (visible) return visible;
    const event = selectedScheduleEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedScheduleEvent(){
    return app.allEvents.find((event) => String(event.id || '') === String(app.appointmentScheduleEventId || '')) || null;
  }
  function selectedProductionProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(app.productionScheduleProjectId));
    if (visible) return visible;
    const event = selectedProductionEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedProductionEvent(){
    return app.allEvents.find((event) => String(event.id || '') === String(app.productionScheduleEventId || '')) || null;
  }
  function selectedMaterialProject(){
    const visible = visibleProjects().find((project) => String(project.id) === String(app.materialScheduleProjectId));
    if (visible) return visible;
    const event = selectedMaterialEvent();
    const project = event ? eventProject(event) : null;
    return project?.id ? project : null;
  }
  function selectedMaterialEvent(){
    return app.allEvents.find((event) => String(event.id || '') === String(app.materialScheduleEventId || '')) || null;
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
      appointmentScheduleDraft:app.appointmentScheduleDraft,
      appointmentScheduleProjectId:app.appointmentScheduleProjectId,
      appointmentScheduleEventId:app.appointmentScheduleEventId,
      productionScheduleDraft:app.productionScheduleDraft,
      productionScheduleBundleKey:app.productionScheduleBundleKey,
      productionScheduleBundleDrafts:app.productionScheduleBundleDrafts,
      productionScheduleProjectId:app.productionScheduleProjectId,
      productionScheduleEventId:app.productionScheduleEventId,
      materialScheduleDraft:app.materialScheduleDraft,
      materialScheduleProjectId:app.materialScheduleProjectId,
      materialScheduleEventId:app.materialScheduleEventId
    });
  }
  function applyPlacementHistory(state){
    if (!state) return;
    app.appointmentScheduleDraft = clonePlacementValue(state.appointmentScheduleDraft);
    app.appointmentScheduleProjectId = state.appointmentScheduleProjectId || '';
    app.appointmentScheduleEventId = state.appointmentScheduleEventId || '';
    app.productionScheduleDraft = clonePlacementValue(state.productionScheduleDraft);
    app.productionScheduleBundleKey = state.productionScheduleBundleKey || '';
    app.productionScheduleBundleDrafts = clonePlacementValue(state.productionScheduleBundleDrafts || []);
    app.productionScheduleProjectId = state.productionScheduleProjectId || '';
    app.productionScheduleEventId = state.productionScheduleEventId || '';
    app.materialScheduleDraft = clonePlacementValue(state.materialScheduleDraft);
    app.materialScheduleProjectId = state.materialScheduleProjectId || '';
    app.materialScheduleEventId = state.materialScheduleEventId || '';
    render();
  }
  /* Picks a waiting item to be placed (its id as waitingItems names it) and shows the placing state. A visit that has its
   * time and only misses a person is opened on its day instead, unless it is picked `toMove` (dragged).
   * -> true when picked, false when `toggle` put it back down, null when refused. */
  async function selectWaiting(waitingId = '', { toggle = false, toMove = false } = {}){
    const at = String(waitingId).indexOf(':');
    const type = waitingId.slice(0, at), id = waitingId.slice(at + 1);
    const event = ['event', 'child'].includes(type) ? app.allEvents.find((item) => String(item.id || '') === id) : null;
    const bundle = type === 'bundle' ? app.scheduleBundleGroups(app.unscheduledEvents(app.isWaitingWorkEvent)).find((item) => item.key === id) : null;
    if (type === 'project' ? !app.projects.some((project) => String(project.id) === id) : !event && !bundle?.primary) return null;
    // A lone delivery is placed as a delivery, not as a work bundle.
    const delivery = type === 'child' && isMaterialEvent(event) ? event : bundle && isMaterialEvent(bundle.primary) && !bundle.dependents.length ? bundle.primary : null;
    const kind = selectedPlacementKind();
    const picked = type === 'event' ? kind === 'sales' && String(app.appointmentScheduleEventId || '') === id
      : type === 'project' ? kind === 'production' && app.productionScheduleProjectId === id && !app.productionScheduleEventId
        : type === 'child' ? app.bundleChildIsSelected(event)
          : delivery ? app.materialScheduleEventId === String(delivery.id) : app.productionScheduleBundleKey === id;
    if (picked && !toggle) return true;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_4bf3626be3cad1","View only") ?? "View only"), scheduleReadOnlyMessage(), app.VIEW_ONLY_TOAST);
      return null;
    }
    // A placement being saved can't be switched away from mid-save.
    if (placementSaveBusy()) return null;
    closeAssignmentMenu();
    if (!app.eventEditorEventId) closeEventDraftPopover();
    clearPlacementSelection();
    app.eventDraftPopoverId = '';
    app.eventEditorEventId = '';
    app.eventDraftProjectQuery = '';
    app.eventCustomerDetailsOpen = false;
    app.eventEquipmentDetailsOpen = false;
    if (picked) { render(); return false; }
    if (delivery) {
      app.materialScheduleProjectId = String(delivery.project_id || '');
      app.materialScheduleEventId = String(delivery.id || '');
      app.focusedScheduleEventId = app.materialScheduleEventId;
    } else if (type === 'event') {
      const start = eventIsScheduled(event) ? eventStart(event) : null;
      if (start && !toMove && !app.isLibraryView()) {
        app.anchorDate = startOfDay(start) || app.anchorDate;
        syncScheduleRoute({ date:routeDate() }, { history:'replace', source:'scheduling-date', ownedKeys:['date'] });
        render();
        openOnCalendar(id);
        return true;
      }
      app.appointmentScheduleProjectId = String(event.project_id || eventProject(event).id || '');
      app.appointmentScheduleEventId = id;
    } else if (type === 'project') {
      app.productionScheduleProjectId = id;
      const project = selectedProductionProject() || {};
      app.productionScheduleDraft = {
        id:'__production_event_draft', event_id:'', event_type_default_id:'project_work', type_id:'project_work',
        title:projectWorkTitle(project), project_id:project.id || id, project_title:projectTitle(project),
        project_address:projectAddress(project, {}), description:''
      };
    } else if (type === 'bundle') {
      const primary = bundle.primary;
      app.productionScheduleBundleKey = id;
      app.productionScheduleProjectId = String(primary.project_id || bundle.project?.id || '');
      app.productionScheduleEventId = String(primary.id || '');
      app.productionScheduleDraft = {
        ...primary, event_id:primary.id, title:primary.title || projectTitle(bundle.project, primary),
        project_title:projectTitle(bundle.project, primary), project_address:projectAddress(bundle.project, primary),
        start:null, end:null, all_day:true, schedule_granularity:'date'
      };
    } else {
      app.productionScheduleProjectId = String(event.project_id || '');
      app.productionScheduleEventId = id;
      app.productionScheduleDraft = {
        id:event.id, event_id:event.id, event_type_default_id:eventTypeId(event) || 'project_work', type_id:eventTypeId(event) || 'project_work',
        title:event.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start:null, end:null, all_day:event.all_day !== false,
        schedule_granularity:event.schedule_granularity || (event.all_day === false ? 'time' : 'date'),
        resource_refs:window.PlatformScheduling?.eventResources?.(event) || []
      };
    }
    render();
    return true;
  }
  function clearPlacementSelection(){
    leaveBanner();
    app.appointmentScheduleDraft = null;
    app.appointmentScheduleProjectId = '';
    app.appointmentScheduleEventId = '';
    app.productionScheduleDraft = null;
    app.productionScheduleBundleKey = '';
    app.productionScheduleBundleDrafts = [];
    app.productionScheduleProjectId = '';
    app.productionScheduleEventId = '';
    app.materialScheduleDraft = null;
    app.materialScheduleProjectId = '';
    app.materialScheduleEventId = '';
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
    if (app.productionScheduleDraft?.start) { add(app.productionScheduleDraft.id); add(app.productionScheduleDraft.event_id); }
    app.productionScheduleBundleDrafts.forEach((draft) => { if (draft?.start) { add(draft.id); add(draft.event_id); } });
    if (app.materialScheduleDraft?.start) { add(app.materialScheduleDraft.id); add(app.materialScheduleDraft.event_id); }
    if (app.appointmentScheduleDraft?.start) add(app.appointmentScheduleEventId);
    return ids;
  }
  /* A waiting item moved straight on the calendar (e.g. an unassigned
   * appointment dropped into a rep's Routing row) is saved by that move. When
   * that leaves it scheduled and assigned, placing it is finished: clear the
   * selection so the rail tile, banner and chip update at once (the rail and
   * banner live outside the calendar surface, so the tab re-renders). */
  function settlePlacementSelectionAfterSave(saved = {}){
    const id = String(saved?.id || '');
    if (!id || id !== String(app.appointmentScheduleEventId || '')) return false;
    if (eventIsScheduled(saved) && currentAssignmentId(saved)) clearPlacementSelection();
    render();
    return true;
  }
  function isPlacementDraftEvent(event = null){
    if (!event?.id || event.floating_event === true || String(event.id || '').startsWith('floating_')) return false;
    return event.__draft === true || placementDraftIds().has(clean(event.id));
  }
  /* The waiting item currently being placed (rail selection or vehicle), or
   * null. An already-placed event that is merely open in the editor is not a
   * placement. */
  function placementWaitingItem(){
    const kind = selectedPlacementKind();
    if (kind === 'materials') {
      const event = selectedMaterialEvent();
      return event && !eventIsScheduled(event) ? { kind, label:materialDeliveryLabel(event), start:app.materialScheduleDraft?.start || null, click:true } : null;
    }
    if (kind === 'production') {
      const bundle = selectedProductionBundle();
      if (bundle?.primary) {
        const extra = Math.max(0, (bundle.events || []).length - 1);
        return { kind, label:`${clean(bundle.primary.title) || projectTitle(bundle.project, bundle.primary)}${extra ? ` +${extra}` : ''}`, start:app.productionScheduleDraft?.start || null, click:true };
      }
      const event = selectedProductionEvent();
      if (event) return !eventIsScheduled(event) ? { kind, label:clean(event.title) || projectTitle(eventProject(event), event), start:app.productionScheduleDraft?.start || null, click:true } : null;
      const project = selectedProductionProject();
      return project ? { kind, label:projectTitle(project), start:app.productionScheduleDraft?.start || null, click:true } : null;
    }
    if (kind === 'sales') {
      const event = selectedScheduleEvent();
      if (!event || (eventIsScheduled(event) && currentAssignmentId(event))) return null;
return { kind, label:projectTitle(eventProject(event), event), start:app.appointmentScheduleDraft?.start || null, scheduled:eventIsScheduled(event) };
    }
    return null;
  }
  /* What is being placed, while it is: its name and a way out. The calendar itself previews it under the pointer. */
  function placementBannerHtml(){
    const item = scheduleInitialLoading() ? null : placementWaitingItem();
    if (!item || app.placementSaveInFlight) return '';
    const cancel = escapeHtml(T('m_cbef679b21abb4', 'Cancel'));
    return `<div class="dash-placement-banner" data-placement-banner role="status"><i class="fas fa-hand-pointer" aria-hidden="true"></i><span>${escapeHtml(T('sch_pick_day', 'Pick a day for'))} <strong>${escapeHtml(item.label)}</strong></span><button type="button" data-placement-cancel aria-label="${cancel}" title="${cancel}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>`;
  }
  // It goes the way it came: the page drops it at once, a copy fades where it was.
  function leaveBanner(){
    const banner = app.rootEl?.querySelector('[data-placement-banner]'), motion = window.FirstMateScheduleViews?.motion;
    if (!banner || !motion || motion.still()) return;
    const box = banner.getBoundingClientRect(), copy = banner.cloneNode(true);
    copy.removeAttribute('data-placement-banner');
    copy.setAttribute('aria-hidden', 'true');
    copy.classList.remove('enter');
    copy.style.cssText = `position:fixed;left:${box.left}px;top:${box.top}px;right:auto;bottom:auto;width:${box.width}px;margin:0;z-index:900`;
    document.body.append(copy);
    void motion.leave(copy, 'pop');
  }
  function bindPlacementBanner(scope = app.rootEl){
    scope?.querySelectorAll?.('[data-placement-cancel]').forEach((btn) => btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelPlacement();
    }));
    // The floating banner must not cover the calendar's last row: the
    // calendar scrollers get that much room at the bottom (CSS var).
    const banner = (scope?.matches?.('[data-placement-banner]') ? scope : scope?.querySelector?.('.dash-schedule-card>[data-placement-banner]')) || null;
    const card = banner?.closest?.('.dash-schedule-card');
    if (card && banner) requestAnimationFrame(() => {
      if (!banner.isConnected) return;
      card.style.setProperty('--dash-banner-space', `${Math.ceil(banner.offsetHeight + 24)}px`);
    });
    // GP-493: it slides in when placing starts, not on every re-render.
    const shown = app.rootEl?.querySelector?.('.dash-schedule-card>[data-placement-banner]') || null;
    app.placementBannerEnterAt = markEnter(shown ? [shown] : [], 'enter', shown ? 'banner' : '', app.placementBannerEnterAt);
  }
  // The rail control of the item being placed, so focus can go back to it
  // when placing ends (instead of dropping to <body>).
  function placementRailFocusSelector(){
    if (app.productionScheduleBundleKey) return railAttrSelector('data-production-bundle-primary', app.productionScheduleBundleKey);
    const kind = selectedPlacementKind();
    if (kind === 'materials' && app.materialScheduleEventId) return `${railAttrSelector('data-production-bundle-child', app.materialScheduleEventId)},${railAttrSelector('data-production-event-id', app.materialScheduleEventId)}`;
    if (kind === 'production' && app.productionScheduleEventId) return railAttrSelector('data-production-bundle-child', app.productionScheduleEventId);
    if (kind === 'production' && app.productionScheduleProjectId) return `[data-production-project-id="${window.CSS?.escape ? window.CSS.escape(app.productionScheduleProjectId) : app.productionScheduleProjectId}"]:not([data-production-event-id])`;
    if (kind === 'sales' && app.appointmentScheduleEventId) return railAttrSelector('data-schedule-event-id', app.appointmentScheduleEventId);
    return '';
  }
  function cancelPlacement(){
    const focusSelector = placementRailFocusSelector();
    clearPlacementSelection();
    if (!app.eventEditorEventId && !app.eventDraftPopoverId) closeEventDraftPopover();
    render();
    if (focusSelector) focusRailControl(`.dash-right ${focusSelector.split(',').join(',.dash-right ')}`);
  }
  // Escape stops placing when nothing is layered above the calendar; open
  // popovers and dialogs handle their own Escape first.
  function placementEscapeHandler(event){
    if (event.key !== 'Escape' || event.defaultPrevented || !app.rootEl?.isConnected) return;
    const panel = app.rootEl.closest?.('.fm-tabpanel');
    if (panel && !panel.classList.contains('active')) return;
    const item = placementWaitingItem();
    if (!item) return;
    if (document.querySelector('.dash-event-popover,.dash-assignee-popover,.dash-modal-backdrop,.fm-dialog-backdrop')) return;
    if (event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    event.preventDefault();
    if (!placementSaveBusy()) cancelPlacement();
  }
  /* True (and tells the user) while a placement save is in flight: Esc,
   * Cancel, Discard and switching the rail selection wait for it. */
  function placementSaveBusy(){
    if (!app.placementSaveInFlight) return false;
    const now = Date.now();
    if (now - (placementSaveBusy._last || 0) > 2500) {
      placementSaveBusy._last = now;
      showToast(T('m_placement_saving', 'Saving…'), '', { tone:'info' });
    }
    return true;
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
  function salesOverlapWarning(event = {}){
    const assigneeId = currentAssignmentId(event);
    const start = eventStart(event);
    const end = eventEnd(event);
    if (!assigneeId || !start || !end) return '';
    const clash = app.allEvents.find((other) => String(other.id || '') !== String(event.id || '')
      && isSalesEvent(other) && eventIsScheduled(other)
      && !['cancelled','canceled'].includes(clean(other.status).toLowerCase())
      && currentAssignmentId(other) === assigneeId
      && eventStart(other) < end && start < eventEnd(other));
    return clash ? ` ${assignedLabel(event)} is double-booked with ${projectTitle(eventProject(clash), clash)} at ${fmtTime(eventStart(clash))}.` : '';
  }
  function selectedEventCalendarDraft(){
    // Only a never-saved floating event is a draft; a stored one (scheduled,
    // or an equipment window with its own status) keeps its normal styling
    // while its editor is open.
    const floatingDraft = app.floatingEvents.find((event) => String(event.id || '') === String(app.eventDraftPopoverId || '') && floatingEventIsDisposableDraft(event));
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
        start: app.materialScheduleDraft?.start || (scheduled ? eventStart(event) : null),
        end: app.materialScheduleDraft?.end || (scheduled ? eventEnd(event) : null),
        all_day: app.materialScheduleDraft?.all_day ?? event.all_day ?? true,
        schedule_granularity: app.materialScheduleDraft?.schedule_granularity || event.schedule_granularity || 'date',
        ...stagedDraftText(app.materialScheduleDraft)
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
        start: app.productionScheduleDraft?.start || (eventIsScheduled(event) ? eventStart(event) : null),
        end: app.productionScheduleDraft?.end || (eventIsScheduled(event) ? eventEnd(event) : null),
        all_day: app.productionScheduleDraft?.all_day ?? event.all_day ?? true,
        schedule_granularity: app.productionScheduleDraft?.schedule_granularity || event.schedule_granularity || (event.all_day === false ? 'time' : 'date'),
        // The draft editor's crew/people choice shows on the draft chip.
        assignee_label: (app.productionScheduleDraft ? (clean(app.productionScheduleDraft.assignee_label) || workCrewName(app.productionScheduleDraft)) : '') || workCrewName(event) || 'Unassigned',
        ...(Array.isArray(app.productionScheduleDraft?.resource_refs) ? { resource_refs:app.productionScheduleDraft.resource_refs } : {}),
        ...(Array.isArray(app.productionScheduleDraft?.assigned_user_ids) ? { assigned_user_ids:app.productionScheduleDraft.assigned_user_ids, assigned_users:app.productionScheduleDraft.assigned_users || [], assigned_user_id:app.productionScheduleDraft.assigned_user_id || '', assigned_user_name:app.productionScheduleDraft.assigned_user_name || '' } : {}),
        // Title/notes typed in the draft editor show on the draft chip.
        ...stagedDraftText(app.productionScheduleDraft)
      });
      if (project?.id) return (app.productionScheduleDraft ? draftWithIsoRange(app.productionScheduleDraft) : null) || {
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
    const assignment = salesDraftAssignment(app.appointmentScheduleDraft, event);
    return draftWithIsoRange({
      id: event.id,
      event_id: event.id,
      event_type_default_id: eventTypeId(event) || 'sales_appointment',
      type_id: eventTypeId(event) || 'sales_appointment',
      title: event.title || (globalThis.PlatformLanguage?.text("scheduling","m_600f41e7dca79d","Sales Appointment") ?? "Sales Appointment"),
      project_title: projectTitle(project, event),
      project_address: projectAddress(project, event),
      start: app.appointmentScheduleDraft?.start || eventStart(event),
      end: app.appointmentScheduleDraft?.start ? salesDraftEnd(event) : eventEnd(event),
      all_day: app.appointmentScheduleDraft?.start ? false : event.all_day === true,
      schedule_granularity: app.appointmentScheduleDraft?.start ? 'time' : (event.schedule_granularity || 'time'),
      ...assignment,
      assignee_label: salesAssignmentLabel(assignment),
      // The chip/tooltip names the salesperson (never a raw user id).
      __assignee_names: currentAssignmentId(assignment) ? [salesAssignmentLabel(assignment)] : [],
      ...stagedDraftText(app.appointmentScheduleDraft),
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
  function eventCalendarDefaultDraftPayload(range = {}, requestedMode = app.scheduleMode){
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
        id: app.materialScheduleEventId || '__material_event_draft',
        event_id: app.materialScheduleEventId || '',
        project_id: project?.id || event?.project_id || app.materialScheduleProjectId || '',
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
      const placementAssigneeSource = Array.isArray(app.productionScheduleDraft?.resource_refs) ? app.productionScheduleDraft : (selectedEvent || {});
      return {
        id: app.productionScheduleEventId || '__production_event_draft',
        event_id: app.productionScheduleEventId || '',
        event_type_default_id: eventTypeId(selectedEvent || {}) || 'project_work',
        type_id: eventTypeId(selectedEvent || {}) || 'project_work',
        project_id: project?.id || app.productionScheduleProjectId || '',
        title: selectedEvent?.title || clean(app.productionScheduleDraft?.title) || projectWorkTitle(project || {}),
        project_title: projectTitle(project || {}, app.productionScheduleDraft || {}),
        project_address: projectAddress(project || {}, app.productionScheduleDraft || {}),
        assignee_label: workCrewName(placementAssigneeSource) || 'Unassigned',
        default_duration_ms: selectedEvent ? placementDefaultDurationMs(selectedEvent) : 86400000,
        resource_refs: window.PlatformScheduling?.eventResources?.(placementAssigneeSource) || []
      };
    }
    const event = selectedScheduleEvent();
    const project = eventProject(event || {});
    const assignment = salesDraftAssignment(app.appointmentScheduleDraft, event);
    return {
      id: app.appointmentScheduleEventId || '__sales_event_draft',
      event_id: app.appointmentScheduleEventId || '',
      event_type_default_id: eventTypeId(event || {}) || 'sales_appointment',
      type_id: eventTypeId(event || {}) || 'sales_appointment',
      project_id: project?.id || app.appointmentScheduleProjectId || event?.project_id || '',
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
    if (!start || !placementWaitingItem()) return next;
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
      const duration = Math.max(15, Number(event.duration_minutes || app.schedulingConfig?.event_types?.sales_appointment?.duration_minutes || 60));
      return unchanged({ ...next, start:timedStart, end:new Date(timedStart.getTime() + duration * 60000), all_day:false, schedule_granularity:'time' });
    }
    // A drag of a staged draft is the user's explicit choice of day/time.
    if (drag || !['production', 'materials'].includes(kind)) return next;
    const source = kind === 'materials' ? selectedMaterialEvent() : selectedProductionEvent();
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
    if (!start || !end || end <= start || !placementWaitingItem()) return next;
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
  function placeOnCalendarCell(cell){
    const day = parseRouteDate(cell?.dataset?.prsDate);
    if (!cell || !day || !placementWaitingItem()) return false;
    const timed = cell.matches('.prs-slot') && /^\d{1,2}:\d{2}$/.test(clean(cell.dataset.prsTime));
    const start = startOfDay(day);
    if (timed) {
      const [hours, minutes] = clean(cell.dataset.prsTime).split(':').map(Number);
      start.setHours(hours, minutes, 0, 0);
    }
    const range = { start, end:timed ? new Date(start.getTime() + 60 * 60000) : addDays(start, 1), all_day:!timed, schedule_granularity:timed ? 'time' : 'date' };
    void placeNow(placementNaturalRange({ ...eventCalendarDefaultDraftPayload({ ...range, allDay:!timed }), ...range }));
    return true;
  }
  /* Keyboard: while something is being placed the days (a month's, the all-day row's) are tab stops; Enter or Space
   * places it there. */
  const keyPlaceBound = new WeakSet();
  function enableKeyboardPlacement(mount){
    const item = placementWaitingItem();
    if (!mount || !item || !canEditSchedule()) return;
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
        placeOnCalendarCell(cell);
      });
    });
  }
  /* Placing saves at once: what is picked goes where it was clicked, dropped or drawn, and shows there before the save
   * answers. Undo is in the message. A visit nobody goes to yet opens beside its place, to pick who. */
  async function placeNow(next){
    if (!next?.start || !placementWaitingItem() || !canEditSchedule() || placementSaveBusy()) return;
    applyEventCalendarDraft(next);
    const visit = selectedPlacementKind() === 'sales' ? selectedScheduleEvent() : null;
    const needsPerson = !!visit && !currentAssignmentId(salesDraftAssignment(app.appointmentScheduleDraft, visit));
    const saving = savePicked();
    if (needsPerson && !isMobileScheduleLayout()) requestAnimationFrame(() => openOnCalendar(String(visit.id)));
    await saving;
  }
  /** Saves what is picked where it is staged. A question answered with Cancel leaves it picked, off the calendar. */
  async function savePicked(){
    const kind = selectedPlacementKind();
    if (kind === 'production' && app.productionScheduleBundleKey) app.productionScheduleBundleDrafts = scheduleBundleDrafts(app.productionScheduleDraft);
    if (kind === 'materials') await confirmMaterialDraft();
    else if (kind === 'production') await (app.productionScheduleBundleKey ? confirmProductionBundleDraft(app.productionScheduleDraft) : confirmProductionDraft(app.productionScheduleDraft));
    else if (kind === 'sales') await confirmDashboardDraft();
    if (!placementWaitingItem()?.start) return;
    app.productionScheduleBundleDrafts = [];
    for (const key of ['productionScheduleDraft', 'materialScheduleDraft', 'appointmentScheduleDraft']) {
      if (app[key]?.start) app[key] = { ...app[key], start:null, end:null, start_at:'', end_at:'' };
    }
    render();
  }
  /** The editor of a stored item, beside it on the calendar. */
  function openOnCalendar(id = ''){
    const event = app.allEvents.find((item) => String(item.id || '') === String(id));
    if (!event || app.isLibraryView()) return;
    app.openPlacedCalendarEvent(event, { element:editorAnchorFor(id), who:true });
  }
  /** What a placement says: where it went, and a line only for what else it caused. */
  function placedToast(event = {}, { report = null, linked = 0, outOfOrder = 0, note = '' } = {}){
    const problem = `${outOfOrderNote(outOfOrder)}${assigneeConflictNote(report)}${blockedChildrenNote(report)}${note}`.trim();
    const moved = linked ? T('sch_linked_moved', '{count, plural, one {1 linked item moved too} other {# linked items moved too}}', { count:linked }) : '';
    showToast(T('sch_placed_on', 'Placed {when}', { when:shortWhen(event) }), [moved, problem].filter(Boolean).join('. '), !problem);
  }
  /** Nothing was stored: the item waits again, and Try again places it where it was put. */
  function notPlacedToast(error, staged){
    const lost = placementSaveTimedOut(error) || placementNetworkFailed(error);
    showToast(T('sch_not_saved', 'Not saved'), lost ? T('sch_no_answer', 'The server could not be reached') : scheduleSaveErrorMessage(error, ''), false);
    app.appendToastAction(T('sch_try_again', 'Try again'), () => {
      if (placementSaveBusy()) return;
      applyPlacementHistory(staged);
      if (placementWaitingItem()?.start) void savePicked();
    });
  }
  function applyEventCalendarDraft(next){
    if (!next?.start) return;
    if (next.floating_event === true || String(next.id || '').startsWith('floating_')) {
      updateFloatingEvent(next);
      return;
    }
    const placementKind = selectedPlacementKind() || app.scheduleMode;
    if (placementKind === 'materials') {
      applyMaterialScheduleDraft(next);
      return;
    }
    if (placementKind === 'production') {
      app.productionScheduleProjectId = String(selectedProductionProject()?.id || selectedProductionEvent()?.project_id || app.productionScheduleProjectId || '');
      app.productionScheduleEventId = String(next.event_id || app.productionScheduleEventId || '');
      app.productionScheduleDraft = {
        ...(app.productionScheduleDraft || {}),
        ...next,
        id: next.id || app.productionScheduleEventId || '__production_event_draft',
        event_id: next.event_id || app.productionScheduleEventId || '',
        title: next.title || (globalThis.PlatformLanguage?.text("scheduling","m_2ac9ecd66d638b","New Event") ?? "New Event"),
        start: next.start,
        end: next.end || addDays(new Date(next.start), 1),
        all_day: next.all_day !== false,
        schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date'),
        // A calendar move never drops what was typed in the draft editor.
        ...stagedDraftText(app.productionScheduleDraft)
      };
      return;
    }
    // Only the time comes from the calendar; any assignee already chosen for
    // the draft (popover, chip menu) is kept, and so is a length set in the
    // draft editor.
    app.appointmentScheduleDraft = salesDraftAtStart(next.start, next.all_day === false ? next.end : null);
    app.appointmentScheduleEventId = String(next.event_id || app.appointmentScheduleEventId || '');
    app.appointmentScheduleProjectId = String(selectedScheduleEvent()?.project_id || app.appointmentScheduleProjectId || '');
  }
  /* The sales placement draft's end: the one set in its editor (or by the
   * calendar) when it follows the start, else start + the appointment length. */
  function salesDraftEnd(event = selectedScheduleEvent() || {}){
    const start = validDate(app.appointmentScheduleDraft?.start);
    if (!start) return eventEnd(event);
    const end = validDate(app.appointmentScheduleDraft?.end);
    if (end && end > start) return end;
    const storedStart = eventStart(event);
    const storedEnd = eventEnd(event);
    const minutes = storedStart && storedEnd && storedEnd > storedStart && event.all_day !== true
      ? Math.round((storedEnd.getTime() - storedStart.getTime()) / 60000)
      : Number(event.duration_minutes || app.schedulingConfig?.event_types?.sales_appointment?.duration_minutes || 60);
    return new Date(start.getTime() + Math.max(15, minutes) * 60000);
  }
  // Moves the sales draft to `start`, keeping its length unless `end` is given.
  function salesDraftAtStart(start, end = null){
    const nextStart = validDate(start);
    if (!nextStart) return app.appointmentScheduleDraft;
    const previousStart = validDate(app.appointmentScheduleDraft?.start);
    const previousEnd = previousStart ? salesDraftEnd() : null;
    const nextEnd = validDate(end) && validDate(end) > nextStart
      ? validDate(end)
      : (previousStart && previousEnd ? new Date(nextStart.getTime() + (previousEnd.getTime() - previousStart.getTime())) : null);
    const { end:_previous, end_at:_previousAt, start_at:_previousStartAt, ...rest } = app.appointmentScheduleDraft || {};
    return { ...rest, start:nextStart, ...(nextEnd ? { end:nextEnd } : {}) };
  }
  function applyMaterialScheduleDraft(next){
    if (!next?.start) return;
    const event = selectedMaterialEvent();
    app.materialScheduleProjectId = String(event?.project_id || app.materialScheduleProjectId || '');
    app.materialScheduleEventId = String(event?.id || next.event_id || next.id || app.materialScheduleEventId || '');
    app.materialScheduleDraft = {
      ...(app.materialScheduleDraft || event || {}),
      ...next,
      id: event?.id || next.id || app.materialScheduleEventId,
      event_id: event?.id || next.event_id || app.materialScheduleEventId,
      start: next.start,
      end: next.end || (next.all_day === false ? new Date(new Date(next.start).getTime() + 60 * 60000) : addDays(new Date(next.start), 1)),
      all_day: next.all_day !== false,
      schedule_granularity: next.schedule_granularity || (next.all_day === false ? 'time' : 'date'),
      ...stagedDraftText(app.materialScheduleDraft)
    };
  }
  async function confirmDashboardDraftNow(){
    const Scheduling = window.PlatformScheduling;
    const project = selectedScheduleProject();
    if (!Scheduling || !project?.id || !app.appointmentScheduleDraft?.start) return;
    const existing = selectedScheduleEvent();
    const wasScheduled = !!existing && eventIsScheduled(existing);
    const draftStart = new Date(app.appointmentScheduleDraft.start);
    const timeChanged = !wasScheduled || eventStart(existing)?.getTime() !== draftStart.getTime();
    const eventType = app.schedulingConfig?.event_types?.sales_appointment || {};
    // Lane/menu/popover choice, else the appointment keeps its salesperson.
    const assignment = salesDraftAssignment(app.appointmentScheduleDraft, existing);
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
          title: app.appointmentScheduleDraft.title || existing.title || clean(Scheduling.autoEventTitle?.(app.schedulingConfig, existing, project)) || 'Sales Appointment',
          project_title: app.appointmentScheduleDraft.project_title || existing.project_title || projectTitle(project, existing),
          title_is_custom: app.appointmentScheduleDraft.title_is_custom === true || existing.title_is_custom === true,
          // Notes cleared in the draft editor stay cleared.
          description: (typeof app.appointmentScheduleDraft.description === 'string' ? app.appointmentScheduleDraft.description : existing.description) || '',
          notes: (typeof app.appointmentScheduleDraft.description === 'string' ? app.appointmentScheduleDraft.description : existing.notes) || '',
          customer_visible: app.appointmentScheduleDraft.customer_visible === true,
          customer_show_title: app.appointmentScheduleDraft.customer_show_title !== false,
          customer_show_crew: app.appointmentScheduleDraft.customer_show_crew === true,
          customer_description: clean(app.appointmentScheduleDraft.customer_description),
          updated_at: new Date().toISOString(),
        }
      : Scheduling.createProjectEvent(project, 'sales_appointment', {
          id: placementNewItemId(app.appointmentScheduleDraft),
          start: app.appointmentScheduleDraft.start,
          durationMinutes: draftMinutes || Number(eventType.duration_minutes || 60),
          ...assignment,
          title: app.appointmentScheduleDraft.title || clean(Scheduling.autoEventTitle?.(app.schedulingConfig, { event_type_default_id:'sales_appointment' }, project)) || 'Sales Appointment',
          project_title: app.appointmentScheduleDraft.project_title || projectTitle(project),
          title_is_custom: app.appointmentScheduleDraft.title_is_custom === true,
          description: app.appointmentScheduleDraft.description || '',
          notes: app.appointmentScheduleDraft.description || '',
          customer_visible: app.appointmentScheduleDraft.customer_visible === true,
          customer_show_title: app.appointmentScheduleDraft.customer_show_title !== false,
          customer_show_crew: app.appointmentScheduleDraft.customer_show_crew === true,
          customer_description: clean(app.appointmentScheduleDraft.customer_description),
        }, app.schedulingConfig);
    // Drawn first: the appointment shows where it was placed before the save
    // answers; a failed or refused save puts the calendar back (and gives the
    // draft back when nothing was stored).
    if (app.eventDraftPopoverId === String(event.id || '') || (!app.eventEditorEventId && !app.eventDraftPopoverId)) closeEventDraftPopover();
    const staged = placementStateSnapshot();
    const shownPlacement = showPlacementLocally(project, [event]);
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(event), app.schedulingConfig));
    } catch (error) {
      shownPlacement.putBack();
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, event.id); return; }
      notPlacedToast(error, staged);
      return;
    }
    updateLocalCalendarEvent(event.id, saved?.event || event);
    applyRelatedEvents(saved);
    app.events = visibleEvents();
    refreshActiveScheduleSurface();
    await loadData({ force: true }).catch(() => null);
    placedToast(event, { report:saved });
  }
  /* One placement at a time until it is drawn: a double click never saves twice. Once it shows where it was placed there
   * is nothing left to guard: releasePlacementSave lets the next one start while this one saves. */
  let placementSaveRun = 0;
  function runPlacementSave(task){
    const ids = [app.appointmentScheduleEventId, app.productionScheduleEventId, app.materialScheduleEventId, ...app.productionScheduleBundleDrafts.map((draft) => draft.id)].map(clean).filter(Boolean);
    const projectId = clean(app.productionScheduleProjectId || app.appointmentScheduleProjectId || app.materialScheduleProjectId);
    return withScheduleUndo((globalThis.PlatformLanguage?.text("scheduling","m_undo_place","Placement") ?? "Placement"), ids, () => savePlacement(task), projectId);
  }
  async function savePlacement(task){
    if (app.placementSaveInFlight) { placementSaveBusy(); return undefined; }
    app.placementSaveInFlight = true;
    const run = ++placementSaveRun;
    app.rootEl?.classList.add('dash-placement-busy');
    suppressPlacementFollowUpClick();
    try {
      return await task();
    } finally {
      if (run === placementSaveRun) releasePlacementSave();
    }
  }
  function releasePlacementSave(){
    app.placementSaveInFlight = false;
    app.rootEl?.classList.remove('dash-placement-busy');
  }
  /* The second click of a double click lands on the item just placed: swallowed
   * briefly, so it doesn't open that item or start a new one. */
  function suppressPlacementFollowUpClick(){
    const scope = app.rootEl;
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
    // click-to-create gesture on pointerdown, so it is swallowed too.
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
  /* A save that gets no answer gives up after a while (a new item keeps its
   * client id, so a late first save and Try again write the same item). A
   * typed timeout error from the platform API is treated the same way. */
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
    const deleted = error?.deleted === true || (!!eventId && app.dataLoaded && !scheduleItemExists(eventId));
    if (deleted) {
      if (eventId && placementDraftIds().has(clean(eventId))) { clearPlacementSelection(); render(); }
      deletedElsewhereToast();
    } else changedElsewhereToast(error);
  }
  function placementNetworkFailed(error = null){
    return !!error && (error.name === 'TypeError' || /failed to fetch|networkerror|network request failed|load failed/i.test(clean(error.message)));
  }
  /* One stable client id per staged new item: stored on the live draft (and
   * on the object passed in), reused by every save attempt of it. */
  function placementNewItemId(draft = null){
    const holders = [draft, app.productionScheduleDraft && clean(app.productionScheduleDraft.id) === clean(draft?.id) ? app.productionScheduleDraft : null, app.appointmentScheduleDraft === draft ? app.appointmentScheduleDraft : null].filter((item) => item && typeof item === 'object');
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
      fresh = result?.document ? (window.PlatformScheduling?.eventsFromProjects?.([result.document], app.schedulingConfig || {}) || []) : [];
    } catch (error) { return false; }
    const known = new Set(app.allEvents.map((item) => clean(item.id)));
    const added = fresh.filter((item) => (isProductionEvent(item) || isMaterialEvent(item)) && !known.has(clean(item.id)) && !['cancelled', 'canceled'].includes(clean(item.status).toLowerCase()));
    if (!added.length) return false;
    clearPlacementSelection();
    await loadData({ force:true });
    render();
    showToast((globalThis.PlatformLanguage?.text("scheduling","m_726e40e486f63a","Already scheduled by someone else") ?? "Already scheduled by someone else"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_a3b2dbc414d7d8",`${v0} got ${v1} while you were placing it. The calendar now shows it — nothing new was created.`,{v0,v1}) ?? `${v0} got ${v1} while you were placing it. The calendar now shows it — nothing new was created.`)(projectTitle(project),scheduleItemNames(added)), app.STALE_TOAST);
    return true;
  }
  function confirmProductionDraft(draft = app.productionScheduleDraft){ return runPlacementSave(() => confirmProductionDraftNow(draft)); }
  function confirmProductionBundleDraft(primaryDraft = app.productionScheduleDraft){ return runPlacementSave(() => confirmProductionBundleDraftNow(primaryDraft)); }
  function confirmMaterialDraft(draft = app.materialScheduleDraft){ return runPlacementSave(() => confirmMaterialDraftNow(draft)); }
  function confirmDashboardDraft(){ return runPlacementSave(() => confirmDashboardDraftNow()); }
  async function confirmProductionDraftNow(draft = app.productionScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const project = selectedProductionProject();
    if (!Scheduling || !project?.id || !draft?.start) return;
    const placing = !selectedProductionEvent() || !eventIsScheduled(selectedProductionEvent());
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
    const staged = [draft, app.productionScheduleDraft].filter(Boolean);
    const crewSource = staged.find((item) => Array.isArray(item.resource_refs)) || existing || {};
    const peopleSource = staged.find((item) => Array.isArray(item.assigned_user_ids)) || existing || {};
    const assignment = assigneeSetPatch(existing || {}, eventCrewRefs(crewSource), editorAssignmentUserList(peopleSource));
    const event = existing
      ? { ...Scheduling.updateProjectEventRange({ ...existing, ...assignment }, payload), ...editorFieldsFromDraft(draft), ...(placing ? { status:'scheduled' } : {}) }
      // A new item keeps one client id for this placement, so a retried or
      // repeated ✓ writes the same item instead of a second one.
      // Its notes are stored as the description too (not only as notes).
      : { ...Scheduling.createProjectWorkEvent(project, { ...payload, ...assignment, id:placementNewItemId(draft) }, app.schedulingConfig), ...(clean(payload.description) ? { description:payload.description, notes:payload.description } : {}) };
    // Rescheduling a placed item follows its depends_on links (shared prompt);
    // placing a waiting one checks it against already-scheduled linked work.
    const related = existing && eventIsScheduled(existing)
      ? await resolveRelatedReschedule(existing, { start:payload.start, end:payload.end })
      : (existing ? await resolvePlacementDependencyConflicts(project, [event], title) : null);
    if (related?.cancelled) { refreshActiveScheduleSurface(); return; }
    // Predecessors that have no date yet: the placement can't be checked
    // against them, so say so.
    const waitingPredecessors = existing && Scheduling.eventDependencies
      ? Scheduling.eventDependencies(existing).map((dep) => app.allEvents.find((item) => String(item.id || '') === String(dep.event_id || ''))).filter((item) => item && !eventIsScheduled(item))
      : [];
    // Drawn first: the draft, banner and rail tile go and the item shows
    // where it was placed (linked items moved too) before the save answers.
    // A failed or refused save puts the calendar back, and a save that got no
    // answer gives the draft back so ✓ can be tried again.
    const stagedPlacement = placementStateSnapshot();
    const shownPlacement = showPlacementLocally(project, [event, ...(related?.changes || [])]);
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(event), app.schedulingConfig));
    } catch (error) {
      shownPlacement.putBack();
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, existing ? event.id : ''); return; }
      notPlacedToast(error, stagedPlacement);
      return;
    }
    try {
      // The items under it go where the save put them; linked moves finish
      // behind it.
      updateLocalCalendarEvent(event.id, saved?.event || event);
      applyRelatedEvents(saved);
      app.events = visibleEvents();
      refreshActiveScheduleSurface();
      const linked = related?.changes?.length ? await saveRelatedRescheduleChanges(project, related.changes) : null;
      // Placing onto an assignee who already has work then says so (the lane
      // also marks both chips double-booked).
      const report = combinedSaveReport(saved, linked);
      await loadData({ force: true });
      placedToast(event, { report, linked:related?.changes?.length || 0, outOfOrder:related?.leftOutOfOrder || 0,
        note:waitingPredecessors.length ? ` ${T('sch_follows_waiting', '{name} comes first and has no date yet', { name:scheduleItemNames(waitingPredecessors) })}` : '' });
    } catch (error) {
      // The work itself was placed; a linked item or the reload failed.
      if (error?.relatedFailures) showToast(T('sch_linked_not_moved', 'Some linked items did not move'), error.message, false);
      loadData({ force:true }).catch(() => null);
    }
  }
  /* Shows a placement before its save answers: `items` (the placed item
   * first, then linked items it moves) take their new places on the
   * calendar, a new item is added, and the placement ends. -> { putBack }:
   * the calendar as it was, when nothing was stored. */
  function showPlacementLocally(project = {}, items = [], { focus = false } = {}){
    const list = (Array.isArray(items) ? items : []).filter((item) => clean(item?.id));
    const originals = new Map(list.map((item) => [String(item.id), app.allEvents.find((event) => String(event.id || '') === String(item.id)) || null]));
    const added = new Set();
    list.forEach((item) => {
      const id = String(item.id);
      if (originals.get(id)) { updateLocalCalendarEvent(id, item); return; }
      // A new item is shown as the calendar reads it from its project.
      let shown = null;
      try { shown = window.PlatformScheduling?.eventsFromProjects?.([{ ...project, events:[item] }], app.schedulingConfig || {})?.find((event) => String(event.id || '') === id) || null; } catch (error) { shown = null; }
      app.allEvents = [...app.allEvents, shown || { ...item, project_id:item.project_id || project?.id || '' }];
      added.add(id);
    });
    app.events = visibleEvents();
    if (focus) app.focusedScheduleEventId = String(list[0]?.id || app.focusedScheduleEventId || '');
    clearPlacementSelection();
    releasePlacementSave();
    render();
    scheduleHaptic();
    return {
      putBack(){
        app.allEvents = app.allEvents
          .filter((event) => !added.has(String(event.id || '')))
          .map((event) => originals.get(String(event.id || '')) || event);
        app.events = visibleEvents();
        render();
      }
    };
  }
  /* Placing a pile saves its primary item only: the server places everything
   * under it and answers with where those items now sit. */
  async function confirmProductionBundleDraftNow(primaryDraft = app.productionScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const bundle = selectedProductionBundle();
    const project = bundle?.project || selectedProductionProject();
    if (!Scheduling || !bundle?.primary || !project?.id || !primaryDraft?.start) return;
    const primary = bundle.primary;
    const primaryId = String(primary.id || '');
    const drafts = scheduleBundleDrafts(primaryDraft);
    const placedDraft = drafts.find((draft) => String(draft.id || draft.event_id || '') === primaryId);
    if (!placedDraft) return;
    if (eventIsLocked(primary)) {
      showToast(T('sch_locked', 'Locked'), clean(primary.title), false);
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
    const originals = new Map(shown.map((item) => [String(item.id || ''), app.allEvents.find((event) => String(event.id || '') === String(item.id || '')) || null]));
    const putBack = () => {
      app.allEvents = app.allEvents.map((item) => originals.get(String(item.id || '')) || item);
      app.events = visibleEvents();
    };
    // An assignee picked for the pile goes onto the work under it as well:
    // always onto work nobody holds yet, and onto assigned work when the pick
    // differs from the assignee the primary had.
    const pileAssignee = isMaterialEvent(primary) ? null : workCrewRef(placed);
    const pickedAssignee = !!pileAssignee && pileAssignee.id !== workCrewId(primary);
    // Show the placed pile right away; the save runs behind it, and leaving
    // the page mid-save asks first.
    shown.forEach((next) => updateLocalCalendarEvent(next.id, next));
    app.events = visibleEvents();
    // Kept so a failed save (nothing stored) can put the staged pile back.
    const stagedPlacement = placementStateSnapshot();
    clearPlacementSelection();
    releasePlacementSave();
    render();
    scheduleHaptic();
    const guardUnload = (event) => { event.preventDefault(); event.returnValue = ''; return ''; };
    window.addEventListener('beforeunload', guardUnload);
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(placed), app.schedulingConfig));
    } catch (error) {
      window.removeEventListener('beforeunload', guardUnload);
      putBack();
      await loadData({ force:true });
      if (isStaleSaveError(error)) { changedElsewhereToast(error); return; }
      notPlacedToast(error, stagedPlacement);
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
          const assigned = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...child, ...workResourcePayload(pileAssignee, child) }), app.schedulingConfig);
          if (assigned?.event?.id) updateLocalCalendarEvent(assigned.event.id, assigned.event);
          reports.push(assigned);
        } catch (error) {
          unassigned.push({ item:child, error });
        }
      }
      if (linkedMoves.length) reports.push(await saveRelatedRescheduleChanges(project, linkedMoves));
      await loadData({ force:true });
      const report = combinedSaveReport(...reports);
      placedToast(placed, { report, linked:linkedMoves.length, outOfOrder:conflicts.leftOutOfOrder,
        note:unassigned.length ? ` ${T('sch_not_assigned', '{name} could not be assigned', { name:scheduleItemNames(unassigned.map((entry) => entry.item)) })}` : '' });
    } catch (error) {
      // The pile itself was placed; some linked items were not moved (the
      // view reloads the stored state).
      if (error?.relatedFailures) showToast(T('sch_linked_not_moved', 'Some linked items did not move'), error.message, false);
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
    try { violations = Scheduling.dependencyViolations(effective, { config:app.schedulingConfig }); } catch (error) { return none; }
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
  async function confirmMaterialDraftNow(draft = app.materialScheduleDraft){
    const Scheduling = window.PlatformScheduling;
    const event = selectedMaterialEvent();
    const project = selectedMaterialProject() || eventProject(event || {});
    if (!Scheduling || !event?.id || !project?.id || !draft?.start) return;
    if (eventIsLocked(event)) {
      showToast(T('sch_locked', 'Locked'), materialDeliveryLabel(event), false);
      return;
    }
    const start = new Date(draft.start);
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
    const stagedPlacement = placementStateSnapshot();
    const shownPlacement = showPlacementLocally(project, [next], { focus:true });
    let saved = null;
    try {
      saved = await placementSaveRequest(Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload(next), app.schedulingConfig));
    } catch (error) {
      shownPlacement.putBack();
      if (isStaleSaveError(error)) { await reloadAfterStalePlacement(error, next.id); return; }
      notPlacedToast(error, stagedPlacement);
      return;
    }
    updateLocalCalendarEvent(next.id, saved?.event || next);
    applyRelatedEvents(saved);
    app.events = visibleEvents();
    refreshActiveScheduleSurface();
    await loadData({ force: true }).catch(() => null);
    placedToast(next, { report:saved });
  }

  return {
    applyEventCalendarDraft, bindPlacementBanner, cancelPlacement, clearPlacementSelection, enableKeyboardPlacement,
    eventCalendarDefaultDraftPayload, isPlacementDraftEvent, placeNow, placeOnCalendarCell, placeOnPointerDay,
    placementBannerHtml, placementDefaultDurationMs, placementDrawnRange, placementEscapeHandler,
    placementNaturalRange, placementSaveBusy, placementWaitingItem, renderedPlacementDraft, salesOverlapWarning,
    savePicked, scheduleBundleDrafts, selectWaiting, selectedEventCalendarDraft, selectedMaterialEvent,
    selectedMaterialProject, selectedPlacementKind, selectedProductionEvent, selectedProductionProject,
    selectedScheduleEvent, settlePlacementSelectionAfterSave
  };
  };
})();
