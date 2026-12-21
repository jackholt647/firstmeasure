import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const publicRoot = path.resolve(import.meta.dirname, '..', '..');
// Sources may be checked out with CRLF line endings; normalize so the
// structural regexes below can anchor on plain \n.
const readSource = async (relativePath) => (await readFile(path.join(publicRoot, relativePath), 'utf8')).replace(/\r\n/g, '\n');
const projectScheduleSource = await readSource('libraries/apps/project-schedule/panel.js');
const schedulingSource = await readSource('libraries/apps/scheduling/app.js');
const scheduleViewSource = await readSource('libraries/platform-schedule-view/platform-schedule-view.js');
const scheduleHeaderSource = await readSource('libraries/platform-schedule-view/schedule-header.js');
const portalIndexSource = await readSource('portal/index.php');
const customerPortalSource = await readSource('customer_portal/customer_portal.js');
const customerPortalCss = await readSource('customer_portal/customer_portal.css');
const platformApiSource = await readSource('v1/platform/api.ts');
const platformSchedulingSource = await readSource('libraries/platform-scheduling/platform-scheduling.js');
const platformUiSource = await readSource('libraries/platform-ui/platform-ui.js');
const portalCoreSource = await readSource('portal/scripts/core.js');
// The scope library is config library data (config-library/snapshot/scope_template/), canonical JSON per entry.
const scopeLibraryDir = path.join(publicRoot, 'v1', 'config-library', 'snapshot', 'scope_template');
const { readdir } = await import('node:fs/promises');
const scopeLibraryEntries = await Promise.all((await readdir(scopeLibraryDir)).filter((file) => file.endsWith('.json'))
  .map(async (file) => JSON.parse(await readFile(path.join(scopeLibraryDir, file), 'utf8'))));
const scopePresetsSource = JSON.stringify(scopeLibraryEntries.map((entry) => entry.data));
const companySettingsSource = await readSource('libraries/apps/settings/company.js');
const appChromeSource = await readSource('libraries/app-runtime/app-chrome.js');
const terminologyEditorSource = await readSource('libraries/platform-terminology/editor.js');
const appsManifestSource = await readSource('libraries/apps/firstmate-apps-manifest.js');
const capabilityDefsSource = await readSource('v1/platform/capability_defs.ts');
const routingServiceSource = await readSource('v1/routing/service.ts');

test('scheduling styles are installed before the async tab mount can render', () => {
  const cssEnd = schedulingSource.indexOf("  `;", schedulingSource.indexOf('const css = `'));
  const eagerStyle = schedulingSource.indexOf("injectCSS('dashboard_tab', css);", cssEnd);
  const mountStart = schedulingSource.indexOf('function mount(el)');
  assert.ok(cssEnd >= 0 && eagerStyle > cssEnd && eagerStyle < mountStart, 'scheduling CSS should be injected at module initialization');
  assert.doesNotMatch(schedulingSource.slice(mountStart), /injectCSS\('dashboard_tab', css\);/);
});

test('global Gantt keeps editing and visibility controls recoverable', () => {
  // Add rows are offered only to schedule editors (TL-10); an empty timeline
  // keeps its full toolbar and axis so filters stay recoverable (TL-26).
  assert.match(scheduleViewSource, /if \(!projectCollapsed && !readOnly && \(typeof options\.onProjectAddItem === 'function' \|\| typeof options\.onProjectAddGroup === 'function'\)\) rows\.push\(\{ type:'add'/);
  assert.match(scheduleViewSource, /psv-gantt-empty-row[\s\S]*?options\.toolbarLeadingHtml \|\| ''/);
  // GP-645: no second toolbar in Scheduling's Timeline: its zoom sits beside the header title, Group by and Items
  // shown are one header dropdown, and the timeline runs edge to edge under the header.
  assert.match(schedulingSource, /showToolbar:false,\s*surface:'flush',/);
  assert.match(schedulingSource, /headingHtml:viewMode === 'gantt' \? ganttZoomControlHtml\(\) : ''/);
  assert.match(schedulingSource, /extraHtml:viewMode === 'gantt' \? ganttOptionsMenuHtml\(\)/);
  assert.match(schedulingSource, /attrs:`data-gantt-kind="\$\{id\}"`/);
  assert.doesNotMatch(schedulingSource, /toolbarLeadingHtml/);
  assert.match(scheduleViewSource, /\.psv-gantt-flush>\.psv-gantt-scroll\{border:0;border-radius:0\}/);
  assert.match(scheduleHeaderSource, /menuHtml, menuSectionHtml, zoomHtml/);
  // Turning Sales, Production, a department or one of its appointment types (GP-690) off or on animates rows in the
  // Timeline and panes in Routing.
  assert.equal((schedulingSource.match(/renderWithRowMotion\(\);/g) || []).length, 3);
  assert.match(scheduleViewSource, /prefers-reduced-motion: reduce\)'\)\.matches === true;\s*const canAnimate/);
  assert.match(schedulingSource, /eventCalendarItems\(\)\.find[\s\S]*?\|\| allEvents\.find\(\(event\) => String\(event\.id \|\| ''\) === String\(eventEditorEventId \|\| ''\)\)/);
  assert.match(schedulingSource, /const canSave = ctx\.kind === 'floating' \|\| ctx\.editorOnly === true/);
  // The editor saves its draft copy (ED-1): unsaved edits never touch the
  // live calendar items, so the saved event is the editor context's event.
  assert.match(schedulingSource, /if \(ctx\.editorOnly\) \{\s*const next = ctx\.event;/);
  assert.match(capabilityDefsSource, /key: "scheduling\.routing"[\s\S]*?label: "Routing View"/);
  assert.match(capabilityDefsSource, /key: "scheduling\.gantt"[\s\S]*?label: "Gantt Project View"/);
});

test('customer schedule visibility is explicit and defaults to internal', () => {
  assert.match(platformApiSource, /if \(event\.customer_visible !== true\) return null;/);
  assert.match(platformApiSource, /customer_visible: input\.customer_visible === true/);
  assert.match(platformApiSource, /customer_show_title: input\.customer_show_title !== false/);
  assert.match(platformApiSource, /customer_show_crew: input\.customer_show_crew === true/);
  assert.match(platformApiSource, /title: showTitle[\s\S]*?publicScheduleCategoryTitle\(category\)/);
  assert.match(platformApiSource, /crew_name: publicScheduleCrewName\(event\)/);
  assert.match(platformApiSource, /schedule_events: scheduleEvents/);
  assert.match(schedulingSource, /data-event-customer-visible/);
  assert.match(schedulingSource, /data-event-customer-show-title/);
  assert.match(schedulingSource, /data-event-customer-show-crew/);
  assert.match(schedulingSource, /data-event-customer-description/);
  assert.match(schedulingSource, /Share with customer/);
  assert.match(schedulingSource, /customer_visible: event\.customer_visible === true/);
  assert.match(projectScheduleSource, /data-schedule-event-customer-visible/);
  assert.match(projectScheduleSource, /saveScheduleEventCustomerSettings/);
  // Sharing is offered only with a customer portal (FM-505).
  assert.match(schedulingSource, /project\?\.id && customerPortalOn\(\) \? `<div class="dash-event-customer-panel">/);
  assert.match(projectScheduleSource, /canEdit && customerPortalOn\(\) \? `<div class="r-schedule-event-customer">/);
  for (const source of [schedulingSource, projectScheduleSource]) assert.match(source, /can\?\.\('platform\.customer_portal'\) === true/);
  assert.match(schedulingSource, /can\?\.\('scheduling\.customer_rescheduling'\) !== true \|\| !customerPortalOn\(\)\) return '';/);
});

test('event creation supports production, multi-equipment assignments, and advanced type requirements', () => {
  assert.match(projectScheduleSource, /data-project-new-appointment/);
  assert.match(projectScheduleSource, /FirstMateBooking\.open\(\{orgId:cfg.userOrgId,projectId:project.id,lockProject:true/);
  assert.match(projectScheduleSource, /id="rScheduleEquipment" multiple/);
  assert.match(projectScheduleSource, /id="rScheduleAdvanced"[\s\S]{0,180}fa-sliders/);
  assert.match(projectScheduleSource, /resource_refs:resourceRefs/);
  assert.match(projectScheduleSource, /resource_requirements:resourceRequirements/);
  assert.match(schedulingSource, /data-event-equipment-require-type/);
  assert.match(platformSchedulingSource, /resource_refs: arrayValue\(fields\.resourceRefs \|\| fields\.resource_refs\)/);
  assert.match(platformApiSource, /function normalizeEventResourceRequirements/);
  assert.match(platformApiSource, /resource_requirements: normalizeEventResourceRequirements/);
});

test('the event editor has no footer "advanced" button; Equipment has its own dropdown (GP-546)', () => {
  // A footer button that only revealed Equipment fields was a stray control:
  // the equipment details open from the Equipment row itself, and deliveries
  // show Assigned and Equipment like every other item.
  assert.doesNotMatch(schedulingSource, /data-event-advanced\b|dash-event-advanced-toggle|eventHasAdvancedFields|eventAdvancedOpen/);
  assert.doesNotMatch(schedulingSource, /delivery && !eventEquipmentDetailsOpen/);
  assert.match(schedulingSource, /data-event-equipment-details aria-expanded="\$\{eventEquipmentDetailsOpen \? 'true' : 'false'\}"/);
  assert.match(schedulingSource, /\$\{eventEquipmentHeadHtml\(chips, detailsToggleHtml\)\}/);
  assert.match(schedulingSource, /pop\.querySelector\('\[data-event-equipment-details\]'\)\?\.addEventListener\('click', \(\) => \{\s*eventEquipmentDetailsOpen = !eventEquipmentDetailsOpen;/);
  // Description and Share with customer come before Assigned and Equipment,
  // and the type pill is on the project name's line.
  const body = schedulingSource.slice(schedulingSource.indexOf('<textarea class="dash-event-desc"'), schedulingSource.indexOf('<div class="dash-event-pop-actions">'));
  const order = ['data-event-description', 'dash-event-customer-panel', '${String(assigneeSectionHtml)}', 'eventEquipmentSectionHtml(ctx, draft, project)'].map((needle) => body.indexOf(needle));
  assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1])), `section order ${order}`);
  assert.match(schedulingSource, /const projectNameRowHtml = clearableProjectNameHtml \|\| canClearProject \|\| salesBadgeHtml \|\| typePillsHtml\s*\? `<div class="dash-event-pop-project-name-row">\$\{clearableProjectNameHtml\}\$\{salesBadgeHtml\}\$\{typePillsRowHtml\}/);
});

test('customer portal schedule renders all shared event categories as a customer-facing timeline', () => {
  assert.match(customerPortalSource, /function portalScheduleEvents\(payload\)/);
  assert.match(customerPortalSource, /Project work/);
  assert.match(customerPortalSource, /Delivery/);
  assert.match(customerPortalSource, /Estimated completion/);
  assert.match(customerPortalSource, /Completion dates are estimates/);
  assert.doesNotMatch(customerPortalSource, />Read only</);
  assert.match(customerPortalSource, /cp-schedule-customer-detail/);
  assert.match(customerPortalSource, /Note from your project team/);
  assert.match(customerPortalSource, /function scheduleInclusiveEnd\(event = \{\}\)/);
  assert.match(customerPortalSource, /title:.*PlatformLanguage\?\.text\("customer-portal".* starts.*\(baseTitle\)/);
  assert.match(customerPortalSource, /title:.*PlatformLanguage\?\.text\("customer-portal".* ends.*\(baseTitle\)/);
  assert.match(customerPortalSource, /has_estimated_dates: event\.is_estimate === true/);
  assert.doesNotMatch(customerPortalSource, /_estimated_completion/);
  assert.match(customerPortalSource, /if \(inclusiveEnd && !sameDate\)/);
  assert.ok(customerPortalSource.indexOf('cp-schedule-timeline') < customerPortalSource.indexOf('cp-schedule-disclaimer'), 'estimated-date disclaimer should follow the timeline');
  assert.match(customerPortalCss, /\.cp-schedule-timeline/);
  assert.match(customerPortalCss, /\.cp-schedule-estimate/);
  assert.match(customerPortalCss, /\.cp-schedule-event-card\.expandable/);
  const customerDetailStyles = customerPortalCss.match(/\.cp-schedule-customer-detail\s*\{([^}]*)\}/);
  assert.ok(customerDetailStyles, 'customer schedule detail styles should be present');
  assert.doesNotMatch(customerDetailStyles[1], /border-top/, 'expanded customer details should not be separated by a divider');
});

test('project scheduling uses generated production items instead of the ad hoc work-section launcher', () => {
  assert.match(projectScheduleSource, /function productionTilesHtml\(\)\{\s*const tiles = productionResourceTilesHtml\(\);/);
  assert.doesNotMatch(projectScheduleSource, /data-new-work/);

  const leftStatus = projectScheduleSource.match(/function leftStatusHtml\(\)\{([\s\S]*?)\n  \}\n\n  function recurrenceLabel/);
  assert.ok(leftStatus, 'leftStatusHtml should be present');
  assert.doesNotMatch(leftStatus[1], /Work Section|workDraftCardHtml|workScheduleModeActive/);
});

test('an empty recurring-series response is treated as loaded', () => {
  assert.match(projectScheduleSource, /if \(scheduleRecurrenceLoaded && !refresh\) return scheduleRecurringSeries;/);
  assert.match(projectScheduleSource, /finally \{\s*scheduleRecurrenceLoaded = true;\s*scheduleRecurrenceLoading = false;/);
  assert.match(projectScheduleSource, /if \(recurrenceProjectId && !scheduleRecurrenceLoading && !scheduleRecurrenceLoaded\)/);
});

test('recurring events can end never, on a date, or after a fixed occurrence count', () => {
  assert.match(schedulingSource, /data-event-recurrence-end-mode/);
  assert.match(schedulingSource, /data-event-recurrence-count/);
  assert.match(schedulingSource, /occurrence_count: endMode === 'count' \? occurrenceCount : null/);
  assert.match(projectScheduleSource, /id="rScheduleEndMode"/);
  assert.match(projectScheduleSource, /id="rScheduleCount"/);
  assert.match(projectScheduleSource, /occurrence_count: endModeInput\.value === 'count'/);
});

test('production scheduling labels follow workforce terminology', () => {
  assert.match(projectScheduleSource, /workforce\.configuration\?\.\(scheduleOrgId\(\), scheduleBranchId\(\)\)/);
  assert.match(projectScheduleSource, /resourceHeader: workResourceLabel\(\)/);
  assert.match(schedulingSource, /resourceHeader: workResourceLabel\(\)/);
  assert.match(scheduleViewSource, /name:options\.unassignedLabel \|\| 'Unassigned'/);
  assert.match(scheduleViewSource, /waitingForCrew \? \(crewLabelRaw \|\| 'Unassigned'\)/);
});

test('global scheduling keeps work and deliveries in one calendar before and during placement', () => {
  assert.match(schedulingSource, /function eventCalendarItems\(\)\{[\s\S]*?events\.filter\(eventIsScheduled\)[\s\S]*?isMaterialEvent\(event\)[\s\S]*?decorateMaterialEvent\(event\)/);
  assert.match(schedulingSource, /viewMode === 'appointment_schedule'[\s\S]*?: \(calendarDisplayMode === 'events' \? renderEventCalendarShell\(\)/);
  assert.match(schedulingSource, /else if \(calendarDisplayMode === 'events'\) renderEventCalendarView\(\);/);
  assert.match(schedulingSource, /function selectedPlacementKind\(\)\{\s*if \(selectedMaterialEvent\(\)\) return 'materials';/);
  assert.match(schedulingSource, /const placementKind = selectedPlacementKind\(\) \|\| requestedMode;\s*if \(placementKind === 'materials'\)/);
  assert.match(schedulingSource, /if \(!selectedScheduleEvent\(\) && !selectedProductionProject\(\) && !selectedProductionEvent\(\) && !selectedMaterialEvent\(\)\)[\s\S]*?floating_event: true/);
  assert.doesNotMatch(schedulingSource, /function ensureScheduleType\(/);
  const toolbar = schedulingSource.match(/function toolbarHtml\(\)\{([\s\S]*?)function openDayModal/);
  assert.ok(toolbar, 'toolbarHtml should be present');
  assert.match(toolbar[1], /\['appointment_schedule',routingLabel\]/);
  assert.match(schedulingSource, /<div class="dash-stage-pill">Waiting<\/div>/);
});

test('calendar category toggles filter sales, production, and other items independently', () => {
  assert.match(schedulingSource, /let showSalesSchedule = true;[\s\S]*?let showProductionSchedule = true;[\s\S]*?let showOtherSchedule = true;/);
  assert.match(schedulingSource, /function calendarEventCategory\(event = \{\}\)\{[\s\S]*?isSalesEvent\(event\) \|\| isSalesFollowUpEvent\(event\)[\s\S]*?return 'production';[\s\S]*?return 'other';/);
  assert.match(schedulingSource, /departments.some\(departmentVisible\)/);
  assert.match(schedulingSource, /floatingEvents\.filter\(\(event\) => !isVehicleBooking\(event\) && !\['cancelled', 'canceled'\]\.includes\(clean\(event\.status\)\.toLowerCase\(\)\)\)\.filter\(eventMatchesMode\)\.filter\(eventMatchesBreakdown\)\.map\(decorateFloatingEvent\)/);
  assert.match(schedulingSource, /data-schedule-type-toggle="sales"[\s\S]*?data-schedule-type-toggle="production"[\s\S]*?data-schedule-type-toggle="other"/);
  assert.match(schedulingSource, /if \(next === 'production'\) showProductionSchedule = !showProductionSchedule;[\s\S]*?else if \(next === 'other'\) showOtherSchedule = !showOtherSchedule;[\s\S]*?else showSalesSchedule = !showSalesSchedule;/);
  const activeTypes = schedulingSource.match(/function activeScheduleTypes\(\)\{([\s\S]*?)\n  \}/);
  assert.ok(activeTypes, 'activeScheduleTypes should be present');
  assert.doesNotMatch(activeTypes[1], /if \(!types\.length\)/, 'the final active category can be turned off');
});

test('sales appointments retain their green category color in month view', () => {
  assert.match(scheduleViewSource, /\.prs-work-chip\.type-sales-appointment,\.prs-work-chip\.type-sales-follow-up\{[^}]*background:#dcfce7/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.type-sales-appointment\.timed-month,\.prs-work-chip\.type-sales-follow-up\.timed-month\{[^}]*background:#dcfce7/);
});

test('the project Schedule tab keeps deliveries on its main calendar during placement', () => {
  assert.match(projectScheduleSource, /const calendarMaterialEvents = projectMaterialEvents\(\)\s*\.filter\(isMaterialDeliveryEvent\)\s*\.filter\(materialEventIsScheduled\);/);
  assert.match(projectScheduleSource, /const calendarEvents = \[\.\.\.calendarWorkEvents, \.\.\.calendarMaterialEvents, \.\.\.projectSalesAppointmentEvents\(\)\];/);
  assert.match(projectScheduleSource, /const calendarDrafts = \[\.\.\.workDraftList\(\), \.\.\.\(materialDraft \? \[materialDraft\] : \[\]\)\];/);
  assert.match(projectScheduleSource, /allowCreate: materialScheduleModeActive\s*\? !!materialEvent && !materialEventIsScheduled\(materialEvent\)/);
  assert.match(projectScheduleSource, /const draftIsMaterial = \(draft = \{\}\) => isMaterialDeliveryEvent\(draft\)/);
  // A click on a day places the job straight away (hovering already showed where); a later drag of a draft waits for ✓.
  assert.match(projectScheduleSource, /onDraftChange\(next\)\{\s*if \(draftIsMaterial\(next\)\) \{\s*const fresh = materialScheduleModeActive && \(!materialScheduleDraft\?\.start \|\| materialScheduleDraft\.__hover === true\);\s*setMaterialScheduleDraft\(next\);\s*if \(fresh && materialScheduleDraft\?\.start\) saveMaterialScheduleDraft\(materialScheduleDraft\);/);
  assert.match(projectScheduleSource, /onDraftConfirm\(next\)\{\s*if \(draftIsMaterial\(next\)\) saveMaterialScheduleDraft\(next\);/);
  assert.doesNotMatch(projectScheduleSource, /workScheduleModeActive && !scheduleModeActive && !scheduleIsSchedulingView\(\)/);
  assert.match(projectScheduleSource, /function equipmentEventHidden\(event\)\{\s*return !equipmentSchedulingEnabled\(\) && productionResourceType\(event\) === 'equipment';/);
  assert.match(projectScheduleSource, /function projectWorkEvents\(\)\{[\s\S]*?\.filter\(\(event\) => !equipmentEventHidden\(event\)\)\s*\.filter\(materialEventIsScheduled\)/);
  assert.match(projectScheduleSource, /function productionResourceTilesHtml\(\)\{[\s\S]*?\.filter\(\(event\) => !equipmentEventHidden\(event\)\)/);
  assert.doesNotMatch(projectScheduleSource, /function renderMaterialSchedulePanel\(/);

  const focus = projectScheduleSource.match(/function focusMaterialDelivery\(payload = \{\}\)\{([\s\S]*?)\n  \}\n\n  function setMaterialScheduleDraft/);
  assert.ok(focus, 'focusMaterialDelivery should be present');
  // Only a job that is not on the calendar yet changes the view, to Month, and never out of Routing or the Timeline.
  assert.deepEqual(focus[1].match(/scheduleViewMode\s*=[^=]/g)?.length, 1);
  assert.match(focus[1], /scheduleEventIsSpan\(event\) && !materialEventIsScheduled\(event\) && scheduleViewMode !== 'gantt' && !scheduleIsSchedulingView\(\)\) scheduleViewMode = 'month';/);
  assert.doesNotMatch(focus[1], /scheduleAnchorDate\s*=/);
});

test('project Schedule navigation is visible and crew scheduling defaults to daily', () => {
  assert.match(projectScheduleSource, /const schedulingModes = \[\['scheduling-week', 'Daily'\], \['scheduling-day', 'Hourly'\]\];/);
  assert.match(projectScheduleSource, /data-schedule-anchor-nav="-1"[\s\S]*?aria-label="Previous"/);
  assert.match(projectScheduleSource, /data-schedule-anchor-nav="1"[\s\S]*?aria-label="Next"/);
  assert.match(projectScheduleSource, /if \(next === 'scheduling'\) \{\s*scheduleViewMode = 'scheduling-week';/);
  assert.match(projectScheduleSource, /if \(next === 'sales'\)[\s\S]*?else \{\s*scheduleViewMode = 'scheduling-week';/);
  assert.match(projectScheduleSource, /navigation\?\.push\?\.\(\{ projectScheduleTarget:scheduleSchedulingTarget, projectScheduleView:scheduleViewMode \}/);
  assert.match(projectScheduleSource, /navigation\?\.replace\?\.\(\{ projectScheduleDate:scheduleLocalDate\(next\) \}/);
  assert.match(projectScheduleSource, /registerSchema\?\.\('projectScheduleDate', \{ history:'replace'/);
  assert.match(projectScheduleSource, /modeLabel: 'Production hourly view'/);
  assert.match(projectScheduleSource, /modeLabel: 'Production daily view'/);
});

test('scheduling calendars expose a routed four-day view between day and week', () => {
  assert.match(scheduleViewSource, /const mode = \['list','day','4day','week','month'\]\.includes\(options\.mode\)/);
  assert.match(scheduleViewSource, /const shortRangeDayCount = Math\.max\(2, Math\.min\(4,/);
  assert.match(scheduleViewSource, /const timedDayCount = mode === 'day' \? 1 : \(mode === '4day' \? shortRangeDayCount : 7\);/);
  assert.match(scheduleViewSource, /const navDayCount = mode === 'week' \? 7 : \(mode === '4day' \? shortRangeDayCount : 1\);/);
  // Week columns shrink to fit (Saturday stays visible) before the grid scrolls sideways.
  assert.match(scheduleViewSource, /const timedDayMinWidth = days\.length >= 7 \? 92 : 120;/);
  assert.match(scheduleViewSource, /const timedGridMinWidth = 62 \+ days\.length \* timedDayMinWidth;/);
  assert.match(scheduleViewSource, /id === '4day' \? '4 Day'/);
  assert.match(schedulingSource, /\['day', terminology\('scheduling\.day_view', 'Day'\), 'D'\]/);
  assert.match(schedulingSource, /\['4day', terminology\('scheduling\.four_day_view', '4 Day'\), '4D'\]/);
  assert.match(schedulingSource, /const dayCount = viewMode === '4day' \? 4 : 7;/);
  assert.match(schedulingSource, /viewMode === '4day' \? delta \* 4 : delta/);
  // The widget form of the project schedule is thin, so its short range is three days.
  assert.match(projectScheduleSource, /const calendarModes = \[\['day', terminology\('scheduling\.day_view', 'Day'\)\], \['4day', scheduleIsWidget\(\) \? '3 Day' : terminology\('scheduling\.four_day_view', '4 Day'\)\]/);
  assert.match(projectScheduleSource, /const scheduleShortRangeDays = \(\) => \(scheduleIsWidget\(\) \? 3 : 4\);/);
  assert.match(projectScheduleSource, /shortRangeDayCount: mobileLayout \? 3 : scheduleShortRangeDays\(\)/);
  assert.match(projectScheduleSource, /scheduleViewMode === '4day' \? scheduleShortRangeDays\(\) : 1/);
  assert.match(appsManifestSource, /values:\['day','4day','week','month','appointment_schedule','gantt','calendar'\]/);
});

test('a phone opens the schedules on three days unless a view was chosen; Materials places deliveries in Month', () => {
  // Project Schedule tab: a phone starts on 3 Day, wider screens on Month; a view in the link still wins.
  assert.match(projectScheduleSource, /const schedulePhoneLayout = \(\) => window\.matchMedia\?\.\('\(max-width:720px\)'\)\.matches === true;\n  let scheduleViewMode = schedulePhoneLayout\(\) \? '4day' : 'month';/);
  assert.match(projectScheduleSource, /const scheduleDefaultView = \(\) => \(schedulePhoneLayout\(\) && !materialScheduleModeActive \? '4day' : 'month'\);/);
  assert.match(projectScheduleSource, /scheduleAnchorDate = new Date\(\);\n    scheduleViewMode = schedulePhoneLayout\(\) \? '4day' : 'month';/);
  assert.match(projectScheduleSource, /scheduleViewMode = requestedAvailable\s*\? requestedView\s*: \(.*'gantt'\) : scheduleDefaultView\(\)\);/);
  // Scheduling a delivery from Materials (the Ops tab) keeps Month, 30 days, on a phone too.
  assert.match(projectScheduleSource, /function focusMaterialDeliveryFromMaterials\(payload = \{\}\)\{\n    if \(!scheduleIsWidget\(\) && schedulePhoneLayout\(\) && \['day','4day','week'\]\.includes\(scheduleViewMode\)\) scheduleViewMode = 'month';\n    return focusMaterialDelivery\(payload\);/);
  assert.match(projectScheduleSource, /focusMaterialDelivery: focusMaterialDeliveryFromMaterials,/);
  // Global Schedule: the link, then the view this person last used, then 3 Day on a phone (Week otherwise).
  assert.match(schedulingSource, /let viewMode = 'week';/);
  assert.match(schedulingSource, /const remembered = clean\(prefs\.view\);\n\s*if \(scheduleViewAllowed\(remembered\)\) \{[\s\S]*?\} else if \(isMobileScheduleLayout\(\)\) \{\n[^\n]*\n\s*viewMode = '4day';/);
});

test('phones place with a tap, pinch the hour rows and show events in one shared bottom tray (FM-441)', () => {
  // One implementation in the shared renderer, opted into by both calendars on phones only.
  assert.match(scheduleViewSource, /const touchControls = options\.touchControls === true && mode !== 'list';/);
  assert.match(schedulingSource, /touchControls: isMobileScheduleLayout\(\),/);
  assert.match(projectScheduleSource, /touchControls: mobileLayout,/);
  // Further-out default zoom; a two-finger pinch sets the row height and keeps the time between the fingers under them.
  assert.match(scheduleViewSource, /const TOUCH_SLOT_HEIGHT_DEFAULT_PX = 32;/);
  assert.match(scheduleViewSource, /touchGestureScroller\.scrollTop = Math\.max\(0, Number\(touchGestureScroller\.scrollTop \|\| 0\) \+ \(gridTop \+ pinch\.rows \* slotHeight\) - midY\);/);
  assert.match(scheduleViewSource, /if \(pinch \|\| \(touchPoints\.size >= 2 && beginPinch\(\)\)\)/);
  // A tap on an empty spot places one slot; with a tray open it only closes the tray.
  assert.match(scheduleViewSource, /const end = allDay \? range\.end : new Date\(start\.getTime\(\) \+ renderSlotMinutes \* 60000\);/);
  assert.match(scheduleViewSource, /if \(container\.__prsTray\) \{\n\s*dismissEventTray\(container\);/);
  // Only the selected event carries the translucent resize bars, and they resize without a hold.
  assert.match(scheduleViewSource, /handle\.className = `prs-touch-handle \$\{edge\}`;/);
  assert.match(scheduleViewSource, /touchHeld:true, touchHandle:true/);
  // The tray: the event's bottom edge ends 10px above it, scrolled with an animation.
  assert.match(scheduleViewSource, /const EVENT_TRAY_GAP_PX = 10;/);
  assert.match(scheduleViewSource, /let delta = rect\.bottom - \(trayTop - EVENT_TRAY_GAP_PX\);/);
  assert.match(scheduleViewSource, /if \(animate\) animateScrollTop\(surface, target\);/);
  assert.match(scheduleViewSource, /@keyframes prs-event-tray-up/);
  assert.match(scheduleViewSource, /root\.PlatformScheduleView = \{\n[^}]*presentEventTray,\n\s*dismissEventTray,/);
  // Both apps show their own panel through the shared tray, on phones only (desktop keeps its popover).
  assert.match(schedulingSource, /const trayed = isMobileScheduleLayout\(\) && window\.PlatformScheduleView\?\.presentEventTray\?\.\(pop, \{/);
  assert.match(schedulingSource, /\.dash-event-popover:not\(\.prs-event-tray\)\{z-index:2147483000!important;top:0!important/);
  assert.match(projectScheduleSource, /const trayed = schedulePhoneLayout\(\) && window\.PlatformScheduleView\?\.presentEventTray\?\.\(popover, \{/);
  assert.match(projectScheduleSource, /if \(!trayed\) setTimeout\(\(\) => \{\n\s*scheduleEventPopoverDocHandler = bindOutsidePointerDismiss/);
  assert.match(projectScheduleSource, /onDraftCreateComplete\(next, meta = \{\}\)\{\n\s*if \(meta\.touchTap !== true/);
});

test('the phone toolbar month label fits its text and truncates only when the toolbar is full (FM-471)', () => {
  assert.match(schedulingSource, /\.dash-shell \.prs-mobile-menu:has\(>\.month\)\{flex:0 1 auto;min-width:58px\}/);
  assert.match(schedulingSource, /\.dash-shell \.prs-mobile-control\.month\{width:100%;max-width:none;min-width:0;/);
  assert.doesNotMatch(schedulingSource, /\.dash-shell \.prs-mobile-(menu:has\(\.month\)|control\.month)\{[^}]*(flex:0 1 \d+px|max-width:\d+px)/);
});

test('project scheduling mode uses branch-configurable Routing terminology', async () => {
  // The default label is a config library terminology entry, not scheduling code.
  const uiTerms = JSON.parse(await readSource('v1/config-library/snapshot/terminology_namespace/ui.json')).data.terms;
  assert.deepEqual(uiTerms.find((term) => term.key === 'routing_mode'), { key: 'routing_mode', label: 'Routing', kind: 'view' });
  assert.match(platformSchedulingSource, /Object\.fromEntries\(Object\.entries\(\{ \.\.\.defaultLabels, \.\.\.inputLabels \}\)/);
  assert.match(projectScheduleSource, /terminology\('scheduling\.routing_view', window\.PlatformScheduling\?\.labelFor\?\.\(scheduleCachedConfig, 'ui', 'routing_mode'\) \|\| 'Routing'\)/);
  assert.match(projectScheduleSource, /\['scheduling', routingLabel\]/);
  assert.match(schedulingSource, /return scheduleTerm\('scheduling\.routing_view', window\.PlatformScheduling\?\.labelFor\?\.\(schedulingConfig, 'ui', 'routing_mode'\) \|\| 'Routing'\);/);
  assert.match(schedulingSource, /\{ id:'appointment_schedule', title:routingViewLabel\(\), icon:'fa-route' \}/);
  assert.match(schedulingSource, /\['month', terminology\('scheduling\.month_view', 'Month'\), 'M'\]/);
  assert.match(schedulingSource, /viewMode === 'appointment_schedule'[\s\S]*?renderAppointmentSchedule\(\)/);
  assert.match(schedulingSource, /\['day','4day','week','month','appointment_schedule','gantt'\]\.includes\(routeNamed\)/);
  assert.match(companySettingsSource, /data-configuration-pane="terminology"/);
  assert.match(terminologyEditorSource, /data-term="\$\{escapeHtml\(row\.id\)\}"/);
  assert.match(terminologyEditorSource, /branchModules\.save\(orgId,branchId,'variable_mappings'/);
});

test('global Routing panes size to their rows and switch detail independently', () => {
  assert.match(schedulingSource, /\.dash-schedule-split\{[\s\S]*?justify-content:flex-start;gap:0/);
  assert.match(schedulingSource, /function fitRoutingScheduleHeights\(\)[\s\S]*?desiredHeights[\s\S]*?remainingHeight \/ remainingPanes[\s\S]*?pane\.style\.height/);
  assert.match(schedulingSource, /let salesRoutingScale = 'hourly';[\s\S]*?let productionRoutingScale = 'daily';/);
  assert.match(schedulingSource, /data-routing-scale-scope="\$\{scope\.toLowerCase\(\)\}"/);
  assert.match(schedulingSource, /salesRoutingScale === 'daily'[\s\S]*?renderResourceDayScheduler/);
  assert.match(schedulingSource, /productionRoutingScale === 'hourly'[\s\S]*?renderResourceTimeScheduler/);
});

test('GP-637: other departments are Routing panes in the split, only while they have work, with padded titles', () => {
  // No separate card (the stray "No department" calendar) under the split.
  assert.doesNotMatch(schedulingSource, /additionalDepartments|renderDepartmentRouting/);
  assert.match(schedulingSource, /function departmentRoutingPanes\(\)[\s\S]*?departmentVisible\(d\.id\) && departmentRoutingEvents\(d\.id, \{ shownFrom:true \}\)\.length/);
  assert.match(schedulingSource, /function renderAppointmentSchedule\(\)[\s\S]*?\.\.\.departmentPanes[\s\S]*?<div class="dash-schedule-split">\$\{availablePanes\.map\(paneHtml\)\.join\(''\)\}<\/div><\/div>`/);
  assert.match(schedulingSource, /function mountDepartmentRouting\(\)[\s\S]*?renderResourceDayScheduler/);
  assert.match(schedulingSource, /\.dash-schedule-pane-title\{[^}]*padding:10px 12px 8px/);
  assert.match(schedulingSource, /\.dash-schedule-split>\.dash-schedule-pane\+\.dash-schedule-pane\{border-top:/);
  assert.match(schedulingSource, /const gap = panes\.length > 1 \? \(parseFloat\(getComputedStyle\(split\)\.rowGap\) \|\| 0\)/);
});

test('Routing placement supports keyboard history and full hover previews', () => {
  assert.match(schedulingSource, /function recordPlacementHistory\(\)/);
  assert.match(schedulingSource, /function undoPlacement\(\)/);
  assert.match(schedulingSource, /function redoPlacement\(\)/);
  assert.match(schedulingSource, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(schedulingSource, /const redo = key === 'y' \|\| \(key === 'z' && event\.shiftKey\)/);
  assert.match(schedulingSource, /onDraftChange\(next\)\{ recordPlacementHistory\(\); applyDailyDraft\(next\); \}/);
  assert.match(schedulingSource, /onDraftChange\(next\)\{\s*recordPlacementHistory\(\);[\s\S]*?incoming = placementNaturalRange\(next\);[\s\S]*?applyDraft\(incoming\);/);
  assert.match(scheduleViewSource, /function renderResourceDayScheduler[\s\S]*?const renderHoverPlacementPreview = \(target\) =>/);
  assert.match(scheduleViewSource, /const previews = typeof options\.derivePlacementDrafts === 'function' \? options\.derivePlacementDrafts\(primary\) : \[primary\]/);
  assert.match(scheduleViewSource, /if \(!drag\) \{\s*if \(options\.allowCreate !== false\) renderHoverPlacementPreview\(pointRange\(event\)\);/);
  assert.match(scheduleViewSource, /function renderResourceTimeScheduler[\s\S]*?base && !base\.start[\s\S]*?renderPreview\(target\.start, endDate, target\.resource/);
});

test('Routing queues scroll independently and distinguish waiting work', () => {
  assert.match(schedulingSource, /\.dash-body\.schedule-mode \.dash-right\{overflow:hidden\}/);
  // Rail groups size to their content (a one-item Sales group no longer takes
  // half the rail) and shrink together when the rail overflows.
  assert.match(schedulingSource, /\.dash-body\.schedule-mode \.dash-right>\.dash-groups>\.dash-group\{display:flex;flex:0 1 auto;min-height:min\(118px,100%\);flex-direction:column\}/);
  assert.match(schedulingSource, /\.dash-group\.empty\{flex:0 0 auto\}/);
  // An empty group keeps a compact "No unscheduled …" line (R4-RAIL-14), not a bare head.
  assert.match(schedulingSource, /\.dash-group\.empty>\.dash-group-body\{flex:0 0 auto;overflow:visible\}/);
  assert.match(schedulingSource, /\.dash-group\.empty>\.dash-group-body>\.dash-empty\{padding:2px 0 10px!important;font-size:12px\}/);
  assert.ok([...schedulingSource.matchAll(/<div class="dash-group \$\{(?:rows|items)\.length \? '' : 'empty'\}">/g)].length >= 2, 'sales and production queues should both mark empty groups');
  assert.match(schedulingSource, /\.dash-group>\.dash-group-body\{flex:1;min-height:0;overflow-y:auto/);
  assert.match(schedulingSource, /\.dash-appt-tile\.unscheduled\{border-top-style:dashed/);
  assert.match(schedulingSource, /\.dash-group-body\{padding:0 14px 12px;display:grid;gap:8px;align-content:start\}/);
  assert.match(schedulingSource, /if \(scroll\.classList\?\.contains\('prs-resource-scroll'\)\) return;/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.unassigned-item\{border-style:dashed/);
  assert.match(scheduleViewSource, /renderedResourceIdForItem\(item\) \? '' : 'unassigned-item'/);
  assert.match(scheduleViewSource, /scroll\.scrollLeft = Math\.max\(0, Math\.round\(cellWidth \* pastDays\)\);/);
});

test('Routing identifies and reports projects that cannot be routed without an address', () => {
  assert.match(schedulingSource, /\.dash-appt-tile\.missing-address\{background:#fff8e8/);
  assert.match(schedulingSource, /Missing address<\/span>/);
  assert.match(schedulingSource, /const missingAddress = Number\(result\?\.skipped_missing_address_count/);
  assert.match(schedulingSource, /project\$\{missingAddress === 1 \? ' was' : 's were'\} skipped because/);
  assert.match(routingServiceSource, /function routableAddress\(event: JsonObject, project: JsonObject\)/);
  assert.match(routingServiceSource, /reason: "missing_address"/);
  assert.match(routingServiceSource, /skipped_missing_address_count: skippedMissingAddressCount/);
});

test('calendar header only shows the visible date title', () => {
  const toolbar = schedulingSource.match(/function toolbarHtml\(\)\{([\s\S]*?)\n  \}\n  function openDayModal/);
  assert.ok(toolbar, 'calendar toolbar should be present');
  assert.match(toolbar[1], /<h2 class="dash-title">\$\{escapeHtml\(visibleTitle\(\)\)\}<\/h2>/);
  assert.doesNotMatch(toolbar[1], /scheduled &middot;|waiting`/);
});

test('shared toasts allow long routing results to wrap to three lines', () => {
  assert.match(platformUiSource, /\.fm-toast \.tx\{display:flex;flex:1;/);
  assert.match(platformUiSource, /\.fm-toast \.t2\{[^}]*white-space:normal;[^}]*-webkit-line-clamp:3/);
  assert.doesNotMatch(platformUiSource, /\.fm-toast \.t2\{[^}]*text-overflow:ellipsis/);
  assert.match(portalCoreSource, /\.fm-toast \.t2\{[^}]*white-space:normal;[^}]*-webkit-line-clamp:3/);
});

test('sales Routing confirms from the placed item without a separate footer action', () => {
  const routingShell = schedulingSource.match(/function renderAppointmentSchedule\(\)\{([\s\S]*?)function renderEventCalendarShell/);
  assert.ok(routingShell, 'Routing shell should be present');
  assert.doesNotMatch(routingShell[1], /Confirm Appointment|data-dash-confirm-schedule|dash-schedule-actions/);
  assert.match(schedulingSource, /onDraftConfirm\(next\)\{ applyDailyDraft\(next\); return confirmDashboardDraft\(\); \}/);
  assert.match(schedulingSource, /onDraftConfirm\(draft\)\{[\s\S]*?appointmentScheduleDraft = draft;[\s\S]*?return confirmDashboardDraft\(\);/);
  assert.match(scheduleViewSource, /data-psv-draft-confirm role="button" tabindex="0" aria-label="Confirm and save appointment"/);
  assert.doesNotMatch(scheduleViewSource, /<button[^>]*data-psv-draft-confirm/);
  assert.match(scheduleViewSource, /bindDraftConfirm\(control, \(\) => options\.draft \|\| null, options\.onDraftConfirm\)/);
});

test('sales hourly Routing shows its date and renders persisted off-grid appointments', () => {
  assert.match(schedulingSource, /<time class="dash-routing-date" datetime="\$\{routingDateValue\(\)\}">\$\{escapeHtml\(routingDateLabel\(\)\)\}<\/time>/);
  assert.match(schedulingSource, /function salesRoutingEvents\(\)\{[\s\S]*?\[\.\.\.allEvents, \.\.\.floatingEvents\][\s\S]*?!isSalesEvent\(event\) \|\| !eventIsScheduled\(event\)[\s\S]*?byId\.set\(key, decorateSalesEvent\(event\)\)/);
  assert.match(schedulingSource, /const routingEvents = salesRoutingEvents\(\);/);
  assert.ok([...schedulingSource.matchAll(/events:routingEvents/g)].length >= 2, 'daily and hourly Sales Routing should share project and floating calendar events');
  assert.match(schedulingSource, /salesRoutingScale === 'daily'[\s\S]*?renderResourceDayScheduler[\s\S]*?renderResourceTimeScheduler\(mount, \{/);
  // View-only sessions can't move appointments (allowEdit follows the
  // manage_schedule permission); chips still open read-only (R2-RES-4).
  // The waiting (unassigned) appointment being placed is staged as a draft +
  // ✓ like Week/Month (R3-RAIL-9); every other appointment saves on drop.
  assert.match(schedulingSource, /renderResourceTimeScheduler\(mount, \{[\s\S]*?allowCreate:creationEnabled,[\s\S]*?allowEdit:scheduleEditable,[\s\S]*?onEventRangeChange\(event, range\)\{[\s\S]*?if \(isWaitingSalesItem\(event\)\) \{ stageWaitingSalesMove\(range\); return; \}[\s\S]*?saveEventCalendarRange\(event, range\);/);
  assert.match(schedulingSource, /function goToToday\(\)\{[\s\S]*?anchorDate = startOfDay\(new Date\(\)\)[\s\S]*?syncScheduleRoute\(\{ date:routeDate\(\) \}/);
  assert.match(schedulingSource, /querySelectorAll\('\[data-dash-today\]'\)\.forEach\(\(btn\) => btn\.addEventListener\('click', goToToday\)\)/);
  assert.match(scheduleViewSource, /eventsForDate\(Scheduling, projects, dateValue, null, options\.events\)/);
  assert.match(scheduleViewSource, /--psv-slot-width:58px/);
  assert.match(scheduleViewSource, /slotOffset:eventSlotPlacement\(event\)\.offset/);

  const context = { window:{}, console, URL, Date, Map, Set };
  vm.runInNewContext(scheduleViewSource, context);
  const placement = context.window.PlatformScheduleView.dailyEventSlotPlacement;
  assert.deepEqual(
    { ...placement(new Date('2026-07-27T09:15:00'), 8 * 60, 30) },
    { time:'09:00', offset:0.5 },
    'a quarter-past appointment should anchor in the preceding half-hour cell with a half-cell offset'
  );
  assert.deepEqual(
    { ...placement(new Date('2026-07-27T09:30:00'), 8 * 60, 30) },
    { time:'09:30', offset:0 },
    'an appointment on a column boundary should remain aligned to that column'
  );
});

test('sales hourly Routing persists dragged assignees and keeps cards behind the sticky resource column', () => {
  const rangeSaveStart = schedulingSource.indexOf('async function saveEventCalendarRange(event, range){');
  const rangeSaveEnd = schedulingSource.indexOf('  function salesResources', rangeSaveStart);
  const rangeSaveSource = rangeSaveStart >= 0 && rangeSaveEnd > rangeSaveStart ? schedulingSource.slice(rangeSaveStart, rangeSaveEnd) : '';
  assert.match(rangeSaveSource, /updateFloatingEvent\(\{\s*\.\.\.event,\s*\.\.\.range,/);
  assert.match(rangeSaveSource, /const assignment = assignmentPayloadForEvent\(\{ \.\.\.currentEvent, \.\.\.range \}\);/);
  // A lane drop (the range carries an assignee) reassigns; a plain move keeps
  // every crew and person on the item (P3b: no dropped people on crew items).
  assert.match(rangeSaveSource, /\.\.\.withScheduleHistory\(currentEvent, 'rescheduled'\),[\s\S]*?\.\.\.\(rangeCarriesAssignment\(range\) \? assignment : \{\}\),/);
  assert.match(scheduleViewSource, /\.prs-resource-label\{position:sticky;left:0;z-index:10;/);
  assert.match(scheduleViewSource, /\.prs-resource-time-grid\{[^}]*repeat\(var\(--prs-slots,24\),minmax\(60px,1fr\)\)/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.type-sales-appointment[^}]*background:#dcfce7/);
  assert.match(scheduleViewSource, /const travelConnections = options\.liveTravel !== true \? \[\] : rows\.flatMap/);
  assert.match(scheduleViewSource, /if \(!clean\(resource\.id\)\) return \[\];/);
  assert.match(scheduleViewSource, /function routableAddress\(item = \{\}\)[\s\S]*?\^\(\?:no\|missing\|unknown\)/);
  assert.match(scheduleViewSource, /renderedResourceIdForItem\(item\) === String\(resource\.id \|\| ''\) && routableAddress\(item\)/);
  assert.doesNotMatch(
    scheduleViewSource,
    /item\.__draft !== true && renderedResourceIdForItem\(item\)/,
    'moved routing drafts must participate in the route so their adjacent travel segments are recalculated'
  );
  assert.match(scheduleViewSource, /const outgoingTravelByItem = new Map\(travelConnections\.filter\(\(connection\) => connection\.cached > 0\)/);
  assert.match(scheduleViewSource, /const gapMinutes = nextStartMinute - startMinute;/);
  assert.match(scheduleViewSource, /const travelLayout = travelSegmentLayout\(cached, gapMinutes, slotMinutes, endCol - startCol\);/);
  assert.match(scheduleViewSource, /const incomingTravelByItem = new Map\(travelConnections\.filter\(\(connection\) => connection\.cached > 0 && connection\.bridge\)/);
  assert.match(scheduleViewSource, /<i class="far fa-clock"><\/i>\$\{connection\.cached > 0 \? `<span>\$\{esc\(connection\.cached\)\}<\/span>` : ''\}/);
  assert.match(scheduleViewSource, /\.prs-resource-time-bar \.prs-work-chip\.travel-origin\{border-top-right-radius:0;border-bottom-right-radius:0\}/);
  assert.match(scheduleViewSource, /\.prs-resource-time-bar \.prs-work-chip\.travel-destination\{border-top-left-radius:0;border-bottom-left-radius:0\}/);
  assert.match(scheduleViewSource, /\.prs-resource-travel\{[^}]*background:#e2e8f0/);
  assert.match(scheduleViewSource, /\.prs-resource-travel\.insufficient\{[^}]*background:#fee2e2/);
  assert.match(scheduleViewSource, /\.prs-resource-travel\{[^}]*left:auto;top:auto;[^}]*margin:var\(--prs-bar-top,3px\) 0 0/);

  const context = { window:{}, console, URL, Date, Map, Set };
  vm.runInNewContext(scheduleViewSource, context);
  const layout = context.window.PlatformScheduleView.travelSegmentLayout;
  assert.deepEqual({ ...layout(36, 30, 30, 1) }, { bridge:true, insufficient:true, widthPercent:100 });
  assert.deepEqual({ ...layout(30, 30, 30, 1) }, { bridge:true, insufficient:false, widthPercent:100 });
  assert.deepEqual({ ...layout(20, 30, 30, 1) }, { bridge:false, insufficient:false, widthPercent:20 / 30 * 100 });
});

// GP-111: "Create a new project" in an item's editor used to open the new
// project with no link back, so the project was never put on the item.
test('a project created from a schedule item becomes that item\'s project', async () => {
  const requestSource = await readSource('libraries/apps/project-request/app.js');
  assert.match(requestSource, /scheduleEventId: event\?\.detail\?\.scheduleEventId \|\| ''/);
  assert.match(requestSource, /owner\.dispatchEvent\(new owner\.CustomEvent\('fm:project-created', \{ detail \}\)\)/);
  assert.match(schedulingSource, /window\.addEventListener\('fm:project-created', \(event\) => \{ linkCreatedProject\(/);
  const start = schedulingSource.indexOf('  async function linkCreatedProject');
  const end = schedulingSource.indexOf('  function floatingEventIsDisposableDraft', start);
  assert.ok(start >= 0 && end > start);
  const run = (items, options = {}) => {
    const context = {
      saved: [], staged: [], toasts: [], document: { querySelector: () => (options.editorOpen ? {} : null) },
      setTimeout: () => 0, console,
    };
    vm.runInNewContext(`
      let floatingEvents = ${JSON.stringify(items)};
      let eventDraftPopoverId = ${JSON.stringify(options.popoverId || '')};
      let eventEditorDraft = ${JSON.stringify(options.editorDraft || null)};
      const clean = (value) => String(value ?? '').trim();
      const floatingEventIsDisposableDraft = (event) => event?.__draft === true || clean(event?.status) === 'draft';
      const baseEventEditorContext = () => ({ kind:'floating', event:floatingEvents.find((item) => item.id === eventDraftPopoverId) });
      const eventEditorContext = baseEventEditorContext;
      const stageEditorEdit = (ctx, patch) => staged.push({ id:ctx.event.id, patch });
      const render = () => {};
      const renderEventDraftPopover = () => {};
      const editorAnchorFor = () => null;
      const canEditSchedule = () => true;
      const checkStoredScheduleEvent = async () => (${JSON.stringify(options.fresh || null)} ? { fresh:${JSON.stringify(options.fresh || null)}, conflict:false, remoteGroups:[] } : { fresh:null, conflict:false, remoteGroups:[] });
      const decorateFloatingEvent = (event) => event;
      const eventTypeId = (event) => event.type_id || '';
      const eventTypeMeta = () => ({ title:'Other' });
      const updateFloatingEvent = (event) => { floatingEvents = [event, ...floatingEvents.filter((item) => item.id !== event.id)]; return event; };
      const persistFloatingEvent = async (event) => { saved.push(event); return {}; };
      const isStaleSaveError = () => false;
      const reloadAfterStaleChange = async () => {};
      const scheduleSaveErrorMessage = (error, fallback) => fallback;
      const showToast = (...args) => toasts.push(args);
      ${schedulingSource.slice(start, end)}
      this.link = linkCreatedProject;
      this.state = () => ({ floatingEvents, eventDraftPopoverId, eventEditorDraft });
    `, context);
    return context;
  };
  const created = { projectId:'project_new', scheduleEventId:'ev1', title:'Jane Roe', address:'1 Main St' };

  // A stored item takes the project and saves only that.
  let ctx = run([{ id:'ev1', title:'Work', type_id:'work', status:'scheduled', event_revision:3 }], { editorDraft:{ id:'ev1', patch:{ project_id:'' } } });
  await ctx.link(created);
  assert.equal(ctx.saved.length, 1);
  assert.equal(ctx.saved[0].project_id, 'project_new');
  assert.equal(ctx.saved[0].project_title, 'Jane Roe');
  assert.equal(ctx.saved[0].project_address, '1 Main St');
  assert.equal(ctx.saved[0].status, 'scheduled');
  assert.equal(ctx.state().eventEditorDraft.patch.project_id, 'project_new', 'unsaved editor edits must not put the old project back');

  // A new draft is saved as a scheduled item with its project.
  ctx = run([{ id:'ev1', title:'Work', type_id:'work', status:'draft', __draft:true }], { popoverId:'ev1' });
  await ctx.link(created);
  assert.equal(ctx.saved.length, 1);
  assert.equal(ctx.saved[0].project_id, 'project_new');
  assert.equal(ctx.saved[0].status, 'scheduled');
  assert.equal(ctx.saved[0].__draft, false);
  assert.equal(ctx.state().eventDraftPopoverId, '');

  // An editor open on the item shows the project, for the person to save.
  ctx = run([{ id:'ev1', title:'Work', status:'scheduled' }], { popoverId:'ev1', editorOpen:true });
  await ctx.link(created);
  assert.equal(ctx.saved.length, 0);
  assert.equal(ctx.staged[0].patch.project_id, 'project_new');

  // An item given another project since (here or elsewhere) is left alone.
  ctx = run([{ id:'ev1', title:'Work', status:'scheduled', project_id:'project_other' }]);
  await ctx.link(created);
  assert.equal(ctx.saved.length, 0);
  ctx = run([{ id:'ev1', title:'Work', status:'scheduled' }], { fresh:{ id:'ev1', title:'Work', status:'scheduled', project_id:'project_other' } });
  await ctx.link(created);
  assert.equal(ctx.saved.length, 0);

  // Reported again unchanged: nothing to save. A dropped empty project is taken back.
  ctx = run([{ id:'ev1', title:'Work', status:'scheduled', project_id:'project_new', project_title:'Jane Roe', project_address:'1 Main St' }]);
  await ctx.link(created);
  assert.equal(ctx.saved.length, 0);
  await ctx.link({ projectId:'project_new', scheduleEventId:'ev1', discarded:true });
  assert.equal(ctx.saved.length, 1);
  assert.equal(ctx.saved[0].project_id, '');

  // No item id (the global New button), or an unknown item: nothing happens.
  ctx = run([{ id:'ev1', title:'Work', status:'scheduled' }]);
  await ctx.link({ projectId:'project_new' });
  await ctx.link({ projectId:'project_new', scheduleEventId:'ev2' });
  assert.equal(ctx.saved.length, 0);
});

test('new appointment project links can create, clear, or undo before save', () => {
  const deleteEditorStart = schedulingSource.indexOf('async function deleteEventEditor');
  const deleteEditorEnd = schedulingSource.indexOf('  function eventEditorContext', deleteEditorStart);
  const deleteEditorSource = deleteEditorStart >= 0 && deleteEditorEnd > deleteEditorStart ? schedulingSource.slice(deleteEditorStart, deleteEditorEnd) : '';
  const popoverStart = schedulingSource.indexOf('function renderEventDraftPopover');
  const popoverEnd = schedulingSource.indexOf('  function openPlacedCalendarEvent', popoverStart);
  const popoverSource = popoverStart >= 0 && popoverEnd > popoverStart ? schedulingSource.slice(popoverStart, popoverEnd) : '';
  assert.match(schedulingSource, /data-event-project-create aria-label="\$\{\(globalThis\.PlatformLanguage\?\.htmlText\("scheduling","m_89250227eee734","Create a new project"\)/);
  // The new project is linked to the item it was started from (GP-111).
  assert.match(schedulingSource, /new CustomEvent\('fm:new-project-workflow', \{ detail:\{ workflow:'project', source:'scheduling-event', scheduleEventId:String\(current\?\.id \|\| ''\) \} \}\)/);
  assert.match(popoverSource, /const canClearProject = disposableFloatingDraft && !!clean\(draft\.project_id\);/);
  assert.match(popoverSource, /const projectNameRowHtml = clearableProjectNameHtml \|\| canClearProject/);
  assert.doesNotMatch(deleteEditorSource, /projectNameRowHtml|projectNameHtml|projectLabel/);
  assert.match(schedulingSource, /data-event-project-clear aria-label="\$\{\(globalThis\.PlatformLanguage\?\.htmlText\("scheduling","m_998fea4513bf2a","Remove selected project"\)/);
  assert.match(schedulingSource, /function rememberFloatingProjectAssignment\(event = \{\}\)/);
  assert.match(schedulingSource, /function restoreFloatingProjectAssignment\(\)/);
  assert.match(schedulingSource, /String\(event\.key \|\| ''\)\.toLowerCase\(\) !== 'z'[\s\S]*?restoreFloatingProjectAssignment\(\)/);
});

test('Routing resource actions describe and icon users and configured group kinds', () => {
  assert.match(scheduleViewSource, /function resourceActionPresentation\(resource = \{\}\)/);
  assert.match(scheduleViewSource, /subjectType === 'organization_user'[\s\S]*?Open user profile for \$\{name\}[\s\S]*?icon:'fa-user'/);
  assert.match(scheduleViewSource, /resource\.group_kind_icon[\s\S]*?resource\.group_kind\?\.icon/);
  assert.match(scheduleViewSource, /groupKindId === 'crew' \? 'fa-helmet-safety' : 'fa-user-group'/);
  assert.match(scheduleViewSource, /actionLabel: resourceActionPresentation\(resource\)\.label, actionIcon: resourceActionPresentation\(resource\)\.icon/);
  assert.match(schedulingSource, /let workforceGroupKinds = \[\];/);
  assert.match(schedulingSource, /group_kind_icon:clean\(resource\?\.group_kind_icon \|\| groupKind\?\.icon\)/);
  assert.match(schedulingSource, /workforceGroupKinds = Array\.isArray\(workforceConfiguration\?\.resource_group_kinds\)/);
});

test('global Routing tolerates empty selections and category-only states', () => {
  assert.match(schedulingSource, /function productionResourceType\(event = \{\}\)\{\s*event = event \|\| \{\};/);
  assert.match(schedulingSource, /function isMaterialEvent\(event\)\{\s*if \(!event\) return false;/);
  assert.match(schedulingSource, /showSalesSchedule \? \{ id:'sales', label:'Sales', mount:'dashScheduleViewSales'/);
  assert.match(schedulingSource, /showProductionSchedule \? \{ id:'production', label:'Production', mount:'dashScheduleViewProduction'/);
  assert.match(schedulingSource, /if \(!availablePanes\.length\) \{/);
  assert.match(schedulingSource, /Turn on Sales or Production to show a routing schedule/);
});

test('production Routing keeps deliveries in a compact materials row beneath crews', () => {
  const productionRouting = schedulingSource.match(/function renderProductionScheduleView\(mount\)\{([\s\S]*?)function renderGroups/);
  assert.ok(productionRouting, 'production Routing renderer should be present');
  assert.doesNotMatch(productionRouting[1], /renderMaterialScheduleView\(mount\)/);
  assert.match(productionRouting[1], /const materialsResourceId = '__materials__';/);
  assert.match(productionRouting[1], /const resources = productionVehiclesVisible && equipmentSchedulingOn\(\)[\s\S]*?: \[\.\.\.crews, materialsResource\];/);
  assert.match(productionRouting[1], /allEvents\.filter\(isMaterialEvent\)\.filter\(eventIsScheduled\)\.map\(decorateMaterialEvent\)/);
  assert.match(productionRouting[1], /resourceIdForItem = \(event\) => isVehicleBooking\(event\)[\s\S]*?isMaterialEvent\(event\) \? materialsResourceId : workCrewId/);
  assert.match(productionRouting[1], /compactResourceIds:\[materialsResourceId, \.\.\.vehicleLanes\.map/);
  assert.match(productionRouting[1], /canPlaceItemInResource[\s\S]*?isMaterialEvent\(event\)[\s\S]*?clean\(resource\?\.id\) !== materialsResourceId/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.compact-resource-item\{height:24px;min-height:24px/);
  assert.match(scheduleViewSource, /options\.canPlaceItemInResource[\s\S]*?canPlaceItemInResource\(activeDrag\.item \|\| localActiveDraft/);
});

test('production children show under their job in the rail, folded by the chevron beside it (GP-516)', () => {
  assert.match(schedulingSource, /const collapsedProductionBundles = new Set\(\);/);
  assert.match(schedulingSource, /const expanded = !collapsedProductionBundles\.has\(group\.key\) \|\| childSelected;/);
  assert.match(schedulingSource, /class="dash-wait-fold" data-production-bundle-toggle=/);
  assert.match(schedulingSource, /group\.dependents\.length && expanded \? group\.dependents\.map\(\(event\) => childRow\(event, project, selected && !primaryIsMaterial\)\)/);
});

test('Production Routing opens the selected crew settings inside a route-neutral modal', () => {
  const crewSettingsOpener = schedulingSource.match(/function openScheduleWorkResourceSettings\(resource = \{\}\)\{([\s\S]*?)\n  \}\n  function assignmentResourcesForEvent/);
  assert.ok(crewSettingsOpener, 'crew settings modal opener should be present');
  // The crew window and the Scheduling settings window (GP-91) share one embedded Settings opener.
  assert.match(crewSettingsOpener[1], /function openEmbeddedSettingsModal\([\s\S]*?runtime\.mount\(host, 'portal\.company_settings'/);
  // GP-701: a person, a crew and an outside company each open their own People window; the embedded page steps aside.
  assert.match(crewSettingsOpener[1], /const settingsView = person \? 'users' : company \? 'subcontractors' : 'groups';/);
  assert.match(crewSettingsOpener[1], /params:\{ embedded:true, settingsTab:'people', settingsView, settingsEntity \},\s*entityWindow:!!settingsEntity/);
  assert.match(crewSettingsOpener[1], /addEventListener\('fm:people-entity-open', onEntityOpen\)/);
  assert.match(schedulingSource, /function openScheduleResourceSettings\(resource = \{\}\)\{\s*openScheduleWorkResourceSettings\(resource\);/);
  assert.doesNotMatch(schedulingSource, /PhotoFeed\?\.openUserModal|fm:open-user-settings/);
  assert.match(crewSettingsOpener[1], /modalId:'schedule-crew-settings'/);
  assert.doesNotMatch(crewSettingsOpener[1], /fm:open-crew-settings|navigation\.(?:push|navigate|write)|activateTab/);
  assert.match(companySettingsSource, /const embeddedSettings = context\?\.params\?\.embedded === true/);
  assert.match(companySettingsSource, /if \(embeddedSettings\) return \{ \.\.\.embeddedRoute \};/);
  assert.match(companySettingsSource, /if \(embeddedSettings\) \{\s*Object\.assign\(embeddedRoute, patch\);/);
  assert.match(companySettingsSource, /embedded-tab-only/);
  assert.match(companySettingsSource, /focusedCard\?\.classList\.add\('embedded-focus'\)/);
});

test('placed project events open details without becoming placement drafts', () => {
  assert.match(projectScheduleSource, /function openScheduleEventPopover\(event = \{\}, anchor = null\)/);
  assert.match(projectScheduleSource, /role', 'dialog'/);
  assert.match(projectScheduleSource, /if \(isMaterialDeliveryEvent\(event\)\) return \{ label:'Delivery'/);
  assert.match(projectScheduleSource, /return \{ label:'Labor', icon:'fa-hammer' \}/);
  assert.match(projectScheduleSource, /data-schedule-event-crew=/);
  assert.match(projectScheduleSource, /onEventClick\(event, meta = \{\}\)\{[\s\S]*?openScheduleEventPopover\(event, meta\.element\);/);
  assert.doesNotMatch(projectScheduleSource, /if \(isMaterialDeliveryEvent\(event\)\) \{\s*focusMaterialDelivery/);
});

test('placed scheduling items distinguish clicks from drags and open assignment controls', () => {
  assert.match(schedulingSource, /function openPlacedCalendarEvent\(event, meta = \{\}\)/);
  assert.match(schedulingSource, /meta\.action === 'assignee'[\s\S]*?openAssignmentMenu\(event, meta\.element\);[\s\S]*?return;/);
  assert.match(schedulingSource, /eventEditorEventId = String\(event\.id \|\| ''\);[\s\S]*?renderEventDraftPopover\(meta\.element \|\| editorAnchorFor\(event\.id\)\);/);
  assert.ok([...schedulingSource.matchAll(/onEventClick\(event, meta = \{\}\)\{ openPlacedCalendarEvent\(event, meta\); \}/g)].length >= 3);
  assert.match(schedulingSource, /return resource\.subject_type === 'organization_user' \|\| !normalizedScopeId \|\| !ids\.length \|\| ids\.includes\(normalizedScopeId\);/);
  // An event's assignees are its resource list; a ref that names the event itself is dropped by the library.
  assert.match(schedulingSource, /function workResourcePayload\(subject = null, item = \{\}\)\{[\s\S]*?setEventPrimaryAssignee[\s\S]*?return \{ resource_refs:/);
  assert.doesNotMatch(schedulingSource, /workAssignmentReferencesEvent/);
  assert.doesNotMatch(projectScheduleSource, /workAssignmentReferencesEvent/);
  assert.match(platformApiSource, /const resourceRefs = eventResources\(\{ id: eventId, resource_refs: input\.resource_refs \}\)[\s\S]*?return stripRemovedEventFields\(\{[\s\S]*?resource_refs: resourceRefs,/);
  assert.doesNotMatch(platformApiSource, /work_resource_ref: null|assigned_crew_id: ""/);
  assert.match(scheduleViewSource, /const POINTER_DRAG_THRESHOLD = 8;/);
  assert.match(scheduleViewSource, /<button type="button" class="prs-assignee[\s\S]*?data-prs-assignee/);
  assert.match(scheduleViewSource, /\.prs-title-text\{display:block;width:100%;max-width:100%;min-width:0;overflow:hidden/);
  assert.match(scheduleViewSource, /pointerDistance\(event\) > POINTER_DRAG_THRESHOLD/);
});

test('regular Day Week and Month appointments drag and resize in place unless view-only or placing', () => {
  const rendererStart = schedulingSource.indexOf('function renderEventCalendarView(){');
  const rendererEnd = schedulingSource.indexOf('  function openDraftAssignmentMenu', rendererStart);
  const eventCalendarRenderer = rendererStart >= 0 && rendererEnd > rendererStart ? schedulingSource.slice(rendererStart, rendererEnd) : '';
  assert.match(eventCalendarRenderer, /allowEdit: scheduleEditable,[\s\S]*?allowEventDrag: scheduleEditable && !clickPlacement,/);
  assert.match(eventCalendarRenderer, /onEventClick\(event, meta = \{\}\)\{[\s\S]*?openPlacedCalendarEvent\(event, meta\);/);
  assert.match(scheduleViewSource, /const allowEventDrag = allowEdit && options\.allowEventDrag !== false;/);
  assert.match(scheduleViewSource, /events-click-only/);
  assert.match(scheduleViewSource, /bindEdgeResizeCursor\(chip, \(\) => allowEventDrag, listenerSignal\)/);
  assert.match(scheduleViewSource, /if \(allowEventDrag\) chip\.addEventListener\('pointerdown'/);
  assert.match(schedulingSource, /renderResourceTimeScheduler\(mount, \{[\s\S]*?allowEdit:scheduleEditable,/);
});

test('scheduling popovers dismiss only when the full pointer gesture is outside', () => {
  [schedulingSource, projectScheduleSource].forEach((source) => {
    assert.match(source, /function bindOutsidePointerDismiss\(surface, onDismiss, insideNodes = \[\]\)/);
    assert.match(source, /pointerStartedOutside = !isInside\(pointerTarget\(event\)\)/);
    assert.match(source, /if \(pointerStartedOutside && pointerEndedOutside\) onDismiss\((?:pointerTarget\(event\))?\);/);
    assert.match(source, /document\.addEventListener\('pointerdown', onPointerDown, true\);[\s\S]*?document\.addEventListener\('pointerup', onPointerUp, true\);/);
  });
});

test('weekly timed moves keep the cursor inside the dragged event', () => {
  // Moves keep the grab offset: the item shifts by the pointer's travel since
  // pointerdown (a fixed cursor offset made items jump to the pointer).
  assert.doesNotMatch(scheduleViewSource, /TIMED_MOVE_CURSOR_OFFSET_MINUTES/);
  assert.match(scheduleViewSource, /const grab = calendarPointAt\(event, \{ gridOnly: zone === 'grid' \}\);/);
  assert.match(scheduleViewSource, /snapMinuteDelta\(target\.minute - Number\(grab\?\.minute \|\| 0\)\)/);
  assert.match(scheduleViewSource, /const targetRange = rangeForDragTarget\(event, activeDrag\);/);
  assert.match(scheduleViewSource, /if \(chip\.classList\.contains\('dragging'\)\) \{[\s\S]*?chip\.style\.cursor = 'grabbing';/);
});

test('weekly timed overlaps pack into leftmost free columns per overlap cluster', () => {
  const context = { window:{}, console, URL, Date, Map, Set };
  vm.runInNewContext(scheduleViewSource, context);
  const layout = context.window.PlatformScheduleView.layoutTimedOverlapEntries;
  const entry = (id, start, end) => ({
    id,
    start:new Date(`2026-07-15T${start}:00`),
    end:new Date(`2026-07-15T${end}:00`),
  });
  const byId = (list, id) => list.find((item) => item.id === id);

  // A chain of staggered events must not cascade rightward forever: as soon
  // as lane 0 frees up, the next event takes it.
  const chain = layout([
    entry('first', '09:00', '10:30'),
    entry('second', '10:00', '12:00'),
    entry('third', '11:00', '13:00'),
    entry('fourth', '12:00', '14:00'),
  ]);
  assert.equal(byId(chain, 'first').columnIndex, 0);
  assert.equal(byId(chain, 'second').columnIndex, 1);
  assert.equal(byId(chain, 'third').columnIndex, 0, 'lane 0 is reused as soon as it is free');
  assert.equal(byId(chain, 'fourth').columnIndex, 1);
  chain.forEach((item) => {
    assert.equal(item.columnCount, 2, 'the cluster splits by its peak concurrency, not its size');
    assert.equal(item.insetLeft, 0);
    assert.equal(item.insetRight, 0);
  });

  // Three simultaneously overlapping events genuinely need three columns.
  const triple = layout([
    entry('multi-first', '09:00', '13:00'),
    entry('multi-second', '10:00', '14:00'),
    entry('multi-third', '11:00', '15:00'),
  ]);
  triple.forEach((item) => assert.equal(item.columnCount, 3));
  assert.equal(triple.map((item) => item.columnIndex).join(','), '0,1,2');

  // Events in disjoint clusters each get the full column width back.
  const separate = layout([
    entry('morning', '08:00', '09:00'),
    entry('afternoon', '13:00', '14:00'),
  ]);
  separate.forEach((item) => {
    assert.equal(item.columnCount, 1);
    assert.equal(item.columnIndex, 0);
  });

  const split = layout([
    entry('left', '09:00', '12:00'),
    entry('right', '09:30', '12:30'),
  ]);
  assert.equal(split[0].columnCount, 2);
  assert.equal(split[1].columnCount, 2);
  assert.equal(split.map((item) => item.columnIndex).join(','), '0,1');
  const columnGeometry = context.window.PlatformScheduleView.timedOverlapColumnGeometry;
  const leftSplitGeometry = columnGeometry(split[0], 20);
  const rightSplitGeometry = columnGeometry(split[1], 20);
  assert.equal(leftSplitGeometry.leftFraction, 0);
  assert.equal(leftSplitGeometry.leftPixels, 0);
  assert.equal(leftSplitGeometry.rightFraction, 0.5);
  assert.equal(leftSplitGeometry.rightPixels, 10, 'the left tile receives only its half of the shared gutter');
  assert.equal(rightSplitGeometry.leftFraction, 0.5);
  assert.equal(rightSplitGeometry.leftPixels, -10, 'the right tile begins where the left tile ends after the gutter is reserved');
  assert.equal(rightSplitGeometry.rightFraction, 0);
  assert.equal(rightSplitGeometry.rightPixels, 20, 'the column keeps one outer 20px gutter');

  assert.match(scheduleViewSource, /const TIMED_PLACED_RIGHT_GUTTER_PX = 20;/);
  assert.match(scheduleViewSource, /\.prs-slot \.prs-work-chip\{position:absolute;left:0;right:20px;/);
  assert.match(scheduleViewSource, /const compactMobileWeek = options\.mobileLayout === true && mode === 'week';/);
  assert.match(scheduleViewSource, /const placedLeftInset = compactMobileWeek \? 1 : 0;/);
  assert.match(scheduleViewSource, /const placedRightGutter = compactMobileWeek \? 1 : TIMED_PLACED_RIGHT_GUTTER_PX;/);
  // Side-by-side items use the full column width (R3-TG-10); a lone item keeps the gutter.
  assert.match(scheduleViewSource, /const rightGutter = layout\.preview \? 0 : \(Number\(layout\.columnCount \|\| 1\) > 1 \? Math\.min\(placedRightGutter, 3\) : placedRightGutter\);/);
  assert.match(scheduleViewSource, /const geometry = timedOverlapColumnGeometry\(layout, rightGutter\);/);
  assert.match(scheduleViewSource, /chip\.style\.left = preview \? '0px' : `\$\{placedLeftInset\}px`;/);
  assert.match(scheduleViewSource, /chip\.style\.right = preview \? '0px' : `\$\{placedRightGutter\}px`;/);
  assert.match(scheduleViewSource, /geometry\.leftPixels \+ leftInset/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.timed\{padding:6px 4px;/);
  assert.match(scheduleViewSource, /const reflowTimedOverlaps = \(\) =>/);
  assert.match(scheduleViewSource, /chip\.classList\.add\('live-preview'\);[\s\S]*?reflowTimedOverlaps\(\);/);
  assert.match(scheduleViewSource, /const clearLivePreview = \(\) => \{[\s\S]*?reflowTimedOverlaps\(\);/);
});

test('range saves reflow the calendar without reloading data or overwriting newer drags', () => {
  assert.match(schedulingSource, /const eventRangeSaveVersions = new Map\(\);/);
  assert.match(schedulingSource, /const eventRangeSaveQueues = new Map\(\);/);
  assert.match(schedulingSource, /function beginEventRangeSave\(eventId = ''\)/);
  assert.match(schedulingSource, /function queueEventRangeSave\(eventId = '', save\)/);
  assert.match(schedulingSource, /function mergeSavedCalendarEvent\(saved = \{\}, fallback = \{\}, version = 0\)[\s\S]*?eventRangeSaveVersions\.get\(id\) !== version/);
  // Queued saves first re-read the stored item (EQ-10 / R2-EQ-2): a change
  // elsewhere to the moved fields refuses the save; other changes made
  // elsewhere are kept by writing only the move on top of the stored copy.
  assert.match(schedulingSource, /const saved = await queueEventRangeSave\(event\.id, async \(\) => \{[\s\S]*?checkStoredScheduleEvent\(known, ownGroups\)[\s\S]*?toSave = mergeEventChanges\(check\.fresh, next, ownGroups\)[\s\S]*?return Scheduling\.saveProjectEvent\(orgId\(\), project, projectEventSavePayload\(toSave\), schedulingConfig\);\s*\}\);\s*mergeSavedCalendarEvent\(saved, next, saveVersion\)/);
  const rangeSaveStart = schedulingSource.indexOf('async function saveEventCalendarRange(event, range){');
  const rangeSaveEnd = schedulingSource.indexOf('  function salesResources', rangeSaveStart);
  const rangeSaveSource = rangeSaveStart >= 0 && rangeSaveEnd > rangeSaveStart ? schedulingSource.slice(rangeSaveStart, rangeSaveEnd) : '';
  assert.doesNotMatch(rangeSaveSource, /loadData\(/);
  assert.doesNotMatch(rangeSaveSource, /render\(/);
  // The refresh is surface-aware: routing view re-renders its panes, the
  // calendar views re-render the calendar. A failed save rolls back locally.
  assert.match(rangeSaveSource, /events = visibleEvents\(\);\s*refreshActiveScheduleSurface\(\);/);
  assert.match(rangeSaveSource, /allEvents = allEvents\.map\(\(item\) => previousById\.get\(String\(item\.id \|\| ''\)\) \|\| item\);/);
  assert.match(schedulingSource, /function refreshActiveScheduleSurface\(\)\{\s*if \(viewMode === 'appointment_schedule'\) renderScheduleLibraryViewPreserveScroll\(\);\s*else if \(viewMode === 'gantt'\) renderGanttScheduleView\(\);\s*else renderEventCalendarView\(\);/);
  assert.match(projectScheduleSource, /const scheduleEventSaveVersions = new Map\(\);/);
  assert.match(projectScheduleSource, /const scheduleEventSaveQueues = new Map\(\);/);
  assert.match(projectScheduleSource, /function beginScheduleEventSave\(eventId = ''\)/);
  assert.match(projectScheduleSource, /function queueScheduleEventSave\(eventId = '', save, version = 0\)/);
  assert.match(projectScheduleSource, /queueScheduleEventSave\(event\.id, \(\) => saveScheduleEventRemote\(orgId, project, event, config\), mutationVersion\)/);
  assert.match(projectScheduleSource, /broadcast = true, preserveLocalEvents = false, mutationVersion = 0/);
  assert.match(projectScheduleSource, /if \(broadcast && isCurrentMutation\)/);
  assert.match(projectScheduleSource, /async function saveMaterialScheduleRange\(event, range(?:, options = \{\})?\)[\s\S]*?broadcast: false,[\s\S]*?preserveLocalEvents: true,[\s\S]*?mutationVersion/);
});

// GP-236: rapid moves of one item send the first and the last, never a
// chain of every move, and an older move never goes out after a newer one.
test('project schedule coalesces rapid saves of one item', async () => {
  const body = (name) => {
    const start = projectScheduleSource.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, name);
    const end = projectScheduleSource.indexOf('\n  }\n', start);
    return projectScheduleSource.slice(start, end + 4);
  };
  const context = {};
  vm.runInNewContext(`const scheduleEventSaveQueues = new Map();\n${body('queueScheduleEventSave')}\n${body('scheduleSavesPending')}\n${body('scheduleEventSaveWaiting')}\nthis.api = { queueScheduleEventSave, scheduleSavesPending, scheduleEventSaveWaiting };`, context);
  const { queueScheduleEventSave, scheduleSavesPending, scheduleEventSaveWaiting } = context.api;
  const sent = [];
  const pending = new Map();
  const save = (label) => () => new Promise((resolve) => { sent.push(label); pending.set(label, resolve); });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const first = queueScheduleEventSave('roof', save('A'), 1);
  const second = queueScheduleEventSave('roof', save('B'), 2);
  const third = queueScheduleEventSave('roof', save('C'), 3);
  // Came in late (its caller was still loading): older than C, never sent.
  const late = queueScheduleEventSave('roof', save('late'), 2);
  await tick();
  assert.deepEqual(sent, ['A']);
  assert.equal(scheduleSavesPending(), true);
  assert.equal(scheduleEventSaveWaiting('roof'), true);
  pending.get('A')({ id:'A' });
  assert.deepEqual(await first, { id:'A' });
  await tick();
  assert.deepEqual(sent, ['A', 'C']);
  assert.equal(scheduleEventSaveWaiting('roof'), false);
  pending.get('C')({ id:'C' });
  const answers = await Promise.all([second, third, late]);
  assert.deepEqual(answers.map((answer) => answer.id), ['C', 'C', 'C']);
  assert.notEqual(answers[0], answers[1], 'each caller gets its own copy of the answer');
  await tick();
  assert.equal(scheduleSavesPending(), false);
  // A failed save does not stop the next one.
  const failing = queueScheduleEventSave('roof', () => Promise.reject(new Error('offline')), 4);
  const after = queueScheduleEventSave('roof', save('D'), 5);
  await assert.rejects(failing, /offline/);
  await tick();
  pending.get('D')({ id:'D' });
  assert.equal((await after).id, 'D');
  // Other items are not held back.
  const other = queueScheduleEventSave('dry-in', save('E'), 1);
  await tick();
  assert.ok(sent.includes('E'));
  pending.get('E')({ id:'E' });
  await other;
});

test('project schedule move toast shows at once and an older answer leaves children alone', () => {
  assert.match(projectScheduleSource, /if \(earlyToast && Scheduling && orgId && event\?\.id\) \{\s*showToast\(successTitle, shownText, true\);\s*onToast\?\.\(\);\s*\}\s*const project = await ensureRemoteSchedulingProject\(\);/);
  assert.match(projectScheduleSource, /async function commitWorkScheduleRange[\s\S]*?toastNow: true,[\s\S]*?async function saveProjectGanttRange/);
  assert.match(projectScheduleSource, /async function saveMaterialScheduleRange[\s\S]*?toastNow: true,/);
  assert.match(projectScheduleSource, /if \(scheduleEventSaveWaiting\(event\.id\)\) rememberServerEvents\(saved\.related_events\);\s*else adoptPlacedChildren\(saved\.related_events\);/);
  assert.match(projectScheduleSource, /if \(isStaleSaveError\(error\)\) \{\s*\/\/[^\n]*\n\s*if \(isCurrent\(\)\) handleStaleScheduleSave\(error\);/);
});

test('appointment editor has stable bounded dimensions and disclosure controls', () => {
  assert.match(schedulingSource, /\.dash-event-popover\{[^}]*width:420px;height:620px;[^}]*max-height:calc\(100vh - 16px\)[^}]*display:flex;flex-direction:column;/);
  assert.match(schedulingSource, /\.dash-event-pop-actions\{[^}]*justify-content:flex-end;[^}]*margin-top:auto;/);
  assert.match(schedulingSource, /const height = Math\.min\(620,[\s\S]*?pop\.style\.height = `\$\{height\}px`;/);
  // The editor may use the whole scheduling body (calendar + rail) so it can
  // sit beside the item instead of covering it (R2-ED-9).
  assert.match(schedulingSource, /const schedulingViewport = rootEl\?\.querySelector\('\.dash-body'\)/);
  assert.match(schedulingSource, /left:Math\.max\(0, Number\(rawContentRect\.left \|\| 0\)\)/);
  assert.match(schedulingSource, /right:Math\.min\(window\.innerWidth, Number\(rawContentRect\.right \|\| window\.innerWidth\)\)/);
  assert.match(schedulingSource, /const best = candidates\.reduce\(\(winner, spot\) => \(overlapWith\(spot\.x, spot\.y\) < overlapWith\(winner\.x, winner\.y\)/);
  assert.match(schedulingSource, /data-event-customer-details-toggle aria-expanded=/);
  assert.match(schedulingSource, /eventCustomerDetailsOpen = !eventCustomerDetailsOpen;/);
});

test('appointment editor deletes through the styled confirmation system without refreshing', () => {
  assert.match(schedulingSource, /const confirmDelete = window\.PlatformUI\?\.confirm;/);
  assert.match(schedulingSource, /title: 'Delete event',[\s\S]*?okLabel: 'Delete',[\s\S]*?danger: true/);
  assert.match(schedulingSource, /data-event-delete/);
  assert.match(schedulingSource, /window\.PlatformScheduling\.removeProjectEvent\(orgId\(\), ctx\.project, eventId, schedulingConfig\)/);
  assert.match(schedulingSource, /window\.PlatformAPI\.calendarEvents\.remove\(orgId\(\), eventId\)/);
  const deleteSource = schedulingSource.slice(schedulingSource.indexOf('async function deleteEventEditor'), schedulingSource.indexOf('function renderEventDraftPopover'));
  assert.doesNotMatch(deleteSource, /loadData|window\.confirm|confirm\(/);
  assert.match(platformApiSource, /app\.delete\("\/organizations\/:orgId\/projects\/:projectId\/events\/:eventId"/);
  assert.match(platformApiSource, /await clearMaterialListScheduleEvent\(orgId, deletedEvent\);/);
});

test('unsaved untyped events can be reopened and discarded without creating another event', () => {
  assert.match(schedulingSource, /const disposableFloatingDraft = ctx\.kind === 'floating'[\s\S]*?draft\.__draft === true[\s\S]*?draft\.status/);
  assert.match(schedulingSource, /if \(!disposableFloatingDraft\) \{[\s\S]*?calendarEvents\?\.remove/);
  assert.match(schedulingSource, /onDraftSelect\(draft, meta = \{\}\)[\s\S]*?eventDraftPopoverId = String\(draft\.id\)[\s\S]*?renderEventDraftPopover/);
  assert.match(scheduleViewSource, /event\.stopPropagation\(\);[\s\S]*?options\.onDraftSelect\?\.\(item, \{ element: chip \}\)/);
});

test('switching an untouched event type replaces its previous default title', () => {
  assert.match(schedulingSource, /const currentTypeDefault = eventTypeMeta\(eventTypeId\(event\)\)\.title;/);
  assert.match(schedulingSource, /if \(!title \|\| title === currentTypeDefault \|\| defaultEventTitles\(\)\.has\(title\)\) return true;/);
  // A title produced by the event type's title_template also counts as an
  // auto title, so it keeps tracking the project name.
  assert.match(schedulingSource, /return !!templated && title === templated;/);
  assert.match(schedulingSource, /'Material Delivery'/);
  assert.match(schedulingSource, /title: shouldAutoTitle\(current\) \? meta\.title : current\.title/);
  assert.match(schedulingSource, /if \(event\.title_is_custom === true\) return false;/);
});

test('appointment editor separates event, project, address, and all-day time', () => {
  assert.match(schedulingSource, /const projectNameHtml = norm\(projectLabel\) === norm\(projectAddressLabel\)[\s\S]*?<div class="dash-event-pop-project-name">\$\{escapeHtml\(projectLabel\)\}<\/div>/);
  assert.match(schedulingSource, /const clearableProjectNameHtml = projectNameHtml \|\| \(canClearProject[\s\S]*?const projectNameRowHtml = clearableProjectNameHtml \|\| canClearProject \|\| salesBadgeHtml[\s\S]*?class="dash-event-pop-meta">\s*\$\{String\(equipmentWindow \? '' : projectNameRowHtml\)\}\s*\$\{String\(equipmentWindow \? '' : `<div class="dash-event-pop-address">\$\{escapeHtml\(projectAddressLabel\)\}<\/div>`\)\}\s*<div class="dash-event-pop-time-row"><div class="dash-event-pop-time">\$\{String\(escapeHtml\(formatEventDraftTime\(draft\)\)\)\}<\/div>/);
  assert.match(schedulingSource, /\.dash-event-pop-meta\{display:grid;gap:7px;margin-top:13px;/);
  assert.match(schedulingSource, /function formatEventDraftTime\(event\)\{\s*if \(event\?\.all_day === true \|\| clean\(event\?\.schedule_granularity\)\.toLowerCase\(\) === 'date'\) return 'All day';/);
  assert.doesNotMatch(schedulingSource, /formatEventDraftTime\(draft\)\)\}\$\{assigned/);
});

test('appointment editor keeps all-day beside the time line and recurrence after the non-overlapping time row', () => {
  // FM-506: All day sits beside the time line under the address; Start and End
  // share one row; Recurring (new items only) follows them.
  assert.match(schedulingSource, /<div class="dash-event-pop-time-row"><div class="dash-event-pop-time">[^\n]*?data-event-allday[^\n]*?<\/div>\n\s*<\/div>\n\s*`,\n\s*when:`\n\s*<div class="dash-event-time-fields">[\s\S]*?data-event-start[\s\S]*?data-event-end[\s\S]*?class="dash-event-time-options"><label class="dash-event-switch"><input type="checkbox" data-event-recurring[\s\S]*?data-event-recurrence-fields/);
  // Phones keep Start and End on one line too (no single-column override).
  assert.doesNotMatch(schedulingSource, /\.dash-event-time-fields\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(schedulingSource, /\.dash-event-time-fields\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\);[^}]*min-width:0/);
  assert.match(schedulingSource, /\.dash-event-time-field\{[^}]*min-width:0/);
  assert.match(schedulingSource, /\.dash-event-time-field input\{[^}]*min-width:0;max-width:100%/);
  assert.doesNotMatch(schedulingSource, /Make this a recurring item|Make all day/);
});

test('FM-506: stored appointments show a sales badge, not a generic type pill, and assignees are one scrolling row', () => {
  // A sales appointment (by department, type, or the built-in Sales preset) is
  // marked as sales; a plain "Appointment"/"Event"/"Other" pill is not drawn.
  assert.match(schedulingSource, /const salesKind = ctx\.kind !== 'floating' && \(isSalesEvent\(draft\) \|\| \['sales_appointment', 'sales_follow_up'\]\.includes\(eventKind\(draft\)\) \|\| clean\(draft\.appointment_configuration\?\.preset_id\) === 'sales'\)/);
  assert.match(schedulingSource, /class="dash-event-sales-badge" data-event-sales-badge>/);
  assert.match(schedulingSource, /salesKind \|\| \['', 'appointment', 'custom'\]\.includes\(norm\(activeType\)\) \? '' : `<span class="dash-event-type-pill">/);
  assert.doesNotMatch(schedulingSource, /<div class="dash-event-type-pills"><span class="dash-event-type-pill">\$\{escapeHtml\(typeMeta\.label\)\}<\/span>/);
  // Assignees: label, chips that scroll sideways without wrapping, then a
  // round add button the height of a chip that stays in view.
  assert.match(schedulingSource, /<div class="dash-event-assignees-row"><strong class="dash-event-assignees-label">[\s\S]*?<div class="dash-event-assignee-chips" data-event-assignee-chips>[\s\S]*?<\/div><button type="button" class="dash-event-assign-add" data-event-assign-add aria-expanded="false" aria-label="\$\{addLabel\}"/);
  assert.match(schedulingSource, /\.dash-event-assignee-chips\{[^}]*flex-wrap:nowrap;[^}]*overflow-x:auto/);
  assert.match(schedulingSource, /\.dash-event-assign-add\{flex:0 0 28px;width:28px;height:28px;[^}]*border-radius:999px/);
  assert.match(schedulingSource, /\.dash-event-assignee-chip\{flex:0 0 auto;white-space:nowrap;[^}]*height:28px/);
});

test('FM-506: a booking is named after the project as people see it, not a title that is only its address', async () => {
  const configurationSource = await readSource('libraries/appointment-booking/configuration.js');
  assert.match(configurationSource, /function projectName\(data\)\{[\s\S]*?projectDisplayTitle\?\.\(data\)[\s\S]*?stored!==String\(projectAddress\|\|''\)\.trim\(\)/);
  assert.match(configurationSource, /projectAddress=typeof data\.address==='string'[^;]*;projectTitle=projectName\(data\)\.slice\(0,200\);/);
  assert.doesNotMatch(configurationSource, /projectTitle=String\(data\.title\|\|data\.customer_name/);
});

test('project labels honor the branch title mode instead of stale event snapshots', () => {
  assert.match(schedulingSource, /let branchProjectConfig = \{ title_mode:'all_contacts' \};/);
  assert.match(schedulingSource, /window\.Portal\.branchModules\.get\('project_configuration'\)/);
  assert.match(schedulingSource, /const customerName = clean\([\s\S]*?formatProjectContactNames[\s\S]*?contact\.name \|\| event\.customer_name\);[\s\S]*?if \(mode === 'address'\) return address \|\| customerName \|\| savedTitle \|\| 'Project';[\s\S]*?return customerName \|\| address \|\| savedTitle \|\| 'Project';/);
  assert.match(schedulingSource, /name:clean\(contact\.name[\s\S]*?project\.customer_name[\s\S]*?project\.resident_name[\s\S]*?customer\.name[\s\S]*?resident\.name/);
  assert.match(schedulingSource, /function decorateWorkEvent\(event = \{\}\)\{[\s\S]*?project_title: projectTitle\(eventProject\(event\), event\)/);
  assert.match(schedulingSource, /function decorateSalesEvent\(event = \{\}\)\{\s*const project = eventProject\(event\);[\s\S]*?project_title: projectTitle\(project, event\)/);
  assert.doesNotMatch(schedulingSource, /project_title: event\.project_title \|\| projectTitle\(eventProject\(event\), event\)/);
});

test('project assignment search is empty until queried and renders as a dropdown', () => {
  assert.match(schedulingSource, /function projectSearchResults\(query = ''\)\{\s*const q = clean\(query\)\.toLowerCase\(\);\s*if \(!q\) return \[\];/);
  assert.match(schedulingSource, /class="dash-event-project-picker"[\s\S]*?data-event-project-results[\s\S]*?clean\(eventDraftProjectQuery\) \? '' : 'hidden'/);
  assert.match(schedulingSource, /\.dash-event-project-list\{position:absolute;/);
});

test('material deliveries do not expose workforce assignment', () => {
  assert.match(schedulingSource, /function assignmentResourcesForEvent\(event\)\{\s*if \(isMaterialEvent\(event\)\) return \[\];/);
  assert.match(schedulingSource, /if \(meta\.action === 'assignee' && meta\.element && !isMaterialEvent\(event\)\)/);
  assert.match(schedulingSource, /function decorateMaterialEvent\(event = \{\}\)[\s\S]*?assignee_label: ''/);
  assert.match(scheduleViewSource, /const assigneeHtml = !preview && !materialDelivery && showAssignee/);
});

test('project work crew controls assign in place and stay synchronized', () => {
  assert.match(projectScheduleSource, /function productionCrewSelectHtml\(event = \{\}\)/);
  assert.match(projectScheduleSource, /data-production-resource-crew=/);
  assert.match(projectScheduleSource, /r-production-resource-crew-button[\s\S]*?aria-haspopup="listbox" aria-expanded="false"/);
  assert.match(projectScheduleSource, /function openWorkAssignmentMenu\(event = \{\}, anchor = null\)/);
  assert.match(projectScheduleSource, /function schedulePopoverHost\(anchor = null\)[\s\S]*?anchor\?\.closest\?\.\('\[data-fm-modal-id\], #rOverlay, \.r-overlay'\)/);
  assert.match(projectScheduleSource, /schedulePopoverHost\(anchor\)\.appendChild\(menu\)/);
  assert.match(projectScheduleSource, /schedulePopoverHost\(anchor\)\.appendChild\(popover\)/);
  assert.match(projectScheduleSource, /meta\.action === 'assignee'[\s\S]*?openWorkAssignmentMenu\(event, meta\.element\);[\s\S]*?return;/);
  assert.match(projectScheduleSource, /async function saveWorkCrewAssignment\(event = \{\}, crewId = ''(?:, options = \{\})?\)[\s\S]*?saveWorkAssignees\(/);
  assert.match(projectScheduleSource, /async function saveWorkAssignees\(event = \{\}, assignees = \[\], options = \{\}\)[\s\S]*?upsertLocalProjectEvent\(next\)[\s\S]*?saveProjectEventQuiet\(next/);
  assert.match(projectScheduleSource, /const draft = workScheduleDrafts\.get\(String\(event\.id \|\| ''\)\) \|\| null;[\s\S]*?const selectedId = workCrewId\(assignmentSource\);/);
  assert.doesNotMatch(projectScheduleSource, /Waiting for \$\{workResourceLabel\(\)\}/);
  assert.match(scheduleViewSource, /const crewLabel = waitingForCrew \? \(crewLabelRaw \|\| 'Unassigned'\) : crewLabelRaw;/);
});

test('unscheduled generated work is never rendered on today by fallback', () => {
  assert.match(projectScheduleSource, /function allProjectWorkEvents\(\)\{[\s\S]*?\.filter\(materialEventIsScheduled\)/);
  assert.match(scheduleViewSource, /function eventsForDate\(Scheduling, projects, dateValue, userId = null, sourceEvents = null\)\{[\s\S]*?Scheduling\.eventIsScheduled\(event\)[\s\S]*?if \(!scheduled\) return false;/);
});

test('resource scheduling packs only visually overlapping items into extra lanes', () => {
  assert.match(scheduleViewSource, /function packResourceLanes\(entries = \[\], resourceIdForEntry = \(\) => ''\)/);
  assert.match(scheduleViewSource, /let lane = laneEnds\.findIndex\(\(end\) => end <= range\.start\);[\s\S]*?laneEnds\[lane\] = range\.end;/);
  assert.match(scheduleViewSource, /function resourceDayLaneRange\(range = \{\}\)[\s\S]*?end:endDay > start \? endDay : addDays\(start, 1\)/);
  assert.match(scheduleViewSource, /const renderedResourceIdForItem = \(item\) => clean\(findResource\(itemResourceId\(item\)\)\?\.id\);/);
  assert.match(scheduleViewSource, /packResourceLanes\(laneEntries, renderedResourceIdForItem\)/);
  assert.match(scheduleViewSource, /grid\.style\.gridTemplateRows = `38px \$\{rows\.map/);
  assert.match(scheduleViewSource, /wrapper\.style\.setProperty\('--prs-bar-top'/);
  assert.match(scheduleViewSource, /bindResourceChip\(node\.querySelector\('\.prs-work-chip'\)\);\s*reflowResourceLanes\(\);/);
});

test('global all-day appointments reuse the highest available row', () => {
  // Lanes hold span lists, so a bar placed first (a staged draft) only claims its own days (R3-TG-4).
  assert.match(scheduleViewSource, /const allDayLanes = \[\];[\s\S]*?let laneIndex = allDayLanes\.findIndex\(\(spans\) => spans\.every\(\(\[spanStart, spanEnd\]\) => spanEnd <= startCol \|\| spanStart >= endCol\)\);/);
  assert.match(scheduleViewSource, /allDayLanes\[laneIndex\]\.push\(\[startCol, endCol\]\);[\s\S]*?margin-top:\$\{allDayTop \+ laneIndex \* allDayStep\}px[\s\S]*?const allDayRows = Math\.max\(1, allDayLanes\.length\);/);
  assert.doesNotMatch(scheduleViewSource, /\.map\(\(\{ item, range \}, stackIndex\) => \{/);
});

test('all-day work keeps its compact layout after drag or resize', () => {
  assert.match(scheduleViewSource, /\.prs-all-day-bar-top \.prs-work-chip\{height:42px;min-height:42px;/);
  assert.match(scheduleViewSource, /\.prs-all-day-grid\.week-overflow \.prs-all-day-bar-top \.prs-work-chip\{height:24px;min-height:24px;/);
  // Band/month re-renders after a drop share one helper that always draws the
  // compact month-style chip.
  assert.match(scheduleViewSource, /const appendBandItemNodes = \(next, start, end, allDay, \{ draft = false, marginTop = '' \} = \{\}\) => \{[\s\S]*?mode: 'month',/);
  assert.match(scheduleViewSource, /const upsertDraft = \(draft\) => \{[\s\S]*?appendBandItemNodes\(next, start, end, allDay, \{ draft: true/);
  assert.match(scheduleViewSource, /const upsertCalendarItem = \(item, optionsForItem = \{\}\) => \{[\s\S]*?appendBandItemNodes\(next, start, end, allDay, \{ draft: false/);
});

test('week view caps and expands only its all-day event band', () => {
  assert.match(scheduleViewSource, /const WEEK_ALL_DAY_VISIBLE_ITEM_COUNT = 3;/);
  assert.match(scheduleViewSource, /const expandedMonthDates = new Set\([\s\S]*?const renderMonth = \(\) => \{/);
  assert.match(scheduleViewSource, /const compactWeekAllDay = mode === 'week' \|\| compactAllDayBand;/);
  assert.match(scheduleViewSource, /class="prs-all-day-grid \$\{String\(compactWeekAllDay \? 'week-overflow' : ''\)\}/);
  assert.match(scheduleViewSource, /const hiddenAllDayByDay = compactWeekAllDay \? days\.map/);
  assert.match(scheduleViewSource, /entry\.startCol <= gridColumn && entry\.endCol > gridColumn/);
  assert.match(scheduleViewSource, /data-prs-week-all-day-overflow/);
  assert.match(scheduleViewSource, /style="grid-column:\$\{String\(dayOverflow\.gridColumn\)\}"/);
  assert.match(scheduleViewSource, /prs-week-all-day-overflow-more">[\s\S]{0,160}`\+ \$\{v7\} more`/);
  assert.doesNotMatch(scheduleViewSource, /week-overflow\.has-overflow:after/);
  // Readable 10px "+N more" / "Show less" controls; lanes past the third stay
  // hidden (not peeking through a fade) until the band expands.
  assert.match(scheduleViewSource, /\.prs-week-all-day-overflow\{[^}]*height:18px;[^}]*background:#fff;[^}]*font-size:10px/);
  assert.match(scheduleViewSource, /\.prs-week-all-day-overflow \.prs-week-all-day-overflow-less\{display:none\}/);
  assert.match(scheduleViewSource, /\.prs-all-day-grid\.week-overflow:not\(\.expanded\):not\(\.peeking\) \.prs-all-day-bar-top\.lane-overflow\{visibility:hidden\}/);
  assert.match(scheduleViewSource, /btn\.addEventListener\('pointerenter', previewOverflow, \{ signal:listenerSignal \}\)/);
  assert.match(scheduleViewSource, /const expanded = !band\.classList\.contains\('expanded'\) \|\| !btn\.classList\.contains\('is-controller'\)/);
  assert.match(scheduleViewSource, /transition:height 300ms cubic-bezier/);
  assert.doesNotMatch(scheduleViewSource, /\.prs-slot[^\n]*week-overflow/);
});

test('month view uses compact dates and three animated item lanes', () => {
  assert.match(scheduleViewSource, /\.prs-month-bar \.prs-work-chip\{height:24px;min-height:24px;/);
  assert.match(scheduleViewSource, /const MONTH_ITEM_TOP_PX = 23;/);
  assert.match(scheduleViewSource, /const MONTH_VISIBLE_ITEM_COUNT = 3;/);
  assert.match(scheduleViewSource, /\.prs-day\.today \.prs-day-num\{[^}]*min-width:18px;height:18px;/);
  assert.match(scheduleViewSource, /class="prs-month-item-viewport"/);
  assert.match(scheduleViewSource, /\.prs-month-item-viewport\{[^}]*height:calc\(100% - 22px\)/);
  assert.match(scheduleViewSource, /data-prs-month-overflow[^>]*data-prs-month-scroll=/);
  assert.match(scheduleViewSource, /overflow\.count === 1 \? 'item' : 'items'/);
  assert.match(scheduleViewSource, /btn\.addEventListener\('pointerenter'/);
  assert.match(scheduleViewSource, /week\.classList\.add\('expanded'\)/);
  assert.match(scheduleViewSource, /transition:transform var\(--prs-month-day-scroll-duration,220ms\) cubic-bezier/);
  assert.match(scheduleViewSource, /min-height \.3s cubic-bezier/);
});

test('month overflow controls scroll and expand only their own day without creating items', () => {
  assert.match(scheduleViewSource, /\.prs-month-overflow\{[^}]*justify-self:stretch;[^}]*width:calc\(100% - 8px\)/);
  assert.match(scheduleViewSource, /const dayItems = weekDays\.map\(\(\) => \[\]\);/);
  assert.match(scheduleViewSource, /class="prs-month-day-peek[^>]*data-prs-month-day-peek=/);
  assert.match(scheduleViewSource, /peek\.style\.setProperty\('--prs-month-day-scroll-y', `\$\{-scroll\}px`\);/);
  assert.doesNotMatch(scheduleViewSource, /week\.style\.setProperty\('--prs-month-scroll-y'/);
  assert.match(scheduleViewSource, /btn\.addEventListener\('pointerdown', \(event\) => \{[\s\S]*?event\.stopPropagation\(\);[\s\S]*?btn\.setPointerCapture\?\.\(event\.pointerId\);[\s\S]*?\}\);/);
  assert.match(scheduleViewSource, /event\.target\.closest\('\.prs-work-chip,\[data-prs-month-overflow\]'\)/);
  assert.match(scheduleViewSource, /event\.target\.closest\('\.prs-work-chip,\.prs-toolbar,\.prs-view-switch,\[data-prs-month-overflow\],\.prs-month-day-peek'\)/);
  assert.match(scheduleViewSource, /\.prs-work-chip:not\(\.prs-month-day-peek-chip\)/);
});

test('month hover overflow preserves lanes, continuation edges, and readable scroll timing', () => {
  assert.match(scheduleViewSource, /dayItems\[dayIndex\]\[laneIndex\] = \{/);
  assert.match(scheduleViewSource, /Array\.from\(\{ length:items\.length \}, \(_, laneIndex\) => items\[laneIndex\]\)/);
  assert.match(scheduleViewSource, /prs-month-day-peek-item is-gap/);
  assert.match(scheduleViewSource, /continues-from-previous-day[\s\S]*?continues-into-next-day/);
  assert.match(scheduleViewSource, /scrollSteps <= 4 \? 180 : Math\.min\(1800, 280 \+ \(scrollSteps - 4\) \* 180\)/);
  assert.match(scheduleViewSource, /peek\.style\.setProperty\('--prs-month-day-scroll-y', '0px'\);[\s\S]*?requestAnimationFrame\(\(\) => requestAnimationFrame/);
});

test('expanded month rows reconnect multi-day bars across the full week', () => {
  assert.match(scheduleViewSource, /\.prs-month-week\.expanded \.prs-month-item-viewport,\.prs-month-week\.collapsing \.prs-month-item-viewport\{height:calc\(100% - 22px\)\}/);
  assert.match(scheduleViewSource, /\.prs-month-week\.expanded \.prs-month-day-peek,\.prs-month-week\.collapsing \.prs-month-day-peek\{opacity:0;pointer-events:none\}/);
  assert.match(scheduleViewSource, /const expandedHeight = Math\.max\(124, trackHeight \+ 22\);/);
  assert.match(scheduleViewSource, /overflowByDay\.forEach\(\(overflow\) => \{ overflow\.expandedHeight = expandedHeight; \}\);/);
  const expansionSource = scheduleViewSource.slice(scheduleViewSource.indexOf("btn.addEventListener('click', (event) => {", scheduleViewSource.indexOf("container.querySelectorAll('[data-prs-month-overflow]')")), scheduleViewSource.indexOf('let drag = null;'));
  assert.doesNotMatch(expansionSource, /peek\?\.classList\.add\('active','is-controller'\)/);
});

test('month expansion is anchored and folds downward like a tray', () => {
  assert.match(scheduleViewSource, /transition:height \.3s cubic-bezier\(\.25,\.1,\.25,1\)/);
  assert.match(scheduleViewSource, /\.prs-month\{[^}]*overflow-anchor:none/);
  assert.match(scheduleViewSource, /\.prs-surface\{[^}]*overflow-anchor:none/);
  assert.match(scheduleViewSource, /\.prs-month-item-viewport\{[^}]*transition:height \.3s cubic-bezier\(\.25,\.1,\.25,1\)/);
  assert.match(scheduleViewSource, /const lockMonthWeekTrayRows = \(activeWeek = null\) => \{/);
  assert.match(scheduleViewSource, /const holdMonthWeekTrayAnchor = \(week, duration = 340\) => \{/);
  assert.match(scheduleViewSource, /surface\.scrollTop \+= delta/);
  assert.match(scheduleViewSource, /row\.__prsMonthTrayAnchorSurface\.scrollTop = row\.__prsMonthTrayAnchorScrollTop/);
  assert.match(scheduleViewSource, /week\.__prsMonthTrayHoverAnchor = \{[\s\S]*?top:week\.getBoundingClientRect\(\)\.top,[\s\S]*?scrollTop:surface\?\.scrollTop \|\| 0/);
  assert.match(scheduleViewSource, /const hoverAnchor = week\.__prsMonthTrayHoverAnchor;[\s\S]*?surface\.scrollTop = anchorScrollTop/);
  assert.match(scheduleViewSource, /row\.dataset\.prsMonthTrayBaseHeight = String\(Math\.max\(124, baseHeight\)\)/);
  assert.match(scheduleViewSource, /setMonthWeekTrayHeight\(row, measuredHeight\)/);
  assert.match(scheduleViewSource, /week\.classList\.add\('expanded'\)[\s\S]*?requestAnimationFrame\(\(\) => setMonthWeekTrayHeight\(week, expandedHeight\)\)/);
  assert.match(scheduleViewSource, /week\.classList\.add\('collapsing'\)[\s\S]*?requestAnimationFrame\(\(\) => setMonthWeekTrayHeight\(week, collapsedHeight\)\)/);
  assert.match(scheduleViewSource, /setTimeout\(\(\) => \{[\s\S]*?releaseMonthWeekTrayRows\(\);[\s\S]*?\}, 320\)/);
  assert.match(scheduleViewSource, /btn\.blur\(\);[\s\S]*?lockMonthWeekTrayRows\(week\);[\s\S]*?holdMonthWeekTrayAnchor\(week\);/);
});

test('month overflow copies preserve interactive assignment controls', () => {
  assert.match(scheduleViewSource, /chipClass:`prs-month-day-peek-chip[^`]*`[\s\S]*?showAssignee:true/);
  assert.match(scheduleViewSource, /\.prs-month-day-peek-item \[data-prs-assignee\]\{pointer-events:auto\}/);
  assert.match(scheduleViewSource, /querySelectorAll\('\.prs-month-day-peek-chip \[data-prs-assignee\]'\)/);
  assert.match(scheduleViewSource, /options\.onEventClick\?\.\(item, \{ element:assignee, action:'assignee' \}\)/);
});

test('assignment menus stay below scrolled month anchors without refreshing expanded rows', () => {
  assert.match(schedulingSource, /\.dash-assignee-popover\{[^}]*overflow-y:auto;[^}]*overscroll-behavior:contain/);
  assert.match(schedulingSource, /menu\.style\.top = `\$\{Math\.max\(8, rect\.bottom \+ 8\)\}px`/);
  assert.match(schedulingSource, /menu\.style\.maxHeight = `\$\{Math\.max\(72, window\.innerHeight - rect\.bottom - 16\)\}px`/);
  assert.match(schedulingSource, /function patchRenderedAssignment\(event\)/);
  const saveAssignmentBlock = schedulingSource.match(/async function saveAssignment\(event, resourceId = ''\)\{([\s\S]*?)\n  function closeAssignmentMenu/);
  assert.ok(saveAssignmentBlock, 'saveAssignment implementation should exist');
  assert.doesNotMatch(saveAssignmentBlock[1], /\brender\(\)/);
  assert.doesNotMatch(saveAssignmentBlock[1], /loadData\(/);
  assert.match(saveAssignmentBlock[1], /patchRenderedAssignment\(next\)/);
  assert.match(saveAssignmentBlock[1], /patchRenderedAssignment\(event\)/);
  assert.match(scheduleViewSource, /expandedMonthDates = new Set\(\(Array\.isArray\(options\.expandedMonthDates\)/);
  assert.match(scheduleViewSource, /options\.onMonthExpansionChange\?\.\(\[\.\.\.container\.querySelectorAll\('\[data-prs-month-overflow\]\.is-controller'\)\]/);
  assert.match(schedulingSource, /expandedMonthDates,\s*\n\s*onMonthExpansionChange\(nextDates\)\{ expandedMonthDates = Array\.isArray\(nextDates\) \? nextDates : \[\]; \}/);
});

test('month view renders only the week rows required by the selected month', () => {
  const context = { window:{}, console, Date, Math, Set, Map };
  vm.runInNewContext(scheduleViewSource, context);
  const rowCount = context.window.PlatformScheduleView.monthWeekRowCount;
  assert.equal(rowCount(new Date('2026-07-15T12:00:00')), 5, 'July should end on the fifth visible row');
  assert.equal(rowCount(new Date('2026-08-15T12:00:00')), 6, 'a month spanning six calendar weeks keeps its sixth row');
  assert.equal(rowCount(new Date('2026-02-15T12:00:00')), 4, 'a four-week February does not render a fifth row');
  assert.match(scheduleViewSource, /const weekCount = monthWeekRowCount\(month\);/);
  assert.match(scheduleViewSource, /length: weekCount \* 7/);
});

test('crew row drops save assignments immediately', () => {
  assert.match(projectScheduleSource, /return resource\.subject_type === 'organization_user' \|\| !normalizedScopeId \|\| !ids\.length \|\| ids\.includes\(normalizedScopeId\);/);
  assert.match(projectScheduleSource, /async function commitWorkScheduleRange\(event = \{\}, range = \{\}(?:, options = \{\})?\)/);
  assert.match(projectScheduleSource, /Scheduling\.updateProjectEventRange\(source, \{ \.\.\.range, \.\.\.assignment \}\)/);
  assert.match(projectScheduleSource, /upsertLocalProjectEvent\(next\);[\s\S]*?saveProjectEventQuiet\(next/);
  assert.match(projectScheduleSource, /const routingEventRangeChange = \(event, range\) => \{[\s\S]*?return commitWorkScheduleRange\(event, range\);/);
  assert.match(projectScheduleSource, /onEventRangeChange: routingEventRangeChange/);
  assert.doesNotMatch(projectScheduleSource, /That \$\{workResourceLabel\(\)\} does not declare capability for this scope/);
});

test('delivery entries use compact titles and no redundant colored bar', () => {
  assert.match(schedulingSource, /function materialDeliveryTitle\(event = \{\}\)/);
  assert.match(schedulingSource, /<span class="dash-appt-kind"> — delivery<\/span>/);
  assert.match(scheduleViewSource, /materialDelivery \? materialDeliveryTitle\(item\)/);
  assert.doesNotMatch(scheduleViewSource, /prs-material-accent/);
  assert.doesNotMatch(scheduleViewSource, /prs-all-day-material-marker b/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.material-delivery\{[^}]*border-left-width:1px/);
  assert.match(scheduleViewSource, /const assigneeHtml = !preview && !materialDelivery && showAssignee/);
  assert.match(scheduleViewSource, /<span class="prs-chip-bottom"><span class="\$\{projectTitle \? 'prs-project-title' : 'prs-time'\}">\$\{esc\(bottomLabel\)\}<\/span>\$\{lockControl\}<\/span>/);
  assert.match(scheduleViewSource, /\.prs-event-lock\{position:static;[^}]*width:14px;height:14px;[^}]*box-shadow:none/);
  assert.doesNotMatch(scheduleViewSource, /\.prs-work-chip\.has-lock-control\{padding-right:40px\}/);
  assert.match(schedulingSource, /function assignmentResourcesForEvent\(event\)\{\s*if \(isMaterialEvent\(event\)\) return \[\];/);
  assert.match(schedulingSource, /if \(!event\?\.id \|\| isMaterialEvent\(event\)\) return;/);
  assert.match(schedulingSource, /const materialNotOrdered = isMaterialEvent\(draft\) && !materialEventIsOrdered\(draft\);/);
  assert.match(schedulingSource, /materialNotOrdered \? '<span class="dash-event-status-pill">Not ordered yet<\/span>' : ''/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.material-delivery\.material-unordered\{border-style:dotted;border-width:2px\}/);
});

test('calendar chips render event title, with a caller-supplied secondary line taking precedence', () => {
  assert.match(scheduleViewSource, /const projectTitle = clean\(item\.project_title \|\| item\.project_name/);
  assert.match(scheduleViewSource, /const title = esc\(titleWithoutProject\(item\)/);
  // secondary_label lets templated-title events (customer name as the title)
  // show the address underneath; without it the project title remains.
  assert.match(scheduleViewSource, /const bottomLabel = showSecondary \? \(clean\(item\.secondary_label\) \|\| projectTitle \|\|/);
  assert.doesNotMatch(scheduleViewSource, /const bottomLabel = showSecondary \? \(address \|\|/);
  assert.match(schedulingSource, /function decorateMaterialEvent\(event = \{\}\)[\s\S]*?project_title: projectTitle\(project, event\)/);
});

test('customer rescheduling is feature gated and uses the canonical live-slot workflow', () => {
  assert.match(capabilityDefsSource, /key: "scheduling\.customer_rescheduling"/);
  assert.match(capabilityDefsSource, /key: "scheduling\.automated_rescheduling"/);
  assert.match(capabilityDefsSource, /key: "scheduling\.resource_availability"/);
  assert.match(schedulingSource, /data-event-self-schedule/);
  assert.match(schedulingSource, /Customer can reschedule/);
  assert.match(companySettingsSource, /Customers can reschedule online/);
  assert.match(companySettingsSource, /data-scope-scheduling-enabled/);
  assert.match(customerPortalSource, /function openReschedule\(eventId\)/);
  assert.match(customerPortalSource, /publicAppointmentAvailability/);
  assert.match(customerPortalSource, /publicHoldAppointment/);
  assert.match(customerPortalSource, /publicCommitAppointment/);
  assert.match(customerPortalSource, /publicCancelAppointmentRequest/);
  assert.match(customerPortalSource, /data-reschedule-cancel/);
  assert.match(customerPortalSource, /const portalCanReschedule = portalScheduling\.enabled === true && portalScheduling\.reschedule === true/);
  assert.match(customerPortalSource, /const headerAction = reschedulePending && portalCanReschedule/);
  assert.match(customerPortalSource, /settings: active\.settings && typeof active\.settings === 'object' \? active\.settings : \(payload\.settings \|\| \{\}\)/);
  assert.match(customerPortalSource, /status\.label !== 'Scheduled'/);
  assert.match(customerPortalCss, /\.cp-reschedule-modal/);
  assert.match(customerPortalSource, /cp-reschedule-calendar/);
  assert.match(customerPortalSource, /data-reschedule-date/);
  assert.match(customerPortalSource, /data-reschedule-confirm/);
  assert.match(customerPortalSource, /function selectRescheduleSlot\(button\)/);
  assert.match(customerPortalSource, /async function confirmRescheduleSlot\(\)/);
  assert.match(customerPortalSource, /aria-pressed="\$\{isSelected \? 'true' : 'false'\}"/);
  const slotSelection = customerPortalSource.match(/function selectRescheduleSlot\(button\)\{([\s\S]*?)\n  \}\n  async function confirmRescheduleSlot/);
  assert.ok(slotSelection, 'time selection should be separate from confirmation');
  assert.doesNotMatch(slotSelection[1], /publicHoldAppointment|publicCommitAppointment/);
  assert.match(customerPortalSource, /async function confirmRescheduleSlot\(\)\{[\s\S]*?publicHoldAppointment[\s\S]*?publicCommitAppointment/);
  assert.match(customerPortalSource, /PlatformLanguage\?\.htmlText\("customer-portal",[^\n]+"Reschedule"/);
  assert.match(customerPortalCss, /\.cp-reschedule-picker\{display:grid;grid-template-columns:/);
  assert.match(customerPortalCss, /\.cp-reschedule-foot>button/);
  assert.match(customerPortalCss, /\.cp-reschedule-slots button\.selected/);
  assert.match(companySettingsSource, /data-scope-scheduling-field="reschedule_approval"/);
  assert.match(companySettingsSource, /data-scope-scheduling-field="reschedule_review_todo"/);
  assert.match(schedulingSource, /data-event-reschedule-review="approved"/);
  assert.match(schedulingSource, /reviewReschedule/);
  assert.match(platformApiSource, /customer-portals\/:portalUuid\/appointments\/:eventId\/availability/);
  assert.match(platformApiSource, /customer-portals\/:portalUuid\/appointments\/:eventId\/holds\/:holdId\/commit/);
  assert.match(platformApiSource, /customer-portals\/:portalUuid\/appointments\/:eventId\/reschedule-request\/cancel/);
  assert.match(platformApiSource, /companyCustomerSchedulingEnabled && portalCustomerSchedulingEnabled/);
  assert.match(platformApiSource, /settings: publicPortalSettings\(settings\)/);
});

test('short mobile week events keep their title space unless they show a confirmation control', () => {
  // Timed drafts carry the confirm control as a round badge in the column's
  // right gutter (it used to sit inside the chip, over the title).
  assert.match(scheduleViewSource, /\.prs-work-chip\.timed\.has-confirm\{overflow:visible\}/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.timed\.has-confirm \.prs-confirm\{top:3px;right:-13px;bottom:auto;width:20px;height:20px/);
  assert.doesNotMatch(scheduleViewSource, /\.prs-work-chip\.timed\.has-confirm\{padding-right:9px;padding-bottom:34px\}/);
  assert.doesNotMatch(scheduleViewSource, /\.prs-work-chip\.timed\.compact-confirm\{padding-right:/);
  assert.match(scheduleViewSource, /\.prs-wrap\.mobile-layout \.prs-slot \.prs-work-chip\[data-prs-mode="week"\]\{left:1px;right:1px;border-left-width:2px;border-radius:6px;font-size:7px/);
  assert.match(scheduleViewSource, /\.prs-work-chip\[data-prs-mode="week"\]:not\(\.has-confirm\)\{padding:3px 2px\}/);
  assert.match(scheduleViewSource, /\.prs-work-chip\[data-prs-mode="week"\] \.prs-title-text\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;/);
});

test('waiting production events render their project title instead of the address', () => {
  // Waiting work (bundles, including lone deliveries) renders through eventPile;
  // the unused eventTile/materialTile markup was removed.
  // GP-516: the project heads its pile; the item reads without the project's name.
  assert.match(schedulingSource, /const projectLine = \(project, event, missingAddress\) => `<span class="dash-wait-sub">\$\{missingAddress \? missingAddressLabel\(\) : escapeHtml\(projectTitle\(project, event\)\)\}<\/span>`;/);
  assert.match(schedulingSource, /const eventPile = \(group\) => \{[\s\S]*?\$\{projectLine\(project, primary, missingAddress\)\}/);
});

const roofingFamily = (spanRange = {}) => {
  const span = { id:'span', project_id:'project_1', scope_piece_id:'piece_1', kind:'schedule_group', title:'Roof Installation', all_day:true, ...spanRange };
  const work = { id:'work', project_id:'project_1', kind:'project_work', title:'Roofing Labor', parent_event_id:'span', placement:{ anchor:'span' }, resource_refs:[{ kind:'resource_group', id:'crew_1', name:'North team' }] };
  const dryIn = { id:'dry', project_id:'project_1', kind:'material_delivery', title:'Dry-In', parent_event_id:'span', placement:{ anchor:'start', offset:{ value:-1, unit:'business_day' }, duration:{ value:1, unit:'day' }, all_day:true } };
  const shingle = { id:'shingle', project_id:'project_1', kind:'material_delivery', title:'Shingle', parent_event_id:'span', placement:{ anchor:'start', offset:{ unit:'day', expression:{ operator:'floor', operands:[{ operator:'divide', left:{ operator:'subtract', left:{ ref:'parent.duration.days' }, right:1 }, right:2 }] }, adjust:{ calendar:'business_day', direction:'previous' } }, duration:{ value:1, unit:'day' }, all_day:true } };
  const lift = { id:'lift', project_id:'project_1', kind:'equipment', title:'Boom lift', parent_event_id:'work', locked:true, placement:{ anchor:'span' }, start_at:new Date('2026-07-01T00:00:00').toISOString(), end_at:new Date('2026-07-02T00:00:00').toISOString(), resource_refs:[{ kind:'equipment_type', id:'lift', quantity:2 }] };
  return { span, work, dryIn, shingle, lift };
};
const isoRange = (start, end) => ({ start_at:new Date(start).toISOString(), end_at:new Date(end).toISOString() });

test('a span places its children from their stored placement', () => {
  const context = { window:{ PlatformAPI:{} }, console, Date, Math, Set, Map };
  vm.runInNewContext(platformSchedulingSource, context);
  const Scheduling = context.window.PlatformScheduling;
  for (const removed of ['interpretScheduleBundle', 'scheduleRuleForEvent', 'scheduleBundleDescriptor', 'scheduleBundleReschedulePolicy', 'eventIsGroup', 'groupRollupRange', 'applyGroupRollups', 'groupMoveDrafts', 'eventEquipmentRefs', 'shiftEquipmentWindows']) {
    assert.equal(typeof Scheduling[removed], 'undefined', `${removed} is not part of the scheduling library`);
  }
  const family = roofingFamily(isoRange('2026-07-20T00:00:00', '2026-07-24T00:00:00'));
  assert.equal(Scheduling.eventIsSpan(family.span), true);
  assert.equal(Scheduling.eventIsSpan({ id:'old', is_schedule_group:true, schedule_rollup:'children' }), false, 'a span is an event of kind schedule_group and nothing else');
  assert.equal(Scheduling.createScheduleGroupEvent({ title:'Roof Installation' }).kind, 'schedule_group');
  assert.deepEqual(Array.from(Scheduling.eventDescendants(Object.values(family), 'span'), (event) => event.id).sort(), ['dry', 'lift', 'shingle', 'work']);
  const placed = Scheduling.placeChildren(Object.values(family), 'span');
  const byId = new Map(placed.updated.map((event) => [event.id, event]));
  assert.deepEqual(Array.from(byId.keys()).sort(), ['dry', 'shingle', 'work']);
  assert.equal(byId.get('work').start_at, family.span.start_at, 'a span-anchored child covers the whole parent');
  assert.equal(byId.get('work').end_at, family.span.end_at);
  assert.equal(new Date(byId.get('dry').start_at).getDay(), 5, 'Monday work places dry-in on the preceding Friday');
  assert.equal(new Date(byId.get('shingle').start_at).getTime() - new Date(family.span.start_at).getTime(), 86400000, 'four-day work places shingles on project day two');
  assert.deepEqual(Array.from(placed.blocked, (event) => event.id), ['lift'], 'a locked child does not move and is reported');
  const weekend = roofingFamily(isoRange('2026-07-17T00:00:00', '2026-07-20T00:00:00'));
  const weekendShingle = Scheduling.placeChildren(Object.values(weekend), 'span').updated.find((event) => event.id === 'shingle');
  assert.equal(new Date(weekendShingle.start_at).getDay(), 5, 'a calculated Saturday shingle date moves back to Friday');
  const measured = Scheduling.evaluatePlacement(
    { anchor:'start', offset:{ unit:'day', expression:{ operator:'ceil', operands:[{ operator:'divide', left:{ ref:'measurements.roofSquares' }, right:20 }] } } },
    { start:new Date('2026-07-20T00:00:00'), end:new Date('2026-07-24T00:00:00') }, {}, { measurements:{ roofSquares:61 } });
  assert.equal(measured.start.getTime(), new Date('2026-07-24T00:00:00').getTime(), 'placement expressions read measurements');
  assert.deepEqual(
    JSON.parse(JSON.stringify(Scheduling.manualPlacement({ start:new Date('2026-07-21T00:00:00'), end:new Date('2026-07-22T00:00:00'), all_day:true }, { start:new Date('2026-07-20T00:00:00'), end:new Date('2026-07-24T00:00:00') }))),
    { anchor:'start', offset:{ value:1, unit:'day' }, duration:{ value:1, unit:'day' }, all_day:true, manual:true });
  assert.match(platformApiSource, /import \{[^}]*placeChildren[^}]*\} from "\.\.\/scheduling\/placement\.js";/);
  assert.match(platformApiSource, /placeChildren\(events, cleanText\(event\.id\), placementContext\)/);
  assert.match(platformApiSource, /related_events: relatedEvents,\s*blocked_children: blockedChildren,\s*assignee_conflicts: assigneeConflicts,/);
});

test('moving a span previews its children without making them drafts to save', () => {
  const context = { window:{ PlatformAPI:{} }, console, Date, Math, Set, Map };
  vm.runInNewContext(platformSchedulingSource, context);
  const Scheduling = context.window.PlatformScheduling;
  const family = roofingFamily(isoRange('2026-07-13T00:00:00', '2026-07-17T00:00:00'));
  const impact = Scheduling.relatedScheduleRescheduleImpact(family.span, Object.values(family), {
    start:new Date('2026-07-20T00:00:00'),
    end:new Date('2026-07-24T00:00:00')
  }, { id:'project_1' });
  assert.deepEqual(Array.from(impact.children, (draft) => draft.id).sort(), ['dry', 'shingle', 'work']);
  assert.ok(impact.children.every((draft) => draft.__placed_child === true), 'children are previews: the server re-places them when the parent is saved');
  assert.deepEqual(Array.from(impact.dependents, (draft) => draft.id), []);
  assert.deepEqual(Array.from(impact.blocked, (entry) => [entry.event.id, entry.direction]), [['lift', 'child']]);
  const dry = impact.children.find((draft) => draft.id === 'dry');
  const shingle = impact.children.find((draft) => draft.id === 'shingle');
  assert.equal(new Date(dry.start_at).getDay(), 5, 'dry-in follows its previous-business-day placement');
  assert.equal(new Date(shingle.start_at).getTime(), new Date('2026-07-21T00:00:00').getTime(), 'placement formulas use the dragged four-day duration');
});

test('calendar drops immediately reflow and relationship prompts use the shared three-choice dialog', () => {
  assert.match(schedulingSource, /const relationshipChoice = relatedDrafts\.length \? await chooseRelationshipReschedule/);
  assert.match(schedulingSource, /if \(relationshipChoice === 'cancel'[\s\S]*?refreshActiveScheduleSurface\(\);[\s\S]*?return;/);
  assert.match(schedulingSource, /events = visibleEvents\(\);\s*refreshActiveScheduleSurface\(\);\s*try \{/);
  assert.match(schedulingSource, /\{ value:'cancel', label:'Cancel' \}[\s\S]*?\{ value:'no', label:'No' \}[\s\S]*?\{ value:'yes', label:'Yes', primary:true \}/);
  assert.match(platformUiSource, /function chooseUi\(message, choices = \[\], options = \{\}\)/);
  assert.match(portalCoreSource, /choose: \(\.\.\.args\) => window\.PlatformUI\?\.choose/);
  assert.doesNotMatch(scopePresetsSource, /"reschedule":\{"cascade":|"relative_start":|"default_duration":/);
  assert.match(scopePresetsSource, /"placement":\{"anchor":"start","offset":\{"value":-1,"unit":"business_day"\},"duration":\{"value":1,"unit":"day"\},"all_day":true\}/);
  assert.match(scopePresetsSource, /"placement":\{"anchor":"span"\}/);
  // The library entry's revision replaces the old per-preset revision numbers.
  assert.doesNotMatch(scopePresetsSource, /"preset_revision"/);
  assert.ok(scopeLibraryEntries.find((entry) => entry.id === 'roof_replacement')?.revision >= 1);
});

test('bundle preview lanes fill gaps and push down only conflicting calendar bars', () => {
  const context = { window:{}, console, Date, Math, Set, Map };
  vm.runInNewContext(scheduleViewSource, context);
  const pack = context.window.PlatformScheduleView.packPreviewLaneSegments;
  const packed = pack([
    { id:'primary', rowKey:'week', startCol:5, endCol:6 },
    { id:'previous-day', rowKey:'week', startCol:4, endCol:5 },
    { id:'same-day-delivery', rowKey:'week', startCol:5, endCol:6 }
  ], [
    { id:'existing-lane-one', rowKey:'week', startCol:3, endCol:7, originalLane:1 },
    { id:'existing-open-top', rowKey:'week', startCol:2, endCol:3, originalLane:1 }
  ]);
  assert.deepEqual(Array.from(packed.previews, (entry) => [entry.id, entry.lane]), [
    ['primary', 0],
    ['previous-day', 0],
    ['same-day-delivery', 1]
  ]);
  assert.equal(packed.existing.find((entry) => entry.id === 'existing-lane-one').lane, 2, 'the conflicting second-lane bar moves below both same-day previews');
  assert.equal(packed.existing.find((entry) => entry.id === 'existing-open-top').lane, 1, 'a non-conflicting second-lane bar keeps its continuity');
  const prioritize = context.window.PlatformScheduleView.prioritizePrimaryPlacementDraft;
  const primary = { id:'work', start:new Date('2026-07-16'), end:new Date('2026-07-17') };
  const delivery = { id:'delivery', start:new Date('2026-07-15'), end:new Date('2026-07-16') };
  assert.deepEqual(Array.from(prioritize(primary, [delivery]), (entry) => entry.id), ['work', 'delivery'], 'primary work is restored when derived previews omit it');
  assert.deepEqual(Array.from(prioritize(primary, [delivery, primary]), (entry) => entry.id), ['work', 'delivery'], 'primary work is always rendered first');
});

test('global scheduling renders grouped bundles with click placement and derived previews', () => {
  assert.match(schedulingSource, /function scheduleBundleGroups\(rows = \[\]\)/);
  assert.match(schedulingSource, /data-production-bundle-primary=/);
  assert.match(schedulingSource, /data-production-bundle-child=/);
  assert.match(schedulingSource, /placementMode: clickPlacement \? 'click' : 'drag'/);
  assert.match(schedulingSource, /derivePlacementDrafts\(primaryDraft\)/);
  assert.match(schedulingSource, /confirmProductionBundleDraft\(next\)/);
  assert.match(scheduleViewSource, /function renderClickPlacementPreview|const renderClickPlacementPreview/);
  assert.match(scheduleViewSource, /options\.onPlacementCancel\?\.\(\)/);
  assert.match(scheduleViewSource, /layoutClickPlacementPreviews/);
  assert.match(scheduleViewSource, /--prs-preview-color/);
  // Placement previews look like the item being placed (dashed outline),
  // not a hatched "PREVIEW" block.
  assert.doesNotMatch(scheduleViewSource, /content:"PREVIEW"/);
  assert.match(scheduleViewSource, /\.prs-work-chip\.preview\{--prs-preview-color:var\(--primary,#d93025\);border-style:dashed;outline:2px dashed/);
  assert.match(scheduleViewSource, /repeating-linear-gradient\(135deg/);
  assert.match(scheduleViewSource, /function prioritizePrimaryPlacementDraft/);
  assert.match(scheduleViewSource, /if \(primaryIndex < 0 && primary\?\.start && primary\?\.end\) drafts\.unshift\(primary\)/);
  assert.match(scheduleViewSource, /__previewPrimary:index === 0/);
});

test('click placement resolves the underlying calendar cell through existing events', () => {
  assert.match(scheduleViewSource, /const placementChromeTarget = \(target\) => target\?\.closest\?\.\('\.prs-toolbar/);
  assert.match(scheduleViewSource, /const renderClickPlacementPreview = \(event\) => \{[\s\S]*?if \(!clickPlacement \|\| drag \|\| placementDraw\?\.drawing \|\| placementChromeTarget\(event\.target\)\) return;[\s\S]*?const range = rangeFromPointer\(event\)/);
  assert.doesNotMatch(scheduleViewSource, /renderClickPlacementPreview = \(event\) => \{[\s\S]{0,220}?closest\?\.\('\.prs-work-chip/);
  assert.match(scheduleViewSource, /if \(clickPlacement\) \{[\s\S]*?container\.addEventListener\('click', \(event\) => \{[\s\S]*?event\.stopPropagation\(\);[\s\S]*?\}, true\);/);
  assert.match(scheduleViewSource, /if \(allowEventDrag\) chip\.addEventListener\('pointerdown', \(event\) => \{\s*if \(clickPlacement\) return;/);
});

test('equipment scheduling is parent-app gated and equipment is held for its whole event', () => {
  assert.match(schedulingSource, /has\('apps', 'equipment'\) === true && has\('equipment', 'scheduling'\) === true/);
  assert.match(projectScheduleSource, /has\('apps', 'equipment'\) === true && has\('equipment', 'scheduling'\) === true/);
  const context = { window:{ PlatformAPI:{} }, console, Date, Math, Set, Map };
  vm.runInNewContext(platformSchedulingSource, context);
  const equipment = context.window.PlatformScheduling.eventEquipment({ resource_refs:[
    { kind:'resource_group', id:'crew_1', unit_id:'unit_2' },
    { kind:'equipment_unit', id:'truck_1', start_at:'2026-07-20T12:00:00.000Z', end_at:'2026-07-20T16:00:00.000Z' },
    { kind:'equipment_type', id:'lift', quantity:2 }
  ] });
  assert.deepEqual(Array.from(equipment, (ref) => ({ ...ref })), [
    { kind:'equipment_unit', id:'truck_1', name:'', role:'equipment' },
    { kind:'equipment_type', id:'lift', name:'', role:'equipment', quantity:2 }
  ], 'a resource carries no dates of its own');
  assert.doesNotMatch(platformApiSource, /start_at: startAt/);
});

test('schedule chips flag unmet people, crew, and equipment requirements', () => {
  const context = { window:{ PlatformAPI:{} }, console, Date, Math, Set, Map };
  vm.runInNewContext(platformSchedulingSource, context);
  const Scheduling = context.window.PlatformScheduling;
  assert.equal(Scheduling.eventRequirementWarnings({ event_type_default_id:'sales_appointment' })[0].code, 'salesperson_unassigned');
  assert.equal(Scheduling.eventRequirementWarnings({ event_type_default_id:'project_work' })[0].code, 'crew_unassigned');
  assert.equal(Scheduling.eventRequirementWarnings({ event_type_default_id:'project_work', work_resource_ref:{ kind:'resource_group', id:'crew_1' }, assigned_crew_id:'crew_1' })[0].code, 'crew_unassigned', 'only resource_refs names an assignee');
  const warnings = Scheduling.eventRequirementWarnings({
    event_type_default_id:'project_work',
    resource_requirements:[{ equipment_type_id:'dump_truck', label:'Dump truck', quantity:2 }],
    resource_refs:[{ kind:'resource_group', id:'crew_1' }, { kind:'equipment_unit', id:'truck_1' }]
  }, { equipmentUnits:[{ id:'truck_1', type_id:'dump_truck' }] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].label, 'Dump truck: 1 of 2 assigned');
  assert.match(scheduleViewSource, /prs-requirement-warning/);
  assert.match(schedulingSource, /dash-event-requirement-alert/);
});

test('production routing exposes compact crew vehicle lanes and a draggable vehicle bank', () => {
  assert.match(schedulingSource, /data-routing-vehicles/);
  assert.match(schedulingSource, /data-vehicle-bank-unit/);
  assert.match(schedulingSource, /vehicleLanes\.map\(\(lane\) => lane\.id\)/);
  assert.match(schedulingSource, /kind:'equipment_booking'/);
  assert.match(schedulingSource, /persistFloatingEvent\(booking\)/);
});

// FM-437: on a phone a delivery reads as part of its job in the strip above the
// calendar, is dragged onto a day, and the delivery tour (config library) shows how.
test('the work strip groups each job with its deliveries as sub items', () => {
  const start = projectScheduleSource.indexOf('\n  function scheduleWaitingFamilies(){');
  assert.ok(start >= 0, 'scheduleWaitingFamilies');
  const source = projectScheduleSource.slice(start, projectScheduleSource.indexOf('\n  }\n', start) + 4);
  const items = [
    { id:'job' }, { id:'delivery', parent_event_id:'job' }, { id:'crew', parent_event_id:'job' }, { id:'hold', parent_event_id:'crew' },
    { id:'loose' }, { id:'orphan', parent_event_id:'gone' }
  ];
  const context = { window:{ PlatformScheduling:{ eventParentId:(event) => event.parent_event_id || '' } }, scheduleWaitingItems:() => items };
  const families = vm.runInNewContext(`${source}; scheduleWaitingFamilies()`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(families.map(({ event, children }) => [event.id, children.map((child) => child.id)]))), [
    ['job', ['delivery', 'crew', 'hold']],
    ['loose', []],
    ['orphan', []]
  ]);
  assert.match(projectScheduleSource, /class="r-schedule-waiting-family" role="group" data-schedule-waiting-family=/);
  assert.match(projectScheduleSource, /\$\{parent \? ' is-child' : ''\}\$\{daysPill \? ' has-days' : ''\}" data-schedule-waiting="\$\{escapeHtml\(id\)\}" data-schedule-waiting-kind="\$\{kind\}"/);
  assert.match(projectScheduleSource, /<span class="r-schedule-waiting-branch" aria-hidden="true"><\/span>/);
});

test('a strip item is dragged onto a day and lands on the day shown as the drop', () => {
  // GP-479: a swipe along the column scrolls it; a pull out of it, toward the calendar, drags. The phone's sheet only chooses.
  assert.match(projectScheduleSource, /:is\(\.r-schedule-place,\.r-schedule-place-sheet\) \.r-schedule-waiting-item\{[^}]*touch-action:pan-y\}/);
  assert.match(projectScheduleSource, /if \(drag\.touch && Math\.abs\(dy\) > 10 && Math\.abs\(dy\) > Math\.abs\(dx\)\) return finish\(null\);/);
  assert.match(projectScheduleSource, /if \(down\.pointerType !== 'mouse' && button\.closest\('\.r-schedule-place-sheet'\)\) return;/);
  // What is dragged is what choosing it places: the job when it is not on the calendar yet.
  assert.match(projectScheduleSource, /const target = schedulePlacementTarget\(requested\);\n      const drag = \{ id:String\(target\?\.id \|\| id\)/);
  // The highlighted day, never one scrolled under the finger after it.
  assert.match(projectScheduleSource, /const day = event \? scheduleWaitingDropDate\(drag\.key\) : null;\n        if \(day\) placeScheduleWaitingItemOnDay\(drag\.id, day\);/);
  // Placed through the same save as choosing the item and then a day (past days ask, linked items follow).
  const place = projectScheduleSource.slice(projectScheduleSource.indexOf('  async function placeScheduleWaitingItemOnDay('), projectScheduleSource.indexOf('  let scheduleDeliveryTourAsked'));
  assert.match(place, /confirmDiscardPlacementDraft\(id\)/);
  assert.match(place, /__schedule_natural_range:true \}\);\n    if \(materialScheduleDraft\?\.start\) await saveMaterialScheduleDraft\(materialScheduleDraft\);/);
  // The ghost sits above the project window (z-index 2147483200).
  assert.match(projectScheduleSource, /\.r-schedule-drag-ghost\{position:fixed;left:0;top:0;z-index:2147483400;/);
  assert.match(appsManifestSource, /versionedBundle\('project-schedule\/panel\.js', '20261113-delivery-drag'\)/);
});

test('phones are offered the delivery tour, a config library definition the strip anchors', async () => {
  const entry = JSON.parse(await readFile(path.join(publicRoot, 'v1', 'config-library', 'snapshot', 'guided_experience', 'project_schedule.delivery_tutorial.json'), 'utf8')).data;
  assert.equal(entry.kind, 'overlay');
  assert.equal(entry.scope, 'person');
  assert.equal(entry.tab, 'project.schedule');
  assert.deepEqual(entry.triggers, [{ kind:'manual' }]);
  const selectors = entry.steps.flatMap((step) => [...(step.targets || []), ...(step.cases || []).flatMap((entry) => entry.targets)]);
  assert.ok(selectors.length >= 3);
  for (const selector of selectors) {
    for (const hook of selector.match(/r-schedule-[a-z-]+|data-schedule-[a-z-]+/g) || []) assert.ok(projectScheduleSource.includes(hook), `${hook} is drawn by the panel`);
  }
  const offer = projectScheduleSource.slice(projectScheduleSource.indexOf('  function offerScheduleDeliveryTour('), projectScheduleSource.indexOf('  function scheduleDayStart('));
  assert.match(offer, /if \(!scheduleTouchLayout\(\) \|\| window\.matchMedia\?\.\('\(max-width:720px\)'\)\.matches !== true\) return;/);
  assert.match(offer, /\.r-schedule-waiting-item\.is-child\[data-schedule-waiting-kind="delivery"\]/);
  assert.match(offer, /window\.FirstMateGuides\.play\('project_schedule\.delivery_tutorial'\)/);
});

test('a touch scroll of the calendar keeps its momentum after the finger lifts', () => {
  // The surface is touch-action:none and scrolled by hand, so the glide is ours (FM-438).
  assert.match(scheduleViewSource, /\.prs-wrap\.mobile-layout \.prs-surface\{[^}]*touch-action:none/);
  const finish = scheduleViewSource.slice(scheduleViewSource.indexOf('    const finishTouchGesture = (event) =>'), scheduleViewSource.indexOf('    const pointRange = (target'));
  assert.match(finish, /if \(gesture\.intent === 'scroll' && !drag\) \{\n        startTouchGlide\(touchVelocity\(gesture\)\);/);
  // A finger that stopped before lifting does not glide; the next touch stops it and is not a tap.
  assert.match(scheduleViewSource, /if \(now - last\.t > TOUCH_GLIDE_SAMPLE_MS \/ 2\) return 0;/);
  assert.match(scheduleViewSource, /const beginTouchGesture = \(event\) => \{\n      if \(!touchSwipeNavigation \|\| event\.pointerType !== 'touch'\) return;\n      const stoppedGlide = stopTouchGlide\(\);/);
  assert.match(finish, /if \(gesture\.stoppedGlide && !gesture\.intent && !drag\) suppressTouchGestureClickUntil = Date\.now\(\) \+ 350;/);
  // The month view remembers a position the glide reached as the person's own.
  assert.match(scheduleViewSource, /scroller\.dispatchEvent\(new CustomEvent\('prs-touch-glide'\)\);/);
  assert.match(projectScheduleSource, /\['wheel', 'touchmove', 'prs-touch-glide', 'keydown', 'pointerdown'\]\.forEach\(\(type\) => surface\.addEventListener\(type, markUserScroll/);
});

test('scheduling actions are drawn and felt before their save answers, and put back when it fails', () => {
  // FM-454: render first, then save; a failed or refused save rolls the calendar back.
  const body = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const before = (text, first, second, label) => {
    const a = text.indexOf(first), b = text.indexOf(second);
    assert.ok(a >= 0 && b > a, label);
  };
  const place = body(projectScheduleSource, '  async function saveMaterialScheduleDraft(', '  /* ── Placement (Sales + New');
  before(place, 'upsertLocalProjectEvent(updated);', 'await saveProjectEventQuiet(updated', 'a strip drop or ✓ draws the item before saving');
  before(place, 'scheduleHaptic();', 'await saveProjectEventQuiet(updated', 'and ticks before saving');
  assert.match(place, /showRelatedChangesLocally\(related, \{ children:true \}\)/);
  assert.match(place, /restoreLocalProjectEvent\(source\);/);
  const lock = body(projectScheduleSource, '  async function toggleMaterialScheduleLock(', '  async function toggleWorkScheduleLock(');
  before(lock, 'upsertLocalProjectEvent(next);', 'await saveProjectEventQuiet(next', 'a delivery lock tap shows at once');
  before(lock, 'scheduleHaptic();', 'await saveProjectEventQuiet(next', 'and ticks at once');
  assert.match(lock, /restoreLocalProjectEvent\(source\);/);
  const work = body(projectScheduleSource, '  async function saveWorkScheduleDraft(', '  function cancelWorkDraft(');
  before(work, 'upsertLocalProjectEvent(event);', 'await saveProjectEventQuiet(event', 'a work draft ✓ draws the work before saving');
  // The strip drag previews the item and its children on the hovered day.
  assert.match(projectScheduleSource, /previewScheduleWaitingDrop\(drag\.id, day\);/);
  assert.match(projectScheduleSource, /window\.PlatformScheduleView\.previewPlacement\(calendar, drafts\);/);
  assert.match(projectScheduleSource, /relatedDragPreview\(item, range\)\{/);
  // The global Scheduling app: single items, deliveries and appointments are shown before the save.
  for (const [name, saveCall] of [['confirmProductionDraftNow', 'projectEventSavePayload(event)'], ['confirmMaterialDraftNow', 'projectEventSavePayload(next)'], ['confirmDashboardDraftNow', 'projectEventSavePayload(event)']]) {
    const fn = body(schedulingSource, `  async function ${name}(`, '\n  }\n');
    before(fn, 'showPlacementLocally(project', saveCall, `${name} draws before saving`);
    assert.match(fn, /shownPlacement\.putBack\(\);/, `${name} puts the calendar back when the save fails`);
  }
  const shown = body(schedulingSource, '  function showPlacementLocally(', '  function scheduleHaptic(');
  assert.match(shown, /clearPlacementSelection\(\);\n    releasePlacementSave\(\);\n    render\(\);\n    scheduleHaptic\(\);/);
  // The shared view ticks on a drop with the item already drawn where it landed.
  assert.match(scheduleViewSource, /upsertCalendarItem\(updatedItem, monthMarginTop \? \{ monthMarginTop \} : \{\}\);\n        applyTouchSelection\(\);\n[^\n]*\n[^\n]*\n        dropHaptic\(\);\n        options\.onEventRangeChange\?\.\(updatedItem, payload\);/);
});

test('the project schedule shows its surface switcher only when there is another surface to switch to (FM-618)', () => {
  assert.match(projectScheduleSource, /projectRoutingViewEnabled\(\) \|\| surfaceActive\('scheduling'\) \? \[\['scheduling', routingLabel\]\] : \[\]/);
  assert.match(projectScheduleSource, /projectGanttViewEnabled\(\) \|\| surfaceActive\('gantt'\) \? \[\['gantt', ganttLabel\]\] : \[\]/);
  assert.match(projectScheduleSource, /surfaces\.length > 1 \? `<span class="r-schedule-view-group surface">/);
});

test('New appointment carries a Setup tag and plays the appointment setup every time until it is finished (GP-58)', () => {
  // Finished is the published appointment-setup status (applied_at), read for those who can run the setup.
  assert.match(schedulingSource, /publication\.read\(org, \{ provider:'appointment-setup', export:'status'/);
  assert.match(schedulingSource, /value\.value\.answered\.types !== true/);
  assert.match(schedulingSource, /hasPerm\?\.\('manage_company_settings'\) === true/);
  // Both buttons (desktop and phone) show the tag while it is to do.
  const toolbar = schedulingSource.match(/function toolbarHtml\(\)\{([\s\S]*?)function openDayModal/);
  assert.ok(toolbar, 'toolbarHtml should be present');
  assert.equal((toolbar[1].match(/setupPending \? appointmentSetupTagHtml\(\) : ''/g) || []).length, 2);
  // Every press plays it (force: a skip does not end it), except the click the setup's own trigger lets through.
  assert.match(schedulingSource, /data-new-appointment\]'\)\.forEach\(button => button\.addEventListener\('click', async \(event\) => \{[\s\S]{0,120}startNewAppointment\(event\)/);
  const start = schedulingSource.match(/async function startNewAppointment\(event\)\{([\s\S]*?)\n  \}/);
  assert.ok(start, 'startNewAppointment should be present');
  assert.match(start[1], /event\?\.isTrusted === false/);
  assert.match(start[1], /FirstMateGuides\.play\(APPOINTMENT_SETUP_GUIDE, \{ replay:true, force:true \}\)/);
  assert.match(start[1], /await openBookingWidget\(\);\s*$/);
  assert.match(schedulingSource, /const APPOINTMENT_SETUP_GUIDE = 'appointments\.setup';/);
});

test('department chips show only real departments, and No department only when it filters something (GP-58)', () => {
  const filters = schedulingSource.match(/function departmentFiltersHtml\(\)\{([\s\S]*?)\n  \}/);
  assert.ok(filters, 'departmentFiltersHtml should be present');
  assert.match(filters[1], /if\(!departmentFiltersOffered\(\)\)return '';/);
  assert.match(filters[1], /noDepartmentFilterOffered\(\)\?button\('other'/);
  assert.doesNotMatch(filters[1], /\+button\('other','No department'\)\+/);
  assert.match(schedulingSource, /function noDepartmentFilterOffered\(\)\{return departmentFiltersOffered\(\)&&\(!showOtherSchedule\|\|allEvents\.some\(event=>!eventDepartments\(event\)\.length\)/);
  // With no chips nothing is filtered out (nothing could turn it back on), and the phone has no empty Show menu.
  assert.match(schedulingSource, /function departmentVisible\(id\)\{if\(!departmentFiltersOffered\(\)\)return true;/);
  assert.match(schedulingSource, /\$\{departmentChips \? `<span class="dash-mobile-menu-wrap">/);
});

test('the event editor offers the organization\'s appointment types, and the gear opens Scheduling settings in the app (GP-91)', () => {
  const fn = (name) => {
    const match = schedulingSource.match(new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}`));
    assert.ok(match, `${name} should be present`);
    return match[0];
  };
  const context = { clean:(value) => String(value ?? '').trim() };
  vm.runInNewContext(`${fn('appointmentTypeEventTypeId')}\n${fn('appointmentTypeButtonLabel')}\nthis.kind = appointmentTypeEventTypeId; this.label = appointmentTypeButtonLabel;`, context);
  // Each type keeps a built-in kind, so the editor offers the right people and the calendar files it under the right chip.
  assert.equal(context.kind({ configuration:{ event_type_id:'sales_appointment', department_ids:['production'] } }), 'sales_appointment');
  assert.equal(context.kind({ configuration:{ delivery:true, department_ids:['production'] } }), 'delivery');
  assert.equal(context.kind({ configuration:{ department_ids:['sales'] } }), 'sales_appointment');
  assert.equal(context.kind({ configuration:{ department_ids:['production'] } }), 'project_work');
  assert.equal(context.kind({ configuration:{ department_ids:[], requirements:[{ subject_type:'resource_group' }] } }), 'project_work');
  assert.equal(context.kind({ configuration:{ department_ids:[] } }), 'appointment');
  assert.equal(context.label({ label:'Sales appointment' }), 'Sales');
  assert.equal(context.label({ label:'Repair appointments' }), 'Repair');
  assert.equal(context.label({ label:'Material delivery' }), 'Material delivery');
  // The types are the catalog's presets (what the appointment setup and Settings write), not a fixed list.
  assert.match(fn('loadAppointmentTypes'), /PlatformAPI\.appointments\.catalog\(org\)/);
  const editor = fn('renderEventDraftPopover');
  assert.match(editor, /const typesOffered = appointmentTypes\(\);/);
  assert.match(editor, /data-event-appointment-type="\$\{escapeHtml\(preset\.id\)\}"/);
  assert.match(editor, /appointment_preset_id: preset\.id,/);
  // The built-in Sales / Work / Delivery buttons are only the fallback when the types cannot be read.
  assert.match(editor, /typesOffered\.length\s*\?[\s\S]*?:\s*`\$\{typeButton\('sales_appointment', 'Sales'\)\}/);
  // The gear sits in the toolbar and opens Settings › Scheduling embedded; closing it reloads the types.
  const toolbar = schedulingSource.match(/function toolbarHtml\(\)\{([\s\S]*?)function openDayModal/);
  assert.ok(toolbar, 'toolbarHtml should be present');
  assert.match(toolbar[1], /data-schedule-settings/);
  // GP-479: the shared header puts it last in the row, after the views, departments, New event and the column toggle.
  assert.match(toolbar[1], /settings:canOpenSchedulingSettings\(\) \? \{ label:settingsLabel, attrs:'data-schedule-settings' \} : null/);
  assert.match(scheduleHeaderSource, /newEventHtml\(options\.newEvent\),\n\s*columnToggleHtml\(options\.column\),\n[^\n]*\n\s*settingsHtml\(options\.settings\)/);
  const open = fn('openSchedulingSettings');
  assert.match(open, /params:\{ embedded:true, settingsTab:'scheduling' \}/);
  assert.match(open, /onClose:\(\) => \{ void loadAppointmentTypes\(true\); \}/);
  assert.match(companySettingsSource, /FirstMateAppointmentSettings\.mount\(presetHost, orgId\)/);
});

test('GP-603: Scheduling settings are tabs of setting rows in a window with no header of its own', () => {
  // GP-617: the shared settings window every app's gear opens, Settings embedded with no header of its own.
  const open = schedulingSource.match(/function openSchedulingSettings\(\)\{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(open, /window\.AppChrome\.settingsModal\(\{/);
  assert.match(open, /settingsTab:'scheduling',/);
  assert.doesNotMatch(open, /dash-sub|headHtml/);
  assert.match(appChromeSource, /\.fm-settings-modal-bare \.cs-wrap\.embedded-tab-only \.cs-layout\{[^}]*grid-template-areas:'title subtabs' 'content content'/);
  const start = companySettingsSource.indexOf('    async function renderSchedulingSettings(){');
  const pane = companySettingsSource.slice(start, companySettingsSource.indexOf('    function callListsApiBase(){', start));
  // One tab strip in the shared Settings sub-tab form; each view is its own panel.
  for (const view of ['types', 'availability', 'confirmations', 'rescheduling', 'assignment']) {
    assert.match(pane, new RegExp(`\\['${view}', `));
  }
  assert.match(pane, /class="fm-settings-subtabs" role="tablist"/);
  assert.match(pane, /data-sched-pane="confirmations"/);
  // The old dark hero card, two-column cards and literal greys are gone; colours are the theme tokens.
  assert.doesNotMatch(pane, /ss-hero|ss-card|wf-card/);
  assert.doesNotMatch(pane.replace(/var\(--fm-[\w-]+,#[0-9a-f]+\)/gi, ''), /#101828|#667085|#e4e7ec|#d0d5dd|#f9fafb/);
  assert.match(pane, /var\(--fm-border,#e4e7ec\)/);
  // Autosave clicks a hidden Save in the edited tab; a save never redraws the pane (it used to, after every pause in typing).
  assert.match(pane, /data-sched-save="\$\{view\}"/);
  assert.match(pane, /saving = saving\.then\(saveScheduling\)/);
  assert.doesNotMatch(pane.slice(pane.indexOf('const saveScheduling = async')), /\brender\(\);\n\s*schedulingButtonFeedback/);
  // A row hidden because its feature is off keeps what is stored.
  assert.match(pane, /portal_enabled:checkedOr\('\[data-ss-portal\]', selfService\.portal_enabled\)/);
});

test('GP-570: the app width is the tab less the docked column, whatever layout is drawn', () => {
  const slice = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const measure = slice(schedulingSource, '  function measureAppWidth(){', '\n  function syncAppWidth(){');
  // Never what the dock pushed (.dash-body): in the phone layout it pushed nothing, so the width flipped back and forth.
  assert.doesNotMatch(measure, /dash-body/);
  const run = (column, padding = 0) => {
    const rootEl = { isConnected:true, clientWidth:1052, clientLeft:0, getBoundingClientRect:() => ({ left:48, right:1100, width:1052 }) };
    const context = { rootEl, getComputedStyle:() => ({ paddingLeft:`${padding}px`, paddingRight:'0px' }), window:{ PlatformAssistant:{ dock:{ column:(element) => element === rootEl ? column : null } } } };
    vm.runInNewContext(`${measure}\nthis.width = measureAppWidth();`, context);
    return context.width;
  };
  assert.equal(run(null), 1052);
  assert.equal(run({ side:'left', left:48, right:448, width:400, gap:16, floating:false }), 636);
  assert.equal(run({ side:'right', left:700, right:1100, width:400, gap:16, floating:false }), 636);
  // A column that pushed the whole tab aside (the tab starts after it) or floats over a map takes nothing more.
  assert.equal(run({ side:'left', left:48, right:448, width:400, gap:16, floating:false }, 416), 636);
  assert.equal(run({ side:'left', left:48, right:448, width:400, gap:16, floating:true }), 1052);
  // The column coming, going or changing width re-measures; a width that keeps the layout draws nothing again.
  assert.match(schedulingSource, /window\.addEventListener\('fm:assistant:dock-column', appWidthChanged\);/);
  assert.match(slice(schedulingSource, '  function appWidthChanged(){', '\n  }\n'), /if \(appWidth !== before\) onLayoutResize\(\);/);
  // A hidden instance (Crew's Schedule) leaves the page's tokens alone.
  assert.match(schedulingSource, /if \(!rootEl \|\| !width\) return;\n\s*\/\/ On the page root/);
  // The phone toolbar is the app header in the phone layout, so the dock pushes that layout aside too.
  assert.match(schedulingSource, /attributes: \{\n\s*root:'data-app-header',/);
  assert.match(scheduleViewSource, /<div class="prs-mobile-toolbar"\$\{attrs\.root \? ` \$\{attrs\.root\}` : ''\}/);
});

test('GP-354: the layout follows the app width and the empty waiting rail folds', () => {
  const slice = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  // The breakpoint helpers copy each rule under a data-dash-width token
  // without changing its specificity, beside the window @media rule.
  const helpers = slice(schedulingSource, '  function splitSelectorList(list){', '\n  const css = `');
  const context = {};
  vm.runInNewContext(`${helpers}\nthis.appWidthCss = appWidthCss; this.notPhoneCss = notPhoneCss;`, context);
  const phone = context.appWidthCss('phone', 'max-width:720px', '/* note */ .a .b:has(.c,.d),.e{color:red}\n.f{top:0}');
  assert.match(phone, /^@media\(max-width:720px\)\{/);
  assert.match(phone, /:where\(\[data-dash-width~="phone"\]\) \.a \.b:has\(\.c,\.d\),:where\(\[data-dash-width~="phone"\]\) \.e\{color:red\}/);
  assert.match(phone, /:where\(\[data-dash-width~="phone"\]\) \.f\{top:0\}/);
  assert.equal(context.notPhoneCss('min-width:721px', '.x>.y{left:0}'), '@media(min-width:721px){.x>.y:not(:where([data-dash-width~="phone"] *)){left:0}}');
  // No window-only phone or narrow breakpoints are left in the app's CSS.
  const css = slice(schedulingSource, '  const css = `', '\n  `;');
  assert.doesNotMatch(css, /@media\(max-width:(720|1100|1320)px\)/);
  for (const token of ['compact', 'narrow', 'phone']) assert.match(css, new RegExp(`\\$\\{appWidthCss\\('${token}'`));
  // The phone layout follows the measured app width (the docked assistant narrows the tab, not the window).
  assert.match(schedulingSource, /function isMobileScheduleLayout\(\)\{\n    if \(window\.matchMedia\?\.\('\(max-width: 720px\)'\)\.matches === true\) return true;\n    return !!appWidth && appWidth <= 720;/);
  assert.match(schedulingSource, /new ResizeObserver\(/);
  assert.match(schedulingSource, /rootEl\.toggleAttribute\('data-prs-phone', !!appWidth && appWidth <= 720\)/);
  assert.match(scheduleViewSource, /\$\{phoneCss\(`\n        \.prs-mobile-toolbar\{/);
  assert.match(scheduleViewSource, /`:where\(\[data-prs-phone\]\) \$\{selector\}`/);
  // Desktop week and day grids fit the calendar instead of scrolling sideways.
  assert.match(css, /#dashEventCalendarView \.prs-time-grid,#dashEventCalendarView \.prs-all-day-grid\{min-width:0\}/);
  // With nothing waiting the rail folds (never while loading, placing or on a phone).
  assert.match(schedulingSource, /function schedulingRailEmpty\(\)\{\n    if \(scheduleInitialLoading\(\) \|\| placementWaitingItem\(\) \|\| vehicleBankShown\(\)\) return false;/);
  // GP-479: folded takes no width (no grey column holding a reopen button); the header's toggle opens and folds it.
  assert.match(schedulingSource, /return railChoice === null \? schedulingRailEmpty\(\) : !railChoice;/);
  assert.match(schedulingSource, /const railAside = railFolded \? '' : `<aside class="dash-right">\$\{railHtml\}<\/aside>`;/);
  assert.match(schedulingSource, /\.dash-body\.rail-folded,\.dash-body\.schedule-mode\.rail-folded\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(schedulingSource, /column:!crewMode \? \{ open:!schedulingRailFolded\(\), count:schedulingRailCount\(\), attrs:'data-rail-toggle' \} : null/);
  assert.match(schedulingSource, /\[data-rail-toggle\]'\)\?\.addEventListener\('click', \(\) => toggleSchedulingRail\(\)\);/);
  assert.match(schedulingSource, /const opening = schedulingRailFolded\(\);\n\s*const commit = \(\) => \{\n\s*railClosing = false;\n\s*railChoice = opening;/);
  assert.doesNotMatch(schedulingSource, /data-rail-reopen|dash-rail-reopen/);
});

test('GP-639: the Timeline keeps the To place column and its header button, and places through the shared pipeline', () => {
  // The header's To place toggle is offered on every view (Timeline included); only crew mode drops it.
  assert.doesNotMatch(schedulingSource, /column:viewMode !== 'gantt'/);
  // The column is never hidden or forced open for the Timeline.
  assert.doesNotMatch(schedulingSource, /\.gantt-mode \.dash-right\{display:none\}/);
  assert.doesNotMatch(schedulingSource, /\.dash-body\.schedule-mode\.gantt-mode\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(schedulingSource, /function schedulingRailFolded\(\)\{\n    if \(crewMode\) return true;\n    if \(!dataLoaded \|\| isMobileScheduleLayout\(\)\) return false;/);
  // Placing: the banner sits on the Timeline card (with the phone dock Routing uses); a click on a day stages the
  // draft through applyEventCalendarDraft, the row's resource assigns it, and Save commits through the calendar's writers.
  assert.match(schedulingSource, /function renderGanttShell\(\)\{[\s\S]*?\$\{placementBannerHtml\('gantt'\)\}<div id="dashGanttView"[\s\S]*?\$\{ganttMobilePlacementDock\(\)\}/);
  assert.match(schedulingSource, /placement: placingItem \? \{ title:placingItem\.label, days:ganttPlacementDays\(\), lockItems:true, onPlace:\(day, meta\) => placeOnGanttDay\(day, meta\) \} : null/);
  assert.match(schedulingSource, /function placeOnGanttDay\(day, meta = \{\}\)\{[\s\S]*?applyEventCalendarDraft\(next\);[\s\S]*?assignmentPayloadForSubject\(subject, productionScheduleDraft\)/);
  assert.match(schedulingSource, /function confirmGanttPlacement\(\)\{[\s\S]*?confirmMaterialDraft\(\);[\s\S]*?confirmProductionBundleDraft\(\) : confirmProductionDraft\(\);[\s\S]*?return confirmDashboardDraft\(\);/);
  assert.match(schedulingSource, /\[data-placement-save\]'\)\.forEach\(\(btn\) => btn\.addEventListener\('click', [\s\S]*?confirmGanttPlacement\(\);/);
  // The shared timeline hands the host the row's resource, and placing locks item drags.
  assert.match(scheduleViewSource, /placement\.onPlace\?\.\(day, \{ resource:resource \? \{ kind:resource\.kind, id:resource\.id, name:resource\.name \} : null/);
  assert.match(scheduleViewSource, /if \(pointerEvent\.button !== 0 \|\| placingLocksItems\) return;/);
  assert.match(scheduleViewSource, /event\.__draft === true \? 'draft' : ''/);
});

test('GP-539: the waiting column slides in and out (transform and opacity), never snaps, and keeps reduced motion still', () => {
  assert.match(schedulingSource, /\.dash-right\.is-entering\{animation:dash-rail-in /);
  assert.match(schedulingSource, /\.dash-right\.is-leaving\{animation:dash-rail-out [^}]*pointer-events:none\}/);
  assert.match(schedulingSource, /@keyframes dash-rail-in\{from\{transform:translateX\(100%\);opacity:0\}to\{transform:none;opacity:1\}\}/);
  assert.match(schedulingSource, /@keyframes dash-rail-out\{from\{transform:none;opacity:1\}to\{transform:translateX\(100%\);opacity:0\}\}/);
  assert.match(schedulingSource, /@media \(prefers-reduced-motion:reduce\)\{\.dash-right\.is-entering,\.dash-right\.is-leaving\{animation:none\}\}/);
  // Folding keeps the column drawn until it has slid out; a background patch waits for it.
  assert.match(schedulingSource, /rail\.classList\.add\('is-leaving'\);/);
  assert.match(schedulingSource, /\|\| mobileTrayClosing \|\| railClosing \|\|/);
  // Opening marks the freshly drawn column, not the markup (a background patch would strip it mid-slide).
  assert.match(schedulingSource, /entered\.classList\.add\('is-entering'\);/);
  assert.doesNotMatch(schedulingSource, /<aside class="dash-right is-entering/);
});

test('GP-494: view, Show chips and the waiting column are remembered per person, in their account', () => {
  // Every change goes to the person's own scheduling preferences (account + this browser), never a per-browser key only.
  assert.doesNotMatch(schedulingSource, /writeSchedulePref\(/);
  // GP-638: a view standing alone from its pin is never remembered as the view; the calendar's range is kept for Calendar.
  assert.match(schedulingSource, /scheduleStateTouched = true;\n[\s\S]{0,300}?persistSchedulePreference\(\{ \.\.\.\(standaloneScheduleSurface\(\) \? \{\} : \{ view:viewMode \}\), \.\.\.\(CALENDAR_VIEWS\.includes\(viewMode\) \? \{ calendar_view:viewMode \} : \{\}\) \}\);/);
  assert.match(schedulingSource, /persistSchedulePreference\(\{ types:typesValue \|\| '' \}\);/);
  assert.match(schedulingSource, /persistSchedulePreference\(\{ rail_open:railChoice \}\);/);
  assert.match(schedulingSource, /persistSchedulePreference\(\{ rail_collapsed:rail \}\);/);
  // The department chips (Sales / Production / departments) are remembered too, in the link and the account.
  assert.match(schedulingSource, /persistSchedulePreference\(\{ types:typesValue \|\| '', hidden_departments:\[\.\.\.hiddenAppointmentDepartments\] \}\);/);
  // GP-690: a department row and an appointment or layer type row save the departments, layers and types turned off.
  assert.match(schedulingSource, /toggleScheduleParent\(`department:\$\{button\.dataset\.appointmentDepartment\}`\);\n\s*rememberScheduleVisibility\(\);/);
  assert.match(schedulingSource, /function rememberScheduleVisibility\(\)\{\n\s*rememberShownSchedules\(\);\n\s*persistSchedulePreference\(\{ hidden_layers:\[\.\.\.hiddenScheduleLayers\], hidden_types:\[\.\.\.hiddenScheduleTypes\] \}\);/);
  assert.match(schedulingSource, /restoreHiddenLayers\(prefs\);\n\s*restoreHiddenTypes\(prefs\);\n\s*loadScheduleLayers\(\);/);
  // The account copy is read from the session user the portal already holds, so the first paint uses it.
  assert.match(schedulingSource, /const session = window\.Portal\?\.currentUser\?\.user\?\.preferences\?\.scheduling;/);
  // A save sends the whole scheduling object built from every known copy (the server merges per top-level key).
  assert.match(schedulingSource, /const scheduling = \{ \.\.\.schedulePreferences\(\), \.\.\.patch \};/);
  // The link still wins, and a later account read never overrides what the person just changed.
  assert.match(schedulingSource, /if \(!scheduleStateTouched\) \{\n\s*const view = clean\(prefs\.view\);\n\s*if \(!routeNamedView && scheduleViewAllowed\(view\)/);
  assert.match(schedulingSource, /const types = routeNamedTypes \? null : rememberedScheduleTypes\(prefs\);/);
  assert.match(schedulingSource, /rememberedScheduleTypes\(\) \|\| SCHEDULE_TYPE_KEYS\);/);
});

test('GP-479: one schedule header and a right-hand "to place" column for both schedules, with no gutter', () => {
  // One header library, loaded beside the schedule view, drawn by both apps; neither keeps a header of its own.
  assert.match(portalIndexSource, /platform-schedule-view\/platform-schedule-view\.js[^\n]*\n\s*<script src="\.\.\/libraries\/platform-schedule-view\/schedule-header\.js\?v=/);
  assert.match(schedulingSource, /const headerHtml = window\.PlatformScheduleHeader\?\.html\?\.\(\{/);
  assert.match(projectScheduleSource, /return Header\.html\(\{\n\s*className:'r-schedule-header',/);
  assert.doesNotMatch(schedulingSource, /class="dash-new-appointment"/);
  assert.doesNotMatch(projectScheduleSource, /<\/i> Appointment<\/button>/);
  // New event keeps both attributes a guide looks for (FM-597) and opens the project's booking.
  assert.match(projectScheduleSource, /newEvent:canEditSchedule\(\) \? \{ attrs:'data-project-new-appointment data-new-appointment' \} : null/);
  assert.match(projectScheduleSource, /rootEl\.querySelector\('\[data-project-new-appointment\]'\)\?\.addEventListener\('click',\(\)=>openProjectBooking\(\)/);
  assert.match(scheduleHeaderSource, /"m_b33a6c1de6132d","New event"/);
  // The project version declares GP-476's "Show other projects" toggle into the header's toggle slot (calendar views).
  assert.match(projectScheduleSource, /toggles:!isScheduling && !isGantt \? \[Header\.otherProjectsToggle\(\{ on:scheduleShowOtherProjects \}\)\] : \[\],/);
  assert.match(projectScheduleSource, /rootEl\.querySelectorAll\('\[data-schedule-show-others\]'\)\.forEach\(\(button\) => button\.addEventListener\('click', \(\) => setScheduleShowOtherProjects\(!scheduleShowOtherProjects\)\)\)/);
  // The waiting strip above the calendar became the column at its right (same items, one label helper), a sheet on a phone.
  assert.match(projectScheduleSource, /\$\{String\(schedulePlacementBannerHtml\(\)\)\}\n\s*\$\{String\(placeColumn\)\}\n\s*<div class="r-schedule-calendar work-calendar"><\/div>/);
  assert.match(projectScheduleSource, /`<aside class="r-schedule-place" aria-label="[^"]*">\$\{head\}\$\{list\}<\/aside>`/);
  assert.match(projectScheduleSource, /className:'r-schedule-place-sheet',[\s\S]{0,200}body:scheduleWaitingStripHtml\(\)/);
  assert.match(schedulingSource, /className:'dash-mobile-tray',[\s\S]{0,400}body:railHtml/);
  // No gutter: the calendar fills the space beside the column.
  assert.match(projectScheduleSource, /\.r-schedule-panel:not\(\.widget\)\{padding:0;gap:0;background:#fff\}/);
  assert.match(schedulingSource, /\.dash-body\{flex:1;min-height:0;display:grid;grid-template-columns:minmax\(0,1fr\) 280px;gap:0;padding:0;/);
});

test('GP-496: what waits to be placed is a yellow badge on the toggle\'s corner, desktop and phone, never inline', () => {
  assert.match(scheduleHeaderSource, /\.psh-column-toggle\{position:relative\}/);
  assert.match(scheduleHeaderSource, /:is\(\.psh,\.psh-phone-tools\) \.psh-column-toggle \.psh-count\{position:absolute;[^}]*top:-7px;right:-7px;[^}]*background:#fdb022;/);
  // The count is the unplaced items only, for both forms of the header.
  assert.equal((projectScheduleSource.match(/const placeCount = schedulePlaceColumnShown\(\) \? scheduleWaitingItems\(\)\.filter\(\(event\) => !materialEventIsScheduled\(event\)\)\.length : 0;/g) || []).length, 2);
  // Nothing else repositions or recolours the toggle's count.
  assert.doesNotMatch(scheduleHeaderSource, /\.psh-btn\.labelled \.psh-count\{/);
  assert.doesNotMatch(scheduleHeaderSource, /\.psh-phone-btn \.psh-count\{/);
  // The list has two sections: what still waits to be placed, then "Already placed" (a job with anything left stays first).
  assert.match(projectScheduleSource, /const waiting = families\.filter\(\(\{ event, children \}\) => \[event, \.\.\.children\]\.some\(\(item\) => !materialEventIsScheduled\(item\)\)\);/);
  assert.match(projectScheduleSource, /data-schedule-waiting-section="placed"><span>Already placed<\/span>/);
  assert.match(projectScheduleSource, /\$\{waiting\.length \? waiting\.map\(family\)\.join\(''\) : [\s\S]{0,120}\}\$\{placedHead\}\$\{placed\.map\(family\)\.join\(''\)\}/);
});

test('GP-547: a placed item in the "to place" column shows its first day in the person\'s order, its label the range', () => {
  assert.match(projectScheduleSource, /const when = placed \? scheduleWaitingDateLabel\(event\) : '', whenLong = when \? scheduleWaitingDateLabel\(event, days, true\) : ''/);
  assert.match(projectScheduleSource, /\$\{when \? `<small class="r-schedule-waiting-date" aria-hidden="true">\$\{escapeHtml\(when\)\}<\/small>` : ''\}<\/button>/);
  assert.match(projectScheduleSource, /`\$\{title\} is on the schedule: \$\{whenLong\}`/);
  const dateLabel = projectScheduleSource.match(/function scheduleWaitingDateLabel\([\s\S]*?\n  \}\n/)[0];
  const addDays = projectScheduleSource.match(/function scheduleAddDays\([\s\S]*?\n  \}\n/)[0];
  const labelOf = (locale, event, days, long) => vm.runInNewContext(`${dateLabel}${addDays}scheduleWaitingDateLabel(event, days, long)`, {
    Intl, Date, Number, event, days, long,
    materialEventIsScheduled:(item) => !!item.start_at,
    globalThis:{ PlatformLanguage:{ formatLocale:() => locale } },
    window:{ PlatformScheduling:{ eventStart:(item) => new Date(item.start_at) } }
  });
  assert.equal(labelOf('en-US', { start_at:'2026-12-24T00:00:00' }, 1), '12/24');
  assert.equal(labelOf('en-GB', { start_at:'2026-12-24T00:00:00' }, 1), '24/12');
  assert.match(labelOf('en-US', { start_at:'2026-12-24T00:00:00' }, 3), /^12\/24\s*–\s*12\/26$/);
  assert.equal(labelOf('en-US', {}, 1), '');
});

test('GP-516: the Scheduling rail places and stretches like the project window\'s "to place" column', () => {
  // A press dragged across days while placing draws the item at that length.
  assert.match(scheduleViewSource, /const drawPlacement = options\.placementDragPreview === true;/);
  assert.match(scheduleViewSource, /publishDraft\(draw\.range, \{ resetExisting:true \}, \{ drawn:true \}\)/);
  assert.match(scheduleViewSource, /options\.onDraftConfirm\?\.\(draft, \{ sourceEvent:event, drafts, drawn:true \}\)/);
  assert.match(scheduleViewSource, /options\.onDraftCreateComplete\?\.\(draft, \{ element: chip, sourceEvent: event, drawn: !clickedSingleSlot \}\)/);
  assert.match(schedulingSource, /placementDragPreview: !!placementWaitingItem\(\) && !vehiclePlacementUnitId/);
  assert.match(schedulingSource, /const next = meta\?\.drawn \? placementDrawnRange\(rawNext\) : meta\?\.sourceEvent \? placementNaturalRange\(rawNext\) : rawNext;/);
  assert.match(schedulingSource, /const next = meta\?\.drawn \? placementDrawnRange\(rawNext\) : placementNaturalRange\(rawNext\);/);
  // A staged draft's ✓ no longer covers its end strip.
  assert.match(scheduleViewSource, /const confirm = !timed && chip\.classList\.contains\('has-confirm'\) \? chip\.querySelector\('\[data-prs-confirm\]'\) : null;/);
  // The rail: chips with a days menu, dragged onto the calendar.
  assert.match(schedulingSource, /data-rail-days="\$\{escapeHtml\(event\.id \|\| ''\)\}"/);
  assert.match(schedulingSource, /openDayCountMenu\?\.\(pill, railItemDayCount\(item\), \(count\) => setRailItemDays\(id, count\)\)/);
  assert.match(schedulingSource, /bound\.all\('\[data-rail-drag\]'\)\.forEach\(bindRailDrag\)/);
  assert.match(schedulingSource, /\.dash-wait-days\{flex:0 0 auto;display:inline-flex/);
  // Colour states in the primary: waiting light + dashed, placing solid, placed along light + solid edge.
  assert.match(schedulingSource, /\.dash-wait-item,\.dash-wait-item\.dash-bundle-item\{[^}]*border:1px dashed var\(--dash-wait-edge\);[^}]*background:var\(--dash-wait-light\)/);
  assert.match(schedulingSource, /\.dash-wait-item\.is-active,[^{]*\{border:1px solid var\(--dash-wait-c\);background:var\(--dash-wait-c\)/);
  assert.match(schedulingSource, /\.dash-wait-item\.is-along,[^{]*\{border:1px solid var\(--dash-wait-c\);background:var\(--dash-wait-mid\)/);
});

test('the project window has no sales appointment pill in its left column (GP-622)', async () => {
  // Jack: an upcoming sales appointment belongs on the Overview and the Schedule tab, not the left column.
  const projectRequestSource = await readSource('libraries/apps/project-request/app.js');
  const orderSource = await readSource('libraries/apps/firstmeasure/order/app.js');
  for (const source of [projectRequestSource, orderSource]) {
    assert.doesNotMatch(source, /rViewerSummary|r-viewer-appt|renderProjectViewerSummary/);
  }
  assert.doesNotMatch(projectScheduleSource, /appointmentSummaryLabel/);
});

test('GP-696: the Routing height fit skips the fading copy of a pane just turned off in Show', () => {
  // animateRowChange leaves a clone of the removed pane (same .dash-schedule-pane class) in the split while it folds away.
  assert.match(scheduleViewSource, /ghost\.classList\.add\('psv-motion-ghost'\)/);
  const fit = schedulingSource.slice(schedulingSource.indexOf('function fitRoutingScheduleHeights()'), schedulingSource.indexOf('function renderScheduleLibraryView()'));
  assert.ok(fit.length > 0);
  // Counted, it kept its share and the panes left stayed short with blank space below them.
  assert.match(fit, /const panes = [^;]*!node\.classList\.contains\('psv-motion-ghost'\)/);
  assert.doesNotMatch(fit, /split\.querySelectorAll\('\.dash-schedule-pane'\)/);
});
