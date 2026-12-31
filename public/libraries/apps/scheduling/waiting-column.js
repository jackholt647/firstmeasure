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
    T, assignedLabel, bind, canEditSchedule, clean, crewMode, currentAssignmentId, escapeHtml, eventIsLocked,
    eventIsScheduled, eventMatchesBreakdown, eventProject, eventStart, fmtDayTime, focusRailControl, isMaterialEvent,
    isMobileScheduleLayout, isProductionEvent, isProjectSection, isSalesEvent, materialDeliveryTitle,
    materialEventIsOrdered, norm, orgId, persistSchedulePreference, placementDefaultDurationMs, placementWaitingItem,
    projectAddress, projectAddressValue, projectEventSavePayload, projectLifecycle, projectScheduleItems,
    projectTitle, railAttrSelector, render, scheduleInitialLoading, schedulePatchKey, schedulePreferences,
    scheduleShellHtml, scheduleTypeActive, showToast, updateLocalCalendarEvent, visibleProjects, withScheduleUndo
  } = app;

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
  function railGroupHeadHtml(id, label, count, open){
    return `<button type="button" class="dash-group-head" data-toggle-group="${escapeHtml(`rail:${id}`)}" aria-expanded="${open ? 'true' : 'false'}"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(count)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>`;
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
  /* How many days a waiting item is planned to run: 0 for deliveries and work placed at a time of day (no days menu). */
  function railItemDayCount(event = {}){
    if (isMaterialEvent(event) || event.all_day === false || clean(event.schedule_granularity).toLowerCase() === 'time') return 0;
    return Math.max(1, Math.round(placementDefaultDurationMs(event) / 86400000));
  }
  function railDayCountLabel(count){
    return Number(count) === 1
      ? (globalThis.PlatformLanguage?.text("scheduling","m_8441977801a24a","1 day") ?? "1 day")
      : ((v1) => globalThis.PlatformLanguage?.text("scheduling","m_fae5f7b0e82d12",`${v1} days`,{v1}) ?? `${v1} days`)(count);
  }
  /* The days menu beside a job: how many days it is planned to run. */
  function setRailItemDays(eventId = '', count = 0){
    return withScheduleUndo(T('sch_undo_days', 'Days'), [eventId], () => saveRailItemDays(eventId, count));
  }
  async function saveRailItemDays(eventId = '', count = 0){
    const id = String(eventId || '');
    const event = app.allEvents.find((item) => String(item.id || '') === id);
    if (!event || !(count > 0) || !canEditSchedule()) return;
    if (eventIsLocked(event)) {
      showToast(T('sch_locked', 'Locked'), '', false);
      return;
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
  /* Dragged onto the schedule, an item is placed and saved where it is dropped (a finger holds first, so the column
   * still scrolls): it is picked as the drag starts, so the view shows it under the pointer. */
  function bindRailDrag(button){
    button.addEventListener('pointerdown', (down) => {
      const drag = window.FirstMateScheduleViews?.drag;
      if (down.button || !drag || !canEditSchedule() || isMobileScheduleLayout()) return;
      const calendar = () => app.rootEl?.querySelector('#dashEventCalendarView');
      let picked = null;
      drag(down, {
        ghost(){
          const node = document.createElement('div');
          node.className = 'dash-rail-drag-ghost';
          node.innerHTML = `<span>${escapeHtml(clean(button.querySelector('.dash-wait-title')?.textContent || button.textContent))}</span>`;
          return node;
        },
        start(){
          document.documentElement.classList.add('dash-rail-dragging');
          picked = Promise.resolve(app.selectWaiting(button.dataset.waiting, { toMove:true }));
        },
        move(point){
          if (app.isLibraryView()) { app.libraryView?.handle?.target(point, placementWaitingItem()); return; }
          // The finger's own events stay on the chip: the calendar is told where it is.
          if (down.pointerType === 'touch') document.elementFromPoint(point.x, point.y)?.dispatchEvent(new PointerEvent('pointermove', { bubbles:true, pointerType:'mouse', clientX:point.x, clientY:point.y }));
        },
        async drop(point){
          document.documentElement.classList.remove('dash-rail-dragging');
          if (!(await picked) || !placementWaitingItem()) return;
          if (app.isLibraryView()) {
            const drop = app.libraryView?.handle?.target(point, placementWaitingItem(), false);
            app.libraryView?.handle?.clearTarget();
            if (drop) void app.scheduleSource.actions.place(drop);
            else app.cancelPlacement();
            return;
          }
          const mount = calendar();
          if (!mount?.contains(document.elementFromPoint(point.x, point.y))) { app.cancelPlacement(); return; }
          mount.__dashLastPointer = point;
          if (!app.placeOnPointerDay(mount)) app.cancelPlacement();
        },
        cancel(){
          document.documentElement.classList.remove('dash-rail-dragging');
          app.libraryView?.handle?.clearTarget();
          app.cancelPlacement();
        }
      });
    });
  }
  /* ---- What it shows ----
   * One row per thing to place, grouped by who places it: a visit, a job with the work under it on branches, a sold
   * project nobody has planned yet. A row is { text, html }: `text` is what the search reads. */
  const SEARCH_FROM = 10; // rows before a search box is worth its line
  let query = '';
  const columnName = () => window.PlatformScheduleHeader?.words?.column?.() || T('sch_column', 'To schedule');
  /** One item. `waiting` is its id as waitingItems names it, `attrs` what else points at it. */
  function itemHtml({ waiting, attrs = '', icon, title, sub = '', tag = '', ordered = false, selected = false, along = false, child = false, job = false, days = '', after = '', tip = '', name = '' }){
    const state = selected ? 'is-active' : along ? 'is-along' : 'is-waiting';
    return `<span class="dash-wait-entry"><button type="button" class="dash-wait-item ${child ? 'is-child' : 'is-top'} ${job ? 'is-job' : ''} ${state}${selected ? ' selected' : ''}${days ? ' has-days' : ''}" data-rail-drag data-waiting="${escapeHtml(waiting)}" ${attrs} aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(tip || title)}"${name ? ` aria-label="${escapeHtml(name)}"` : ''}><i class="fas ${escapeHtml(icon)}" aria-hidden="true"></i><span class="dash-wait-text"><span class="dash-wait-title">${escapeHtml(title)}</span>${sub ? `<span class="dash-wait-sub">${sub}</span>` : ''}</span>${tag ? `<span class="dash-wait-tag ${ordered ? 'ordered' : ''}">${escapeHtml(tag)}</span>` : ''}</button>${days}${after}</span>`;
  }
  const subLine = (project, event, text) => (projectAddressValue(project, event) ? escapeHtml(text) : missingAddressLabel());
  function visitRow(item){
    const project = item.project || {}, event = item.event;
    const selected = String(event.id || '') === String(app.appointmentScheduleEventId || '');
    const title = projectTitle(project, event), address = projectAddress(project, event);
    return {
      text:`${title} ${address} ${clean(event.title)}`,
      html:`<div class="dash-wait-pile ${selected ? 'selected' : ''}">${itemHtml({
        waiting:`event:${event.id || ''}`, attrs:`data-schedule-event-id="${escapeHtml(event.id || '')}" data-schedule-project-id="${escapeHtml(project.id || '')}"`,
        icon:'fa-handshake', title, tip:address && address !== title ? `${title} · ${address}` : title, selected,
        sub:item.scheduled
          ? `<em class="dash-wait-missing">${escapeHtml(T('sch_unassigned_tag', 'Unassigned'))}</em> · ${escapeHtml(fmtDayTime(eventStart(event)))}`
          : subLine(project, event, railItemTitle(event, project))
      })}</div>`
    };
  }
  const itemIcon = (event) => (isMaterialEvent(event) ? 'fa-truck-ramp-box' : isProjectSection(event) ? 'fa-layer-group' : (clean(event.icon) || 'fa-hammer'));
  const orderTag = (event) => (materialEventIsOrdered(event) ? T('sch_ordered', 'Ordered') : T('sch_not_ordered', 'Not ordered'));
  function daysHtml(event, state, child = false){
    const days = isMaterialEvent(event) ? 0 : railItemDayCount(event);
    if (!days) return '';
    const label = railDayCountLabel(days), className = `dash-wait-days ${state} ${child ? 'is-child' : ''}`;
    if (!canEditSchedule()) return `<span class="${className} readonly">${escapeHtml(label)}</span>`;
    return `<button type="button" class="${className}" data-rail-days="${escapeHtml(event.id || '')}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(`${railItemTitle(event)}, ${label}`)}">${escapeHtml(label)}</button>`;
  }
  /* A child keeps its real kind: work places as work and a delivery as a delivery. */
  function childHtml(event, project, along){
    const material = isMaterialEvent(event), selected = bundleChildIsSelected(event);
    const title = material ? materialDeliveryTitle(event) : railItemTitle(event, project) || T('m_d0a9ffb325f8e6', 'Schedule item');
    return `<span class="dash-wait-branch" aria-hidden="true"></span>${itemHtml({
      waiting:`child:${event.id || ''}`, attrs:`data-production-bundle-child="${escapeHtml(event.id || '')}"`, icon:itemIcon(event), title, selected, along, child:true,
      tag:material ? orderTag(event) : '', ordered:material && materialEventIsOrdered(event), days:daysHtml(event, selected ? 'is-active' : along ? 'is-along' : 'is-waiting', true)
    })}`;
  }
  function pileRow(group){
    const primary = group.primary, project = group.project || eventProject(primary);
    const material = isMaterialEvent(primary);
    const selected = group.key === app.productionScheduleBundleKey || String(primary.id || '') === String((material ? app.materialScheduleEventId : app.productionScheduleEventId) || '');
    const open = !app.collapsedProductionBundles.has(group.key) || group.dependents.some(bundleChildIsSelected);
    const name = projectTitle(project, primary), title = material ? materialDeliveryTitle(primary) : railItemTitle(primary, project) || name;
    const under = group.dependents.length;
    const fold = under ? `<button type="button" class="dash-wait-fold" data-production-bundle-toggle="${escapeHtml(group.key)}" aria-expanded="${open ? 'true' : 'false'}" aria-label="${escapeHtml(T('sch_under', '{count, plural, one {1 item} other {# items}} under {name}', { count:under, name:title }))}"><span>${under}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>` : '';
    return {
      text:`${name} ${projectAddress(project, primary)} ${group.events.map((event) => clean(event.title)).join(' ')}`,
      html:`<div class="dash-wait-pile dash-schedule-pile ${selected ? 'selected' : ''}" data-production-bundle="${escapeHtml(group.key)}" role="group" aria-label="${escapeHtml(name)}">${itemHtml({
        waiting:`bundle:${group.key}`, attrs:`data-production-bundle-primary="${escapeHtml(group.key)}" data-production-event-id="${escapeHtml(primary.id || '')}"`,
        icon:itemIcon(primary), title, sub:subLine(project, primary, name), tip:title === name ? name : `${title} · ${name}`, selected, job:isProjectSection(primary) || !!under,
        tag:material ? orderTag(primary) : '', ordered:material && materialEventIsOrdered(primary), days:daysHtml(primary, selected ? 'is-active' : 'is-waiting'), after:fold
      })}${under ? `<div class="dash-wait-under"${open ? '' : ' hidden'}>${group.dependents.map((event) => childHtml(event, project, selected && !material)).join('')}</div>` : ''}</div>`
    };
  }
  function projectRow(project){
    const selected = String(project.id || '') === String(app.productionScheduleProjectId || '') && !app.productionScheduleEventId;
    const title = projectTitle(project), address = projectAddress(project, {});
    return {
      text:`${title} ${address}`,
      html:`<div class="dash-wait-pile ${selected ? 'selected' : ''}">${itemHtml({ waiting:`project:${project.id || ''}`, attrs:`data-production-project-id="${escapeHtml(project.id || '')}"`, icon:'fa-hammer', title, sub:subLine(project, {}, address === title ? '' : address), selected, job:true })}</div>`
    };
  }
  function bundleChildIsSelected(event = {}){
    const id = String(event.id || '');
    return !!id && id === String((isMaterialEvent(event) ? app.materialScheduleEventId : !app.productionScheduleBundleKey && app.productionScheduleEventId) || '');
  }
  /* The rows by group. An item leaves once it is dated, even with nobody on it; a visit counts as scheduled only with
   * both a time and a person, so a dated one nobody goes to stays. */
  function columnGroups(){
    if (scheduleInitialLoading()) return [];
    return [
      ...(scheduleTypeActive('sales') ? [{ id:'sales', label:T('sch_group_sales', 'Sales'), rows:scheduleAppointmentItems().map((item) => () => visitRow(item)) }] : []),
      ...(scheduleTypeActive('production') ? [{ id:'production', label:T('sch_group_production', 'Production'), rows:[
        ...scheduleBundleGroups(unscheduledEvents(isWaitingWorkEvent)).map((group) => () => pileRow(group)),
        ...unscheduledProductionProjects().map((project) => () => projectRow(project))
      ] }] : [])
    ];
  }
  /** How many things the column lists (the count on the header's toggle). */
  function schedulingRailCount(){ return columnGroups().reduce((count, group) => count + group.rows.length, 0); }
  // The column is folded when the person folded it, or (until they choose) when nothing waits.
  function schedulingRailFolded(){
    if (crewMode) return true;
    if (!app.dataLoaded || isMobileScheduleLayout()) return false;
    return app.railChoice === null ? !placementWaitingItem() && !schedulingRailCount() : !app.railChoice;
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
  function renderSchedulingRail({ head = true } = {}){
    const name = escapeHtml(columnName());
    const title = head ? window.PlatformScheduleHeader?.columnHeadHtml?.({ className:'dash-rail-title' }) || `<div class="dash-rail-title"><span>${name}</span></div>` : '';
    if (scheduleInitialLoading()) return `<div class="dash-groups">${title}<div class="dash-rail-loading" role="status" aria-label="${escapeHtml(T('m_loading_schedule', 'Loading schedule…'))}"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i></div></div>`;
    restoreRailCollapsed();
    const groups = columnGroups(), total = groups.reduce((count, group) => count + group.rows.length, 0);
    const wanted = total >= SEARCH_FROM ? query.trim().toLowerCase() : '';
    const search = total >= SEARCH_FROM ? `<label class="dash-wait-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-wait-search value="${escapeHtml(query)}" placeholder="${escapeHtml(T('sch_search', 'Search'))}" aria-label="${escapeHtml(T('sch_search', 'Search'))}"></label>` : '';
    let shown = 0;
    const html = groups.map((group) => {
      const rows = group.rows.map((row) => row()).filter((row) => !wanted || row.text.toLowerCase().includes(wanted));
      if (!rows.length) return '';
      shown += rows.length;
      const open = app.collapsedGroups[`rail:${group.id}`] !== true || !!wanted;
      return `<div class="dash-group">${groups.length > 1 ? railGroupHeadHtml(group.id, group.label, rows.length, open) : ''}<div class="dash-group-body"${open || groups.length < 2 ? '' : ' hidden'}>${rows.map((row) => row.html).join('')}</div></div>`;
    }).join('');
    const empty = shown ? '' : `<div class="dash-wait-empty">${escapeHtml(wanted ? T('sch_no_match', 'No match') : T('sch_nothing', 'Nothing to schedule'))}</div>`;
    return `<div class="dash-groups ${canEditSchedule() ? '' : 'view-only'}">${title}${search}${html}${empty}</div>`;
  }
  /* Folding a group, or the work under a job: the block opens and closes by its height, then the page is drawn as it is. */
  function foldColumnPart(button, isOpen, commit){
    const block = button.closest('.dash-group,.dash-wait-pile')?.querySelector(':scope > .dash-group-body, :scope > .dash-wait-under');
    commit();
    button.setAttribute('aria-expanded', String(!isOpen));
    void Promise.resolve(window.FirstMateScheduleViews?.motion?.height(block, !isOpen)).then(render);
  }
  function bindWaitingColumn(bound){
    bound.all('[data-waiting]').forEach((node) => node.addEventListener('click', async () => {
      const waiting = node.dataset.waiting;
      if (await app.selectWaiting(waiting, { toggle:true }) !== null) focusRailControl(railAttrSelector('data-waiting', waiting));
    }));
    bound.all('[data-rail-drag]').forEach(bindRailDrag);
    bound.all('[data-toggle-group]').forEach((node) => node.addEventListener('click', () => {
      const open = node.getAttribute('aria-expanded') !== 'false';
      foldColumnPart(node, open, () => { app.collapsedGroups[node.dataset.toggleGroup] = open; persistRailCollapsed(); });
    }));
    bound.all('[data-production-bundle-toggle]').forEach((node) => node.addEventListener('click', () => {
      const open = node.getAttribute('aria-expanded') !== 'false', key = node.dataset.productionBundleToggle;
      foldColumnPart(node, open, () => { app.collapsedProductionBundles[open ? 'add' : 'delete'](key); });
    }));
    bound.all('[data-rail-days]').forEach((pill) => pill.addEventListener('click', () => {
      const id = String(pill.dataset.railDays || ''), item = app.allEvents.find((entry) => String(entry.id || '') === id);
      if (item) window.PlatformScheduleView?.openDayCountMenu?.(pill, railItemDayCount(item), (count) => setRailItemDays(id, count));
    }));
    bound.all('[data-wait-search]').forEach((input) => input.addEventListener('input', () => { query = input.value; render(); }));
  }

  return {
    bindWaitingColumn, bundleChildIsSelected, isWaitingWorkEvent, railItemDayCount, renderSchedulingRail,
    scheduleAppointmentItems, scheduleBundleGroups, schedulingRailCount, schedulingRailFolded, toggleSchedulingRail,
    unscheduledEvents, unscheduledProductionProjects
  };
  };
})();
