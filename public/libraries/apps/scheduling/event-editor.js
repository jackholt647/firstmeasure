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
    visibleEvents, visibleProjects, withTimeout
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
    const setupButton = (warning) => warning?.setup === app.SALES_TEAM_SETUP_GUIDE
      ? ` <button type="button" class="dash-event-teams-setup" data-event-sales-setup>${escapeHtml('Set up')}</button>`
      : warning?.setup ? ` <button type="button" class="dash-event-teams-setup" data-event-teams-setup>${escapeHtml('Set up')}</button>` : '';
    // The triangle marks it: one line each, no bullets (GP-144).
    return `<div class="dash-event-requirement-alert" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><div class="dash-event-requirement-lines">${warnings.map((warning) => `<p>${escapeHtml(warning.label || warning)}${setupButton(warning)}</p>`).join('')}</div></div>`;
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
    const options = ownUnitWindow ? [] : app.equipmentUnits.filter((unit) => !assignedIds.has(clean(unit.id)));
    const chips = refs.map((ref) => {
      const unit = app.equipmentUnits.find((item) => clean(item.id) === clean(ref.id)) || null;
      const conflicted = ref.kind === 'equipment_unit' && equipmentUnitConflict(draft, ref.id);
      const downDetail = equipmentDownDetail(unit, draft);
      const type = unit ? app.equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id)) : null;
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
      ? app.allEvents.find((item) => String(item.id || '') === String(draft.id || '')) || null
      : null;
    const allocationsHtml = app.eventEquipmentDetailsOpen ? refs.filter((ref) => ref.kind === 'equipment_unit').map((ref) => `<div class="dash-event-equipment-allocation" data-event-equipment-allocation="${escapeHtml(ref.id)}"><strong>${escapeHtml(equipmentRefLabel(ref))}</strong><span class="dash-event-advanced-note">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_4270355cef79db","Held for the whole item.") ?? "Held for the whole item.")}</span>${partParent ? `<button type="button" class="dash-event-equipment-add" data-event-equipment-part="${escapeHtml(ref.id)}"><i class="fas fa-plus" aria-hidden="true"></i>Add for part of this item</button>` : ''}</div>`).join('') : '';
    const partItemsHtml = (partParent ? equipmentPartItems(partParent) : []).map((child) => {
      const names = eventEquipRefs(child).map(equipmentRefLabel).filter(Boolean).join(', ');
      const when = eventIsScheduled(child) ? formatEventDraftTime(child) : (globalThis.PlatformLanguage?.text("scheduling","m_2b7432531aba4c","Unscheduled") ?? "Unscheduled");
      return `<div class="dash-event-equipment-allocation" data-event-equipment-part-item="${escapeHtml(child.id)}"><strong>${escapeHtml(names)}</strong><button type="button" class="dash-event-equipment-add" data-event-equipment-part-open="${escapeHtml(child.id)}" aria-label="${escapeHtml(`${names}: ${when}. Open this item.`)}"><i class="fas fa-clock" aria-hidden="true"></i>${escapeHtml(when)}</button></div>`;
    }).join('');
    const requirements = Array.isArray(draft.resource_requirements) ? draft.resource_requirements : [];
    const requirementsHtml = app.eventEquipmentDetailsOpen ? requirements.map((requirement) => {
      const typeId = clean(requirement?.equipment_type_id);
      const needed = Math.max(1, Number(requirement?.quantity || 1));
      const fulfilledCount = refs.reduce((count, ref) => {
        if (ref.kind === 'equipment_type') return clean(ref.id) === typeId ? count + Math.max(1, Number(ref.quantity || 1)) : count;
        const unit = app.equipmentUnits.find((item) => clean(item.id) === clean(ref.id));
        return clean(unit?.type_id) === typeId ? count + 1 : count;
      }, 0);
      const fulfilled = !!typeId && fulfilledCount >= needed;
      return `<span class="dash-event-equipment-chip ${String(fulfilled ? '' : 'warn')}" title="${String(fulfilled ? 'Requirement fulfilled' : `${fulfilledCount} of ${needed} assigned`)}">
        <i class="fas ${String(fulfilled ? 'fa-circle-check' : 'fa-circle-exclamation')}"></i>
        <span>${String(escapeHtml(clean(requirement?.label) || 'Equipment'))}${String(needed > 1 ? ` ×${needed}` : '')}</span>
        <button type="button" data-event-equipment-require-remove="${String(escapeHtml(typeId))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_05c9df91246110","Remove equipment requirement") ?? "Remove equipment requirement")}"><i class="fas fa-xmark"></i></button>
      </span>`;
    }).join('') : '';
    const requirementOptions = app.equipmentTypes.filter((type) => !requirements.some((requirement) => clean(requirement?.equipment_type_id) === clean(type.id)));
    // The dropdown is offered only when it has something to show.
    const hasDetails = app.equipmentTypes.length > 0 || requirements.length > 0 || refs.some((ref) => ref.kind === 'equipment_unit') || !!partItemsHtml;
    const detailsLabel = (globalThis.PlatformLanguage?.htmlText("scheduling","m_equipment_details","Equipment details") ?? "Equipment details");
    const detailsToggleHtml = hasDetails ? `<button type="button" class="dash-event-customer-details-toggle dash-event-equipment-details-toggle" data-event-equipment-details aria-expanded="${app.eventEquipmentDetailsOpen ? 'true' : 'false'}" aria-label="${detailsLabel}" title="${detailsLabel}"><i class="fas fa-chevron-${app.eventEquipmentDetailsOpen ? 'up' : 'down'}" aria-hidden="true"></i></button>` : '';
    return `<div class="dash-event-equipment" data-event-equipment>
      ${eventEquipmentHeadHtml(chips, detailsToggleHtml)}
      ${String(requirementsHtml ? `<div class="dash-event-equipment-chips dash-event-equipment-requirements">${requirementsHtml}</div>` : '')}
      ${String(allocationsHtml)}
      ${String(partItemsHtml ? `<div class="dash-event-advanced-note" data-event-equipment-parts>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_40bd76c4ba8e58","For part of this item") ?? "For part of this item")}</div>${partItemsHtml}` : '')}
      ${String(options.length ? `<details class="dash-equipment-picker" data-equipment-picker>
        <summary class="dash-event-assign-add" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c637d35dfeb2ed","Add equipment…") ?? "Add equipment…")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_c637d35dfeb2ed","Add equipment…") ?? "Add equipment…")}"><i class="fas fa-plus" aria-hidden="true"></i></summary>
        <div class="dash-equipment-options" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_542b8612dae1ec","Equipment to assign") ?? "Equipment to assign")}">${options.map((unit) => {
          const type = app.equipmentTypes.find((item) => clean(item.id) === clean(unit.type_id));
          const downDetail = equipmentDownDetail(unit, draft);
          const down = !!downDetail;
          const conflicted = !down && equipmentUnitConflict(draft, unit.id);
          // In "block" mode the server rejects these bookings outright, so
          // they are listed (with the reason) but can't be picked.
          const blocked = (down && downDetail.blocked) || (conflicted && app.equipmentConflictMode === 'block' && type?.allow_double_booking !== true);
          const note = down ? downDetail.label : (conflicted ? equipmentUnitBookingNote(draft, unit.id) : '');
          return `<button type="button" class="dash-equipment-option ${down ? 'down' : ''}" data-event-equipment-add="${escapeHtml(unit.id)}" ${blocked ? `disabled aria-disabled="true" title="${escapeHtml(down ? downDetail.reason : `${note}. This unit can't be booked during this window.`)}"` : ''}><i class="fas ${escapeHtml(equipmentIconClass(unit, type))}" aria-hidden="true"></i><span><strong>${escapeHtml(unit.name || unit.id)}</strong><small>${escapeHtml(equipmentTypeLabel(unit, type))}${note ? ` · ${escapeHtml(note)}` : ''}${blocked ? ' · Unavailable' : ''}</small></span></button>`;
        }).join('')}</div>
        <div class="dash-equipment-confirm" data-equipment-warning hidden role="alert"><p data-equipment-warning-text></p><button type="button" data-equipment-cancel>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" data-equipment-confirm>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_df409d3af8ced4","Assign anyway") ?? "Assign anyway")}</button></div>
      </details>` : '')}
      ${String(app.eventEquipmentDetailsOpen && requirementOptions.length ? `<div class="dash-event-equipment-require">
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
    const placementKind = app.selectedPlacementKind() || app.scheduleMode;
    if (placementKind === 'materials') {
      const event = app.selectedMaterialEvent();
      const project = app.selectedMaterialProject() || eventProject(event || {});
      // start_at/end_at are rebuilt from start/end so a drag after an
      // editor edit shows the new dates when the editor reopens.
      const draft = app.draftWithIsoRange(app.materialScheduleDraft) || (event ? app.selectedEventCalendarDraft() : null);
      if (event?.id) return { kind: 'materials', event: { ...event, ...(draft || {}) }, project };
    } else if (placementKind === 'production') {
      const event = app.selectedProductionEvent();
      const project = app.selectedProductionProject() || eventProject(event || {});
      const draft = app.draftWithIsoRange(app.productionScheduleDraft) || (event ? app.selectedEventCalendarDraft() : null) || { id: '__production_event_draft', title: projectWorkTitle(project), project_id: project?.id || '', project_title: projectTitle(project), project_address: projectAddress(project || {}, {}), description: '' };
      if (project?.id || event?.id) return { kind: 'production', event: { ...draft, event_type_default_id: 'project_work', type_id: 'project_work' }, project };
    } else {
      const event = app.selectedScheduleEvent();
      const project = eventProject(event || {});
      const draft = event ? app.selectedEventCalendarDraft() : null;
      if (event?.id) return { kind: 'sales', event: { ...event, ...(draft || {}), event_type_default_id: 'sales_appointment', type_id: 'sales_appointment' }, project };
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
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, { description: value, notes: value });
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), description: value, notes: value };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), description: value, notes: value };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), description: value, notes: value };
    app.placementDraftEdited(ctx, { description: value });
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
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), title, title_is_custom: true };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), title, title_is_custom: true };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), title, title_is_custom: true };
    app.placementDraftEdited(ctx, { title });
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
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, patch);
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || current), ...patch };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || current), ...patch };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || current), ...patch };
    app.placementDraftEdited(ctx, patch);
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
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), ...patch };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), ...patch };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || ctx.event || {}), ...patch };
    app.placementDraftEdited(ctx, patch);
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
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, patch);
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), ...patch };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), ...patch };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), ...patch };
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
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), ...update };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), ...update };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), ...update };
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
    const storedEvent = ctx.editorOnly ? app.allEvents.find((item) => String(item.id || '') === String(draft.id || '')) : null;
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
    const typePolicy = app.schedulingConfig?.event_types?.[eventTypeId]?.customer_scheduling || {};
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
    if (ctx.kind === 'floating' || ctx.editorOnly) stageEditorEdit(ctx, update);
    else if (ctx.kind === 'materials') app.materialScheduleDraft = { ...(app.materialScheduleDraft || ctx.event || {}), ...update };
    else if (ctx.kind === 'production') app.productionScheduleDraft = { ...(app.productionScheduleDraft || ctx.event || {}), ...update };
    else app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), ...update };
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
      (globalThis.PlatformLanguage?.text("scheduling","m_deleted_elsewhere_body","This item was deleted in another window, so your changes were not saved.") ?? "This item was deleted in another window, so your changes were not saved."),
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
      (globalThis.PlatformLanguage?.text("scheduling","m_loading_latest","Loading the latest version…") ?? "Loading the latest version…"),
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
    if (ctx && ctx.kind !== 'floating' && !ctx.editorOnly) {
      closeEventDraftPopover();
      focusItem();
      return;
    }
    if (ctx?.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event)) {
      app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''));
    } else if (ctx) app.clearPlacementSelection();
    app.eventDraftPopoverId = '';
    app.eventEditorEventId = '';
    app.eventDraftProjectQuery = '';
    app.eventCustomerDetailsOpen = false;
    app.eventEquipmentDetailsOpen = false;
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
  function editorHasUnsavedEdits(){
    if (!document.querySelector('.dash-event-popover')) return false;
    const ctx = eventEditorContext();
    if (!ctx || (ctx.kind !== 'floating' && !ctx.editorOnly)) return false;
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
    if (!ctx || (ctx.kind !== 'floating' && !ctx.editorOnly)) return;
    const id = String(ctx.event?.id || '');
    const disposable = ctx.kind === 'floating' && floatingEventIsDisposableDraft(ctx.event);
    const unsaved = disposable || (!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === id && Object.keys(app.eventEditorDraft.patch || {}).length > 0);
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
    const draftChip = target?.closest?.('[data-prs-event-id],[data-item]');
    if (draftChip && app.placementWaitingItem() && !app.eventEditorEventId && !app.eventDraftPopoverId
      && app.placementDraftIds().has(clean(draftChip.getAttribute('data-prs-event-id') || draftChip.getAttribute('data-item')))) return;
    const control = target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const typedEdits = !!app.eventEditorDraft && Object.keys(app.eventEditorDraft.patch || {}).length > 0 && editorHasUnsavedEdits();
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
      (control.isConnected ? control : app.rootEl?.querySelector(selector))?.click();
    });
  }
  /* Keyboard activation (Enter/Space, detail 0) of a header control never
   * passes the pointer check above: guard it the same way. */
  document.addEventListener('click', (event) => {
    if (event.detail !== 0 || !app.rootEl?.contains?.(event.target)) return;
    const control = event.target?.closest?.(EDITOR_GUARDED_CONTROLS.map((attr) => `[${attr}]`).join(','));
    const pop = document.querySelector('.dash-event-popover');
    if (!control || !pop || pop.contains(control) || (!app.eventEditorEventId && !app.eventDraftPopoverId)) return;
    const typedEdits = !!app.eventEditorDraft && Object.keys(app.eventEditorDraft.patch || {}).length > 0 && editorHasUnsavedEdits();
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
      app.eventDraftProjectQuery = '';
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
      if (ctx.editorOnly) app.clearPlacementSelection();
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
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
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_view_only","View only") ?? "View only"), scheduleReadOnlyMessage(), app.VIEW_ONLY_TOAST);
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
        app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== String(ctx.event.id || ''));
        discardEventEditorDraft();
        app.eventDraftPopoverId = '';
        app.eventEditorEventId = '';
        app.eventDraftProjectQuery = '';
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
      const original = app.floatingEvents.find((event) => String(event.id || '') === String(ctx.event?.id || '')) || null;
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
        app.eventDraftPopoverId = '';
        app.eventEditorEventId = '';
        app.eventDraftProjectQuery = '';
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
        const saved = await Scheduling.saveProjectEvent(orgId(), ctx.project, savePayload, app.schedulingConfig);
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
          if (editorStillShows(next.id)) app.eventEditorEventId = '';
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
    if (app.placementSaveBusy('save')) return;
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
        if (!app.productionScheduleDraft?.start && ctx.event?.start) app.productionScheduleDraft = { ...(app.productionScheduleDraft || {}), ...ctx.event };
        // Same commit as the draft's ✓: a bundle places all of its items.
        if (app.productionScheduleBundleKey) await app.confirmProductionBundleDraft(app.productionScheduleDraft);
        else await app.confirmProductionDraft();
      } else if (ctx.kind === 'materials') {
        if (!app.materialScheduleDraft?.start && ctx.event?.start) app.materialScheduleDraft = { ...(app.materialScheduleDraft || {}), ...ctx.event };
        await app.confirmMaterialDraft();
      } else if (ctx.kind === 'sales') {
        if (!app.appointmentScheduleDraft?.start && ctx.event?.start) app.appointmentScheduleDraft = { ...(app.appointmentScheduleDraft || {}), start: ctx.event.start };
        await app.confirmDashboardDraft();
      }
    } finally {
      if (placementPop?.isConnected) {
        if (!app.placementWaitingItem()?.start) closeEventDraftPopover();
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
    return id ? app.allEvents.filter((item) => String(Scheduling?.eventParentId?.(item) || item.parent_event_id || '') === id) : [];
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
      await Scheduling.saveProjectEvent(orgId(), project, next, app.schedulingConfig);
      app.allEvents = app.allEvents.map((event) => String(event.id || '') === String(item.id || '') ? next : event);
      done += 1;
    }
    app.events = visibleEvents();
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
      await Scheduling.removeProjectEvent(orgId(), sectionProject, section.id, app.schedulingConfig);
      app.allEvents = app.allEvents.filter((event) => String(event.id || '') !== String(section.id));
      app.events = visibleEvents();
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
      const deleted = await deleteScheduleSection(app.allEvents.find((event) => String(event.id || '') === eventId) || draft, ctx.project);
      if (button) button.disabled = false;
      if (deleted && editorStillShows(eventId)) {
        discardEventEditorDraft(eventId);
        app.eventDraftPopoverId = '';
        app.eventEditorEventId = '';
        app.eventDraftProjectQuery = '';
        app.clearPlacementSelection();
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
    const loaded = disposableFloatingDraft ? null : (ctx.kind === 'floating' ? app.floatingEvents : app.allEvents).find((event) => String(event.id || '') === eventId);
    if (loaded) {
      const check = await checkStoredScheduleEvent(loaded, []);
      // Already deleted in another window: say so, as every other surface does.
      if (check.gone) {
        app.eventDraftPopoverId = '';
        app.eventEditorEventId = '';
        app.clearPlacementSelection();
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
        app.floatingEvents = app.floatingEvents.filter((event) => String(event.id || '') !== eventId);
      } else {
        if (!ctx.project?.id || !window.PlatformScheduling?.removeProjectEvent) throw new Error('Project event deletion is not configured.');
        const result = await window.PlatformScheduling.removeProjectEvent(orgId(), ctx.project, eventId, app.schedulingConfig);
        savedProject = result?.project || null;
      }
      app.allEvents = app.allEvents.filter((event) => String(event.id || '') !== eventId);
      app.events = app.events.filter((event) => String(event.id || '') !== eventId);
      if (savedProject?.id) {
        app.projects = app.projects.map((project) => String(project.id || '') === String(savedProject.id) ? savedProject : project);
      } else if (ctx.project?.id) {
        app.projects = app.projects.map((project) => String(project.id || '') === String(ctx.project.id)
          ? { ...project, events:(Array.isArray(project.events) ? project.events : []).filter((event) => String(event.id || '') !== eventId) }
          : project);
      }
      app.eventDraftPopoverId = '';
      app.eventEditorEventId = '';
      app.eventDraftProjectQuery = '';
      app.clearPlacementSelection();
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
    const results = projectSearchResults(app.eventDraftProjectQuery);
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
    const canSave = ctx.kind === 'floating' || ctx.editorOnly === true || !!draft.start || !!app.productionScheduleDraft?.start || !!app.appointmentScheduleDraft?.start;
    const persistedFloatingEvent = ctx.kind === 'floating'
      && clean(draft.status).toLowerCase() === 'scheduled'
      && draft.__draft !== true;
    // A never-saved event has nothing to delete (Close discards it).
    const canDelete = !!clean(draft.id)
      && !clean(draft.id).startsWith('__')
      && (ctx.kind === 'floating' ? persistedFloatingEvent : (!!project?.id && !placementContext));
    // Equipment reservation/maintenance windows are not locked like work.
    const canToggleLock = (!!project?.id || persistedFloatingEvent)
      && !placementContext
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
    const titleEdited = (!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === String(draft.id || '') && Object.prototype.hasOwnProperty.call(app.eventEditorDraft.patch || {}, 'title'))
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
    const equipmentNames = equipmentWindow ? eventEquipRefs(draft).map((ref) => clean(ref.name) || clean(app.equipmentUnits.find((unit) => clean(unit.id) === clean(ref.id))?.name) || clean(ref.id)).filter(Boolean) : [];
    const equipmentWindowHtml = equipmentWindow
      ? `<div class="dash-event-equipment-meta"><span><i class="fas fa-truck-pickup" aria-hidden="true"></i> ${escapeHtml(equipmentNames.join(', ') || 'Equipment')}</span><small>${escapeHtml(isVehicleBooking(draft) ? `Booked for ${clean(draft.vehicle_crew_name) || clean(app.workforceResources.find((resource) => clean(resource.id) === clean(draft.vehicle_crew_id))?.name) || 'a crew'} — shown in that crew's vehicle lane in Routing.` : eventTypeId(draft) === 'equipment_reservation' || eventKind(draft) === 'equipment_reservation' ? 'Reserved — not available for other bookings in this window.' : 'Out of service — not available for bookings in this window.')}</small></div>`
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
            <button type="button" class="dash-event-customer-details-toggle" data-event-customer-details-toggle aria-expanded="${app.eventCustomerDetailsOpen ? 'true' : 'false'}" aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_447a66c6fb0f03","Customer sharing details") ?? "Customer sharing details")}"><i class="fas fa-chevron-${app.eventCustomerDetailsOpen ? 'up' : 'down'}"></i></button>
          </div>
          <div class="dash-event-customer-options ${app.eventCustomerDetailsOpen ? 'open' : ''}" data-event-customer-options>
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
      ${String(ctx.kind === 'floating' && !equipmentWindow && !readOnly ? `<div class="dash-event-project-picker"><div class="dash-event-project-picker-row"><input class="dash-event-search" data-event-project-search value="${escapeHtml(app.eventDraftProjectQuery)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_90a374781263be","Search to assign a project") ?? "Search to assign a project")}" autocomplete="off"><button type="button" class="dash-event-project-create" data-event-project-create aria-label="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_89250227eee734","Create a new project") ?? "Create a new project")}" title="${(globalThis.PlatformLanguage?.htmlText("scheduling","m_89250227eee734","Create a new project") ?? "Create a new project")}"><i class="fas fa-plus"></i></button></div>
        <div class="dash-event-project-list" data-event-project-results ${clean(app.eventDraftProjectQuery) ? '' : 'hidden'}>
          ${results.map((project) => `<button type="button" class="dash-event-project-option" data-event-project-id="${escapeHtml(project.id || '')}">
            <strong>${escapeHtml(projectTitle(project))}</strong>
            <span>${escapeHtml([project.address, project.customer_phone || project.phone].map(clean).filter(Boolean).join(' - ') || 'No address')}</span>
          </button>`).join('') || (clean(app.eventDraftProjectQuery) ? `<div class="dash-empty" style="padding:12px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0e31fa9fe147f8","No matching projects.") ?? "No matching projects.")}</div>` : '')}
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
      const schedulingViewport = app.rootEl?.querySelector('.dash-body')
        || app.rootEl?.querySelector('.dash-left')
        || app.rootEl?.querySelector('#dashEventCalendarView')
        || app.rootEl;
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
      const bannerRect = app.rootEl?.querySelector?.('[data-placement-banner]')?.getBoundingClientRect?.();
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
      app.eventEquipmentDetailsOpen = !app.eventEquipmentDetailsOpen;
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
      app.eventCustomerDetailsOpen = !app.eventCustomerDetailsOpen;
      const button = event.currentTarget;
      button.setAttribute('aria-expanded', app.eventCustomerDetailsOpen ? 'true' : 'false');
      button.innerHTML = `<i class="fas fa-chevron-${app.eventCustomerDetailsOpen ? 'up' : 'down'}"></i>`;
      pop.querySelector('[data-event-customer-options]')?.classList.toggle('open', app.eventCustomerDetailsOpen);
    });
    pop.querySelector('[data-event-customer-show-title]')?.addEventListener('change', (event) => updateEditorCustomerSetting('customer_show_title', event.target.checked === true));
    pop.querySelector('[data-event-customer-show-crew]')?.addEventListener('change', (event) => updateEditorCustomerSetting('customer_show_crew', event.target.checked === true));
    pop.querySelector('[data-event-customer-description]')?.addEventListener('input', (event) => updateEditorCustomerSetting('customer_description', event.target.value || ''));
    const bindProjectResultOptions = () => pop.querySelectorAll('[data-event-project-id]').forEach((btn) => btn.addEventListener('click', () => {
      const selectedProject = app.projects.find((item) => String(item.id || '') === String(btn.dataset.eventProjectId || ''));
      if (!selectedProject) return;
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      rememberFloatingProjectAssignment(current);
      stageEditorEdit(editCtx || ctx, {
        project_id: selectedProject.id || '',
        project_title: projectTitle(selectedProject),
        project_address: projectAddress(selectedProject, {}),
      });
      app.eventDraftProjectQuery = '';
      if (!editorUsesDraftCopy(editCtx || ctx)) render();
      setTimeout(() => renderEventDraftPopover(editorAnchorFor(current.id)), 0);
    }));
    const search = pop.querySelector('[data-event-project-search]');
    search?.addEventListener('input', () => {
      app.eventDraftProjectQuery = search.value || '';
      const resultList = pop.querySelector('[data-event-project-results]');
      const nextResults = projectSearchResults(app.eventDraftProjectQuery);
      if (!resultList) return;
      resultList.hidden = !clean(app.eventDraftProjectQuery);
      resultList.innerHTML = nextResults.map((item) => `<button type="button" class="dash-event-project-option" data-event-project-id="${escapeHtml(item.id || '')}"><strong>${escapeHtml(projectTitle(item))}</strong><span>${escapeHtml([item.address, item.customer_phone || item.phone].map(clean).filter(Boolean).join(' - ') || 'No address')}</span></button>`).join('') || (clean(app.eventDraftProjectQuery) ? `<div class="dash-empty" style="padding:12px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_0e31fa9fe147f8","No matching projects.") ?? "No matching projects.")}</div>` : '');
      bindProjectResultOptions();
    });
    bindProjectResultOptions();
    pop.querySelector('[data-event-project-clear]')?.addEventListener('click', () => {
      const editCtx = eventEditorContext();
      const current = editCtx?.event || draft;
      rememberFloatingProjectAssignment(current);
      stageEditorEdit(editCtx || ctx, { project_id:'', project_title:'', project_address:'' });
      app.eventDraftProjectQuery = '';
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
      const dirty = !readOnly && ((!!app.eventEditorDraft && String(app.eventEditorDraft.id || '') === String(current.id || '') && Object.keys(app.eventEditorDraft.patch || {}).length > 0)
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
      const stored = app.floatingEvents.find((item) => String(item.id || '') === String(draft.id || ''))
        || app.allEvents.find((item) => String(item.id || '') === String(draft.id || ''))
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

  return {
    STALE_TOAST, assigneeSetPatch, changedElsewhereToast, checkStoredScheduleEvent, closeEventDraftPopover,
    confirmRouteLeavesEditor, deletedElsewhereToast, discardEventEditorDraft, editorAnchorFor,
    editorAssignmentUserList, eventEditorContext, eventEditorFlow, floatingEventIsDisposableDraft,
    formatEventDraftTime, groupMemberIds, isStaleSaveError, linkCreatedProject, normalizeScheduleRoute,
    openQueuedScheduleEvents, openScheduleEventEditor, projectEventSavePayload, recurrencePayloadForEvent,
    reloadAfterStaleChange, rememberScheduleNavDepth, renderEventDraftPopover, scheduleItemExists,
    settleEditorAfterRouteChange, shownScheduleDate, staleScheduleError, updateLocalCalendarEvent
  };
  };
})();
