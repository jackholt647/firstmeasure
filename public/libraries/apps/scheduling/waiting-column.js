/* libraries/apps/scheduling/waiting-column.js
 * The column of work with no date yet: what is in it, its groups and their items, the number of days beside a job,
 * dragging an item onto the calendar, and opening and folding the column. Picking and placing is placement.js.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;

  window.FirstMateSchedulingWaitingColumn = function FirstMateSchedulingWaitingColumn(app){
  // The calendar's own functions; its state is read and written as app.<name>.
  const {
    addDays, assignedLabel, bind, canEditSchedule, clean, crewMode, currentAssignmentId, escapeHtml, eventIsLocked,
    eventIsScheduled, eventMatchesBreakdown, eventProject, eventStart, fmtDayTime, isMaterialEvent,
    isMobileScheduleLayout, isProductionEvent, isProjectSection, isSalesEvent, materialDeliveryTitle,
    materialEventIsOrdered, norm, orgId, persistSchedulePreference, placementDefaultDurationMs, placementWaitingItem,
    projectAddress, projectAddressValue, projectEventSavePayload, projectLifecycle, projectScheduleItems,
    projectTitle, render, salesAssignmentLabel, salesDraftAssignment, scheduleBundleDrafts, scheduleInitialLoading,
    schedulePatchKey, schedulePreferences, scheduleShellHtml, scheduleTypeActive, showToast, startOfDay,
    updateLocalCalendarEvent, validDate, visibleProjects
  } = app;

  function materialDeliveryQueueTitle(event = {}){
    return (String(escapeHtml(materialDeliveryTitle(event))) + "<span class=\"dash-appt-kind\">" + (globalThis.PlatformLanguage?.text("scheduling","m_6450c5cf07510a"," — delivery") ?? " — delivery") + "</span>");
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
  function missingAddressLabel(){
    return `<span class="dash-missing-address-label"><i class="fas fa-location-dot"></i>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_d2a739fd3d6c7f"," Missing address") ?? " Missing address")}</span>`;
  }
  function unscheduledProductionProjects(){
    const projectIdsWithWork = new Set(app.allEvents.filter((event) => isProductionEvent(event) || isMaterialEvent(event)).map((event) => String(event.project_id || '')).filter(Boolean));
    return visibleProjects()
      .filter(projectLooksSold)
      .filter((project) => !projectIdsWithWork.has(String(project.id || '')))
      .sort((a, b) => projectTitle(a).localeCompare(projectTitle(b)));
  }
  function unscheduledEvents(predicate){
    return app.allEvents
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
    return !!id && app.allEvents.some((item) => String(item.project_id || '') === String(span.project_id || '') && clean(window.PlatformScheduling?.eventParentId?.(item)) === id);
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
      const byId = new Map(app.allEvents.map((event) => [String(event.id || ''), event]));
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
  function scheduleAppointmentItems(){
    return app.allEvents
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
      if (saved && typeof saved === 'object') Object.entries(saved).forEach(([key, value]) => { if (key.startsWith('rail:') && !(key in app.collapsedGroups)) app.collapsedGroups[key] = value === true; });
    } catch (error) {}
  }
  function persistRailCollapsed(){
    try {
      const rail = Object.fromEntries(Object.entries(app.collapsedGroups).filter(([key, value]) => key.startsWith('rail:') && value === true));
      window.localStorage?.setItem(railCollapseStorageKey(), JSON.stringify(rail));
      persistSchedulePreference({ rail_collapsed:rail });
    } catch (error) {}
  }
  function railGroupHeadHtml(id, label, count){
    restoreRailCollapsed();
    const key = `rail:${id}`;
    const collapsed = app.collapsedGroups[key] === true;
    return `<button type="button" class="dash-group-head" data-toggle-group="${escapeHtml(key)}" aria-expanded="${collapsed ? 'false' : 'true'}"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(count)}<i class="fas fa-chevron-${collapsed ? 'down' : 'up'}" aria-hidden="true"></i></span></button>`;
  }
  function salesRailWhenHtml(item, selected){
    const draftStart = selected && app.appointmentScheduleDraft?.start ? validDate(app.appointmentScheduleDraft.start) : null;
    if (draftStart) return `<span class="dash-appt-draft-time">${escapeHtml(`Draft · ${fmtDayTime(draftStart)}`)}</span>`;
    return item.scheduled ? escapeHtml(fmtDayTime(eventStart(item.event))) : 'Choose a date and time';
  }
  // The selected tile's pill follows the draft: the salesperson picked for
  // it (not "Unassigned" once someone is chosen).
  function salesRailPillText(item, selected){
    if (selected && app.appointmentScheduleDraft) {
      const assignment = salesDraftAssignment(app.appointmentScheduleDraft, item.event);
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
    const draft = app.productionScheduleDraft;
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
    const event = app.allEvents.find((item) => String(item.id || '') === id);
    if (!event || !(count > 0) || !canEditSchedule()) return;
    if (eventIsLocked(event)) {
      showToast((globalThis.PlatformLanguage?.text("scheduling","m_88e13d64071885","Schedule locked") ?? "Schedule locked"), (globalThis.PlatformLanguage?.text("scheduling","m_706382522db0c5","Unlock this item before changing how long it runs.") ?? "Unlock this item before changing how long it runs."), false);
      return;
    }
    const draft = app.productionScheduleDraft;
    const draftStart = validDate(draft?.start);
    if (draftStart && clean(draft.event_id || draft.id) === id) {
      const start = startOfDay(draftStart);
      app.productionScheduleDraft = { ...draft, start, end:addDays(start, count), all_day:true, schedule_granularity:'date' };
      if (app.productionScheduleBundleKey) app.productionScheduleBundleDrafts = scheduleBundleDrafts(app.productionScheduleDraft);
    }
    const before = event.duration_minutes;
    if (Number(before || 0) === count * 1440) { render(); return; }
    updateLocalCalendarEvent(id, { duration_minutes:count * 1440 });
    render();
    const Scheduling = window.PlatformScheduling;
    const project = eventProject(event);
    if (!Scheduling?.saveProjectEvent || !project?.id) return;
    try {
      const saved = await Scheduling.saveProjectEvent(orgId(), project, projectEventSavePayload({ ...event, duration_minutes:count * 1440, updated_at:new Date().toISOString() }), app.schedulingConfig);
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
  /** The click a browser sends after a drag is not a click on the item. */
  function railDragJustEnded(){ return Date.now() < railDragClickGuardUntil; }
  function bindRailDrag(button){
    button.addEventListener('pointerdown', (down) => {
      if (down.button !== 0 || down.pointerType === 'touch' || railDrag || !canEditSchedule() || isMobileScheduleLayout()) return;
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
        if (app.isLibraryView()) app.libraryView?.handle?.target(drag, placementWaitingItem());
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
        if (event?.type !== 'pointerup') app.libraryView?.handle?.clearTarget();
        railDragClickGuardUntil = Date.now() + 400;
        if (event?.type !== 'pointerup' || !placementWaitingItem()) return;
        if (app.isLibraryView()) {
          const drop = app.libraryView?.handle?.target({ x:event.clientX, y:event.clientY }, placementWaitingItem(), false);
          app.libraryView?.handle?.clearTarget();
          if (drop) void app.scheduleSource.actions.place(drop);
          return;
        }
        const mount = app.rootEl?.querySelector('#dashEventCalendarView');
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
    if (app.breakdownValue === 'all') return emptyHtml;
    return (globalThis.PlatformLanguage?.htmlText("scheduling","m_rail_empty_filtered","Nothing waiting matches the active filter. Clear the filter to see everything.") ?? "Nothing waiting matches the active filter. Clear the filter to see everything.");
  }
  function renderScheduleGroups(){
    const items = scheduleAppointmentItems();
    // Drawn like the project window's "to place" column (GP-516): one item
    // per row, its icon, name and when, and its state as a tag.
    const tile = (item) => {
      const project = item.project || {};
      const selected = String(item.event.id || '') === String(app.appointmentScheduleEventId || '');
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
      ? id === String(app.materialScheduleEventId || '')
      : !app.productionScheduleBundleKey && id === String(app.productionScheduleEventId || '');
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
      const selected = group.key === app.productionScheduleBundleKey
        || (!primaryIsMaterial && String(primary.id || '') === String(app.productionScheduleEventId || ''))
        || (primaryIsMaterial && String(primary.id || '') === String(app.materialScheduleEventId || ''));
      const missingAddress = !projectAddressValue(project, primary);
      const childSelected = group.dependents.some(bundleChildIsSelected);
      const expanded = !app.collapsedProductionBundles.has(group.key) || childSelected;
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
      const selected = String(project.id || '') === String(app.productionScheduleProjectId || '') && !app.productionScheduleEventId;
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
  /* GP-354: nothing waits in any group the rail shows, so it folds to a
   * small button. Loading and a placement in progress keep it open. */
  function schedulingRailEmpty(){
    if (scheduleInitialLoading() || placementWaitingItem()) return false;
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
    if (!app.dataLoaded || isMobileScheduleLayout()) return false;
    return app.railChoice === null ? schedulingRailEmpty() : !app.railChoice;
  }
  /* The column comes or goes in the page as it stands: the calendar beside it is never drawn again, so nothing in it
   * jumps, reloads or loses its scroll (GP-733). */
  function patchSchedulingRail(){
    if (!app.rootEl?.isConnected || !app.dataLoaded || !app.appliedSchedule.html || typeof window.PlatformUI?.patchChildren !== 'function') { render(); return; }
    const calendars = [...app.rootEl.querySelectorAll('[data-patch-opaque]')];
    const html = scheduleShellHtml();
    // The calendar writes its own style on its mount (--prs-timed-sticky-top): not a reason to swap it.
    const { added } = window.PlatformUI.patchChildren(app.rootEl, html, { key:schedulePatchKey, preserve:['style'] });
    // The markup held more than the column (a view change under way): the calendars need drawing too.
    if ([...app.rootEl.querySelectorAll('[data-patch-opaque]')].some((mount) => !calendars.includes(mount))) { render(); return; }
    app.appliedSchedule = { ...app.appliedSchedule, html };
    if (added.length) bind(added);
  }
  /* GP-733: the column and the calendar (Calendar, Team and Timeline) move together, both ways: the grid's right
   * column goes between 0 and the column's width while the column itself keeps its width, clipped by .dash-body. */
  const RAIL_MOTION = { duration:240, easing:'cubic-bezier(.4,0,.2,1)' };
  function toggleSchedulingRail(){
    if (app.railMoving) return;
    const opening = schedulingRailFolded();
    const commit = () => {
      app.railChoice = opening;
      app.scheduleStateTouched = true;
      persistSchedulePreference({ rail_open:app.railChoice });
      patchSchedulingRail();
    };
    if (opening) commit();
    const body = app.rootEl?.querySelector(':scope > .dash-shell > .dash-body');
    const rail = body?.querySelector(':scope > .dash-right');
    const width = rail?.offsetWidth || 0;
    const motion = width > 0 && typeof body.animate === 'function' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== true;
    if (!motion) { if (!opening) commit(); return; }
    app.railMoving = true;
    rail.style.width = `${width}px`;
    body.classList.add('rail-moving');
    if (!opening) app.rootEl.querySelectorAll('[data-rail-toggle]').forEach((button) => button.setAttribute('aria-pressed', 'false'));
    const columns = [0, width].map((size) => ({ gridTemplateColumns:`minmax(0,1fr) ${size}px` }));
    const animation = body.animate(opening ? columns : columns.reverse(), { ...RAIL_MOTION, fill:'forwards' });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      app.railMoving = false;
      rail.style.removeProperty('width');
      if (!rail.getAttribute('style')) rail.removeAttribute('style');
      body.classList.remove('rail-moving');
      if (!opening) commit();
      animation.cancel();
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
    if (!chunks.length) chunks.push(`<div class="dash-empty" style="padding:16px;">${(globalThis.PlatformLanguage?.htmlText("scheduling","m_f0efcaaf4e06b5","Turn on Sales or Production to see work waiting to be scheduled.") ?? "Turn on Sales or Production to see work waiting to be scheduled.")}</div>`);
    // View-only sessions see what is waiting, but nothing here is actionable.
    const viewOnly = !canEditSchedule();
    const viewOnlyNote = viewOnly ? `<div class="dash-rail-viewonly" role="note"><i class="fas fa-eye" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("scheduling","m_a9b0d9bd44a601","View only — you can see waiting work but not schedule it.") ?? "View only — you can see waiting work but not schedule it.")}</span></div>` : '';
    return `<div class="dash-groups ${viewOnly ? 'view-only' : ''}">${title}${viewOnlyNote}${String(chunks.join(''))}</div>`;
  }

  return {
    bindRailDrag, bundleChildIsSelected, isWaitingWorkEvent, persistRailCollapsed, railDragJustEnded,
    railItemDayCount, renderSchedulingRail, salesRailPillText, salesRailWhenHtml, scheduleAppointmentItems,
    scheduleBundleGroups, schedulingRailCount, schedulingRailFolded, setRailItemDays, toggleSchedulingRail,
    unscheduledEvents, unscheduledProductionProjects
  };
  };
})();
