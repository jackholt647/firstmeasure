/* libraries/apps/scheduling/event-editor.js
 * The event editor: the item being edited and its unsaved changes, its parts (drawn by the `schedule_event` flow through
 * event-blocks.js), saving, deleting, repeating, and what happens when somebody else changed the item meanwhile.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;

  window.FirstMateSchedulingEventEditor = function FirstMateSchedulingEventEditor(app){
  // The calendar's own functions; its state is read and written as app.<name>.
  const {
    T, addDays, applyRelatedEvents, appointmentTypeTitle, appointmentTypes, assigneeConflictNote,
    assignmentHasConflict, assignmentResourcesForEvent, beginEventRangeSave, bindOutsidePointerDismiss,
    blockedChildrenNote, branchId, canEditSchedule, clean, closeAssignmentMenu, combinedSaveReport, crewMode,
    decorateFloatingEvent, defaultEventTitle, equipmentIconClass, equipmentSchedulingOn, equipmentTypeLabel,
    escapeHtml, eventAssigneeIds, eventCalendarItems, eventChangeGroups, eventCrewRefs, eventEnd, eventEquipRefs,
    eventIsLocked, eventIsScheduled, eventKind, eventProject, eventStart, eventTypeId, eventTypeMeta, fmtTime,
    isEquipmentWindowEvent, isMaterialEvent, isMobileScheduleLayout, isProductionEvent, isProjectSection,
    isSalesEvent, isSalesFollowUpEvent, isVehicleBooking, loadData, materialEventIsOrdered, mergeEventChanges,
    mergeSavedCalendarEvent, norm, openDayModal, openPlacedCalendarEvent, openProjectFromEvent, orgId, outOfOrderNote,
    parseRouteDate, persistFloatingEvent, projectAddress, projectAddressValue, projectJobName, projectScheduleItems, projectTitle,
    refreshActiveScheduleSurface, render, requirementWarningsForEvent, resolveRelatedReschedule, routeDate, sameDay,
    saveRelatedRescheduleChanges, scheduleReadOnlyMessage, scheduleSky, scheduleSaveErrorLines, scheduleSaveErrorMessage,
    scheduleTypeRouteValue, scheduleTypesFromRoute, shouldAutoTitle, showToast, standaloneScheduleSurface, startOfDay,
    syncScheduleRoute, toggleScheduleEventLock, updateFloatingEvent, userDisplayName, validDate, visibleEvents,
    visibleProjects, withScheduleUndo, withTimeout
  } = app;

  let eventDraftDocHandler = null;
  let eventDraftKeyHandler = null;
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
  /* An item that sits under another one (a piece of its parent). */
  function eventIsChild(event){
    return !!clean(window.PlatformScheduling?.eventParentId?.(event || {}));
  }
  function projectSearchText(project = {}){
    return [
      projectTitle(project),
      project.project_title,
      project.project_name,
      project.title,
      project.name,
      ...(Array.isArray(project.contacts) ? project.contacts : []).map((contact) => contact?.name),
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
  /* ---- What the open editor shows ----
   * The parts that say nothing yet (notes, repeating, equipment, the customer) wait as chips under the form; `parts` are
   * the ones asked for, `folds` the options opened inside a part. Kept while one item is open, dropped with it. */
  let editorOpen = { id:'', parts:new Set(), folds:new Set() };
  function editorOpenFor(event = {}){
    const id = String(event.id || '');
    if (editorOpen.id !== id) editorOpen = { id, parts:new Set(), folds:new Set(requirementWarningsForEvent(event).some((warning) => /equipment/.test(clean(warning?.code))) ? ['equipment'] : []) };
    return editorOpen;
  }
  const editorMotion = () => window.FirstMateScheduleViews?.motion || null;
  /** Opens or closes a block of the editor by its height. */
  function foldEditorBlock(node, shown){
    if (!node || node.hidden === !shown) return Promise.resolve();
    const motion = editorMotion();
    if (motion) return motion.height(node, shown);
    node.hidden = !shown;
    return Promise.resolve();
  }
  const editorRowHtml = (icon, body, { side = '', cls = '', attrs = '' } = {}) => `<div class="dash-ev-row ${cls}" ${attrs}><i class="fas ${icon} dash-ev-icon" aria-hidden="true"></i><div class="dash-ev-body">${body}</div>${side ? `<div class="dash-ev-side">${side}</div>` : ''}</div>`;
  const editorIconButton = (icon, label, attrs = '') => `<button type="button" class="dash-ev-icon-btn" ${attrs} aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
  const editorFoldButton = (name, open, label) => `<button type="button" class="dash-ev-icon-btn dash-ev-fold" data-ev-fold="${name}" aria-expanded="${open ? 'true' : 'false'}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>`;
  /** A line with a switch, and what it is set to behind a fold once it is on. */
  function editorSwitchHtml({ name, attr, on, label, options = '' }){
    const open = on && editorOpen.folds.has(name);
    return `<div class="dash-ev-set" data-ev-set="${name}"><div class="dash-ev-set-line"><label class="dash-ev-switch"><span>${escapeHtml(label)}</span><input type="checkbox" ${attr} ${on ? 'checked' : ''}><i aria-hidden="true"></i></label>${options ? editorFoldButton(name, open, T('sch_options', 'Options')).replace('<button', `<button${on ? '' : ' hidden'}`) : ''}</div>
      ${options ? `<div class="dash-ev-options" data-ev-options="${name}" ${open ? '' : 'hidden'}>${options}</div>` : ''}</div>`;
  }
  const editorCheckHtml = (attr, on, label) => `<label class="dash-ev-check"><input type="checkbox" ${attr} ${on ? 'checked' : ''}><span>${escapeHtml(label)}</span></label>`;
  const editorSelectHtml = (attr, value, choices) => `<select ${attr}>${choices.map(([id, label]) => `<option value="${escapeHtml(id)}" ${id === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>`;
  const editorFieldHtml = (label, control, attrs = '') => `<label class="dash-ev-field" ${attrs}><span>${escapeHtml(label)}</span>${control}</label>`;
  // Sharing an event with the customer only means something with a customer
  // portal; fails closed until the organization's capabilities say it is on.
  function customerPortalOn(){
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    return capabilities?.can?.('platform.customer_portal') === true;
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
    const setupButton = (warning) => (warning?.setup ? `<button type="button" class="dash-ev-link" ${warning.setup === app.SALES_TEAM_SETUP_GUIDE ? 'data-event-sales-setup' : 'data-event-teams-setup'}>${escapeHtml(T('sch_set_up', 'Set up'))}</button>` : '');
    return warnings.map((warning) => editorRowHtml('fa-triangle-exclamation', `<span>${escapeHtml(warning.label || warning)}</span>${setupButton(warning)}`, { cls:'is-warning', attrs:'role="alert" data-event-requirement' })).join('');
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
    return clean(ref.name) || clean(app.equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name) || clean(ref.id);
  }
  /* Hold one unit for only part of an item: the unit comes off the item and
   * goes onto a new item under it that starts with the parent's range (the
   * user then drags or resizes it). The parent is saved first so the unit is
   * never booked twice at once. */
  async function addEquipmentPartItem(parentId = '', unitId = ''){
    const Scheduling = window.PlatformScheduling;
    const parent = app.allEvents.find((item) => String(item.id || '') === String(parentId || ''));
    const project = eventProject(parent || {});
    const id = clean(unitId);
    if (!Scheduling?.createProjectEvent || !parent || !project?.id || !id) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), app.VIEW_ONLY_TOAST);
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
      }, app.schedulingConfig),
      schedule_item_kind:'equipment'
    };
    let parentSaved = null;
    try {
      if (heldByParent) {
        parentSaved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...parent, resource_refs:withoutUnit(parent), updated_at:new Date().toISOString() }), app.schedulingConfig);
        updateLocalCalendarEvent(parent.id, parentSaved?.event || { resource_refs:withoutUnit(parent) });
      }
      const saved = await Scheduling.saveProjectEvent(orgId(), parentSaved?.project?.id ? parentSaved.project : project, child, app.schedulingConfig);
      // The editor's unsaved copy lets go of the unit as well.
      if (app.eventEditorDraft && String(app.eventEditorDraft.id || '') === String(parent.id || '') && Array.isArray(app.eventEditorDraft.patch?.resource_refs)) {
        app.eventEditorDraft = { ...app.eventEditorDraft, patch:{ ...app.eventEditorDraft.patch, resource_refs:withoutUnit(app.eventEditorDraft.patch) } };
      }
      await loadData({ force:true });
      const conflicts = Array.isArray(saved?.equipment_conflicts) ? saved.equipment_conflicts : [];
      const note = `${conflicts.length ? ` ${clean(conflicts[0]?.message) || 'This equipment is booked elsewhere in that window.'}` : ''}${assigneeConflictNote(saved)}`;
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_26d9e056b279d8","Equipment item added") ?? "Equipment item added"), ((v0,v1,v2,v3) => globalThis.PlatformLanguage?.text("scheduling","m_d7659962c79d05",`${v0} is now its own item under “${v1}”${v2}${v3}`,{v0,v1,v2,v3}) ?? `${v0} is now its own item under “${v1}”${v2}${v3}`)(name,clean(parent.title) || 'this item',scheduled ? ', covering the same time. Drag or resize it to the part it is needed for.' : '. It gets a time when this item is scheduled.',note), !note);
    } catch (error) {
      // The unit goes back on the item when its own item could not be made.
      if (parentSaved) {
        try {
          const restored = await Scheduling.saveProjectEvent(orgId(), parentSaved.project?.id ? parentSaved.project : project, projectEventSavePayload({ ...(parentSaved.event || parent), resource_refs:parent.resource_refs, updated_at:new Date().toISOString() }), app.schedulingConfig);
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
      units: app.equipmentUnits.filter((unit) => clean(unit.id) === clean(unitId)),
      events: [...app.allEvents, ...app.floatingEvents.filter((item) => (isVehicleBooking(item) ? eventIsScheduled(item) : !floatingEventIsDisposableDraft(item)))],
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
      const crew = clean(booking.vehicle_crew_name) || clean(app.workforceResources.find((resource) => clean(resource.id) === clean(booking.vehicle_crew_id))?.name);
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
      units: app.equipmentUnits.filter((unit) => clean(unit.id) === clean(unitId)),
      // Saved vehicle bookings always hold their unit (older ones were stored
      // with a leftover draft flag).
      events: [...app.allEvents, ...app.floatingEvents.filter((item) => (isVehicleBooking(item) ? eventIsScheduled(item) : !floatingEventIsDisposableDraft(item)))],
      start: eventStart(event),
      end: eventEnd(event),
      excludeEventId: clean(event.id)
    });
    // Only real bookings count here; a unit's down/retired state is judged
    // against the event's own window by equipmentDownDetail().
    return availability.units.some((unit) => Array.isArray(unit.bookings) ? unit.bookings.length > 0 : !unit.available);
  }
  function equipmentUnitDown(unit){
    return ['down', 'retired'].includes(clean(unit?.status).toLowerCase());
  }
  /* The unit's known out-of-service windows (maintenance calendar items that
   * reference it), latest first. */
  function equipmentUnitMaintenanceWindows(unit, excludeEventId = ''){
    const id = clean(unit?.id);
    if (!id) return [];
    return app.floatingEvents
      .filter((item) => !['cancelled', 'canceled'].includes(clean(item.status).toLowerCase()))
      .filter((item) => clean(item.id) !== clean(excludeEventId))
      .filter((item) => isEquipmentWindowEvent(item) && (eventKind(item) === 'equipment_maintenance' || eventTypeId(item) === 'equipment_maintenance'))
      .filter((item) => eventEquipRefs(item).some((ref) => clean(ref.id) === id))
      .map((item) => ({ start:eventStart(item), end:eventEnd(item), title:clean(item.title) }))
      .filter((item) => item.end)
      .sort((a, b) => b.end - a.end);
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
        blocked:app.equipmentConflictMode === 'block'
      };
    }
    const maintenance = windows[0] || null;
    const until = maintenance?.end ? maintenance.end.toLocaleDateString([], { month:'short', day:'numeric' }) : '';
    const label = retired ? 'Retired' : (until ? `Down until ${until}` : 'Down for service');
    const reason = retired
      ? `${unit.name || unit.id} is retired and can't be booked.`
      : `${unit.name || unit.id} is down for service${until ? ` until ${until}` : ''}.`;
    return { label, reason, blocked:app.equipmentConflictMode === 'block' || retired };
  }
  // Equipment's head matches Assigned: the label, then the units on the
  // same line (scrolling sideways), or "No equipment" when nothing is on the
  // event (GP-524). Its own dropdown opens the equipment details (type
  // requirements, holding a unit for part of the item): there is no editor-
  // wide "advanced" button (GP-546).
  function eventEquipmentSectionHtml(ctx, draft, project){
    if (!equipmentSchedulingOn()) return '';
    const refs = eventEquipRefs(draft);
    const assignedIds = new Set(refs.map((ref) => clean(ref.id)));
    // A vehicle booking, reservation or maintenance window is about its own
    // unit: that unit can't be removed or swapped here (a booking with no
    // vehicle would look booked while freeing the truck). Book another
    // vehicle from the Vehicles bank / lane instead.
    const ownUnitWindow = isEquipmentWindowEvent(draft);
    const options = ownUnitWindow ? [] : app.equipmentUnits.filter((unit) => !assignedIds.has(clean(unit.id)));
    const chips = refs.map((ref) => {
      const unit = app.equipmentUnits.find((item) => clean(item.id) === clean(ref.id)) || null;
      const conflicted = ref.kind === 'equipment_unit' && equipmentUnitConflict(draft, ref.id);
      const downDetail = equipmentDownDetail(unit, draft);
      const type = unit ? app.equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id)) : null;
      const title = downDetail ? downDetail.reason : conflicted ? equipmentUnitBookingNote(draft, ref.id) : '';
      return `<span class="dash-ev-chip ${downDetail ? 'is-down' : conflicted ? 'is-booked' : ''}" ${title ? `title="${escapeHtml(title)}"` : ''}><i class="fas ${escapeHtml(equipmentIconClass(unit, type))}" aria-hidden="true"></i><span class="dash-equipment-name">${escapeHtml(ref.name || unit?.name || ref.id)}</span>${downDetail ? `<small>${escapeHtml(downDetail.label)}</small>` : ''}${conflicted ? '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>' : ''}${ownUnitWindow ? '' : `<button type="button" data-event-equipment-remove="${escapeHtml(ref.id)}" aria-label="${escapeHtml(T('m_e6c8bec001e544', 'Remove equipment'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</span>`;
    }).join('');
    if (ownUnitWindow) return editorRowHtml('fa-truck-pickup', `<div class="dash-ev-chips">${chips}</div>`, { attrs:'data-event-equipment data-event-equipment-locked' });
    // Equipment on an item is held for the whole item. To hold a unit for
    // part of the time it gets an item of its own under this one. Only an
    // item already stored on a project can have items under it.
    const partParent = ctx?.kind !== 'floating' && ctx?.editorOnly === true && project?.id
      ? app.allEvents.find((item) => String(item.id || '') === String(draft.id || '')) || null
      : null;
    const units = refs.filter((ref) => ref.kind === 'equipment_unit');
    const partsHtml = (partParent ? equipmentPartItems(partParent) : []).map((child) => {
      const names = eventEquipRefs(child).map(equipmentRefLabel).filter(Boolean).join(', ');
      const when = eventIsScheduled(child) ? formatEventDraftTime(child) : T('m_2b7432531aba4c', 'Unscheduled');
      return `<button type="button" class="dash-ev-sub" data-event-equipment-part-open="${escapeHtml(child.id)}"><strong>${escapeHtml(names)}</strong><span>${escapeHtml(when)}</span></button>`;
    }).join('');
    const requirements = Array.isArray(draft.resource_requirements) ? draft.resource_requirements : [];
    const requirementsHtml = requirements.map((requirement) => {
      const typeId = clean(requirement?.equipment_type_id);
      const needed = Math.max(1, Number(requirement?.quantity || 1));
      const fulfilledCount = refs.reduce((count, ref) => {
        if (ref.kind === 'equipment_type') return clean(ref.id) === typeId ? count + Math.max(1, Number(ref.quantity || 1)) : count;
        const unit = app.equipmentUnits.find((item) => clean(item.id) === clean(ref.id));
        return clean(unit?.type_id) === typeId ? count + 1 : count;
      }, 0);
      const fulfilled = !!typeId && fulfilledCount >= needed;
      return `<span class="dash-ev-chip ${fulfilled ? 'is-good' : 'is-warn'}" title="${escapeHtml(T('sch_equipment_filled', '{count} of {needed} assigned', { count:fulfilledCount, needed }))}"><i class="fas ${fulfilled ? 'fa-circle-check' : 'fa-circle-exclamation'}" aria-hidden="true"></i><span>${escapeHtml(clean(requirement?.label) || T('m_00ec8ace19ba71', 'Equipment').trim())}${needed > 1 ? ` ×${needed}` : ''}</span><button type="button" data-event-equipment-require-remove="${escapeHtml(typeId)}" aria-label="${escapeHtml(T('m_05c9df91246110', 'Remove equipment requirement'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`;
    }).join('');
    const requirementOptions = app.equipmentTypes.filter((type) => !requirements.some((requirement) => clean(requirement?.equipment_type_id) === clean(type.id)));
    const open = editorOpen.folds.has('equipment');
    const details = [
      partParent ? units.map((ref) => `<button type="button" class="dash-ev-sub" data-event-equipment-part="${escapeHtml(ref.id)}"><strong>${escapeHtml(equipmentRefLabel(ref))}</strong><span>${escapeHtml(T('sch_part_of_time', 'Only part of the time'))}</span></button>`).join('') : '',
      requirementOptions.length ? `<div class="dash-ev-require"><select data-event-equipment-require-type aria-label="${escapeHtml(T('sch_needs', 'Needs'))}"><option value="">${escapeHtml(T('sch_needs_type', 'Needs a…'))}</option>${requirementOptions.map((type) => `<option value="${escapeHtml(type.id)}">${escapeHtml(type.name || type.id)}</option>`).join('')}</select><input type="number" min="1" max="99" value="1" data-event-equipment-require-quantity aria-label="${escapeHtml(T('m_00ee416bc52e89', 'Required quantity'))}">${editorIconButton('fa-plus', T('m_1c69c58f6eed2f', 'Add requirement'), 'data-event-equipment-require-add')}</div>` : ''
    ].join('');
    const addLabel = T('sch_add_equipment', 'Add equipment');
    const picker = options.length ? `<details class="dash-equipment-picker" data-equipment-picker>
        <summary class="dash-ev-add" aria-label="${escapeHtml(addLabel)}" title="${escapeHtml(addLabel)}"><i class="fas fa-plus" aria-hidden="true"></i>${chips ? '' : `<span>${escapeHtml(addLabel)}</span>`}</summary>
        <div class="dash-ev-menu dash-equipment-options" role="group" aria-label="${escapeHtml(T('m_542b8612dae1ec', 'Equipment to assign'))}">${options.map((unit) => {
          const type = app.equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id));
          const downDetail = equipmentDownDetail(unit, draft);
          const conflicted = !downDetail && equipmentUnitConflict(draft, unit.id);
          // In "block" mode the server rejects these bookings outright, so
          // they are listed (with the reason) but can't be picked.
          const blocked = downDetail?.blocked || (conflicted && app.equipmentConflictMode === 'block' && type?.allow_double_booking !== true);
          const note = downDetail ? downDetail.label : (conflicted ? equipmentUnitBookingNote(draft, unit.id) : '');
          return `<button type="button" class="dash-equipment-option ${downDetail ? 'down' : conflicted ? 'booked' : ''}" data-event-equipment-add="${escapeHtml(unit.id)}" ${blocked ? `disabled aria-disabled="true" title="${escapeHtml(downDetail ? downDetail.reason : note)}"` : ''}><i class="fas ${escapeHtml(equipmentIconClass(unit, type))}" aria-hidden="true"></i><strong>${escapeHtml(unit.name || unit.id)}</strong><small>${escapeHtml(note || equipmentTypeLabel(unit, type))}</small></button>`;
        }).join('')}</div>
        <div class="dash-equipment-confirm" data-equipment-warning hidden role="alert"><p data-equipment-warning-text></p><button type="button" class="dash-ev-btn" data-equipment-cancel>${escapeHtml(T('m_cbef679b21abb4', 'Cancel'))}</button><button type="button" class="dash-ev-btn is-danger" data-equipment-confirm>${escapeHtml(T('m_df409d3af8ced4', 'Assign anyway'))}</button></div>
      </details>` : '';
    return editorRowHtml('fa-truck-pickup', `<div class="dash-ev-chips">${chips}${requirementsHtml}${picker}</div>${partsHtml ? `<div data-event-equipment-parts>${partsHtml}</div>` : ''}${details ? `<div class="dash-ev-options" data-ev-options="equipment" ${open ? '' : 'hidden'}>${details}</div>` : ''}`,
      { side:details ? editorFoldButton('equipment', open, T('m_equipment_details', 'Equipment details')) : '', attrs:'data-event-equipment' });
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
      const child = app.allEvents.find((item) => String(item.id || '') === String(btn.dataset.eventEquipmentPartOpen || ''));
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
      const unit = app.equipmentUnits.find((item) => clean(item.id) === clean(button.dataset.eventEquipmentAdd));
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
      const type = app.equipmentTypes.find((item) => clean(item.id) === typeId);
      const requirements = (Array.isArray(current.resource_requirements) ? current.resource_requirements : []).filter((item) => clean(item?.equipment_type_id) !== typeId);
      applyEditorPatch({ resource_requirements:[...requirements, { kind:'equipment_type', equipment_type_id:typeId, label:clean(type?.name) || typeId, quantity }] });
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    });
  }

  /** Takes the editor off the page. It leaves the way it came, unless another one takes its place (`replace`). */
  function closeEventDraftPopover({ replace = false } = {}){
    const pop = document.querySelector('.dash-event-popover');
    if (eventDraftDocHandler) eventDraftDocHandler();
    eventDraftDocHandler = null;
    if (eventDraftKeyHandler) document.removeEventListener('keydown', eventDraftKeyHandler, true);
    eventDraftKeyHandler = null;
    if (!pop) return;
    const motion = editorMotion();
    if (replace || !motion || motion.still()) { pop.remove(); return; }
    // No longer the editor for anyone who asks; only its last frames are left.
    pop.classList.replace('dash-event-popover', 'dash-event-leaving');
    pop.inert = true;
    if (pop.classList.contains('prs-event-tray')) motion.run(pop, [{ translate:pop.style.translate || '0 0' }, { translate:'0 100%' }], { duration:200, fill:'forwards' }).then(() => pop.remove());
    else motion.leave(pop, 'pop');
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
    app.eventDraftProjectUndo = { eventId:String(event.id), snapshot:floatingProjectSnapshot(event) };
  }
  function restoreFloatingProjectAssignment(){
    const undo = app.eventDraftProjectUndo;
    const current = eventEditorContext();
    if (!undo || current?.kind !== 'floating' || String(current.event?.id || '') !== undo.eventId) return false;
    stageEditorEdit(current, undo.snapshot);
    app.eventDraftProjectUndo = null;
    app.eventDraftProjectQuery = '';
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
    const known = app.floatingEvents.find(sameItem);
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
    const editorOpen = !!document.querySelector('.dash-event-popover') && String(app.eventDraftPopoverId || '') === eventId;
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
    if (app.eventEditorDraft && String(app.eventEditorDraft.id || '') === eventId) {
      const pending = patchFor({ ...known, ...app.eventEditorDraft.patch });
      if (pending) app.eventEditorDraft = { id:eventId, patch:{ ...app.eventEditorDraft.patch, ...pending } };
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
    if (disposable && String(app.eventDraftPopoverId || '') === eventId) app.eventDraftPopoverId = '';
    render();
    try {
      const saved = await persistFloatingEvent(next);
      updateFloatingEvent({ ...next, ...(saved || {}) });
      render();
      if (patch.project_id) showToast((globalThis.PlatformLanguage?.text("scheduling","m_7142a3b1d07f95","Project linked") ?? "Project linked"), ((v0,v1) => globalThis.PlatformLanguage?.text("scheduling","m_55919a4199d793",`${v0} is now on ${v1}.`,{v0,v1}) ?? `${v0} is now on ${v1}.`)(clean(next.title) || 'The event',clean(patch.project_title) || 'the new project'), true);
    } catch (error) {
      if (!sameItem(app.floatingEvents.find(sameItem))) return;
      app.floatingEvents = [known, ...app.floatingEvents.filter((item) => !sameItem(item))];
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
    if (!ctx || !app.eventEditorDraft || !editorUsesDraftCopy(ctx)) return ctx;
    if (String(app.eventEditorDraft.id || '') !== String(ctx.event?.id || '')) return ctx;
    const event = { ...ctx.event, ...app.eventEditorDraft.patch };
    if (ctx.kind !== 'floating') return { ...ctx, event, dirty:true };
    const project = event.project_id ? (app.projects.find((item) => String(item.id || '') === String(event.project_id || '')) || {}) : {};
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
    const previous = app.eventEditorDraft && String(app.eventEditorDraft.id || '') === id ? app.eventEditorDraft.patch : {};
    app.eventEditorDraft = { id, patch:{ ...previous, ...patch } };
  }
  // With an id, only that item's pending edits go: a save that finishes after
  // the user already opened another item leaves the new editor alone.
  function discardEventEditorDraft(eventId = ''){
    if (!eventId || app.eventDraftTyped === String(eventId)) app.eventDraftTyped = '';
    if (eventId && app.eventEditorDraft && String(app.eventEditorDraft.id || '') !== String(eventId)) return;
    app.eventEditorDraft = null;
  }
  /* True while the editor still shows `eventId` (or nothing at all): only
   * then may a finished save close it and clear its placement. */
  function editorStillShows(eventId = ''){
    const id = String(eventId || '');
    const open = String(app.eventEditorEventId || app.eventDraftPopoverId || '');
    return !open || open === id;
  }
  function baseEventEditorContext(){
    const floating = app.floatingEvents.find((event) => String(event.id || '') === String(app.eventDraftPopoverId || ''));
    if (floating) return { kind: 'floating', event: floating, project: floating.project_id ? (app.projects.find((project) => String(project.id || '') === String(floating.project_id || '')) || {}) : {} };
    const selectedEditorEvent = app.eventEditorEventId
      ? (eventCalendarItems().find((event) => String(event.id || '') === String(app.eventEditorEventId || ''))
        || app.allEvents.find((event) => String(event.id || '') === String(app.eventEditorEventId || '')))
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
    return null;
  }
  function editorAnchorFor(id = ''){
    const escaped = window.CSS?.escape ? window.CSS.escape(String(id || '')) : String(id || '').replace(/["\\]/g, '\\$&');
    return app.rootEl?.querySelector(`[data-prs-event-id="${escaped}"]`)
      || app.rootEl?.querySelector(`[data-item="${escaped}"]`);
  }
  function updateLocalCalendarEvent(eventId = '', patch = {}){
    const id = String(eventId || '');
    if (!id) return;
    const apply = (event) => String(event?.id || '') === id ? { ...event, ...patch } : event;
    app.events = app.events.map(apply);
    app.allEvents = app.allEvents.map(apply);
  }
  function updateEditorDescription(value = ''){
    const ctx = eventEditorContext();
    if (!ctx) return;
    stageEditorEdit(ctx, { description: value, notes: value });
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
    if (ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event)) redrawTypedDraft(ctx.event.id);
  }
  // A new event's card follows its title as it is typed.
  function redrawTypedDraft(id = ''){
    clearTimeout(redrawTypedDraft.timer);
    redrawTypedDraft.timer = setTimeout(() => {
      const draft = app.floatingEvents.find((event) => String(event.id || '') === String(id));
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
    stageEditorEdit(ctx, patch);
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
  /* The time of day `value` (HH:MM) on `day`. */
  function atTimeOf(day, value = ''){
    const [hours, minutes] = String(value).split(':').map(Number);
    const at = startOfDay(day);
    if (!at || !Number.isFinite(hours)) return null;
    at.setHours(hours, minutes || 0, 0, 0);
    return at;
  }
  /* One field of the When row: a new day keeps the time and the length, a new start keeps the length, and an end at or
   * before the start is the next day's (work that runs past midnight). */
  function updateEditorWhen(field = 'date', value = ''){
    const current = eventEditorContext()?.event;
    if (!current || !value) return false;
    if (editorIsAllDay(current)) return updateEditorRange(field === 'end-date' ? 'end' : 'start', value);
    const start = eventStart(current), end = eventEnd(current);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? validDate(`${value}T00:00:00`) : null;
    if (field === 'date') return updateEditorRange('start', dateTimeLocalValue(atTimeOf(day, start ? timeInputValue(start) : '09:00')));
    if (field === 'start') return updateEditorRange('start', dateTimeLocalValue(atTimeOf(start || new Date(), value)));
    if (field === 'end-date') return updateEditorRange('end', dateTimeLocalValue(atTimeOf(day, timeInputValue(end || start))));
    let next = atTimeOf(end && start && !sameDay(start, end) ? end : start || new Date(), value);
    if (next && start && next <= start) next = atTimeOf(addDays(start, 1), value);
    return updateEditorRange('end', dateTimeLocalValue(next));
  }
  const editorIsAllDay = (event = {}) => event.all_day === true || clean(event.schedule_granularity).toLowerCase() === 'date';
  const timeInputValue = (value) => dateTimeLocalValue(value).slice(11);
  const editorDayText = (date) => (date ? date.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year:'numeric' }) }) : T('sch_pick_a_day', 'Pick a day'));
  /* The forecast for the days picked, where the project is; nothing without the company's forecast (schedule-views/forecast.js). */
  function editorSkyHtml(draft = {}){
    const sky = scheduleSky(), start = eventStart(draft), project = clean(draft.project_id);
    if (!sky?.on() || !start || !project) return '';
    const end = editorDisplayEnd(draft) || start, shown = [];
    for (let day = startOfDay(start); day <= end && shown.length < 7; day = addDays(day, 1)) { const found = sky.at({ project_id:project }, routeDate(day)); if (found) shown.push([day, found]); }
    if (!shown.length) return '';
    if (shown.length === 1 && sameDay(start, end)) return sky.html(shown[0][1], 'row');
    return shown.map(([day, found]) => `<span class="dash-ev-sky-day"><small>${escapeHtml(day.toLocaleDateString([], { weekday:'short' }))}</small>${sky.html(found, 'chip')}</span>`).join('');
  }
  function refreshEditorSky(){
    const holder = document.querySelector('[data-event-sky]'), draft = eventEditorContext()?.event;
    if (!holder || !draft) return;
    const html = editorSkyHtml(draft);
    if (holder.__html === html) return;
    const from = holder.offsetHeight;
    holder.innerHTML = holder.__html = html;
    if (holder.offsetHeight !== from) window.FirstMateScheduleViews?.motion.run(holder, [{ height:`${from}px`, opacity:from ? 1 : 0 }, { height:`${holder.offsetHeight}px`, opacity:1 }]);
  }
  /** The When row: what it says is the field. The shared date and time picker opens from it; typing works too. */
  function editorWhenHtml(draft = {}, { locked = false, canLock = false, lockReason = '', allDayChoice = true, finished = null } = {}){
    const allDay = editorIsAllDay(draft), start = eventStart(draft), end = editorDisplayEnd(draft);
    const field = (attr, type, value, text, label) => `<label class="dash-ev-when"><span aria-hidden="true">${escapeHtml(text)}</span><input type="${type}" ${attr} value="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" ${locked ? 'disabled' : ''}></label>`;
    const dayField = (attr, date, label) => field(attr, 'date', dateInputValue(date), editorDayText(date), label);
    const startLabel = T('m_5a35275926b722', 'Start'), endLabel = T('m_80cfdb09a78f4b', 'End'), dash = '<span class="dash-ev-dash" aria-hidden="true">–</span>';
    const line = !start ? dayField('data-event-date', null, startLabel)
      : allDay ? `${dayField('data-event-date', start, startLabel)}${dash}${dayField('data-event-end-date', end, endLabel)}`
        : `${dayField('data-event-date', start, startLabel)}<span class="dash-ev-times">${field('data-event-start', 'time', timeInputValue(start), fmtTime(start), startLabel)}${dash}${field('data-event-end', 'time', timeInputValue(end), fmtTime(end), endLabel)}</span>${end && !sameDay(start, end) ? dayField('data-event-end-date', end, endLabel) : ''}`;
    const lockLabel = locked ? T('sch_unlock_time', 'Unlock') : T('sch_lock_time', 'Lock');
    // Work that has begun can be said to be finished, or not after all.
    const done = finished === null ? '' : `<button type="button" class="dash-ev-icon-btn is-finish" data-event-finished-toggle aria-pressed="${finished}" aria-label="${escapeHtml(T('sch_finished', 'Finished'))}" title="${escapeHtml(finished ? T('sch_not_finished', 'Not finished') : T('sch_finished', 'Finished'))}"><i class="fas fa-circle-check" aria-hidden="true"></i></button>`;
    const side = done + (canLock ? `<button type="button" class="dash-ev-icon-btn" data-event-lock-toggle aria-pressed="${locked ? 'true' : 'false'}" aria-label="${escapeHtml(lockLabel)}" title="${escapeHtml([lockLabel, locked ? lockReason : ''].filter(Boolean).join('. '))}"><i class="fas fa-${locked ? 'lock' : 'lock-open'}" aria-hidden="true"></i></button>` : '');
    return editorRowHtml('fa-clock', `<div class="dash-ev-when-line">${line}</div>${start && allDayChoice ? `<label class="dash-ev-switch is-inline"><input type="checkbox" data-event-allday ${allDay ? 'checked' : ''} ${locked ? 'disabled' : ''}><i aria-hidden="true"></i><span>${escapeHtml(T('m_42b02bf1587e27', 'All day'))}</span></label>` : ''}<div class="dash-ev-sky" data-event-sky>${editorSkyHtml(draft)}</div>`, { side, attrs:'data-event-when' });
  }
  /* Keep the When row and the equipment in step with the draft after an edit (the end can move with the start). */
  function syncEditorTimeFields(pop, focus = ''){
    const current = eventEditorContext()?.event;
    const line = pop?.querySelector('.dash-ev-when-line');
    if (!line || !current) return;
    const holder = document.createElement('div');
    holder.innerHTML = editorWhenHtml(current);
    line.replaceChildren(...holder.querySelector('.dash-ev-when-line').childNodes);
    bindEditorWhen(pop);
    refreshEditorSky();
    if (focus) line.querySelector(`[${focus}]`)?.focus({ preventScroll:true });
    refreshEditorEquipmentSection(pop);
  }
  function bindEditorWhen(pop){
    ['date', 'start', 'end', 'end-date'].forEach((field) => {
      const input = pop.querySelector(`[data-event-${field}]`);
      if (!input) return;
      // A cleared or impossible value snaps back to the stored time instead of drifting.
      input.addEventListener('change', () => { updateEditorWhen(field, input.value || ''); syncEditorTimeFields(pop, `data-event-${field}`); });
      // Typed with the keyboard, the field shows its own digits until it is left.
      input.addEventListener('keydown', (event) => { if (/^\d$/.test(event.key) || ['Backspace', 'ArrowUp', 'ArrowDown'].includes(event.key)) input.parentElement.classList.add('is-typing'); });
      input.addEventListener('blur', () => input.parentElement.classList.remove('is-typing'));
    });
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
    stageEditorEdit(ctx, patch);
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
      const duration = remembered ? Math.max(15, remembered.duration) : Math.max(15, Number(app.schedulingConfig?.event_types?.[eventTypeId(current)]?.duration_minutes || 60));
      const timedEnd = new Date(timedStart.getTime() + duration * 60000);
      patch = { start:timedStart, end:timedEnd, start_at:timedStart.toISOString(), end_at:timedEnd.toISOString(), all_day:false, schedule_granularity:'time' };
    }
    applyEditorPatch(patch);
  }
  /* The people on an item as { id, name }: its assigned_user_ids plus anyone
   * listed as an assignee in its resource_refs, less anyone already on it
   * through one of its groups (the group is the assignee, GP-491). */
  function groupMemberIds(groupId = ''){
    const group = app.workforceResources.find((resource) => clean(resource.id) === clean(groupId));
    return (Array.isArray(group?.members) ? group.members : []).map((member) => clean(member && typeof member === 'object' ? (member.user_id || member.id) : member)).filter(Boolean);
  }
  function editorAssignmentUserList(event = {}){
    return (window.PlatformScheduling?.eventWorkAssignees?.(event || {}, { membersOf:groupMemberIds })?.people || []).map((person) => ({ id:person.id, name:clean(person.name) || userDisplayName(person.id) }));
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
    stageEditorEdit(ctx, patch);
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
    stageEditorEdit(ctx, update);
  }

  /* Status line for the editor: a staff member marking the outcome is not
   * the customer answering. */
  function confirmationStatusLabel(state = {}){
    if (clean(state?.confirmed_via).toLowerCase() === 'manual' && (state.confirmed || state.declined)) {
      const by = clean(state.confirmed_by);
      if (state.confirmed) return by ? `Marked confirmed by ${by}` : 'Marked confirmed by staff';
      return by ? `Marked declined by ${by}` : 'Marked declined by staff';
    }
    // One that failed says why.
    return [clean(state?.label), state?.status === 'failed' ? clean(state.last_error) : ''].filter(Boolean).join('. ');
  }
  function confirmationPillHtml(event = {}){
    const state = window.PlatformScheduling?.visibleConfirmationState?.(event);
    if (!state) return '';
    return `<span class="dash-event-status-pill confirm-${escapeHtml(state.tone)}" title="${escapeHtml(confirmationStatusLabel(state))}"><i class="fas ${escapeHtml(state.icon)}"></i> ${escapeHtml(state.short)}</span>`;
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
    // Manual outcome controls for a saved appointment that asks for a reply
    // (same actions as the project Schedule tab).
    const storedEvent = ctx.editorOnly ? app.allEvents.find((item) => String(item.id || '') === String(draft.id || '')) : null;
    const state = storedEvent ? Scheduling?.confirmationState?.(storedEvent) : null;
    const act = (attrs, label) => `<button type="button" class="dash-ev-btn" ${attrs}>${escapeHtml(label)}</button>`;
    const settled = state?.confirmed || state?.declined;
    const actions = state?.required && window.PlatformAPI?.appointments?.setConfirmation && canEditSchedule()
      ? `<div class="dash-ev-actions" data-event-confirm-actions>${settled ? act('data-event-confirm-set="reset"', T('sch_confirm_reset', 'Mark unconfirmed'))
        : act('data-event-confirm-set="confirmed"', T('sch_confirm_yes', 'Confirmed')) + act('data-event-confirm-set="declined"', T('sch_confirm_no', 'Declined'))}${window.PlatformAPI.appointments.sendConfirmation && !state.confirmed ? act('data-event-confirm-send', state.sent_at ? T('sch_confirm_again', 'Ask again') : T('sch_confirm_ask', 'Ask now')) : ''}</div>`
      : '';
    const status = state?.required ? `<div class="dash-ev-status is-${escapeHtml(state.tone)}"><i class="fas ${escapeHtml(state.icon)}" aria-hidden="true"></i><span>${escapeHtml(confirmationStatusLabel(state) || T('sch_confirm_waiting', 'Waiting for an answer'))}</span></div>${actions}` : '';
    const options = `<div class="dash-ev-checks">${editorCheckHtml('data-event-confirm-email', confirmation.channels.email, T('m_5d2b9327181e33', 'Email'))}${editorCheckHtml('data-event-confirm-sms', confirmation.channels.sms, T('sch_text', 'Text'))}${editorCheckHtml('data-event-confirm-portal', confirmation.include_portal_link, T('sch_portal_link', 'Portal link'))}</div>
      <div class="dash-ev-fields">${editorFieldHtml(T('sch_send', 'Send'), editorSelectHtml('data-event-confirm-mode', mode, [['morning_of', T('sch_send_morning', 'That morning')], ['time_of_day', T('sch_send_time', 'That day, at a time')], ['before_offset', T('sch_send_before', 'Hours before')], ['days_before', T('sch_send_days', 'Days before')]]))}
        ${mode === 'before_offset' ? editorFieldHtml(T('sch_hours', 'Hours'), `<input type="number" min="0.25" step="0.25" data-event-confirm-hours value="${escapeHtml(String((Number(schedule.offset_minutes) || 120) / 60))}">`)
          : `${mode === 'days_before' ? editorFieldHtml(T('sch_days', 'Days'), `<input type="number" min="0" max="30" data-event-confirm-days value="${escapeHtml(String(Number(schedule.days_before) || 1))}">`) : ''}${editorFieldHtml(T('m_3b546ab0f78697', 'At'), `<input type="time" data-event-confirm-time value="${escapeHtml(clean(schedule.time_of_day) || '09:00')}">`)}`}
        ${editorFieldHtml(T('sch_answer_by', 'Answer by, minutes before'), `<input type="number" min="0" step="15" data-event-confirm-deadline value="${escapeHtml(String(confirmation.confirmation_deadline_minutes_before || 0))}">`)}
        ${editorFieldHtml(T('m_1abad8244b5357', 'No reply'), editorSelectHtml('data-event-confirm-no-response', confirmation.no_response_action, [['keep_reserved', T('sch_no_reply_keep', 'Keep it')], ['notify_staff', T('sch_no_reply_tell', 'Tell us')], ['release_to_unscheduled', T('sch_no_reply_release', 'Take it off the schedule')], ['cancel', T('sch_no_reply_cancel', 'Cancel it')]]))}</div>`;
    return `${editorSwitchHtml({ name:'confirm', attr:'data-event-confirm-required', on:confirmation.required === true, label:T('sch_ask_confirm', 'Ask to confirm'), options })}${status}`;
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
        showToast(outcome === 'send' ? T('sch_asked', 'Asked') : outcome === 'confirmed' ? T('sch_confirm_yes', 'Confirmed') : outcome === 'declined' ? T('sch_confirm_no', 'Declined') : T('sch_unconfirmed', 'Unconfirmed'), '', true);
        rerender();
      } catch (error) {
        pop.querySelectorAll('[data-event-confirm-actions] button').forEach((entry) => { entry.disabled = false; });
        showToast(T('sch_not_saved', 'Not saved'), scheduleSaveErrorMessage(error, ''), false);
      }
    };
    pop.querySelectorAll('[data-event-confirm-set]').forEach((button) => button.addEventListener('click', () => runConfirmationAction(button.dataset.eventConfirmSet || 'confirmed', button)));
    pop.querySelector('[data-event-confirm-send]')?.addEventListener('click', (event) => runConfirmationAction('send', event.currentTarget));
    pop.querySelector('[data-event-confirm-required]')?.addEventListener('change', (event) => {
      updateEditorConfirmation({ required: event.target.checked === true });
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
    const typeId = clean(draft.event_type_default_id || draft.type_id || draft.event_type_id || 'sales_appointment');
    const typePolicy = app.schedulingConfig?.event_types?.[typeId]?.customer_scheduling || {};
    const companyPolicy = app.schedulingConfig?.scheduling?.self_service?.default_policy || app.schedulingConfig?.self_service?.default_policy || {};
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
    stageEditorEdit(ctx, update);
  }

  function customerSchedulingEditorHtml(ctx, draft = {}, project = {}){
    // Customers reschedule from the customer portal.
    if (window.Portal?.can?.('scheduling.customer_rescheduling') !== true || !customerPortalOn()) return '';
    if (!project?.id || isMaterialEvent(draft) || isProductionEvent(draft) || isEquipmentWindowEvent(draft) || window.PlatformScheduling?.eventIsSpan?.(draft) === true) return '';
    const policy = editorCustomerScheduling(draft);
    const number = (label, attr, value, limits) => editorFieldHtml(label, `<input type="number" ${attr} ${limits} value="${escapeHtml(value)}">`);
    const choice = (label, attr, value, choices) => editorFieldHtml(label, editorSelectHtml(attr, value, choices));
    const options = `<div class="dash-ev-fields">
      ${number(T('sch_notice', 'Notice, minutes'), 'data-event-self-notice', policy.min_notice_minutes, 'min="0" max="43200" step="15"')}
      ${number(T('sch_ahead', 'Days ahead'), 'data-event-self-horizon', policy.booking_horizon_days, 'min="1" max="365"')}
      ${number(T('sch_max_changes', 'Times'), 'data-event-self-max', policy.max_reschedules, 'min="0" max="20"')}
      ${choice(T('sch_goes', 'Who goes'), 'data-event-self-assignment', policy.assignment_mode, [['best_available', T('m_daeed1c0def75c', 'Best available')], ['preserve', T('sch_goes_same', 'Same person')], ['customer_choice', T('sch_goes_choice', 'Customer picks')]])}
      ${choice(T('m_b0bb1e74e2a6d3', 'Review'), 'data-event-self-approval', policy.reschedule_approval === 'required' ? 'required' : 'automatic', [['automatic', T('sch_review_no', 'Not needed')], ['required', T('sch_review_yes', 'By us')]])}
      ${choice(T('sch_tell_customer', 'Tell them by'), 'data-event-self-customer-notification', policy.reschedule_customer_notification, [['none', T('m_c397a240c1f8c1', 'Portal only')], ['sms', T('sch_text', 'Text')], ['email', T('m_5d2b9327181e33', 'Email')], ['both', T('sch_text_email', 'Text and email')]])}
    </div><div class="dash-ev-checks">${editorCheckHtml('data-event-self-staff-notification', policy.reschedule_staff_notification, T('sch_tell_staff', 'Tell staff'))}${editorCheckHtml('data-event-self-review-todo', policy.reschedule_review_todo, T('sch_review_todo', 'Add a to-do'))}</div>`;
    return editorSwitchHtml({ name:'reschedule', attr:'data-event-self-schedule', on:policy.enabled === true, label:T('m_3917e5ee30f080', 'Customer can reschedule'), options });
  }
  /** A time the customer asked for, to answer. It is said at the top, not among the customer's options. */
  function rescheduleRequestHtml(draft = {}, project = {}){
    const request = draft.reschedule_request && typeof draft.reschedule_request === 'object' ? draft.reschedule_request : {};
    if (!project?.id || clean(request.status) !== 'pending' || !canEditSchedule()) return '';
    const at = validDate(request.requested_start_at);
    const when = at ? `${editorDayText(at)}, ${fmtTime(at)}` : clean(request.requested_start_at);
    return editorRowHtml('fa-calendar-day', `<span>${escapeHtml(T('sch_asked_for', 'Customer asked for {when}', { when }))}</span><div class="dash-ev-actions"><button type="button" class="dash-ev-btn is-primary" data-event-reschedule-review="approved">${escapeHtml(T('sch_accept', 'Accept'))}</button><button type="button" class="dash-ev-btn" data-event-reschedule-review="declined">${escapeHtml(T('sch_decline', 'Decline'))}</button></div>`, { cls:'is-warning', attrs:'data-event-reschedule-request' });
  }
  /** What the customer sees and may do. '' when nothing about a customer applies to the item. */
  function customerPartHtml(ctx, draft = {}, project = {}, typeLabel = ''){
    const share = project?.id && customerPortalOn() ? editorSwitchHtml({ name:'share', attr:'data-event-customer-visible', on:draft.customer_visible === true, label:T('m_a043dc814fd7c4', 'Share with customer'),
      options:`<div class="dash-ev-checks">${editorCheckHtml('data-event-customer-show-title', draft.customer_show_title !== false, T('sch_show_title', 'Title'))}${editorCheckHtml('data-event-customer-show-crew', draft.customer_show_crew === true, T('sch_show_who', 'Who comes'))}</div>
        <textarea class="dash-ev-text" rows="2" data-event-customer-description placeholder="${escapeHtml(T('sch_customer_note', 'Note for the customer'))}">${escapeHtml(draft.customer_description || '')}</textarea>` }) : '';
    const body = `${share}${confirmationEditorHtml(ctx, draft, project)}${customerSchedulingEditorHtml(ctx, draft, project)}`;
    return body ? editorRowHtml('fa-user-check', body, { attrs:'data-event-customer' }) : '';
  }

  function bindCustomerSchedulingEditor(pop){
    pop.querySelector('[data-event-self-schedule]')?.addEventListener('change', (event) => {
      updateEditorCustomerScheduling({ enabled:event.target.checked === true, actions:['reschedule'] });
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
        showToast(decision === 'approved' ? T('sch_accepted', 'Accepted') : T('sch_declined', 'Declined'), '', true);
      } catch (error) {
        showToast(T('sch_not_saved', 'Not saved'), scheduleSaveErrorMessage(error, ''), false);
        pop.querySelectorAll('[data-event-reschedule-review]').forEach((entry) => { entry.disabled = false; });
      }
    }));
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
  /* Read the stored copy of a schedule item straight from the server. */
  // With reportGone, a project read that no longer holds the item returns
  // STORED_EVENT_GONE (deleted elsewhere) instead of null (couldn't tell).
  const STORED_EVENT_GONE = Object.freeze({ gone:true });
  async function fetchStoredScheduleEvent(event = {}, { reportGone = false } = {}){
    const id = clean(event.id);
    const api = window.PlatformAPI;
    if (!id || !api) return null;
    const floating = event.floating_event === true || id.startsWith('floating_') || app.floatingEvents.some((item) => clean(item.id) === id);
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
    const freshEvents = window.PlatformScheduling?.eventsFromProjects?.([result.document], app.schedulingConfig || {}) || [];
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
      '',
      STALE_TOAST
    );
  }
  // Stays up until dismissed (or replaced): it asks the user to redo work.
  const STALE_TOAST = { tone:'warning', duration:600000 };
  function changedElsewhereToast(error = null){
    if (error?.deleted === true) { deletedElsewhereToast(); return; }
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_changed_elsewhere","Changed by someone else") ?? "Changed by someone else"),
      T('sch_try_that_again', 'This is the latest. Try again.'),
      STALE_TOAST
    );
  }
  function scheduleItemExists(eventId = ''){
    const id = String(eventId || '');
    return !!id && (app.allEvents.some((event) => String(event.id || '') === id) || app.floatingEvents.some((event) => String(event.id || '') === id));
  }
  /* The item being saved was deleted elsewhere: drop it, close its editor
   * (never reopen it as an empty placement) and say what happened. */
  function closeEditorForDeletedItem(eventId = ''){
    const id = String(eventId || '');
    app.allEvents = app.allEvents.filter((event) => String(event.id || '') !== id);
    app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== id);
    app.events = visibleEvents();
    discardEventEditorDraft(id);
    if (String(app.eventEditorEventId || '') === id || String(app.eventDraftPopoverId || '') === id) {
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
      if (app.productionScheduleEventId === id || app.appointmentScheduleEventId === id || app.materialScheduleEventId === id) app.clearPlacementSelection();
      closeEventDraftPopover();
    }
    render();
    showToast(
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere","Deleted by someone else") ?? "Deleted by someone else"),
      '',
      STALE_TOAST
    );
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
      '',
      STALE_TOAST
    );
    await loadData({ force:true });
    // Refused because the item no longer exists (or the reload shows it gone).
    if (error?.deleted === true || (app.dataLoaded && !app.scheduleRefreshFailedAt && eventId && !scheduleItemExists(eventId))) {
      closeEditorForDeletedItem(eventId);
      return;
    }
    changedElsewhereToast();
    reopenEventEditorAfterConflict(eventId, { stale:true });
  }
  function reopenEventEditorAfterConflict(eventId = '', options = {}){
    const id = String(eventId || '');
    if (!id || (String(app.eventEditorEventId || '') !== id && String(app.eventDraftPopoverId || '') !== id)) return;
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
    const returnTo = app.dayListReturn && ctx?.event?.id && app.dayListReturn.eventId === String(ctx.event.id) ? app.dayListReturn.day : '';
    app.dayListReturn = null;
    const focusItem = () => {
      if (!restoreFocus || !ctx?.event?.id) return;
      if (returnTo) { openDayModal(`${returnTo}T12:00:00`); return; }
      if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return;
      const anchor = editorAnchorFor(ctx.event.id);
      if (anchor && !anchor.hasAttribute('tabindex') && !anchor.matches('button,a,[tabindex]')) anchor.setAttribute('tabindex', '-1');
      anchor?.focus?.({ preventScroll:true });
    };
    if (ctx?.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event)) {
      app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''));
    } else if (ctx) app.clearPlacementSelection();
    app.eventDraftPopoverId = '';
    app.eventEditorEventId = '';
    app.eventDraftProjectQuery = '';
    closeEventDraftPopover();
    // An outside click can land on another calendar item; redraw after that
    // click is delivered so it still opens.
    if (deferRender) setTimeout(() => { render(); focusItem(); }, 0);
    else { render(); focusItem(); }
  }
  /* The date on screen: the Timeline's left edge (it scrolls freely), else
   * the anchor. */
  function shownScheduleDate(){
    return app.anchorDate;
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
  /* Something the person put in would be lost: edits to an event, or text typed into one that is not saved yet. A new event
   * nobody typed in goes without a question. */
  function editorHasTyped(){
    if (!editorHasUnsavedEdits()) return false;
    const id = String(eventEditorContext()?.event?.id || '');
    return app.eventDraftTyped === id || (String(app.eventEditorDraft?.id || '') === id && Object.keys(app.eventEditorDraft.patch || {}).length > 0);
  }
  function editorHasUnsavedEdits(){
    if (!document.querySelector('.dash-event-popover')) return false;
    const ctx = eventEditorContext();
    if (!ctx) return false;
    const id = String(ctx.event?.id || '');
    const disposable = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    return disposable || (!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === id && Object.keys(app.eventEditorDraft.patch || {}).length > 0);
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
    settleEditorAfterRouteChange.pending = true;
    let discard = true;
    try {
      discard = window.PlatformUI?.confirm
        ? await window.PlatformUI.confirm(T('sch_discard', 'Discard your changes?'), { okLabel:T('sch_discard_ok', 'Discard'), cancelLabel:T('sch_keep_editing', 'Keep editing'), danger:true, defaultFocus:'cancel' })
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
    else setTimeout(() => syncScheduleRoute({ scheduleView:app.viewMode, date:routeDate(shownScheduleDate()) }, { history:'replace', source:'scheduling-date', ownedKeys:['scheduleView','date'] }), 0);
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
    if (routeView && routeView !== app.viewMode && !(routeView === 'calendar' && standaloneScheduleSurface() === 'calendar' && app.CALENDAR_VIEWS.includes(app.viewMode))) patch.scheduleView = app.viewMode;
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
    if (!ctx) return;
    const id = String(ctx.event?.id || '');
    const disposable = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    const unsaved = disposable || (!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === id && Object.keys(app.eventEditorDraft.patch || {}).length > 0);
    if (!unsaved) { cancelEventEditor(); return; }
    if (settleEditorAfterRouteChange.pending) return;
    settleEditorAfterRouteChange.pending = true;
    try {
      const discard = window.PlatformUI?.confirm
        ? await window.PlatformUI.confirm(T('sch_discard', 'Discard your changes?'), { okLabel:T('sch_discard_ok', 'Discard'), cancelLabel:T('sch_keep_editing', 'Keep editing'), danger:true, defaultFocus:'cancel' })
        : true;
      if (!editorStillShows(id)) return;
      if (discard) cancelEventEditor();
      else renderEventDraftPopover(editorAnchorFor(id));
    } finally {
      settleEditorAfterRouteChange.pending = false;
    }
  }
  /* Outside click: same as Cancel for an event being edited, but what was typed is never thrown away unasked; a rail
   * placement only closes its popover and keeps the selection. */
  /* Header navigation (Prev/Today/Next, views, Show chips) moves the calendar
   * away from the item being edited: with typed edits it asks first, like
   * browser Back does. The click is held and replayed only on Discard. */
  const EDITOR_GUARDED_CONTROLS = ['data-dash-nav', 'data-dash-today', 'data-dash-view', 'data-schedule-type-toggle'];
  /* Another item is opened while this one has unsaved edits: true when the person is asked first (the press is spent). */
  function askBeforeLeaving(eventId = ''){
    if (!editorHasTyped() || String(eventEditorContext()?.event?.id || '') === String(eventId)) return false;
    dismissEventEditor(null);
    return true;
  }
  function dismissEventEditor(target){
    const control = target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const typedEdits = editorHasTyped();
    if (!typedEdits || !window.PlatformUI?.confirm) {
      cancelEventEditor({ deferRender:true });
      return;
    }
    const attr = control ? EDITOR_GUARDED_CONTROLS.find((name) => control.hasAttribute(name)) : '';
    const selector = control && `[${attr}="${String(control.getAttribute(attr) || "").replace(/"/g, "\\\"")}"]`;
    const hold = (clickEvent) => {
      if (control ? !control.contains(clickEvent.target) : clickEvent.target.closest?.('.dash-event-popover,.fm-dialog')) return;   // this press's own click may land on the question's backdrop
      clickEvent.preventDefault();
      clickEvent.stopImmediatePropagation();
    };
    document.addEventListener("click", hold, true);
    setTimeout(() => document.removeEventListener("click", hold, true), 600);
    const ctx = eventEditorContext();
    const id = String(ctx?.event?.id || "");
    window.PlatformUI.confirm(T('sch_discard', 'Discard your changes?'), { okLabel:T('sch_discard_ok', 'Discard'), cancelLabel:T('sch_keep_editing', 'Keep editing'), danger:true, defaultFocus:'cancel' }).then((discard) => {
      if (!editorStillShows(id)) return;
      if (!discard) {
        document.querySelector(".dash-event-popover [data-event-title]")?.focus();
        return;
      }
      cancelEventEditor();
      if (control) (control.isConnected ? control : app.rootEl?.querySelector(selector))?.click();
    });
  }
  /* Keyboard activation (Enter/Space, detail 0) of a header control never
   * passes the pointer check above: guard it the same way. */
  document.addEventListener('click', (event) => {
    if (event.detail !== 0 || !app.rootEl?.contains?.(event.target)) return;
    const control = event.target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const pop = document.querySelector('.dash-event-popover');
    if (!control || !pop || pop.contains(control) || (!app.eventEditorEventId && !app.eventDraftPopoverId)) return;
    const typedEdits = editorHasTyped();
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
      void foldEditorBlock(assignMenu, false);
      pop.querySelector('[data-event-assign-add]')?.setAttribute('aria-expanded', 'false');
      pop.querySelector('[data-event-assign-add]')?.focus();
      return consume();
    }
    const results = pop.querySelector('[data-event-project-results]:not([hidden])');
    if (results) {
      void foldEditorBlock(results, false);
      app.eventDraftProjectQuery = '';
      pop.querySelector('[data-event-project-search]').value = '';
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
    if (editorHasTyped()) dismissEventEditor(); else cancelEventEditor({ deferRender:true, restoreFocus:true });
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
    const choices = stopping
      ? [['this', T('sch_scope_keep', 'Keep repeating')], ['stop', T('sch_scope_end', 'End the series here')]]
      : [['this', T('sch_scope_this', 'This one')], ['following', T('sch_scope_following', 'This and later')], ['all', T('sch_scope_all', 'All')]];
    const box = document.createElement('div');
    box.className = 'dash-ev-scope';
    box.hidden = true;
    box.setAttribute('data-event-recurrence-scope', '');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', T('sch_scope', 'Save for'));
    box.innerHTML = `<div>${stopping ? '' : `<span>${escapeHtml(T('sch_scope', 'Save for'))}</span>`}${choices.map(([id, label]) => `<button type="button" class="dash-ev-btn" data-event-scope="${id}">${escapeHtml(label)}</button>`).join('')}${editorIconButton('fa-xmark', T('sch_back', 'Back'), 'data-event-scope-back')}</div>`;
    actions.before(box);
    const leave = () => foldEditorBlock(box, false).then(() => box.remove());
    box.querySelectorAll('[data-event-scope]').forEach((button) => button.addEventListener('click', () => {
      const scope = button.getAttribute('data-event-scope');
      box.remove();
      saveEventEditor({ ...options, scope: scope === 'stop' ? 'all' : scope, stopRepeating: scope === 'stop' });
    }));
    box.querySelector('[data-event-scope-back]').addEventListener('click', () => { leave(); pop.querySelector('[data-event-save]')?.focus(); });
    void foldEditorBlock(box, true).then(() => box.scrollIntoView({ block:'nearest' }));
    box.querySelector('[data-event-scope]')?.focus({ preventScroll:true });
  }
  async function saveRecurrenceSeriesEdit(ctx, seriesId, options = {}){
    const event = ctx.event || {};
    const api = window.PlatformAPI?.projects;
    if (!api?.updateRecurrenceSeries) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_0c17d9fba77f09","Could not save recurring item") ?? "Could not save recurring item"), (globalThis.PlatformLanguage?.text("scheduling","m_1e0aba808770e4","Recurring series are not available.") ?? "Recurring series are not available."), false);
      return;
    }
    const payload = recurrencePayloadForEvent(event, options);
    setEventEditorSaving(true);
    try {
      await api.updateRecurrenceSeries(orgId(), seriesId, payload);
      closeEventDraftPopover();
      discardEventEditorDraft();
      if (ctx.editorOnly) app.clearPlacementSelection();
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
      render();
      await loadData({ force: true });
      window.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
      showToast(options.stopRepeating ? T('sch_series_ended', 'Series ended') : payload.scope === 'following' ? T('sch_following_saved', 'This and later saved') : T('sch_all_saved', 'All saved'), '', true);
    } catch (error) {
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(event.id), { error }), 0);
    }
  }
  async function skipRecurrenceOccurrence(ctx, draft = {}, button = null){
    const seriesId = clean(draft.recurrence_series_id);
    const eventId = clean(draft.id);
    if (!seriesId || !eventId) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), app.VIEW_ONLY_TOAST);
      return;
    }
    const api = window.PlatformAPI?.projects;
    if (!api?.updateRecurrenceOccurrence) return;
    const label = clean(draft.title || draft.project_title) || 'this occurrence';
    const approved = await (window.PlatformUI?.confirm?.(T('sch_skip_ask', 'Skip “{name}” on {day}?', { name:label, day:editorDayText(eventStart(draft)) }), { okLabel:T('sch_skip_ok', 'Skip'), cancelLabel:T('sch_keep', 'Keep') }) ?? true);
    if (!approved) return;
    if (button) button.disabled = true;
    try {
      await api.updateRecurrenceOccurrence(orgId(), seriesId, eventId, 'skipped');
      discardEventEditorDraft();
      closeEventDraftPopover();
      if (ctx?.editorOnly) app.clearPlacementSelection();
      const hide = (item) => String(item?.id || '') === eventId ? { ...item, status:'cancelled' } : item;
      app.floatingEvents = app.floatingEvents.map(hide);
      app.allEvents = app.allEvents.map(hide);
      app.events = app.events.map(hide);
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
      render();
      await loadData({ force: true });
      showToast(T('sch_skipped', 'Skipped'), '', true);
    } catch (error) {
      if (button) button.disabled = false;
      showToast(T('sch_not_saved', 'Not saved'), scheduleSaveErrorMessage(error, ''), false);
    }
  }
  /** Saves the editor's item as one change that can be undone; a whole series has no single step back. */
  function saveEventEditor(options = {}){
    const event = eventEditorContext()?.event;
    if (!event?.id || options.scope === 'following' || options.scope === 'all' || (options.enabled && !clean(event.recurrence_series_id))) return saveEventEditorNow(options);
    return withScheduleUndo(T('sch_undo_edit', 'Edit'), [event.id], () => saveEventEditorNow(options), clean(event.project_id));
  }
  async function saveEventEditorNow(recurrenceOptions = {}){
    const ctx = eventEditorContext();
    if (!ctx) return;
    if (!canEditSchedule()) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), app.VIEW_ONLY_TOAST);
      return;
    }
    // The title field is what the user sees: a company item's stored copy
    // falls back to its type name ("Other"), so an emptied field would
    // otherwise save that placeholder silently.
    const shownTitleInput = document.querySelector('.dash-event-popover [data-event-title]');
    const titleMissing = shownTitleInput && !shownTitleInput.disabled ? !clean(shownTitleInput.value) : !clean(ctx.event?.title);
    // A new event left untitled is saved with the default its field shows.
    const hasDefaultTitle = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    if (titleMissing && !hasDefaultTitle) {
      const titleInput = shownTitleInput;
      titleInput?.classList.add('invalid');
      titleInput?.setAttribute('aria-invalid', 'true');
      titleInput?.focus();
      showToast(T('m_title_required', 'Add a title'), '', false);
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
        showToast(T('sch_pick_first_day', 'Pick the first day'), '', false);
        return;
      }
      setEventEditorSaving(true);
      try {
        await window.PlatformAPI?.projects?.createRecurrenceSeries?.(orgId(), payload);
        closeEventDraftPopover();
        const drawn = { ...ctx.event, status:'scheduled' };
        const show = (on) => { app.floatingEvents = [...(on ? [drawn] : []), ...app.floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''))]; };
        discardEventEditorDraft();
        app.eventDraftPopoverId = '';
        app.eventEditorEventId = '';
        app.eventDraftProjectQuery = '';
        // It stands where it was drawn until the series itself is read.
        show(true);
        render();
        showToast(T('sch_saved', 'Saved'), '', true);
        await loadData({ force: true });
        show(false);
        render();
      } catch (error) {
        setTimeout(() => renderEventDraftPopover(editorAnchorFor(ctx.event.id), { error }), 0);
      }
      return;
    }
    if (ctx.kind === 'floating') {
      const disposable = floatingEventIsDisposableDraft(baseEventEditorContext()?.event || {});
      const original = app.floatingEvents.find((event) => String(event.id || '') === String(ctx.event?.id || '')) || null;
      // The editor stays, saving, until the server answered: a refused save keeps everything typed.
      setEventEditorSaving(true);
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
      refreshActiveScheduleSurface();
      try {
        const saved = await persistFloatingEvent(next);
        if (editorStillShows(savedId)) {
          closeEventDraftPopover();
          app.eventDraftPopoverId = '';
          app.eventEditorEventId = '';
          app.eventDraftProjectQuery = '';
        }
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
          app.floatingEvents = [original, ...app.floatingEvents.filter((event) => String(event.id || '') !== String(original.id || ''))];
          if (reopen) {
            app.eventDraftPopoverId = String(original.id || '');
            app.eventEditorEventId = '';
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
        if (!disposable && original) app.floatingEvents = [original, ...app.floatingEvents.filter((event) => String(event.id || '') !== String(original.id || ''))];
        if (reopen) {
          app.eventDraftPopoverId = draft.id;
          app.eventEditorEventId = '';
        }
        if (!reopen) showToast(T('sch_not_saved', 'Not saved'), scheduleSaveErrorMessage(error, ''), false);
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
      // The editor stays open ("Saving…") until the server answers; a refused
      // save reopens it on the latest version with the edits kept.
      setEventEditorSaving(true);
      const stored = app.allEvents.find((event) => String(event.id || '') === String(next.id || '')) || null;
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
        const version = beginEventRangeSave(next.id);
        const saved = await Scheduling.saveProjectEvent(orgId(), ctx.project, savePayload, app.schedulingConfig);
        mergeSavedCalendarEvent(saved, savePayload, version);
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
          app.clearPlacementSelection();
          app.eventEditorEventId = '';
          app.eventDraftProjectQuery = '';
        }
        // Shown as the server saved it; the full read follows on its own.
        render();
        void loadData({ force:true, background:true });
        // A plain save shows nothing (GP-146); a toast is only for what the
        // calendar does not show: linked moves, order and conflicts.
        const moved = related.changes?.length ? T('sch_linked_moved', '{count, plural, one {# linked item moved too} other {# linked items moved too}}', { count:related.changes.length }) : '';
        const notes = [moved, outOfOrderNote(related.leftOutOfOrder), reportNote].map(clean).filter(Boolean).join(' ');
        if (notes) showToast(T('sch_saved', 'Saved'), notes, !reportNote);
      } catch (error) {
        if (isStaleSaveError(error)) { await handleStaleEditorSave(next.id, error); return; }
        if (error?.relatedFailures) {
          // The item itself was saved; only some linked items were not.
          if (editorStillShows(next.id)) closeEventDraftPopover();
          discardEventEditorDraft(next.id);
          if (editorStillShows(next.id)) app.eventEditorEventId = '';
          showToast(T('sch_linked_not_moved', 'Some linked items did not move'), error.message, false);
          await loadData({ force:true });
          return;
        }
        // Nothing was applied to the live calendar; reopen the editor on the
        // same draft with the server's reason next to the fields.
        setTimeout(() => renderEventDraftPopover(editorAnchorFor(next.id), { error }), 0);
      }
      return;
    }
  }
  /* Sections (schedule groups). Shared by the editor's Delete and the
   * Timeline's section delete: deleting a section keeps its items on the
   * schedule and ungroups them (parent_event_id cleared) so none points at a
   * section that no longer exists. */
  function sectionItems(sectionId = ''){
    const Scheduling = window.PlatformScheduling;
    const id = String(sectionId || '');
    return id ? app.allEvents.filter((item) => String(Scheduling?.eventParentId?.(item) || item.parent_event_id || '') === id) : [];
  }
  // -> number of items ungrouped; throws when one of them could not be saved.
  async function ungroupSectionItems(project, sectionId = ''){
    const Scheduling = window.PlatformScheduling;
    const items = sectionItems(sectionId);
    let done = 0;
    for (const item of items) {
      const next = { ...item, parent_event_id:'', placement:null, updated_at:new Date().toISOString() };
      await Scheduling.saveProjectEvent(orgId(), project, next, app.schedulingConfig);
      app.allEvents = app.allEvents.map((event) => String(event.id || '') === String(item.id || '') ? next : event);
      done += 1;
    }
    app.events = visibleEvents();
    return done;
  }
  /* Takes a section off the schedule; its items stay and are ungrouped. -> true when deleted. */
  async function deleteScheduleSection(section = {}, project = null){
    const Scheduling = window.PlatformScheduling;
    const sectionProject = project?.id ? project : eventProject(section);
    if (!section?.id || !sectionProject?.id || !Scheduling?.removeProjectEvent) return false;
    if (!canEditSchedule()) {
      showToast(T('m_view_only', 'View only'), scheduleReadOnlyMessage(), { tone:'info' });
      return false;
    }
    return withScheduleUndo(T('sch_undo_delete', 'Delete'), [section.id], async () => {
      try {
        await ungroupSectionItems(sectionProject, section.id);
        await Scheduling.removeProjectEvent(orgId(), sectionProject, section.id, app.schedulingConfig);
        app.allEvents = app.allEvents.filter((event) => String(event.id || '') !== String(section.id));
        app.events = visibleEvents();
        void loadData({ force:true, background:true });
        showToast(T('sch_deleted', 'Deleted'), '', true);
        return true;
      } catch (error) {
        await loadData({ force:true });
        if (isStaleSaveError(error)) { changedElsewhereToast(error); return false; }
        showToast(T('sch_not_deleted', 'Not deleted'), scheduleSaveErrorMessage(error, ''), false);
        return false;
      }
    });
  }
  /* Deletes what the editor shows, at once, with Undo in its message. Only one occurrence of a series asks first: it can
   * not be put back. */
  async function deleteEventEditor(ctx, draft, button = null){
    const eventId = clean(draft?.id);
    if (!eventId || eventId.startsWith('__')) return;
    const section = ctx.kind !== 'floating' && window.PlatformScheduling?.eventIsSpan?.(draft) === true;
    const label = clean(draft.title || draft.project_title) || T('sch_this_event', 'this event');
    const occurrence = !!clean(draft.recurrence_series_id);
    const ask = (question, options) => window.PlatformUI?.confirm?.(question, { okLabel:T('sch_delete', 'Delete'), cancelLabel:T('sch_keep', 'Keep'), danger:true, ...options });
    if (occurrence && !(await ask(T('sch_delete_occurrence', 'Delete only this “{name}”? This can’t be undone.', { name:label })))) return;
    if (button) button.disabled = true;
    const closeEditor = () => {
      if (!editorStillShows(eventId)) return;
      discardEventEditorDraft(eventId);
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
      app.clearPlacementSelection();
      closeEventDraftPopover();
    };
    if (section) {
      const deleted = await deleteScheduleSection(app.allEvents.find((event) => String(event.id || '') === eventId) || draft, ctx.project);
      if (button) button.disabled = false;
      if (deleted) { closeEditor(); render(); }
      return;
    }
    // Someone else changed the item since this view loaded it: deleting
    // would throw their change away unseen, so ask.
    const loaded = (ctx.kind === 'floating' ? app.floatingEvents : app.allEvents).find((event) => String(event.id || '') === eventId);
    const check = loaded ? await checkStoredScheduleEvent(loaded, []) : {};
    if (check.gone) {
      closeEditor();
      await loadData({ force:true });
      deletedElsewhereToast();
      return;
    }
    if (check.fresh && check.remoteGroups.length && !(await ask(T('sch_delete_changed', 'Someone else just changed “{name}”. Delete it anyway?', { name:label }), { defaultFocus:'cancel' }))) {
      if (button) button.disabled = false;
      await loadData({ force:true });
      return;
    }
    const remove = async () => {
      try {
        let savedProject = null;
        if (ctx.kind === 'floating') {
          const removed = await window.PlatformAPI.calendarEvents.remove(orgId(), eventId);
          // A request that never reached the server reports "missing".
          if (removed?.missing) throw new Error(T('sch_no_answer', 'The server could not be reached.'));
          app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== eventId);
        } else savedProject = (await window.PlatformScheduling.removeProjectEvent(orgId(), ctx.project, eventId, app.schedulingConfig))?.project || null;
        app.allEvents = app.allEvents.filter((event) => String(event.id || '') !== eventId);
        app.events = app.events.filter((event) => String(event.id || '') !== eventId);
        const id = String(savedProject?.id || ctx.project?.id || '');
        if (id) app.projects = app.projects.map((project) => (String(project.id || '') !== id ? project : savedProject || { ...project, events:(Array.isArray(project.events) ? project.events : []).filter((event) => String(event.id || '') !== eventId) }));
        closeEditor();
        render();
        showToast(T('sch_deleted', 'Deleted'), '', true);
      } catch (error) {
        if (button) button.disabled = false;
        showToast(T('sch_not_deleted', 'Not deleted'), scheduleSaveErrorMessage(error, ''), false);
      }
    };
    if (occurrence) await remove();
    else await withScheduleUndo(T('sch_undo_delete', 'Delete'), [eventId], remove, clean(draft.project_id));
  }
  /* Assignee editor inside the event popover: shows every current assignee
   * (a crew/group is ONE chip — a reference, never expanded to its members),
   * with remove buttons and an add-menu of policy-eligible subjects. Only for
   * persisted events and floating items; placement drafts keep their own
   * single-assignee flow. */
  function eventAssigneeSectionHtml(ctx, draft){
    // Equipment reservation/maintenance windows hold a unit, not people.
    if (isEquipmentWindowEvent(draft)) return '';
    // Every crew/team and every person on the item is its own chip (a crew is
    // one reference, never expanded to its members).
    const crews = eventCrewRefs(draft);
    const assignees = editorAssignmentUserList(draft);
    const eligible = assignmentResourcesForEvent(draft);
    const eligibleIds = new Set(eligible.map((resource) => clean(resource.id)));
    const members = (id) => groupMemberIds(id).map(userDisplayName).filter(Boolean);
    const chip = (id, name, group = false) => {
      const booked = assignmentHasConflict(draft, id), warning = booked ? T('sch_also_booked', 'Booked at this time') : !eligibleIds.has(id) ? T('sch_not_eligible', 'Not for this kind of event') : '';
      const title = [group ? members(id).join(', ') : '', warning].filter(Boolean).join('. ');
      return `<span class="dash-ev-chip ${booked ? 'is-booked' : warning ? 'is-warn' : ''}" ${title ? `title="${escapeHtml(title)}"` : ''}><i class="fas ${group ? 'fa-users' : 'fa-user'}" aria-hidden="true"></i><span>${escapeHtml(name)}</span>${warning ? '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>' : ''}<button type="button" data-event-assign-remove="${escapeHtml(id)}" aria-label="${escapeHtml(T('m_ab4ce544c27195', 'Remove {v4}', { v4:name }))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`;
    };
    const chips = [...crews.map((crew) => chip(crew.id, crew.name || userDisplayName(crew.id), true)), ...assignees.map((user) => chip(user.id, user.name))].join('');
    // Work items list crews first, other items people first; each group
    // alphabetical.
    const isPerson = (resource) => clean(resource.subject_type || resource.resource_kind) === 'organization_user';
    const crewsFirst = isProductionEvent(draft);
    const options = eligible
      .filter((resource) => !crews.some((crew) => crew.id === clean(resource.id) || groupMemberIds(crew.id).includes(clean(resource.id))) && !assignees.some((user) => user.id === clean(resource.id)))
      .slice()
      .sort((a, b) => ((isPerson(a) === crewsFirst ? 1 : 0) - (isPerson(b) === crewsFirst ? 1 : 0)) || clean(a.name).localeCompare(clean(b.name), undefined, { sensitivity:'base' }))
      .map((resource) => {
        const id = clean(resource.id), busy = assignmentHasConflict(draft, id), group = !isPerson(resource);
        return `<button type="button" data-event-assign-id="${escapeHtml(id)}"><i class="fas ${group ? 'fa-users' : 'fa-user'}" aria-hidden="true"></i><strong>${escapeHtml(resource.name)}</strong>${busy ? `<small class="is-booked">${escapeHtml(T('sch_booked', 'Booked'))}</small>` : group && members(id).length ? `<small>${members(id).length}</small>` : ''}</button>`;
      });
    const missing = chips ? null : assigneePillWarning(draft);
    const add = T('sch_assign', 'Assign');
    const search = options.length > 8 ? `<input type="search" class="dash-ev-search" data-event-assign-search placeholder="${escapeHtml(T('sch_search', 'Search'))}" aria-label="${escapeHtml(T('sch_search', 'Search'))}" autocomplete="off">` : '';
    return editorRowHtml('fa-user', `<div class="dash-ev-chips" data-event-assignee-chips>${chips}<button type="button" class="dash-ev-add ${missing ? 'is-missing' : ''}" data-event-assign-add ${missing ? `data-event-assignee-missing="${escapeHtml(missing.code)}" title="${escapeHtml(assigneePillLabel(missing))}"` : ''} aria-expanded="false" aria-label="${escapeHtml(add)}"><i class="fas fa-plus" aria-hidden="true"></i>${chips ? '' : `<span>${escapeHtml(add)}</span>`}</button></div>
      <div data-event-assign-menu hidden><div class="dash-ev-menu">${search}${options.join('') || `<p>${escapeHtml(T('sch_nobody_else', 'Nobody else'))}</p>`}</div></div>`, { attrs:'data-event-assignees' });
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
    const known = () => app.floatingEvents.find((item) => clean(item.id) === id) || app.allEvents.find((item) => clean(item.id) === id) || null;
    let event = known();
    if (!event) {
      const stored = await fetchStoredScheduleEvent({ id, project_id:clean(projectId), ...(clean(projectId) ? {} : { floating_event:true }) }).catch(() => null);
      if (stored && (stored.floating_event === true || id.startsWith('floating_')) && !known()) app.floatingEvents.push(stored);
      event = known() || null;
    }
    if (!event) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_event_not_found","Event not found") ?? "Event not found"), (globalThis.PlatformLanguage?.text("scheduling","m_event_not_found_detail","It may have been deleted, or it is not on a schedule you can see.") ?? "It may have been deleted, or it is not on a schedule you can see."), false);
      return false;
    }
    editorPlayCallbacks = { id, onProgress, onDone };
    const start = validDate(eventStart(event));
    if (start && !editorAnchorFor(id)) {
      app.anchorDate = startOfDay(start) || app.anchorDate;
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
        (error) => showToast(T('m_event_editor_load_failed', 'The event could not be opened'), error?.message || '', false));
      return;
    }
    const draft = ctx.event || {};
    const project = ctx.project || {};
    // The same item drawn again stays where it is, keeps its scroll and the field the person is in, and grows or
    // shrinks to its new size.
    const previous = heldEditor(draft);
    const open = editorOpenFor(draft);
    closeEventDraftPopover({ replace:!!previous });
    // A cancelled item (shown greyed on the Timeline) is history: read-only.
    const cancelledItem = ['cancelled', 'canceled'].includes(clean(draft.status).toLowerCase());
    const readOnly = !canEditSchedule() || cancelledItem;
    const equipmentWindow = isEquipmentWindowEvent(draft);
    const saveError = renderOptions.error || null;
    const newEvent = ctx.kind === 'floating' && floatingEventIsDisposableDraft(draft);
    const stored = !!clean(draft.id) && !clean(draft.id).startsWith('__') && !newEvent;
    // Locked items keep their time (the server rejects time changes on them).
    const lockedTime = eventIsLocked(draft) && !newEvent;
    // Equipment reservation/maintenance windows are not locked like work.
    const canLock = stored && !readOnly && !equipmentWindow && (!!project?.id || ctx.kind === 'floating');
    const orderedDelivery = clean(draft.schedule_lock?.reason) === 'material_order' || (isMaterialEvent(draft) && materialEventIsOrdered(draft));
    const lockReason = orderedDelivery ? T('sch_lock_ordered', 'Materials are ordered') : clean(draft.locked_reason || draft.schedule_lock?.note || '').replace(/[.\s]+$/, '');
    const recurrence = draft.recurrence && typeof draft.recurrence === 'object' ? draft.recurrence : {};
    const inSeries = !!clean(draft.recurrence_series_id);
    const repeats = draft.__recurrence_enabled === false ? false : inSeries || draft.__recurrence_enabled === true;
    const typeLabel = eventTypeMeta(eventTypeId(draft)).label;

    // What is drawn under the form, and what waits as a chip because it says nothing yet.
    const customerHtml = equipmentWindow ? '' : customerPartHtml(ctx, draft, project, typeLabel);
    const equipmentHtml = eventEquipmentSectionHtml(ctx, draft, project);
    const customerInUse = draft.customer_visible === true || editorConfirmation(draft).required === true || editorCustomerScheduling(draft).enabled === true;
    const equipmentInUse = equipmentWindow || eventEquipRefs(draft).length > 0 || (draft.resource_requirements || []).length > 0 || open.folds.has('equipment') || (ctx.editorOnly === true && equipmentPartItems(draft).length > 0);
    const optional = [
      { id:'details', icon:'fa-align-left', label:T('sch_notes', 'Notes'), has:true, used:!!clean(draft.description || draft.notes) },
      { id:'recurrence', icon:'fa-repeat', label:T('sch_repeat', 'Repeat'), has:ctx.kind === 'floating' && !equipmentWindow, used:repeats || inSeries },
      { id:'equipment', icon:'fa-truck-pickup', label:T('sch_equipment', 'Equipment'), has:!!equipmentHtml, used:equipmentInUse },
      { id:'customer', icon:'fa-user-check', label:T('sch_customer', 'Customer'), has:!!customerHtml, used:customerInUse }
    ].filter((part) => part.has);
    const shown = (id) => optional.some((part) => part.id === id && (part.used || open.parts.has(id)));
    const assigneeSectionHtml = eventAssigneeSectionHtml(ctx, draft);

    // The editor is the flow `schedule_event` (flows.md, "The appointment editor"): each part below is one of its
    // blocks (event-blocks.js), the window, × and the footer are its style's (event_editor).
    const partsHtml = {
      title:`${editorTitleHtml(ctx, draft, { newEvent, readOnly })}${editorNoticesHtml({ readOnly, cancelledItem, saveError, stale:renderOptions.stale === true })}${readOnly ? '' : rescheduleRequestHtml(draft, project)}`,
      when:editorWhenHtml(draft, { locked:lockedTime || readOnly, canLock, lockReason, allDayChoice:!equipmentWindow || editorIsAllDay(draft),
        finished:canLock && !!project?.id && isProductionEvent(draft) && (eventStart(draft) <= new Date() || window.PlatformScheduling?.eventFinished?.(draft) === true) ? window.PlatformScheduling?.eventFinished?.(draft) === true : null }),
      who:`${assigneeSectionHtml}${requirementAlertHtml(draft, { assigneeShown:!!assigneeSectionHtml })}${equipmentHtml && shown('equipment') ? equipmentHtml : ''}`,
      project:editorProjectHtml(ctx, draft, project, { newEvent, readOnly, equipmentWindow }),
      details:shown('details') ? editorRowHtml('fa-align-left', `<textarea class="dash-ev-text" data-event-description rows="1" placeholder="${escapeHtml(T('sch_notes', 'Notes'))}" aria-label="${escapeHtml(T('sch_notes', 'Notes'))}">${escapeHtml(draft.description || draft.notes || '')}</textarea>`, { attrs:'data-event-details' }) : '',
      recurrence:inSeries || shown('recurrence') ? editorRepeatHtml(draft, recurrence, { inSeries, repeats:repeats || !inSeries, editable:ctx.kind === 'floating', readOnly, billed:!!project?.id }) : '',
      customer:shown('customer') ? customerHtml : ''
    };
    const pop = playEventEditor(editorFlow, {
      label:T('m_event_editor', 'Event details'),
      parts:partsHtml,
      nav:{
        close:{ label:!readOnly && (ctx.kind === 'floating' || ctx.editorOnly) ? T('m_close_discard', 'Close without saving') : T('m_close', 'Close') },
        more:readOnly ? [] : optional.filter((part) => !shown(part.id)).map(({ id, icon, label }) => ({ id, icon, label })),
        // A never-saved event has nothing to delete (Close discards it).
        actions:stored && !readOnly && (ctx.kind === 'floating' || !!project?.id) ? [{ id:'delete', tone:'danger', icon:'fa-trash-can', label:T('sch_delete', 'Delete') }] : [],
        primary:readOnly ? null : { label:T('m_5bab3e72de1ebf', 'Save') }
      },
      handlers:{
        // What was typed is not thrown away unasked, by × either.
        close:() => (editorHasTyped() ? dismissEventEditor() : cancelEventEditor({ restoreFocus:true })),
        next:() => saveEventEditor(eventRecurrenceOptions(pop)),
        more:(id) => { open.parts.add(id); if (id === 'recurrence') stageEditorEdit(eventEditorContext() || ctx, { __recurrence_enabled:true }); renderEventDraftPopover(editorAnchorFor(draft.id), { arrived:id }); },
        action:(id, button) => { if (id === 'delete') void deleteEventEditor(ctx, draft, button); }
      }
    });
    pop.dataset.eventId = String(draft.id || '');
    pop.classList.toggle('read-only', readOnly);
    document.body.appendChild(pop);
    placeEventEditor(pop, draft, anchor, previous);

    bindEditorType(pop, ctx, draft);
    pop.querySelector('[data-event-title]')?.addEventListener('input', (event) => { updateEditorTitle(event.target.value || ''); event.target.classList.remove('invalid'); event.target.removeAttribute('aria-invalid'); });
    const notes = pop.querySelector('[data-event-description]');
    notes?.addEventListener('input', () => updateEditorDescription(notes.value || ''));
    pop.querySelectorAll('.dash-ev-text').forEach((field) => { const grow = () => { field.style.height = 'auto'; field.style.height = `${Math.min(180, field.scrollHeight)}px`; }; field.addEventListener('input', grow); grow(); });
    bindEditorWhen(pop);
    pop.querySelector('[data-event-allday]')?.addEventListener('change', (event) => { updateEditorAllDay(event.target.checked === true); redrawEditor(); });
    pop.querySelector('[data-event-lock-toggle]')?.addEventListener('click', (event) => toggleLockFromEditor(pop, draft, event.currentTarget));
    pop.querySelector('[data-event-finished-toggle]')?.addEventListener('click', async ({ currentTarget:button }) => {
      button.disabled = true;
      // A group's work is finished with it, and goes on with it.
      const under = (window.PlatformScheduling?.eventDescendants?.(app.allEvents, String(draft.id)) || []).filter(isProductionEvent).map((item) => String(item.id));
      await app.finishScheduleItems([String(draft.id), ...under], button.getAttribute('aria-pressed') !== 'true');
      if (document.querySelector('.dash-event-popover') === pop || !document.querySelector('.dash-event-popover')) redrawEditor();
    });
    bindEditorAssignees(pop, draft);
    bindEventEquipmentSection(pop, draft);
    bindEditorCustomer(pop);
    bindConfirmationEditor(pop, draft);
    bindCustomerSchedulingEditor(pop);
    bindEditorProject(pop, ctx, draft, project, { readOnly });
    bindEditorRepeat(pop, ctx, draft);
    pop.addEventListener('click', (event) => {
      const fold = event.target.closest('[data-ev-fold]');
      if (!fold) return;
      const name = fold.dataset.evFold, shown = fold.getAttribute('aria-expanded') !== 'true';
      if (shown) open.folds.add(name); else open.folds.delete(name);
      fold.setAttribute('aria-expanded', String(shown));
      window.PlatformUI?.hideTooltip?.();
      void foldEditorBlock(pop.querySelector(`[data-ev-options="${name}"]`), shown);
    });
    if (readOnly) {
      // View-only sessions see every field but can't change any of them.
      pop.querySelectorAll('input,textarea,select').forEach((field) => { field.disabled = true; });
      pop.querySelectorAll('button').forEach((button) => { if (!button.matches('[data-event-cancel],[data-event-view-project],[data-ev-fold],[data-event-open-item]')) button.disabled = true; });
    }
    if (previous) { pop.scrollTop = previous.scroll; if (previous.focus && !renderOptions.arrived) pop.querySelector(previous.focus)?.focus({ preventScroll:true }); }
    if (renderOptions.arrived) {
      const part = pop.querySelector(`[data-event-${{ details:'details', recurrence:'repeat', equipment:'equipment', customer:'customer' }[renderOptions.arrived]}]`);
      void editorMotion()?.enter(part, 'fade');
      part?.scrollIntoView({ block:'nearest' });
      if (!isMobileScheduleLayout() || renderOptions.arrived === 'details') part?.querySelector('textarea,select,summary,input')?.focus({ preventScroll:true });
    } else if (!previous && !isMobileScheduleLayout()) {
      // A freshly opened editor takes keyboard focus (title, or Close when view-only).
      (pop.querySelector('[data-event-title]:not(:disabled)') || pop.querySelector('[data-event-cancel]'))?.focus({ preventScroll:true });
    }
    if (renderOptions.who) pop.querySelector('[data-event-assign-add]')?.click();
    // Equipment conflicts: bring the equipment list into view next to the
    // server's per-unit explanation.
    if (saveError && Array.isArray(saveError?.data?.details?.conflicts)) requestAnimationFrame(() => pop.querySelector('[data-event-equipment]')?.scrollIntoView?.({ block:'nearest' }));
    if (!isMobileScheduleLayout() || app.rootEl?.querySelector('.prs-wrap.prs-touch-controls') == null) setTimeout(() => {
      if (!pop.isConnected || eventDraftDocHandler) return;
      eventDraftDocHandler = bindOutsidePointerDismiss(pop, dismissEventEditor, [anchor].filter(Boolean));
    }, 0);
    if (pop.dataset.typedWatch !== '1') {
      pop.dataset.typedWatch = '1';
      pop.addEventListener('input', (event) => { if (event.target.matches('textarea,input:not([type=checkbox],[type=radio],[data-event-project-search])')) app.eventDraftTyped = String(eventEditorContext()?.event?.id || draft.id || ''); });
    }
    eventDraftKeyHandler = (event) => {
      if (event.key === 'Escape') {
        handleEventEditorEscape(pop, event);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && pop.contains(event.target)) { event.preventDefault(); pop.querySelector('[data-event-save]')?.click(); return; }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || String(event.key || '').toLowerCase() !== 'z') return;
      if (event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      if (!restoreFloatingProjectAssignment()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', eventDraftKeyHandler, true);
  }
  /** The open editor drawn again after an edit changed what it shows. */
  function redrawEditor(options = {}){
    const id = eventEditorContext()?.event?.id;
    if (id) setTimeout(() => renderEventDraftPopover(editorAnchorFor(id), options), 0);
  }
  /* The editor on screen for the same item: where it is, and which of its fields the person is in. */
  function heldEditor(draft = {}){
    const pop = document.querySelector('.dash-event-popover');
    if (!pop || pop.dataset.eventId !== String(draft.id || '')) return null;
    const active = pop.contains(document.activeElement) ? document.activeElement : null;
    const attr = active && [...active.attributes].find((entry) => entry.name.startsWith('data-event-') || entry.name.startsWith('data-ev-'));
    const box = pop.getBoundingClientRect();
    return { left:box.left, top:box.top, height:box.height, scroll:pop.scrollTop, tray:pop.classList.contains('prs-event-tray'), focus:attr ? `[${attr.name}${attr.value ? `="${CSS.escape(attr.value)}"` : ''}]` : '' };
  }
  /* On a phone's Team and Timeline there is no calendar to hold the tray: the same tray by itself, closed by a tap above
   * it or pulled down, with the bar it is about moved clear of it. */
  function trayAlone(pop, anchor, previous){
    pop.classList.add('prs-event-tray');
    pop.__prsTrayClose = () => dismissEventEditor();
    if (!previous) {
      pop.classList.add('prs-event-tray-enter');
      setTimeout(() => pop.classList.remove('prs-event-tray-enter'), 450);
      const top = window.innerHeight - pop.offsetHeight, over = anchor ? anchor.getBoundingClientRect().bottom + 12 - top : 0;
      let scroller = anchor?.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      if (over > 0) scroller?.scrollBy({ top:over, behavior:window.matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
    }
  }
  /* Beside the item it edits, as tall as what it says, inside the scheduling body; on a phone it is the calendar's
   * bottom tray, and the calendar scrolls so the event clears it (PlatformScheduleView). */
  function placeEventEditor(pop, draft, anchor, previous){
    const motion = editorMotion();
    const resize = () => {
      const height = pop.offsetHeight;
      if (!previous || !motion || Math.abs(height - previous.height) < 2) return;
      pop.style.overflow = 'hidden';
      void motion.run(pop, [{ height:`${previous.height}px` }, { height:`${height}px` }], { duration:200 }).then(() => { pop.style.overflow = ''; });
    };
    if (isMobileScheduleLayout() && window.PlatformScheduleView?.presentEventTray?.(pop, { anchor:anchor || editorAnchorFor(draft.id), eventId:draft.id, onClose:() => dismissEventEditor() }) === true) { resize(); window.PlatformUI?.liftToast?.(); return; }
    if (isMobileScheduleLayout()) { trayAlone(pop, anchor || editorAnchorFor(draft.id), previous); resize(); window.PlatformUI?.liftToast?.(); return; }
    const around = (app.rootEl?.querySelector('.dash-body') || app.rootEl)?.getBoundingClientRect?.() || { left:0, right:window.innerWidth, top:0, bottom:window.innerHeight };
    const room = { left:Math.max(0, around.left) + 8, right:Math.min(window.innerWidth, around.right) - 8, top:Math.max(0, around.top) + 8, bottom:Math.min(window.innerHeight, around.bottom) - 8 };
    // The banner (bottom of the calendar) stays readable: the editor keeps above it.
    const banner = app.rootEl?.querySelector?.('[data-placement-banner]')?.getBoundingClientRect?.();
    if (banner?.height > 0 && banner.top > room.top + (room.bottom - room.top) / 2) room.bottom = Math.min(room.bottom, banner.top - 6);
    pop.style.width = `${Math.min(372, room.right - room.left)}px`;
    pop.style.maxHeight = `${Math.max(160, room.bottom - room.top)}px`;
    const width = pop.offsetWidth, height = pop.offsetHeight;
    const maxLeft = Math.max(room.left, room.right - width);
    const topFor = (top, tall = pop.offsetHeight) => Math.max(room.top, Math.min(room.bottom - tall, top));
    let left = previous && !previous.tray ? previous.left : maxLeft, top = topFor(previous && !previous.tray ? previous.top : 90, height);
    const rect = anchor?.getBoundingClientRect?.() || editorAnchorFor(draft.id)?.getBoundingClientRect?.();
    if (rect && !(previous && !previous.tray)) {
      // The visible part of the item (a tall bar can extend past the screen).
      const item = { left:Math.max(0, rect.left), right:Math.min(window.innerWidth, rect.right), top:Math.max(0, rect.top), bottom:Math.min(window.innerHeight, rect.bottom) };
      const covers = (spot) => Math.max(0, Math.min(spot.x + width, item.right) - Math.max(spot.x, item.left)) * Math.max(0, Math.min(spot.y + height, item.bottom) - Math.max(spot.y, item.top));
      // Beside the item, right first (its day reads on), then left; otherwise the spot that covers the least of it.
      const under = Math.min(item.left, maxLeft);
      const spots = [[item.right + 8, item.top - 8], [item.left - width - 8, item.top - 8], [under, item.bottom + 8], [under, item.top - height - 8], [room.left, item.top - 8], [maxLeft, item.top - 8]]
        .map(([x, y]) => ({ x:Math.max(room.left, Math.min(maxLeft, x)), y:topFor(y, height) }));
      const best = spots.reduce((winner, spot) => (covers(spot) < covers(winner) ? spot : winner));
      left = best.x; top = best.y;
      pop.style.transformOrigin = `${best.x > item.left ? 'left' : 'right'} ${Math.max(0, Math.min(height, item.top - top))}px`;
    }
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    if (previous) resize(); else void motion?.enter(pop, 'pop');
    // A part that opens grows it downward; at the bottom of the screen it moves up instead.
    if (window.ResizeObserver) {
      const watch = new ResizeObserver(() => { if (!pop.isConnected) { watch.disconnect(); return; } const next = topFor(parseFloat(pop.style.top)); if (Math.abs(next - parseFloat(pop.style.top)) > .5) pop.style.top = `${next}px`; });
      watch.observe(pop);
    }
  }
  /* The name, what kind it is, and what is worth saying about it. */
  function editorTitleHtml(ctx, draft, { newEvent, readOnly }){
    const titleEdited = !!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === String(draft.id || '') && Object.prototype.hasOwnProperty.call(app.eventEditorDraft.patch || {}, 'title');
    // A new event's generated title is the field's placeholder, not its text.
    const defaultTitle = newEvent && shouldAutoTitle(draft) ? (clean(draft.title) || defaultEventTitle(draft)) : '';
    const title = defaultTitle ? '' : titleEdited ? clean(draft.title) : clean(draft.title || draft.project_title || '');
    const label = T('m_e070e90d9c7a33', 'Event title');
    const input = `<input class="dash-event-title-input" data-event-title value="${escapeHtml(title)}" placeholder="${escapeHtml(newEvent ? (defaultTitle || defaultEventTitle(draft)) : label)}" aria-label="${escapeHtml(label)}" autocomplete="off">`;
    // A stored item names its kind only when it says something; "Appointment" or "Event" does not.
    const kind = eventTypeId(draft);
    const sales = ctx.kind !== 'floating' && (isSalesEvent(draft) || ['sales_appointment', 'sales_follow_up'].includes(eventKind(draft)) || clean(draft.appointment_configuration?.preset_id) === 'sales');
    const kindLabel = sales ? eventTypeMeta(eventKind(draft) === 'sales_follow_up' ? 'sales_follow_up' : 'sales_appointment').label : ctx.kind === 'floating' || ['', 'appointment', 'custom'].includes(norm(kind)) ? '' : eventTypeMeta(kind).label;
    const tags = [
      kindLabel && norm(kindLabel) !== norm(title) ? `<span class="dash-ev-tag" ${sales ? 'data-event-sales-badge' : ''}>${escapeHtml(kindLabel)}</span>` : '',
      isMaterialEvent(draft) && !materialEventIsOrdered(draft) ? `<span class="dash-ev-tag is-warn">${escapeHtml(T('sch_not_ordered', 'Not ordered'))}</span>` : '',
      confirmationPillHtml(draft)
    ].join('');
    return `${input}${tags ? `<div class="dash-ev-tags">${tags}</div>` : ''}${ctx.kind === 'floating' && !isEquipmentWindowEvent(draft) && !readOnly ? editorTypesHtml(draft, newEvent) : ''}`;
  }
  /* GP-91: the organization's appointment types, then Other for an event that is none of them. A saved event shows its
   * own type, and the others once that is tapped. */
  function editorTypesHtml(draft, newEvent){
    const kind = eventTypeId(draft), types = appointmentTypes();
    const preset = types.find((entry) => entry.id === clean(draft.appointment_preset_id)) || null;
    const button = (attr, id, label, active) => `<button type="button" class="dash-event-type-btn ${active ? 'active' : ''}" ${attr}="${escapeHtml(id)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
    const plain = types.length ? [] : [['sales_appointment', T('sch_type_sales', 'Sales')], ['project_work', T('sch_type_work', 'Work')], ['delivery', T('sch_type_delivery', 'Delivery')]];
    const other = !kind || kind === 'custom' || preset || plain.some(([id]) => id === kind) ? ['custom', T('m_4a04382820d2e1', 'Other')] : [kind, eventTypeMeta(kind).label];
    const buttons = [
      ...types.map((entry) => ({ active:entry === preset, html:button('data-event-appointment-type', entry.id, appointmentTypeButtonLabel(entry), entry === preset) })),
      ...[...plain, other].map(([id, label]) => { const active = !preset && (kind || 'custom') === id; return { active, html:button('data-event-type', id, label, active) }; })
    ];
    if (newEvent || editorOpen.parts.has('types')) return `<div class="dash-ev-types" role="group" aria-label="${escapeHtml(T('m_event_type', 'Event type'))}">${buttons.map((entry) => entry.html).join('')}</div>`;
    const label = preset ? appointmentTypeButtonLabel(preset) : (kind && kind !== 'custom' ? eventTypeMeta(kind).label : T('m_4a04382820d2e1', 'Other'));
    return `<div class="dash-ev-types"><button type="button" class="dash-event-type-btn" data-ev-types aria-label="${escapeHtml(T('m_event_type', 'Event type'))}: ${escapeHtml(label)}">${escapeHtml(label)}<i class="fas fa-chevron-down" aria-hidden="true"></i></button></div>`;
  }
  function editorNoticesHtml({ readOnly, cancelledItem, saveError, stale }){
    const lines = saveError ? scheduleSaveErrorLines(saveError) : [];
    const notice = (icon, body, cls, attrs) => editorRowHtml(icon, body, { cls, attrs });
    return [
      cancelledItem ? notice('fa-ban', escapeHtml(T('sch_cancelled', 'Cancelled')), 'is-quiet', 'role="note"') : readOnly ? notice('fa-eye', escapeHtml(T('m_view_only', 'View only')), 'is-quiet', `role="note" title="${escapeHtml(scheduleReadOnlyMessage())}"`) : '',
      stale ? notice('fa-rotate', escapeHtml(T('sch_changed_elsewhere', 'Changed by someone else. Your edits are still here.')), 'is-warning', 'role="alert" data-event-stale-notice') : '',
      saveError ? notice('fa-triangle-exclamation', lines.length ? `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : escapeHtml(scheduleSaveErrorMessage(saveError)), 'is-error', 'role="alert" data-event-save-error') : ''
    ].join('');
  }
  /* The project it belongs to, the item it is part of and the ones under it; a calendar event without a project can be
   * given one. Each opens what it names. */
  function editorProjectHtml(ctx, draft, project, { newEvent, readOnly, equipmentWindow }){
    if (equipmentWindow) return '';
    const row = (attrs, name, detail) => `<button type="button" class="dash-ev-open" ${attrs}><strong>${escapeHtml(name)}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ''}</button>`;
    const address = clean(project?.address || project?.project_address || draft.project_address || draft.address);
    const name = project?.id ? projectTitle(project) : clean(draft.project_id ? draft.project_title : '');
    const own = name || address ? editorRowHtml('fa-folder', project?.id ? row('data-event-view-project', name || address, norm(name) === norm(address) ? '' : address) : `<strong>${escapeHtml(name || address)}</strong>`,
      { side:newEvent && !!clean(draft.project_id) ? editorIconButton('fa-xmark', T('m_998fea4513bf2a', 'Remove selected project'), 'data-event-project-clear') : '' }) : '';
    const search = ctx.kind === 'floating' && !readOnly && !clean(draft.project_id) ? editorRowHtml('fa-folder', `<input type="search" class="dash-ev-search" data-event-project-search value="${escapeHtml(app.eventDraftProjectQuery)}" placeholder="${escapeHtml(T('sch_add_project', 'Add a project'))}" aria-label="${escapeHtml(T('sch_add_project', 'Add a project'))}" autocomplete="off"><div data-event-project-results ${clean(app.eventDraftProjectQuery) ? '' : 'hidden'}><div class="dash-ev-menu">${projectResultsHtml()}</div></div>`,
      { side:editorIconButton('fa-plus', T('m_89250227eee734', 'Create a new project'), 'data-event-project-create') }) : '';
    if (ctx.kind === 'floating' || !clean(draft.id)) return own + search;
    const items = projectScheduleItems(draft.project_id), parent = eventIsChild(draft) ? items.find((item) => String(item.id || '') === clean(window.PlatformScheduling?.eventParentId?.(draft))) : null;
    const children = (window.PlatformScheduling?.eventChildren?.(items, draft.id) || []).filter((child) => !eventEquipRefs(child).length || eventAssigneeIds(child).length);
    const link = (item) => row(`data-event-open-item="${escapeHtml(item.id)}"`, clean(item.title) || eventTypeMeta(eventTypeId(item)).label, eventIsScheduled(item) ? formatEventDraftTime(item) : T('m_2b7432531aba4c', 'Unscheduled'));
    return own + (parent ? editorRowHtml('fa-turn-up', link(parent), { attrs:'data-event-parent-note' }) : '')
      + (children.length ? editorRowHtml('fa-layer-group', children.slice(0, 4).map(link).join('') + (children.length > 4 ? `<small>${escapeHtml(T('sch_more', '+{count} more', { count:children.length - 4 }))}</small>` : ''), { attrs:'data-event-children-note' }) : '');
  }
  function projectResultsHtml(){
    if (!clean(app.eventDraftProjectQuery)) return '';
    return projectSearchResults(app.eventDraftProjectQuery).map((item) => `<button type="button" data-event-project-id="${escapeHtml(item.id || '')}"><strong>${escapeHtml(projectJobName(item))}</strong><small>${escapeHtml([projectAddressValue(item), clean(item.customer_phone || item.phone)].find((line) => line && line !== projectJobName(item)) || '')}</small></button>`).join('') || `<p>${escapeHtml(T('sch_no_match', 'No match'))}</p>`;
  }
  /* How it repeats: a series says it; a calendar event sets it, and what each visit is billed when it has a project. */
  function editorRepeatHtml(draft, recurrence, { inSeries, repeats, editable, readOnly, billed }){
    const saved = inSeries && canEditSchedule() && !clean(draft.id).startsWith('__');
    const summary = inSeries ? `<div class="dash-ev-line"><span data-event-recurrence-summary>${escapeHtml(recurrenceSummaryText(recurrence))}</span>${saved ? `<button type="button" class="dash-ev-link" data-event-occurrence-skip>${escapeHtml(T('sch_skip', 'Skip this one'))}</button>` : ''}</div>` : '';
    if (!editable) return editorRowHtml('fa-repeat', summary, { attrs:'data-event-repeat data-event-recurrence-series' });
    const mode = Number(recurrence.occurrence_count) > 0 ? 'count' : (clean(recurrence.end_at) ? 'date' : 'never');
    const cadence = [['weekly', T('m_093d55e6272fc0', 'Weekly')], ['monthly', T('m_d7014f792d2583', 'Monthly')], ['quarterly', T('m_03e59d03617275', 'Quarterly')], ['yearly', T('m_ef289ba5429ef5', 'Yearly')]];
    const money = (label, attr) => editorFieldHtml(label, `<input type="number" min="0" step="0.01" placeholder="$0.00" ${attr}>`);
    const fields = `<div class="dash-ev-fields">
      ${editorFieldHtml(T('m_477ebb1c6c5f83', 'Repeats'), editorSelectHtml('data-event-recurrence-frequency', clean(recurrence.frequency) || 'weekly', clean(recurrence.frequency) === 'daily' ? [['daily', T('sch_daily', 'Daily')], ...cadence] : cadence))}
      ${editorFieldHtml(T('m_b25bba33f32e79', 'Every'), `<input type="number" min="1" max="120" value="${Math.max(1, Math.round(Number(recurrence.interval || 1) || 1))}" data-event-recurrence-interval>`)}
      ${editorFieldHtml(T('m_949158d13efad4', 'Ends'), editorSelectHtml('data-event-recurrence-end-mode', mode, [['never', T('m_35304e673f218d', 'Never')], ['date', T('m_ab4cb92c128c9b', 'On a date')], ['count', T('sch_after_times', 'After')]]))}
      ${editorFieldHtml(T('m_75319fcfef3f5e', 'End date'), `<input type="date" value="${escapeHtml(clean(recurrence.end_at).slice(0, 10))}" data-event-recurrence-end>`, `data-event-recurrence-end-date ${mode === 'date' ? '' : 'hidden'}`)}
      ${editorFieldHtml(T('sch_times', 'Times'), `<input type="number" min="1" max="240" value="${Math.max(1, Math.round(Number(recurrence.occurrence_count || 10) || 10))}" data-event-recurrence-count>`, `data-event-recurrence-end-count ${mode === 'count' ? '' : 'hidden'}`)}
      ${billed ? `${money(T('sch_charge_each', 'Charge each time'), 'data-event-billing-amount')}${editorFieldHtml(T('sch_billed', 'Billed'), editorSelectHtml('data-event-billing-frequency', 'monthly', cadence.slice(1)))}${money(T('sch_cost_each', 'Cost each time'), 'data-event-expense-amount')}` : ''}
    </div>`;
    const label = T('sch_repeat', 'Repeat');
    return editorRowHtml('fa-repeat', `${summary}<label class="dash-ev-switch"><span>${escapeHtml(label)}</span><input type="checkbox" data-event-recurring ${repeats && draft.__recurrence_enabled !== false ? 'checked' : ''} ${readOnly ? 'disabled' : ''}><i aria-hidden="true"></i></label><div data-event-recurrence-fields ${repeats && draft.__recurrence_enabled !== false ? '' : 'hidden'}>${fields}</div>`, { attrs:'data-event-repeat' });
  }

  /* ---- What each part does ---- */
  function bindEditorType(pop, ctx, draft){
    pop.querySelector('[data-ev-types]')?.addEventListener('click', () => { editorOpen.parts.add('types'); redrawEditor(); });
    // GP-91: an appointment type gives the event its name, its departments and its built-in kind; the type's id is
    // kept as appointment_preset_id, as the CRM reads it. A plain type drops what an appointment type gave.
    const take = (id, title, extra) => {
      const editCtx = eventEditorContext() || ctx, current = editCtx.event || draft, auto = shouldAutoTitle(current);
      stageEditorEdit(editCtx, {
        type_id:id, event_type_id:id, event_type_default_id:id,
        title:auto ? title : current.title,
        project_title:current.project_id ? current.project_title : (auto ? title : current.project_title),
        title_is_custom:current.title_is_custom === true,
        ...extra(current)
      });
      editorOpen.parts.delete('types');
      if (!editorUsesDraftCopy(editCtx)) render();
      redrawEditor();
    };
    pop.querySelectorAll('[data-event-type]').forEach((button) => button.addEventListener('click', () => take(button.dataset.eventType || '', eventTypeMeta(button.dataset.eventType || '').title, (current) => (clean(current.appointment_preset_id) ? { appointment_preset_id:undefined, department_ids:undefined } : {}))));
    pop.querySelectorAll('[data-event-appointment-type]').forEach((button) => button.addEventListener('click', () => {
      const preset = appointmentTypes().find((entry) => entry.id === button.dataset.eventAppointmentType);
      if (!preset) return;
      const departments = (preset.configuration?.department_ids || []).map(clean).filter(Boolean);
      take(appointmentTypeEventTypeId(preset), appointmentTypeTitle(preset), () => ({ appointment_preset_id:preset.id, department_ids:departments.length ? departments : undefined }));
    }));
  }
  function bindEditorAssignees(pop, draft){
    const add = pop.querySelector('[data-event-assign-add]'), menu = pop.querySelector('[data-event-assign-menu]');
    add?.addEventListener('click', () => {
      const shown = menu.hidden;
      add.setAttribute('aria-expanded', String(shown));
      window.PlatformUI?.hideTooltip?.();
      void foldEditorBlock(menu, shown).then(() => { if (shown) menu.scrollIntoView({ block:'nearest' }); });
      if (shown && !isMobileScheduleLayout()) menu.querySelector('input,button')?.focus({ preventScroll:true });
    });
    const search = pop.querySelector('[data-event-assign-search]');
    search?.addEventListener('input', () => {
      const words = norm(search.value);
      menu.querySelectorAll('[data-event-assign-id]').forEach((button) => { button.hidden = !!words && !norm(button.textContent).includes(words); });
    });
    search?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); menu.querySelector('[data-event-assign-id]:not([hidden])')?.click(); } });
    pop.querySelectorAll('[data-event-assign-id]').forEach((button) => button.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft;
      const resource = assignmentResourcesForEvent(current).find((item) => clean(item.id) === clean(button.dataset.eventAssignId));
      if (!resource) return;
      // Adding appends to the explicit set; groups are one reference each,
      // never fanned out to their members.
      const id = clean(resource.id);
      const crews = eventCrewRefs(current).filter((crew) => crew.id !== id);
      const people = editorAssignmentUserList(current).filter((user) => user.id !== id);
      if (clean(resource.subject_type || resource.resource_kind) === 'organization_user') people.push({ id, name:clean(resource.name) || userDisplayName(id) });
      else crews.push({ id, name:clean(resource.name) || id, kind:clean(resource.resource_kind || resource.subject_type) || 'resource_group' });
      applyEditorPatch(assigneeSetPatch(current, crews, people));
      renderEventDraftPopover(editorAnchorFor(current.id));
      document.querySelector('.dash-event-popover [data-event-assign-add]')?.focus({ preventScroll:true });
    }));
    pop.querySelectorAll('[data-event-assign-remove]').forEach((button) => button.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft, id = clean(button.dataset.eventAssignRemove);
      const others = (list) => list.filter((entry) => entry.id !== id);
      void Promise.resolve(editorMotion()?.leave(button.closest('.dash-ev-chip'), 'chip')).then(() => {
        applyEditorPatch(assigneeSetPatch(current, others(eventCrewRefs(current)), others(editorAssignmentUserList(current))));
        redrawEditor();
      });
    }));
  }
  /* A switch opens its options when it is turned on by hand once; turned off, they fold away. */
  function bindEditorCustomer(pop){
    pop.querySelectorAll('[data-ev-set]').forEach((set) => {
      const input = set.querySelector('.dash-ev-switch input'), fold = set.querySelector('[data-ev-fold]'), options = set.querySelector('[data-ev-options]');
      input?.addEventListener('change', () => {
        if (!fold) return;
        fold.hidden = !input.checked;
        if (input.checked) return;
        editorOpen.folds.delete(set.dataset.evSet);
        fold.setAttribute('aria-expanded', 'false');
        void foldEditorBlock(options, false);
      });
    });
    const setting = (attr, field) => pop.querySelector(`[${attr}]`)?.addEventListener('change', (event) => updateEditorCustomerSetting(field, event.target.checked === true));
    setting('data-event-customer-visible', 'customer_visible');
    setting('data-event-customer-show-title', 'customer_show_title');
    setting('data-event-customer-show-crew', 'customer_show_crew');
    pop.querySelector('[data-event-customer-description]')?.addEventListener('input', (event) => updateEditorCustomerSetting('customer_description', event.target.value || ''));
  }
  function bindEditorProject(pop, ctx, draft, project, { readOnly }){
    const setProject = (patch) => {
      const editCtx = eventEditorContext() || ctx, current = editCtx.event || draft;
      rememberFloatingProjectAssignment(current);
      stageEditorEdit(editCtx, patch);
      app.eventDraftProjectQuery = '';
      if (!editorUsesDraftCopy(editCtx)) render();
      redrawEditor();
    };
    const results = pop.querySelector('[data-event-project-results]'), search = pop.querySelector('[data-event-project-search]');
    results?.addEventListener('click', (event) => {
      const picked = event.target.closest('[data-event-project-id]');
      const selected = picked && app.projects.find((item) => String(item.id || '') === String(picked.dataset.eventProjectId || ''));
      if (selected) setProject({ project_id:selected.id || '', project_title:projectTitle(selected), project_address:projectAddress(selected, {}) });
    });
    search?.addEventListener('input', () => {
      app.eventDraftProjectQuery = search.value || '';
      const shown = !!clean(app.eventDraftProjectQuery);
      if (shown) results.firstElementChild.innerHTML = projectResultsHtml();
      void foldEditorBlock(results, shown);
    });
    search?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); results.querySelector('[data-event-project-id]')?.click(); } });
    pop.querySelector('[data-event-project-clear]')?.addEventListener('click', () => setProject({ project_id:'', project_title:'', project_address:'' }));
    // The project made here becomes this item's project once it is saved
    // (linkCreatedProject, GP-111).
    pop.querySelector('[data-event-project-create]')?.addEventListener('click', () => {
      const current = eventEditorContext()?.event || draft;
      closeEventDraftPopover();
      window.dispatchEvent(new CustomEvent('fm:new-project-workflow', { detail:{ workflow:'project', source:'scheduling-event', scheduleEventId:String(current?.id || '') } }));
    });
    /* Leaving for another window drops what was typed, so it asks first. */
    const mayLeave = async () => {
      window.PlatformUI?.hideTooltip?.();
      const current = eventEditorContext()?.event || draft;
      const typed = !readOnly && ((!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === String(current.id || '') && Object.keys(app.eventEditorDraft.patch || {}).length > 0 && editorHasUnsavedEdits()) || (ctx.kind === 'floating' && floatingEventIsDisposableDraft(current)));
      return !typed || !window.PlatformUI?.confirm || window.PlatformUI.confirm(T('sch_discard', 'Discard your changes?'), { okLabel:T('sch_discard_ok', 'Discard'), cancelLabel:T('sch_keep_editing', 'Keep editing'), danger:true, defaultFocus:'cancel' });
    };
    pop.querySelector('[data-event-view-project]')?.addEventListener('click', async () => {
      if (!project?.id || !(await mayLeave())) return;
      const current = eventEditorContext()?.event || draft;
      cancelEventEditor();
      openProjectFromEvent({ ...current, project_id:project.id });
    });
    pop.querySelectorAll('[data-event-open-item]').forEach((button) => button.addEventListener('click', async () => {
      const item = app.allEvents.find((entry) => String(entry.id || '') === String(button.dataset.eventOpenItem || ''));
      if (!item || !(await mayLeave())) return;
      discardEventEditorDraft();
      openPlacedCalendarEvent(item, { element:editorAnchorFor(item.id) || null });
    }));
  }
  function bindEditorRepeat(pop, ctx, draft){
    pop.querySelector('[data-event-recurring]')?.addEventListener('change', (event) => {
      stageEditorEdit(eventEditorContext() || ctx, { __recurrence_enabled:event.target.checked === true });
      void foldEditorBlock(pop.querySelector('[data-event-recurrence-fields]'), event.target.checked === true);
    });
    pop.querySelector('[data-event-occurrence-skip]')?.addEventListener('click', (event) => skipRecurrenceOccurrence(ctx, draft, event.currentTarget));
    pop.querySelector('[data-event-recurrence-end-mode]')?.addEventListener('change', (event) => {
      pop.querySelector('[data-event-recurrence-end-date]').hidden = event.target.value !== 'date';
      pop.querySelector('[data-event-recurrence-end-count]').hidden = event.target.value !== 'count';
    });
  }
  // Lock/unlock applies to the stored item right away and keeps the editor
  // (and any unsaved edits on its draft) open with the new lock state.
  async function toggleLockFromEditor(pop, draft, button){
    const id = String(draft.id || '');
    const stored = app.floatingEvents.find((item) => String(item.id || '') === id) || app.allEvents.find((item) => String(item.id || '') === id) || draft;
    button.disabled = true;
    await toggleScheduleEventLock(stored);
    if (document.querySelector('.dash-event-popover') === pop || !document.querySelector('.dash-event-popover')) redrawEditor();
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

  return {
    STALE_TOAST, appointmentTypeEventTypeId, askBeforeLeaving, assigneeSetPatch, changedElsewhereToast, checkStoredScheduleEvent, closeEventDraftPopover,
    confirmRouteLeavesEditor, deletedElsewhereToast, discardEventEditorDraft, editorAnchorFor,
    editorAssignmentUserList, eventEditorFlow, floatingEventIsDisposableDraft, formatEventDraftTime, groupMemberIds,
    isStaleSaveError, linkCreatedProject, normalizeScheduleRoute, openQueuedScheduleEvents, openScheduleEventEditor,
    projectEventSavePayload, recurrencePayloadForEvent, refreshEditorSky, reloadAfterStaleChange, rememberScheduleNavDepth,
    renderEventDraftPopover, scheduleItemExists, settleEditorAfterRouteChange, shownScheduleDate, staleScheduleError,
    updateLocalCalendarEvent
  };
  };
})();
