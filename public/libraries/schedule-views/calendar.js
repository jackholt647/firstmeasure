/* The calendar as a schedule view (docs/architecture/schedule-views.md): PlatformScheduleView's day, days, week and month
 * drawn from a source, so a widget or a chat shows the calendar the Scheduling tab does. The tab itself keeps its own host
 * of the same calendar; how it looks and is dragged is PlatformScheduleView's in both. */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews, { T, days } = Views;
  const MODES = { day:'day', '3day':'4day', '4day':'4day', week:'week', month:'month' };
  const month = (value) => { const day = days.startOfDay(value); day.setDate(1); return day; };
  /* What the calendar draws, made once for an item: an unchanged item is the same event. */
  const drawn = new WeakMap();
  function eventOf(item){
    if (drawn.has(item)) return drawn.get(item);
    const names = item.assignees.map((who) => who.name).filter(Boolean);
    const nobody = !names.length && !item.span && ['job', 'visit'].includes(item.kind); // drawn as Scheduling draws it: dashed, and said
    const event = {
      id:item.id, title:item.title, project_id:item.project_id, project_title:item.project_title, project_address:item.address, secondary_label:item.title === item.project_title ? item.address : item.project_title,
      event_type_default_id:item.type_id, type_id:item.type_id, start:item.start, end:item.end, start_at:item.start.toISOString(), end_at:item.end.toISOString(),
      all_day:item.all_day, schedule_granularity:item.all_day ? 'date' : 'time', status:item.raw?.status || 'scheduled', locked:item.locked, color:Views.colorOf(item), icon:item.icon,
      ...(item.kind === 'delivery' ? { type:'material_delivery', __chip_title:window.PlatformScheduling?.deliveryChipTitle?.(item.title, item.project_title) || '' } : {}), assignee_label:names[0] || (nobody ? T('team_unassigned', 'Unassigned') : ''), __assignee_names:names,
      awaiting_crew:nobody, floating_event:item.floating, requirement_warnings:[], __item:item
    };
    drawn.set(item, event);
    return event;
  }

  const asked = (draft) => ({ start:days.date(draft.start), end:draft.end ? days.date(draft.end) : null, all_day:draft.all_day !== false });

  Views.define('calendar', {
    ranges:['day', '3day', '4day', 'week', 'month'],
    // Several days are three on a phone and four elsewhere, as in the Scheduling tab.
    offered:(range, phone) => range !== (phone ? '4day' : '3day'),
    defaultRange:'week',
    period({ range, date }){
      if (range !== 'month') return Views.period(range, date);
      const from = days.weekStart(month(date));
      return { from, until:days.addDays(from, 42), days:42 };
    },
    step({ range, date }, delta){ if (range !== 'month') return Views.step(range, date, delta); const next = month(date); next.setMonth(next.getMonth() + delta); return next; },
    title:({ range, date }) => (range === 'month' ? days.format(date, { month:'long', year:'numeric' }) : ''),
    mount(el, ctx){
      const { source } = ctx;
      const box = document.createElement('div');
      box.className = 'fsc';
      el.append(box);
      let shown = '', expanded = [], tall = false;
      const edit = () => source.canEdit() === true;
      function draw(force = false){
        const { from, until } = ctx.period(), items = source.items({ from, until }).filter((item) => !item.cancelled), narrow = ctx.phone(), booked = source.doubleBooked(items), picking = source.placing?.();
        const key = JSON.stringify([+from, ctx.range(), narrow, edit(), !!picking, items.map((item) => [item.id, +item.start, +item.end, item.all_day, item.title, item.project_title, item.locked, item.assignees.map((who) => who.name), item.color, booked.has(item.id)])]);
        if (!force && key === shown) return;
        shown = key;
        tall = box.clientHeight > 0;
        const View = window.PlatformScheduleView;
        if (!View?.renderProjectRangeScheduler) { box.textContent = T('calendar_missing', 'The calendar could not be loaded'); return; }
        const count = Views.RANGES[ctx.range()]?.days || 7;
        View.renderProjectRangeScheduler(box, {
          Scheduling:window.PlatformScheduling,
          events:items.map((item) => (booked.has(item.id) ? { ...eventOf(item), requirement_warnings:[{ label:source.warnings?.(item) || T('double_booked', 'Double-booked'), mode:'block' }] } : eventOf(item))),
          mode:MODES[ctx.range()] || 'week', modes:[MODES[ctx.range()] || 'week'], showModeSwitch:false, showToolbar:false,
          date:ctx.date(), shortRangeDayCount:count > 1 && count < 5 ? count : 3,
          mobileLayout:narrow, touchControls:narrow, touchHoldToPlace:narrow,
          slotMinutes:15, renderSlotMinutes:60, workStartMinute:0, workEndMinute:24 * 60, initialScrollMinute:7 * 60 + 30,
          readOnly:!edit(), allowEdit:edit(), allowCreate:edit(), allowEventDrag:edit() && !picking, placementMode:picking ? 'click' : 'drag', confirmDrafts:false,
          canEditEvent:(event) => event.locked !== true, eventIsEditable:(event) => event.locked !== true,
          defaultDraftPayload:() => ({ title:picking?.label || '' }),
          expandedMonthDates:expanded, onMonthExpansionChange:(next) => { expanded = Array.isArray(next) ? next : []; },
          onNavigate:(next) => ctx.set({ date:next }),
          onEventClick(event, meta = {}){ const id = event?.__item?.id || event?.id; if (!id) return; if (meta.action === 'assignee') source.actions.openAssignees(id, meta.element); else source.actions.open(id, meta.element || null); },
          onEventLockToggle:(event, locked) => source.actions.lock(event.id, locked),
          onEventRangeChange:(event, range) => void source.actions.move(event.id, { start:days.date(range.start), end:days.date(range.end), all_day:range.all_day !== false }).then((result) => { if (!result?.ok) draw(true); }),
          // A click on an empty time places what is picked; without one it starts something new there, as a drawn stretch does.
          onDraftConfirm(draft){ const row = source.placing?.(); if (row) { void source.actions.place(landing(row, days.date(draft.start), draft.all_day !== false)); draw(true); } },
          onDraftCreateComplete(draft){ if (!source.placing?.()) { void source.actions.create(asked(draft)); draw(true); } },
          onDayOpen:source.actions.openDay ? (day) => source.actions.openDay(day) : undefined
        });
      }
      /* What waits lands on the day given when it is work, and at the time given when it is a visit, for as long as it takes. */
      function landing(row, at, dayOnly){
        const timed = !row?.days && Number(row?.minutes) > 0, start = timed ? days.date(at) : days.startOfDay(at);
        if (timed && dayOnly) start.setHours(9, 0, 0, 0); // a day alone says no time
        return { start, end:timed ? days.date(+start + Number(row.minutes) * 60000) : days.addDays(start, row?.days || 1), all_day:!timed, assignee:null };
      }
      /* Where something dragged in from beside the calendar lands. The calendar draws it there with its own preview. */
      function target(point, item, show = true){
        const cell = document.elementsFromPoint(point.x, point.y).find((node) => box.contains(node) && node.matches('.prs-slot[data-prs-date],.prs-all-day-cell[data-prs-date],.prs-day[data-prs-date]'));
        if (!cell || !edit()) { clearTarget(); return null; }
        const at = days.fromKey(cell.dataset.prsDate), time = cell.dataset.prsTime;
        if (time) {
          const area = cell.getBoundingClientRect(), [hour, minute] = time.split(':').map(Number);
          at.setHours(hour, minute + Math.floor(Math.min(.99, Math.max(0, (point.y - area.top) / area.height)) * 4) * 15, 0, 0);
        }
        const spot = landing(item, at, !time);
        if (show) window.PlatformScheduleView?.previewPlacement?.(box, [{ id:'placing', title:item?.label || item?.title || '', ...spot }]);
        return spot;
      }
      const clearTarget = () => window.PlatformScheduleView?.previewPlacement?.(box, []);
      draw();
      return {
        target, clearTarget,
        update({ moved, direction } = {}){
          draw();
          if (moved) void Views.motion.run(box, [{ opacity:.35, transform:`translateX(${(direction || 0) * 14}px)` }, { opacity:1, transform:'none' }], { duration:180 });
        },
        // Drawn before it had a height it could not start at the working day (PlatformScheduleView keeps the place after that).
        resize:() => draw(!tall && box.clientHeight > 0),
        header:() => ({ actions:[], options:[] }),
        reveal(id){ box.querySelector(`[data-prs-event-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block:'center', behavior:Views.motion.still() ? 'auto' : 'smooth' }); },
        destroy(){ box.remove(); }
      };
    }
  });
})();
