/* public/libraries/schedule-views/team.js — who is doing what, when: a row per person, crew or company
 * (docs/architecture/schedule-views.md, "Team"). A day is drawn to scale with the drives between visits and a map beside
 * it; a week is a row of days. Narrow (a phone, a small tile) it is one person at a time. Plan route shows who would go
 * where before anything changes. */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  const { esc, days, motion, drag, T } = Views;
  const HOUR = 3600000, MINUTE = 60000, SNAP = 15, WORKDAY = 480;
  const NARROW = 560, MAP_BESIDE = 860, MAP_FROM = 1040, MIN_HOUR = 64, MIN_DAY = 76, LEVELS = 5;

  /* ---- Words and numbers ---- */
  const span = (minutes) => {
    const all = Math.max(0, Math.round(minutes)), hours = Math.floor(all / 60), rest = all % 60;
    return !hours ? T('team_min', '{n} min', { n:rest }) : rest ? T('team_hour_min', '{h} h {n}', { h:hours, n:String(rest).padStart(2, '0') }) : T('team_hour', '{h} h', { h:hours });
  };
  // On a scale of hours the half of the day is known.
  const brief = (value) => days.time(value).replace(/\s*[ap]\.?\s?m\.?$/i, '');
  const street = (address) => String(address || '').split(',')[0].trim();
  const initials = (name) => { const words = String(name || '').replace(/\(.*?\)/g, ' ').match(/[\p{L}\p{N}]+/gu) || []; return (words.length ? words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '') : '?').toUpperCase(); };
  /* A visit is known by where it is; what kind it is comes after. A job and anything without an address by its name. */
  const called = (item) => (item.kind === 'visit' && (street(item.address) || item.project_title)) || item.title;
  /* On a tile the street without its number: there is little room, and the tooltip has the rest. */
  const tiled = (item) => (item.kind === 'visit' ? called(item).replace(/^\d+[a-z]?\s+(?=\S)/i, '') : called(item));
  const round = (value) => Math.round(value * 1000) / 1000;

  /* ---- Things side by side in one row: each takes the first level that is free ---- */
  function levels(entries, startOf, endOf){
    const ends = [];
    entries.forEach((entry) => {
      let level = ends.findIndex((end) => end <= startOf(entry));
      if (level < 0) level = ends.length;
      ends[level] = endOf(entry);
      entry.level = level;
    });
    return ends.length;
  }

  function mount(el, ctx){
    const source = ctx.source;
    el.innerHTML = '<div class="fst"><div class="fst-body"><div class="fst-scroll"><div class="fst-grid"></div></div><aside class="fst-map" hidden><div class="fst-map-in"></div></aside></div><div class="fst-foot"></div></div>';
    const root = el.firstElementChild, body = root.querySelector('.fst-body'), scroll = root.querySelector('.fst-scroll'), grid = root.querySelector('.fst-grid');
    const side = root.querySelector('.fst-map'), foot = root.querySelector('.fst-foot');
    let model = null, drawn = '', plan = null, planning = false, held = false, late = false, alive = true, map = null, mapLoading = false, hour = MIN_HOUR, landing = null, swiping = false, settled = false, noteTimer = 0;

    const range = () => ctx.range();
    const isDay = () => range() === 'day';
    const editable = () => source.canEdit() === true;
    const narrow = () => ctx.phone() || el.clientWidth < NARROW;
    const state = () => ctx.state();
    const mapOn = () => isDay() && (state().map ?? (!narrow() && el.clientWidth >= MAP_FROM));

    /* ---- What there is to show ---- */
    function workday(key, day){
      const row = key && !key.startsWith('equipment:') ? source.availability(key, day.key) : null;
      if (row?.status === 'off') return { off:true, spans:[], minutes:0 };
      const spans = (row?.available || []).map((part) => [Math.max(+day.start, Date.parse(part.from)), Math.min(+day.end, Date.parse(part.until))]).filter(([from, until]) => until > from);
      const minutes = spans.reduce((sum, [from, until]) => sum + (until - from) / MINUTE, 0);
      // Free all day and all night says nothing about how long somebody works.
      return !spans.length || minutes > 14 * 60 ? { off:false, spans:null, minutes:WORKDAY } : { off:false, spans, minutes };
    }
    function read(){
      const { from, until } = ctx.period();
      const today = days.dayKey(), dayList = [];
      for (let day = from; day < until; day = days.addDays(day, 1)) dayList.push({ key:days.dayKey(day), start:day, end:days.addDays(day, 1), weekend:[0, 6].includes(day.getDay()), today:days.dayKey(day) === today });
      const items = source.items({ from, until });
      const clashes = source.doubleBooked(items);
      const planned = new Map((plan?.changes || []).map((change) => [change.event_id, change]));
      const byId = new Map(items.map((item) => [item.id, item]));
      const parents = new Set(items.map((item) => item.parent_id).filter(Boolean));
      const given = new Map([['', []]]);
      const put = (key, entry) => { if (!given.has(key)) given.set(key, []); given.get(key).push(entry); };
      const equipment = state().equipment === true && !narrow();
      items.forEach((item) => {
        if (equipment) item.equipment.forEach((unit) => put(unit.key, { item }));
        const change = planned.get(item.id);
        if (change) { put(change.from || '', { item, out:true }); put(change.to, { item, ghost:true }); return; }
        item.assignees.forEach((who) => {
          // An all-day piece of a job this lane already holds adds nothing to the row.
          const parent = byId.get(item.parent_id);
          if (item.all_day && parent?.assignees.some((other) => other.key === who.key) && parent.start <= item.start && parent.end >= item.end) return;
          put(who.key, { item, clash:clashes.has(item.id) });
        });
        // A delivery needs nobody, and a job whose pieces are given out is not waiting for anybody.
        if (!item.assignees.length && !['delivery', 'equipment'].includes(item.kind) && !(item.span && parents.has(item.id))) put('', { item });
      });
      const types = source.typesShown(), departments = source.departments();
      const hidden = departments.some((department) => !department.shown), shown = new Set(departments.filter((department) => department.shown).map((department) => department.id));
      const everyLane = source.lanes({ equipment });
      const known = new Map(everyLane.map((lane) => [lane.key, lane]));
      const invited = (lane) => ((lane.works.sales && types.sales) || (lane.works.production && types.production)) && (!hidden || !lane.department_ids.length || lane.department_ids.some((id) => shown.has(id)));
      const rank = (lane) => (lane.kind === 'equipment' ? 4 : lane.works?.sales ? 0 : lane.kind === 'group' ? 1 : lane.kind === 'person' ? 2 : 3);
      const listed = everyLane.filter((lane) => given.has(lane.key) || lane.kind === 'equipment' || (state().free !== false && invited(lane)));
      // Somebody who left still holds what they were given.
      items.forEach((item) => item.assignees.forEach((who) => { if (!known.has(who.key) && given.has(who.key)) { const lane = { key:who.key, id:who.id, kind:'person', name:who.name || who.id, department_ids:[], works:{} }; known.set(who.key, lane); listed.push(lane); } }));
      listed.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric:true }));
      const drive = isDay() && source.routes ? source.routes.drive(dayList[0].key) : () => null;
      const lanes = [{ key:'', kind:'none', name:T('team_unassigned', 'Unassigned'), color:'#667085' }, ...listed.map((lane) => ({ ...lane, color:lane.color || '#667085' }))]
        .map((lane) => (isDay() ? dayLane(lane, given.get(lane.key) || [], dayList[0], drive) : weekLane(lane, given.get(lane.key) || [], dayList)));
      return { days:dayList, lanes, items, invited:everyLane.filter((lane) => lane.kind !== 'equipment' && invited(lane)).map((lane) => lane.key) };
    }
    /* One lane's day: jobs that take all of it, and the round of visits with the drives between them. */
    function dayLane(lane, entries, day, drive){
      const work = workday(lane.key, day), whole = [], timed = [];
      entries.forEach((entry) => (entry.item.all_day || (entry.item.start <= day.start && entry.item.end >= day.end) ? whole : timed).push(entry));
      const route = lane.key && lane.kind !== 'equipment';
      const depth = levels(timed, (entry) => +entry.item.start, (entry) => +(entry.item.end || entry.item.start));
      let last = null, number = 0, driving = 0, busy = 0, tight = false;
      timed.forEach((entry) => {
        if (entry.out) return;
        busy += (Math.min(+day.end, +entry.item.end) - Math.max(+day.start, +entry.item.start)) / MINUTE;
        if (!route) return;
        entry.n = number += 1;
        if (last) {
          const minutes = drive(last.item.id, entry.item.id), gap = (entry.item.start - last.item.end) / MINUTE;
          if (minutes > 0) {
            driving += minutes;
            if (gap >= 0) { entry.leg = { minutes, short:Math.max(0, Math.ceil(minutes - gap)), after:last.item }; tight ||= entry.leg.short > 0; }
          }
        }
        if (!last || entry.item.end >= last.item.end) last = entry;
      });
      if (whole.some((entry) => !entry.out)) busy = Math.max(busy, work.minutes || WORKDAY);
      const clash = entries.some((entry) => entry.clash);
      return { ...lane, work, whole, timed, depth, driving, busy, clash, tight, count:number + whole.length };
    }
    /* One lane's week: everything as a bar on its days, and how much of each day it takes. */
    function weekLane(lane, entries, dayList){
      const first = dayList[0].start, bars = [];
      entries.forEach((entry) => {
        const { item } = entry, end = item.end > item.start ? item.end : days.addDays(item.start, 1);
        const from = Math.max(0, days.between(first, item.start)), until = Math.min(dayList.length, days.between(first, days.date(+end - 1)) + 1);
        if (until > 0 && from < dayList.length) bars.push({ ...entry, from, until:Math.max(from + 1, until), before:item.start < first, after:end > dayList[dayList.length - 1].end });
      });
      bars.sort((a, b) => a.from - b.from || b.item.all_day - a.item.all_day || a.item.start - b.item.start);
      const depth = levels(bars, (bar) => bar.from, (bar) => bar.until);
      const cells = dayList.map((day, index) => {
        const work = workday(lane.key, day), here = bars.filter((bar) => bar.from <= index && bar.until > index);
        const whole = here.some((bar) => bar.item.all_day);
        const minutes = here.reduce((sum, bar) => sum + (bar.item.all_day ? 0 : (Math.min(+day.end, +bar.item.end) - Math.max(+day.start, +bar.item.start)) / MINUTE), 0);
        const load = whole ? 1 : work.minutes ? minutes / work.minutes : here.length ? 1 : 0;
        const clash = here.filter((bar) => bar.clash).length > 1;
        return { day, off:work.off, load, clash, count:here.length, more:here.filter((bar) => bar.level >= LEVELS).length, over:clash || load > 1.02 || (work.off && here.length > 0) };
      });
      return { ...lane, bars, depth, cells };
    }

    /* ---- Drawing: a day ---- */
    const face = (lane) => (lane.key === '' ? '<span class="fst-face none"><i class="fas fa-user" aria-hidden="true"></i></span>'
      : `<span class="fst-face${lane.kind === 'person' ? '' : ' square'}">${lane.photo ? `<img src="${esc(lane.photo)}" alt="" loading="lazy" decoding="async">` : lane.kind === 'equipment' ? `<i class="fas ${esc(lane.icon || 'fa-truck')}" aria-hidden="true"></i>` : esc(initials(lane.name))}</span>`);
    const place = (from, until, day) => `--x:${round((Math.max(+from, +day.start) - day.start) / HOUR)};--w:${round((Math.min(+until, +day.end) - Math.max(+from, +day.start)) / HOUR)}`;
    const clock = (item) => (item.all_day ? '' : `${days.time(item.start)} – ${days.time(item.end)}`);
    const flags = (entry, lane) => `${entry.clash ? ' clash' : ''}${entry.out ? ' out' : ''}${entry.ghost ? ' ghost' : ''}${entry.leg?.short ? ' late' : ''}${entry.item.locked ? ' locked' : ''}${entry.item.done ? ' done' : ''}${sky(entry.item) ? ' marked' : ''}${lane.key ? '' : ' nobody'}`;
    const kindColor = (item) => esc(Views.colorOf(item));
    function tip(entry, lane){
      const { item, leg } = entry;
      return [...new Set([item.title, item.project_title, clock(item), item.address])].concat(
        leg?.short ? T('team_late', '{n} min short after {name}', { n:leg.short, name:called(leg.after) }) : '',
        entry.clash ? T('team_clash', 'Booked twice') : '', hands(entry), item.locked ? T('team_locked', 'Locked') : '').filter(Boolean).join('\n');
    }
    /* What a plan does with it: who gets it, or whom it comes from. */
    function hands(entry){
      const change = entry.out || entry.ghost ? plan?.changes?.find((one) => one.event_id === entry.item.id) : null;
      return !change ? '' : entry.out ? T('team_leaves', 'Moves to {name}', { name:nameOf(change.to) }) : change.from ? T('team_comes', 'From {name}', { name:nameOf(change.from) }) : T('team_comes_new', 'Had nobody');
    }
    const nameOf = (key) => model?.lanes.find((lane) => lane.key === key)?.name || source.lanes({ equipment:true }).find((lane) => lane.key === key)?.name || '';
    const marks = (entry) => `${entry.item.locked ? '<i class="fas fa-lock fst-mark" aria-hidden="true"></i>' : ''}${entry.clash ? '<i class="fas fa-triangle-exclamation fst-mark bad" aria-hidden="true"></i>' : ''}${sky(entry.item)}`;
    /* The forecast (source.sky): '' without one. A plan being tried and somebody else's things say nothing about it. */
    const sky = (item) => (source.sky?.warning(item) || '').replace('fsv-sky-stop', 'fst-mark fsv-sky-stop');
    const dayIcon = (day, density = 'icon') => source.sky?.html(source.sky.day(model.items, day.key), density) || '';
    const off = (entry, lane) => (lane.kind === 'equipment' && editable() && !entry.item.locked ? `<button type="button" class="fst-off-btn" data-take="${esc(entry.item.id)}" aria-label="${esc(T('team_take_off', 'Take off'))}" title="${esc(T('team_take_off', 'Take off'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : '');
    const stopAttrs = (entry, lane) => `role="button" tabindex="0" data-item="${esc(entry.item.id)}" data-key="${esc(`item:${entry.item.id}@${entry.ghost ? 'plan' : lane.key}`)}" title="${esc(tip(entry, lane))}" aria-label="${esc(tip(entry, lane).replace(/\n/g, ', '))}"`;
    const canSize = (entry) => editable() && !entry.item.locked && !entry.ghost && !entry.out && entry.item.kind !== 'delivery';
    function stopHtml(entry, lane, day, top){
      const { item } = entry, name = tiled(item);
      const more = item.title !== called(item) ? item.title : street(item.address);
      return `<div class="fst-stop${flags(entry, lane)}" ${stopAttrs(entry, lane)} style="${place(item.start, item.end, day)};top:${top}px;--k:${kindColor(item)}">`
        + `${entry.n ? `<span class="fst-n">${entry.n}</span>` : ''}<span class="fst-text"><b>${esc(name)}</b><small>${esc(brief(item.start))}${more ? `<span> · ${esc(more)}</span>` : ''}</small></span>${marks(entry)}${off(entry, lane)}${canSize(entry) ? '<i class="fst-size" data-size></i>' : ''}</div>`;
    }
    function legHtml(entry, day, top){
      const { leg, item } = entry, gap = item.start - leg.after.end;
      const from = leg.short ? leg.after.end : new Date(item.start - leg.minutes * MINUTE);
      if (leg.short && !gap) return '';
      const words = leg.short ? T('team_drive_short', '{time} drive, {n} min short', { time:span(leg.minutes), n:leg.short }) : T('team_drive_leave', '{time} drive, leave by {at}', { time:span(leg.minutes), at:days.time(from) });
      return `<div class="fst-leg${leg.short ? ' short' : ''}" data-key="${esc(`leg:${leg.after.id}>${item.id}`)}" style="${place(from, item.start, day)};top:${top}px" title="${esc(words)}"><span><i class="fas fa-car" aria-hidden="true"></i> ${leg.minutes}</span></div>`;
    }
    function dayMeter(lane){
      if (!lane.key) return '';
      // Its button already says so, and the name needs the room.
      if (lane.work.off) return dayOff(lane) ? '' : `<span class="fst-sub">${esc(T('team_off', 'Off'))}</span>`;
      const full = lane.work.minutes ? (lane.busy + lane.driving) / lane.work.minutes : 0;
      const words = [T('team_booked', '{busy} of {all}', { busy:span(lane.busy), all:span(lane.work.minutes) }), lane.driving ? T('team_driving', '{time} driving', { time:span(lane.driving) }) : ''].filter(Boolean).join('\n');
      return `<span class="fst-sub" title="${esc(words)}"><span class="fst-meter${full > 1.02 || lane.clash ? ' over' : ''}" role="img" aria-label="${esc(words.replace('\n', ', '))}"><i style="width:${Math.min(100, Math.round(full * 100))}%"></i></span>${lane.driving ? `<span class="fst-drive"><i class="fas fa-car" aria-hidden="true"></i> ${esc(span(lane.driving))}</span>` : ''}</span>`;
    }
    /* The day shown, off for this row or working again. */
    function dayOff(lane){
      if (!isDay() || !lane.key || lane.kind === 'equipment' || !editable() || !source.actions.toggleAvailability) return '';
      const words = lane.work.off ? T('team_day_on', 'Make it a working day') : T('team_day_off', 'Give the day off');
      return `<button type="button" class="fst-dayoff${lane.work.off ? ' on' : ''}" data-dayoff="${esc(lane.key)}" aria-pressed="${lane.work.off}" aria-label="${esc(`${lane.name}: ${words}`)}" title="${esc(words)}"><i class="fas fa-umbrella-beach" aria-hidden="true"></i></button>`;
    }
    const whoHtml = (lane, meter) => `<div class="fst-who">${face(lane)}<span class="fst-id"><b title="${esc(lane.name)}">${esc(lane.name)}</b>${meter}</span>${dayOff(lane)}</div>`;
    const rowAttrs = (lane, extra = '') => `data-lane="${esc(lane.key)}" data-key="${esc(`lane:${lane.key}`)}" style="--c:${lane.color}${extra}"`;
    const STOP = 42, GAP = 4, PAD = 7, STRIP = 24, THIN = 32;
    const stripsTop = (lane) => PAD + lane.whole.length * (STRIP + GAP);
    function dayRow(lane, day){
      const top = stripsTop(lane), quiet = !lane.whole.length && !lane.timed.length;
      const height = quiet ? THIN : Math.max(lane.timed.length ? STOP + PAD * 2 : STRIP + PAD * 2, top + lane.depth * (STOP + GAP) - GAP + PAD);
      const shade = lane.work.off ? [[+day.start, +day.end]] : lane.work.spans ? lane.work.spans.reduce((rest, [from, until]) => rest.flatMap(([a, b]) => [[a, Math.min(b, from)], [Math.max(a, until), b]].filter(([x, y]) => y > x)), [[+day.start, +day.end]]) : [];
      return `<div class="fst-row${quiet ? ' thin' : ''}${lane.key === '' ? ' none' : ''}${lane.work.off ? ' off' : ''}" ${rowAttrs(lane, `;height:${height}px`)}>${whoHtml(lane, quiet && !lane.work.off ? '' : dayMeter(lane))}<div class="fst-track">`
        + shade.map(([from, until]) => `<i class="fst-shade" style="${place(from, until, day)}"></i>`).join('')
        + lane.whole.map((entry, index) => `<div class="fst-stop whole${flags(entry, lane)}" ${stopAttrs(entry, lane)} style="top:${PAD + index * (STRIP + GAP)}px;--k:${kindColor(entry.item)}"><span class="fst-text"><b>${esc(entry.item.title)}</b>${street(entry.item.address) ? `<small>${esc(street(entry.item.address))}</small>` : ''}${marks(entry)}${off(entry, lane)}</span></div>`).join('')
        + lane.timed.map((entry) => `${entry.leg ? legHtml(entry, day, top + entry.level * (STOP + GAP)) : ''}${stopHtml(entry, lane, day, top + entry.level * (STOP + GAP))}`).join('')
        + '</div></div>';
    }
    function dayHtml(){
      const day = model.days[0], count = Math.round((day.end - day.start) / HOUR), now = Date.now();
      const ticks = Array.from({ length:count }, (_, index) => `<span style="--x:${index}">${esc(days.date(+day.start + index * HOUR).toLocaleTimeString(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { hour:'numeric' }))}</span>`).join('');
      return `<div class="fst-head"><div class="fst-corner">${dayIcon(day, 'chip')}</div><div class="fst-ticks">${ticks}</div></div>${model.lanes.map((lane) => dayRow(lane, day)).join('')}${nobodyHtml()}`
        + (day.today ? `<div class="fst-now" style="--x:${round((now - day.start) / HOUR)}"></div>` : '');
    }
    const nobodyHtml = () => (model.lanes.length > 1 ? '' : `<div class="fst-empty"><i class="fas fa-users" aria-hidden="true"></i>${esc(T('team_nobody', 'Nobody to schedule yet'))}</div>`);

    /* ---- Drawing: a week ---- */
    function columns(){
      // Days nobody works and nothing happens on give their room to the others.
      const weight = model.days.map((day, index) => (day.weekend && !model.lanes.some((lane) => lane.cells[index].count) ? .42 : 1));
      const all = weight.reduce((sum, value) => sum + value, 0);
      let at = 0;
      return weight.map((value) => { const column = { left:at / all, width:value / all, small:value < 1 }; at += value; return column; });
    }
    const percent = (value) => `${round(value * 100)}%`;
    const BAR = 24, BAR_GAP = 3;
    function weekMeter(lane){
      if (!lane.key) return '';
      const working = lane.cells.filter((cell) => !cell.off || cell.count), full = working.filter((cell) => cell.load > 0).length;
      const words = T('team_days', '{n} of {all} days', { n:full, all:working.length });
      return `<span class="fst-sub" title="${esc(words)}"><span class="fst-week" role="img" aria-label="${esc(words)}">${lane.cells.map((cell) => `<i class="${cell.over ? 'over' : cell.off ? 'off' : ''}" style="--f:${cell.load ? round(Math.max(.18, Math.min(1, cell.load))) : 0}"></i>`).join('')}</span></span>`;
    }
    function weekRow(lane, at){
      const shown = Math.min(lane.depth, LEVELS), more = lane.cells.some((cell) => cell.more);
      const quiet = !lane.bars.length, height = quiet ? THIN : Math.max(52, 14 + shown * (BAR + BAR_GAP) - BAR_GAP + (more ? 18 : 0));
      const edge = (bar) => `left:calc(${percent(at[bar.from].left)} + 2px);width:calc(${percent(at[bar.until - 1].left + at[bar.until - 1].width - at[bar.from].left)} - 4px)`;
      return `<div class="fst-row week${quiet ? ' thin' : ''}${lane.key === '' ? ' none' : ''}" ${rowAttrs(lane, `;height:${height}px`)}>${whoHtml(lane, quiet ? '' : weekMeter(lane))}<div class="fst-track">`
        + lane.cells.map((cell, index) => `<div class="fst-cell${cell.off ? ' off' : ''}${cell.clash ? ' clash' : ''}${cell.day.today ? ' today' : ''}" style="left:${percent(at[index].left)};width:${percent(at[index].width)}">${cell.more ? `<button type="button" class="fst-more" data-open-day="${cell.day.key}">+${cell.more}</button>` : ''}</div>`).join('')
        + lane.bars.filter((bar) => bar.level < LEVELS).map((bar) => {
          const { item } = bar;
          return `<div class="fst-bar${flags(bar, lane)}${bar.before ? ' before' : ''}${bar.after ? ' after' : ''}" ${stopAttrs(bar, lane)} style="${edge(bar)};top:${7 + bar.level * (BAR + BAR_GAP)}px;--k:${kindColor(item)}">${item.all_day ? '' : `<small>${esc(brief(item.start))}</small>`}<b>${esc(tiled(item))}</b>${marks(bar)}${off(bar, lane)}${canSize(bar) && item.all_day && !bar.after ? '<i class="fst-size" data-size></i>' : ''}</div>`;
        }).join('') + '</div></div>';
    }
    function weekHtml(){
      const at = columns();
      const head = model.days.map((day, index) => `<button type="button" class="fst-day${day.today ? ' today' : ''}" data-open-day="${day.key}" style="left:${percent(at[index].left)};width:${percent(at[index].width)}"><span>${esc(days.format(day.start, { weekday:at[index].small ? 'narrow' : 'short' }))}</span> <b>${day.start.getDate()}</b>${at[index].small ? '' : dayIcon(day)}</button>`).join('');
      return `<div class="fst-head"><div class="fst-corner"></div><div class="fst-ticks">${head}</div></div>${model.lanes.map((lane) => weekRow(lane, at)).join('')}${nobodyHtml()}`;
    }

    /* ---- Drawing: one person at a time ---- */
    const canPlan = () => isDay() && !!source.routes && editable() && model.days[0].key >= days.dayKey() && source.typesShown().sales;
    // A phone's header is full, so the day's two buttons stand beside the person's name.
    function phoneButtons(){
      const button = (name, icon, label, more) => `<button type="button" class="fst-hand${more}" ${name} aria-label="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
      return `<span class="fst-hands">${canPlan() ? button('data-plan', planning ? 'fa-spinner fa-spin' : 'fa-route', T('team_plan', 'Plan route'), '') : ''}${button(`data-map aria-pressed="${mapOn()}"`, 'fa-map', T('team_map', 'Map'), mapOn() ? ' on' : '')}</span>`;
    }
    const worked = (lane) => ((isDay() ? [...lane.whole, ...lane.timed] : lane.bars).filter((entry) => !entry.out).length);
    function personShown(){
      return model.lanes.find((lane) => lane.key === state().person) || model.lanes.find((lane) => lane.key && worked(lane)) || model.lanes[1] || model.lanes[0];
    }
    function pieceHtml(entry, lane){
      const { item } = entry, name = called(item), where = hands(entry) || (item.title !== name ? item.title : street(item.address));
      return `<div class="fst-li${flags(entry, lane)}" ${stopAttrs(entry, lane)} style="--k:${kindColor(item)}">${entry.n ? `<span class="fst-n">${entry.n}</span>` : '<span class="fst-n dot"></span>'}`
        + `<span class="fst-text"><b>${esc(name)}</b><small>${[item.all_day ? T('team_all_day', 'All day') : clock(item), where].filter(Boolean).map(esc).join(' · ')}</small></span>${marks(entry)}`
        + `${editable() && !item.locked && !entry.out && !entry.ghost ? `<button type="button" class="fst-hand" data-hand="${esc(item.id)}" aria-label="${esc(T('team_hand', 'Move'))}"><i class="fas fa-arrow-right-arrow-left" aria-hidden="true"></i></button>` : ''}</div>`;
    }
    function oneHtml(){
      const lane = personShown();
      const faces = `<div class="fst-faces" role="tablist">${model.lanes.map((other) => `<button type="button" role="tab" class="fst-pick${other.key === lane.key ? ' on' : ''}" aria-selected="${other.key === lane.key}" data-pick="${esc(other.key)}" data-lane="${esc(other.key)}" style="--c:${other.color}">${face(other)}${worked(other) ? `<em>${worked(other)}</em>` : ''}<span>${esc(other.kind === 'person' ? other.name.split(/\s+/)[0] : other.name)}</span></button>`).join('')}</div>`;
      const head = `<div class="fst-one-head"><b>${esc(lane.name)}</b>${isDay() ? dayIcon(model.days[0], 'chip') : ''}${isDay() ? dayMeter(lane) : weekMeter(lane)}${dayOff(lane)}${isDay() && ctx.phone() ? phoneButtons() : ''}</div>`;
      let list = '';
      if (isDay()) {
        list = [...lane.whole, ...lane.timed].map((entry) => `${entry.leg ? `<div class="fst-li-leg${entry.leg.short ? ' short' : ''}" data-key="${esc(`leg:${entry.leg.after.id}>${entry.item.id}`)}"><i class="fas fa-car" aria-hidden="true"></i> ${esc(span(entry.leg.minutes))}${entry.leg.short ? ` · ${esc(T('team_short', '{n} min short', { n:entry.leg.short }))}` : ''}</div>` : ''}${pieceHtml(entry, lane)}`).join('')
          || `<div class="fst-free">${esc(lane.work.off ? T('team_off', 'Off') : lane.key ? T('team_free', 'Free') : T('team_all_given', 'Everything has somebody'))}</div>`;
      } else {
        list = lane.cells.map((cell, index) => `<div class="fst-pday${cell.off ? ' off' : ''}${cell.clash ? ' clash' : ''}${cell.day.today ? ' today' : ''}" data-drop-day="${cell.day.key}" data-key="day:${cell.day.key}"><button type="button" class="fst-pday-name" data-open-day="${cell.day.key}"><span>${esc(days.format(cell.day.start, { weekday:'short' }))}</span><b>${cell.day.start.getDate()}</b>${dayIcon(cell.day)}</button><div class="fst-pday-list">${lane.bars.filter((bar) => bar.from <= index && bar.until > index).map((bar) => pieceHtml(bar, lane).replace(/data-key="[^"]*"/, `data-key="${esc(`item:${bar.item.id}@${lane.key}/${index}`)}"`)).join('') || `<span class="fst-free">${esc(cell.off ? T('team_off', 'Off') : lane.key ? T('team_free', 'Free') : '')}</span>`}</div></div>`).join('');
      }
      return `<div class="fst-phone">${faces}<div class="fst-one" data-lane="${esc(lane.key)}" style="--c:${lane.color}">${head}<div class="fst-list">${list}</div></div></div>`;
    }

    /* ---- Putting it on the page: only what differs changes, and what moved glides ---- */
    function put(html){
      if (window.PlatformUI?.patchChildren) window.PlatformUI.patchChildren(grid, html, { key:(node) => node.dataset?.key ?? node.dataset?.pick ?? null });
      else grid.innerHTML = html;
    }
    function render({ move = false, direction = 0, still = false } = {}){
      if (held) { late = true; return; }
      late = false;
      model = read();
      const one = narrow(), html = one ? oneHtml() : isDay() ? dayHtml() : weekHtml();
      const mode = one ? 'one' : range(), other = root.dataset.mode !== mode;
      if (html !== drawn) {
        const fresh = other || !drawn || move || still;
        if (other) { root.dataset.mode = mode; root.classList.toggle('one', one); }
        if (fresh) put(html); else motion.flip(grid, () => put(html));
        drawn = html;
        if (fresh && !still) motion.run(one ? grid.querySelector('.fst-one') : grid, [{ opacity:0, transform:`translateX(${direction * 28}px)` }, { opacity:1, transform:'none' }], { duration:220 });
      }
      size();
      if (other || move) toHours();
      syncMap();
      root.classList.toggle('placing', !!source.placing());
    }
    /* How wide an hour is: the working part of the day fills the room there is, and the rest is a scroll away. */
    function hours(){
      const day = model.days[0], timed = model.lanes.flatMap((lane) => lane.timed || []);
      const at = (value) => (value - day.start) / HOUR;
      const first = Math.max(0, Math.min(9, ...timed.map((entry) => at(entry.item.start)).filter((value) => value >= 0)) - .3);
      return { first, last:Math.min(24, Math.max(17, ...timed.map((entry) => at(entry.item.end)).filter((value) => value <= 24)) + .25) };
    }
    function size(){
      const width = scroll.clientWidth, who = width < 620 ? 150 : width < 1100 ? 188 : 208;
      grid.style.setProperty('--who', `${who}px`);
      if (narrow()) { grid.style.minWidth = ''; return; }
      if (isDay()) {
        const { first, last } = hours();
        const left = scroll.scrollLeft / hour, before = hour;
        hour = Math.max(MIN_HOUR, Math.floor((width - who) / (last - first)));
        grid.style.setProperty('--h', `${hour}px`);
        grid.style.minWidth = `${who + hour * ((model.days[0].end - model.days[0].start) / HOUR)}px`;
        if (hour !== before) scroll.scrollLeft = left * hour;
      } else {
        // A room a little under the least width squeezes the days: a sliver of sideways scroll helps nobody.
        const least = who + model.days.length * MIN_DAY * .86;
        grid.style.minWidth = width >= least * .8 ? '' : `${least}px`;
      }
    }
    const toHours = () => { if (!narrow() && isDay()) scroll.scrollLeft = Math.round(hours().first * hour); else scroll.scrollLeft = 0; };

    /* ---- The map ---- */
    function routes(){
      const lanes = narrow() ? [personShown()] : model.lanes.filter((lane) => lane.kind !== 'equipment');
      return lanes.map((lane) => ({
        key:lane.key, color:lane.color, name:lane.key ? lane.name : '', line:!!lane.key,
        stops:[...lane.whole, ...lane.timed].filter((entry) => !entry.out && (entry.item.place || entry.item.address)).map((entry) => ({ id:entry.item.id, label:entry.n || '', icon:entry.n ? '' : lane.key ? 'fa-helmet-safety' : 'fa-question', title:[called(entry.item), clock(entry.item)].filter(Boolean).join(' · '), place:entry.item.place, address:entry.item.address, ghost:entry.ghost }))
      })).filter((route) => route.stops.length);
    }
    /* Where the company works, for a map with nothing of its own to show. */
    const around = () => { const near = model.items.filter((item) => item.place); return (near.length ? near : source.items({ from:days.addDays(model.days[0].start, -45), until:days.addDays(model.days[0].start, 45) }).filter((item) => item.place)).slice(0, 60).map((item) => item.place); };
    function syncMap(){
      const on = mapOn(), under = on && (narrow() || el.clientWidth < MAP_BESIDE);
      root.classList.toggle('map-under', under);
      root.classList.toggle('map-beside', on && !under);
      if (on !== !side.hidden && !side.dataset.moving) slideMap(on, under, !settled);
      if (!on) return;
      if (map) { map.update(routes(), { scope:`${model.days[0].key}${narrow() ? `|${personShown().key}` : ''}`, around:around() }); return; }
      if (mapLoading) return;
      mapLoading = true;
      Views.file('team-map.js').then(() => {
        if (!alive) return;
        map = window.FirstMateTeamMap.create(side.firstElementChild, {
          hover:(id, lane) => { map.hot(id, lane); warm(id, lane); },
          tap:(id, lane) => { reveal(id, lane); if (!narrow()) return; const node = grid.querySelector(`[data-item="${CSS.escape(id)}"]`); if (node) source.actions.open(id, node); }
        });
        if (isDay()) map.update(routes(), { scope:model.days[0].key, around:around() });
      }).catch(() => { mapLoading = false; });
    }
    const toggleMap = () => { ctx.set({ state:{ map:!mapOn() } }); ctx.headerChanged(); };
    async function slideMap(on, under, still = false){
      side.dataset.moving = '1';
      if (on) side.hidden = false;
      const edge = under ? 'height' : 'width', full = side.getBoundingClientRect()[edge];
      side.style.setProperty('--full', `${full}px`);
      root.classList.add('map-moving');
      const frames = [{ [edge]:'0px' }, { [edge]:`${full}px` }];
      if (!still) await motion.run(side, on ? frames : frames.reverse(), { duration:260 });
      root.classList.remove('map-moving');
      delete side.dataset.moving;
      if (!alive) return;
      if (!on) side.hidden = true;
      size();
      map?.size();
      // Pressed again while it moved.
      if (mapOn() === side.hidden) syncMap();
    }
    function warm(id = '', lane = ''){
      grid.querySelectorAll('.hot').forEach((node) => node.classList.remove('hot'));
      if (id) grid.querySelectorAll(`[data-item="${CSS.escape(id)}"]`).forEach((node) => node.classList.add('hot'));
      else if (lane) grid.querySelector(`.fst-row[data-lane="${CSS.escape(lane)}"]`)?.classList.add('hot');
    }

    /* ---- Where something dragged would land ---- */
    const laneOf = (key) => model.lanes.find((lane) => lane.key === key);
    const heldBy = (lane) => (isDay() ? [...lane.whole, ...lane.timed] : lane.bars).filter((entry) => !entry.out).map((entry) => entry.item);
    function judge(item, lane, spot){
      const probe = { id:item.id || '__new', start:spot.start, end:spot.end, all_day:spot.all_day, parent_id:item.parent_id || '', assignees:[{ key:lane.key }] };
      const others = heldBy(lane).filter((other) => other.id !== probe.id).map((other) => ({ ...other, assignees:[{ key:lane.key }] }));
      const clash = !!lane.key && source.doubleBooked([...others, probe]).has(probe.id);
      let away = false;
      if (lane.key) for (const day of model.days) {
        if (spot.start >= day.end || spot.end <= day.start) continue;
        const work = workday(lane.key, day);
        if (work.off || (!spot.all_day && work.spans && !work.spans.some(([from, until]) => +spot.start >= from && +spot.end <= until))) away = true;
      }
      return { ...spot, assignee:lane.key || null, lane:lane.key, clash, away };
    }
    /* The first time that day this lane has nothing, for a visit dropped on a day rather than an hour. */
    function opening(lane, day, minutes){
      const work = workday(lane.key, day), from = work.spans?.[0]?.[0] || +day.start + 9 * HOUR;
      const taken = heldBy(lane).filter((item) => !item.all_day && item.start < day.end && item.end > day.start).sort((a, b) => a.start - b.start);
      let start = from;
      taken.forEach((item) => { if (item.start < start + minutes * MINUTE && item.end > start) start = Math.ceil(+item.end / (30 * MINUTE)) * 30 * MINUTE; });
      return days.date(start);
    }
    const wantsHours = (item) => (item.start && item.all_day !== undefined ? !item.all_day : item.kind === 'visit' || (item.kind === 'other' && isDay()));
    const minutesOf = (item) => (item.start && item.end ? (item.end - item.start) / MINUTE : item.minutes || 60);
    const snapped = (day, minutes) => days.date(+day.start + Math.max(0, Math.min((day.end - day.start) / MINUTE - SNAP, Math.round(minutes / SNAP) * SNAP)) * MINUTE);
    function spotAt(point, item, { grab = 0, column = 0, from } = {}){
      const area = scroll.getBoundingClientRect();
      if (point.x < area.left || point.x > area.right || point.y < area.top || point.y > area.bottom) return null;
      if (narrow()) return spotInList(point, item);
      const row = [...grid.querySelectorAll('.fst-row')].find((node) => { const box = node.getBoundingClientRect(); return point.y >= box.top && point.y < box.bottom; });
      const lane = row && laneOf(row.dataset.lane);
      if (!lane || (from?.startsWith('equipment:') && lane.kind !== 'equipment')) return null;
      const track = row.querySelector('.fst-track').getBoundingClientRect();
      const overName = point.x < area.left + row.querySelector('.fst-who').offsetWidth || (lane.kind === 'equipment' && !from?.startsWith('equipment:') && item.start);
      const timed = wantsHours(item), length = minutesOf(item) * MINUTE;
      if (isDay()) {
        const day = model.days[0];
        if (!timed) return judge(item, lane, { start:item.start || day.start, end:item.end || days.addDays(day.start, item.days || 1), all_day:true });
        const start = overName && item.start ? item.start : overName ? opening(lane, day, minutesOf(item)) : snapped(day, (point.x - track.left) / hour * 60 - grab);
        return judge(item, lane, { start, end:days.date(+start + length), all_day:false });
      }
      const at = columns(), share = (point.x - track.left) / track.width;
      const index = overName ? column : Math.max(0, at.findIndex((entry, position) => share < entry.left + entry.width || position === at.length - 1));
      if (timed) {
        const day = model.days[index], known = item.start && item.end;
        const own = known ? model.days.findIndex((entry) => item.start >= entry.start && item.start < entry.end) : -1;
        const start = known ? moveDays(item.start, index - Math.max(0, own)) : opening(lane, day, minutesOf(item));
        return judge(item, lane, { start, end:days.date(+start + length), all_day:false });
      }
      const by = index - column, start = item.start ? moveDays(item.start, by) : model.days[index].start;
      return judge(item, lane, { start, end:item.start && item.end ? moveDays(item.end, by) : days.addDays(start, item.days || 1), all_day:true });
    }
    /* The same clock time some days on, across a clock change too. */
    const moveDays = (value, by) => days.addDays(value, by);
    /* On a phone the list is the day: over a face it goes to them, between two visits it goes into the time between. */
    function spotInList(point, item){
      const pick = [...grid.querySelectorAll('[data-pick]')].find((node) => { const box = node.getBoundingClientRect(); return point.x >= box.left && point.x < box.right && point.y >= box.top && point.y < box.bottom; });
      const day = model.days[0], timed = wantsHours(item), minutes = minutesOf(item);
      // What waits for a person has a time but says only how long it takes.
      if (item.start && !item.end) item = { ...item, end:timed ? days.date(+item.start + minutes * MINUTE) : days.addDays(item.start, item.days || 1), all_day:!timed };
      if (pick) {
        const lane = laneOf(pick.dataset.pick);
        if (item.start) return { ...judge(item, lane, { start:item.start, end:item.end, all_day:item.all_day }), node:pick };
        const start = timed ? opening(lane, day, minutes) : day.start;
        return { ...judge(item, lane, { start, end:timed ? days.date(+start + minutes * MINUTE) : days.addDays(start, item.days || 1), all_day:!timed }), node:pick };
      }
      const lane = personShown();
      if (!isDay()) {
        const node = [...grid.querySelectorAll('[data-drop-day]')].find((entry) => { const box = entry.getBoundingClientRect(); return point.y >= box.top && point.y < box.bottom; });
        const target = model.days.find((entry) => entry.key === node?.dataset.dropDay);
        if (!target) return null;
        if (!item.start) { const start = timed ? opening(lane, target, minutes) : target.start; return { ...judge(item, lane, { start, end:timed ? days.date(+start + minutes * MINUTE) : days.addDays(start, item.days || 1), all_day:!timed }), node }; }
        const by = days.between(item.start, target.start);
        return { ...judge(item, lane, { start:moveDays(item.start, by), end:moveDays(item.end, by), all_day:item.all_day }), node };
      }
      if (!timed) return { ...judge(item, lane, { start:item.start || day.start, end:item.end || days.addDays(day.start, item.days || 1), all_day:true }), node:grid.querySelector('.fst-list') };
      const rows = [...grid.querySelectorAll('.fst-list [data-item]')].map((node) => ({ node, item:source.item(node.dataset.item) })).filter((row) => row.item && !row.item.all_day && row.item.id !== item.id);
      const after = rows.filter((row) => { const box = row.node.getBoundingClientRect(); return point.y > box.top + box.height / 2; });
      const before = after[after.length - 1], next = rows[after.length];
      const drive = source.routes ? source.routes.drive(day.key) : () => null;
      const legIn = (before && item.id && drive(before.item.id, item.id)) || 0, legOut = (next && item.id && drive(item.id, next.item.id)) || 0;
      const up = (value) => Math.ceil(value / (SNAP * MINUTE)) * SNAP * MINUTE, down = (value) => Math.floor(value / (SNAP * MINUTE)) * SNAP * MINUTE;
      let start = before ? up(+before.item.end + legIn * MINUTE) : next ? down(+next.item.start - (legOut + minutes) * MINUTE) : +(item.start || opening(lane, day, minutes));
      // Dropped where it already is: nothing changes.
      if (item.start && (!before || item.start >= before.item.end) && (!next || item.end <= next.item.start)) start = +item.start;
      return { ...judge(item, lane, { start:days.date(start), end:days.date(start + minutes * MINUTE), all_day:false }), between:next?.node || null, last:before?.node || null };
    }
    function showLanding(spot, item){
      if (!spot) { clearLanding(); return; }
      if (!landing) { landing = document.createElement('div'); landing.className = 'fst-land'; landing.setAttribute('aria-hidden', 'true'); }
      if (!landing.isConnected) grid.append(landing);
      const state = `${spot.clash ? ' clash' : ''}${spot.away ? ' away' : ''}`;
      const when = spot.all_day ? days.between(spot.start, spot.end) > 1 ? `${days.format(spot.start, { month:'short', day:'numeric' })} – ${days.format(days.addDays(spot.end, -1), { month:'short', day:'numeric' })}` : `${days.format(spot.start, { weekday:'short' })} ${days.date(spot.start).getDate()}` : days.time(spot.start);
      const icon = spot.clash ? '<i class="fas fa-triangle-exclamation"></i> ' : spot.away ? '<i class="fas fa-moon"></i> ' : '';
      landing.innerHTML = `<span>${icon}${esc(when)}</span>`;
      grid.querySelectorAll('.over-me').forEach((node) => node.classList.remove('over-me'));
      const home = grid.getBoundingClientRect();
      let box;
      if (narrow()) {
        landing.className = `fst-land list${state}${spot.node ? ' whole' : ''}`;
        const node = spot.node || spot.between || spot.last || grid.querySelector('.fst-list'), rect = node.getBoundingClientRect();
        if (spot.node) { spot.node.classList.add('over-me'); box = { left:rect.left, top:rect.top, width:rect.width, height:rect.height }; }
        else box = { left:rect.left + 8, top:(spot.between ? rect.top : rect.bottom) - 1, width:rect.width - 16, height:2 };
      } else {
        landing.className = `fst-land${state}`;
        const row = grid.querySelector(`.fst-row[data-lane="${CSS.escape(spot.lane)}"]`), lane = laneOf(spot.lane), track = row.querySelector('.fst-track').getBoundingClientRect();
        row.classList.add('over-me');
        if (isDay()) {
          const day = model.days[0];
          if (spot.all_day) box = { left:track.left, top:track.top + PAD, width:track.width, height:STRIP };
          else box = { left:track.left + (spot.start - day.start) / HOUR * hour, top:track.top + stripsTop(lane), width:(spot.end - spot.start) / HOUR * hour - 2, height:Math.min(STOP, track.height - PAD * 2) };
        } else {
          const at = columns(), from = Math.max(0, days.between(model.days[0].start, spot.start)), until = Math.min(at.length, Math.max(from + 1, spot.all_day ? days.between(model.days[0].start, spot.end) : from + 1));
          const own = item?.id ? lane.bars.find((bar) => bar.item.id === item.id) : null;
          const busy = lane.bars.filter((bar) => bar !== own && bar.from < until && bar.until > from).map((bar) => bar.level);
          let level = 0;
          while (busy.includes(level)) level += 1;
          if (from >= at.length) { clearLanding(); return; }
          const y = Math.min(track.height - BAR - 4, 7 + level * (BAR + BAR_GAP));
          box = { left:track.left + at[from].left * track.width + 2, top:track.top + Math.max(4, y), width:(at[until - 1].left + at[until - 1].width - at[from].left) * track.width - 4, height:BAR };
        }
      }
      Object.assign(landing.style, { left:`${box.left - home.left}px`, top:`${box.top - home.top}px`, width:`${Math.max(8, box.width)}px`, height:`${box.height}px` });
    }
    function clearLanding(){
      grid.querySelectorAll('.over-me').forEach((node) => node.classList.remove('over-me'));
      const node = landing;
      landing = null;
      if (node) motion.leave(node, 'fade');
    }

    /* ---- Gestures ---- */
    const hold = (value) => { held = value; if (value) map?.hot('', ''); else if (late) render(); };
    async function settle(item, spot, from){
      const same = +spot.start === +item.start && +spot.end === +item.end, stays = spot.lane === from, given = spot.lane.startsWith('equipment:');
      if (same && stays) return;
      if (!stays && given) { await source.actions.holdEquipment?.(item.id, from.startsWith('equipment:') ? from : null, spot.lane); if (same || !from.startsWith('equipment:')) return; }
      // Already on it: the drop only takes it off the other row.
      await source.actions.move(item.id, { ...(same ? {} : { start:spot.start, end:spot.end, all_day:spot.all_day }), ...(stays || given ? {} : { from:from || null, to:spot.lane || null }) });
    }
    function lift(event, node, item, from){
      const box = node.getBoundingClientRect(), day = model.days[0];
      const grab = isDay() && !narrow() && !item.all_day ? (event.clientX - box.left) / hour * 60 + Math.max(0, (day.start - item.start) / MINUTE) : 0;
      let column = 0;
      if (!isDay() && !narrow()) {
        const track = node.closest('.fst-track').getBoundingClientRect(), share = (event.clientX - track.left) / track.width;
        column = Math.max(0, columns().findIndex((entry, index, all) => share < entry.left + entry.width || index === all.length - 1));
      }
      let spot = null;
      let last = null;
      const track = (point) => { last = point; spot = spotAt(point, item, { grab, column, from }); showLanding(spot, item); };
      // Held at an end of the faces, the ones out of sight come in.
      const glide = () => {
        const strip = held && last && grid.querySelector('.fst-faces');
        if (!strip) return;
        const area = strip.getBoundingClientRect(), pull = last.y < area.top || last.y > area.bottom ? 0 : last.x < area.left + 44 ? last.x - area.left - 44 : last.x > area.right - 44 ? last.x - area.right + 44 : 0;
        if (pull) { const at = strip.scrollLeft; strip.scrollLeft += pull / 5; if (strip.scrollLeft !== at) track(last); }
        requestAnimationFrame(glide);
      };
      drag(event, {
        ghost(){ const chip = document.createElement('div'); chip.textContent = called(item); return chip; },
        start(point){ hold(true); swiping = false; node.classList.add('lifted'); window.PlatformUI?.hideTooltip?.(); track(point); if (narrow()) requestAnimationFrame(glide); },
        move:track,
        drop(){ node.classList.remove('lifted'); clearLanding(); const to = spot; hold(false); if (to) settle(item, to, from); },
        cancel(){ node.classList.remove('lifted'); clearLanding(); hold(false); },
        scroller:scroll
      });
    }
    function stretch(event, node, item){
      const lane = laneOf(node.closest('[data-lane]').dataset.lane), track = node.closest('.fst-track').getBoundingClientRect();
      let spot = null;
      const follow = (point) => {
        let end;
        if (isDay()) { const day = model.days[0], left = node.closest('.fst-track').getBoundingClientRect().left; end = days.date(Math.max(+item.start + SNAP * MINUTE, +snapped(day, (point.x - left) / hour * 60))); }
        else { const at = columns(), share = (point.x - track.left) / track.width, index = Math.max(0, at.findIndex((entry, position) => share < entry.left + entry.width || position === at.length - 1)); end = model.days[index].end > item.start ? model.days[index].end : days.addDays(item.start, 1); }
        spot = judge(item, lane, { start:item.start, end, all_day:item.all_day });
        showLanding(spot, item);
        if (landing) landing.firstElementChild.lastChild.textContent = item.all_day ? T('team_length_days', '{n} days', { n:days.between(item.start, end) }) : days.time(end);
      };
      drag(event, {
        start(point){ hold(true); node.classList.add('lifted'); window.PlatformUI?.hideTooltip?.(); follow(point); },
        move:follow,
        drop(){ node.classList.remove('lifted'); clearLanding(); const to = spot; hold(false); if (to && +to.end !== +item.end) source.actions.move(item.id, { start:item.start, end:to.end, all_day:item.all_day }); },
        cancel(){ node.classList.remove('lifted'); clearLanding(); hold(false); },
        scroller:scroll
      });
    }
    /* An empty hour: a click makes an hour there, a drag makes as long as it is; with something picked to place, that goes there. */
    function draft(point, until = null){
      const placing = source.placing();
      const row = document.elementFromPoint(point.x, point.y)?.closest('.fst-row');
      const lane = row && laneOf(row.dataset.lane);
      if (!lane || lane.kind === 'equipment') return null;
      const kind = placing ? (placing.kind === 'sales' ? 'visit' : 'job') : isDay() || lane.works?.sales ? 'visit' : 'job';
      const spot = spotAt(point, { id:'', kind, start:null, minutes:60 }, { grab:SNAP / 2 });
      if (!spot) return null;
      if (until && isDay()) {
        const track = row.querySelector('.fst-track').getBoundingClientRect(), a = snapped(model.days[0], (point.x - track.left) / hour * 60), b = snapped(model.days[0], (until.x - track.left) / hour * 60);
        Object.assign(spot, judge({ id:'' }, lane, { start:a < b ? a : b, end:Math.abs(b - a) < 30 * MINUTE ? days.date(+(a < b ? a : b) + 30 * MINUTE) : a < b ? b : a, all_day:false }));
      }
      return spot;
    }
    function make(spot, node){
      if (!spot) return;
      const target = { start:spot.start, end:spot.end, all_day:spot.all_day, assignee:spot.assignee };
      if (source.placing()) source.actions.place(target); else source.actions.create(target, node);
    }
    const onDown = (event) => {
      if (event.button || event.target.closest('button:not([data-pick]):not([data-open-day])')) return;
      const node = event.target.closest('[data-item]'), row = event.target.closest('[data-lane]');
      // A finger that moves at once swipes to the next person; one that stays picks the visit up.
      if (narrow()) swipe(event);
      if (node) {
        const item = source.item(node.dataset.item);
        if (!item || !editable() || item.locked || node.matches('.ghost,.out') || item.kind === 'delivery') return;
        if (event.target.closest('[data-size]')) stretch(event, node, item); else lift(event, node, item, row.dataset.lane);
        return;
      }
      if (narrow()) return;
      if (event.pointerType !== 'mouse' || !isDay() || !editable() || source.placing() || !event.target.closest('.fst-track')) return;
      const origin = { x:event.clientX, y:event.clientY };
      let spot = null;
      const follow = (point) => { spot = draft(origin, point); showLanding(spot); if (landing && spot) landing.firstElementChild.textContent = `${days.time(spot.start)} – ${days.time(spot.end)}`; };
      drag(event, { start:() => hold(true), move:follow, drop(){ clearLanding(); hold(false); make(spot, row); }, cancel(){ clearLanding(); hold(false); }, scroller:scroll });
    };
    const onClick = (event) => {
      const take = event.target.closest('[data-take]');
      if (take) { event.stopPropagation(); source.actions.holdEquipment?.(take.dataset.take, take.closest('[data-lane]').dataset.lane, null); return; }
      const rest = event.target.closest('[data-dayoff]');
      if (rest) {
        if (rest.disabled) return;
        rest.disabled = true;
        Promise.resolve(source.actions.toggleAvailability(rest.dataset.dayoff, model.days[0].key)).finally(() => { rest.disabled = false; });
        return;
      }
      const hand = event.target.closest('[data-hand]');
      if (hand) { openTray(hand.dataset.hand, hand.closest('[data-lane]').dataset.lane); return; }
      if (event.target.closest('[data-map]')) { toggleMap(); return; }
      if (event.target.closest('[data-plan]')) { if (!plan || plan.note) preview(); return; }
      const pick = event.target.closest('[data-pick]');
      if (pick) { show(pick.dataset.pick); return; }
      // With something picked to place, a tap on a day puts it there for whoever is shown.
      if (narrow() && editable() && source.placing() && !event.target.closest('[data-item],[data-open-day]')) {
        const spot = spotInList({ x:event.clientX, y:event.clientY }, source.placing());
        if (spot) { make(spot); return; }
      }
      const day = event.target.closest('[data-open-day]');
      if (day) { ctx.set({ range:'day', date:days.fromKey(day.dataset.openDay) }); ctx.headerChanged(); return; }
      const node = event.target.closest('[data-item]');
      if (node) { source.actions.open(node.dataset.item, node); return; }
      if (!narrow() && editable() && event.target.closest('.fst-track')) make(draft({ x:event.clientX, y:event.clientY }), event.target);
    };
    const onKey = (event) => {
      if (!['Enter', ' '].includes(event.key) || !event.target.matches('[data-item]')) return;
      event.preventDefault();
      source.actions.open(event.target.dataset.item, event.target);
    };
    /* The hour under the pointer, before it is pressed. */
    const onHover = (event) => {
      if (event.pointerType !== 'mouse' || held || narrow()) return;
      const node = event.target.closest('[data-item]'), row = event.target.closest('.fst-row');
      if (map && mapOn()) { const lane = row?.dataset.lane || ''; map.hot(node?.dataset.item || '', row ? lane : ''); if (!node && !lane) map.hot('', ''); }
      const free = editable() && isDay() && !node && event.target.closest('.fst-track') ? draft({ x:event.clientX, y:event.clientY }) : null;
      let hint = grid.querySelector('.fst-hint');
      if (!free) { hint?.remove(); return; }
      if (!hint) { hint = document.createElement('div'); hint.className = 'fst-hint'; hint.innerHTML = '<i class="fas fa-plus" aria-hidden="true"></i> <span></span>'; }
      const track = row.querySelector('.fst-track');
      if (hint.parentElement !== track) track.append(hint);
      hint.style.cssText = `${place(free.start, free.end, model.days[0])};top:${stripsTop(laneOf(row.dataset.lane))}px`;
      hint.lastElementChild.textContent = days.time(free.start);
    };
    const onLeave = () => { grid.querySelector('.fst-hint')?.remove(); map?.hot('', ''); };

    /* ---- One person at a time: a swipe or a face ---- */
    function show(key, direction = null){
      const now = personShown().key;
      if (key === now || key === undefined) return;
      const list = model.lanes.map((lane) => lane.key), way = direction ?? Math.sign(list.indexOf(key) - list.indexOf(now));
      ctx.set({ state:{ person:key } });
      const one = grid.querySelector('.fst-one');
      motion.run(one, [{ opacity:0, transform:`translateX(${way * 48}px)` }, { opacity:1, transform:'none' }], { duration:220 });
      const pick = grid.querySelector(`[data-pick="${CSS.escape(key)}"]`), strip = pick?.parentElement;
      strip?.scrollTo({ left:pick.offsetLeft - strip.clientWidth / 2 + pick.clientWidth / 2, behavior:motion.still() ? 'auto' : 'smooth' });
    }
    function swipe(down){
      const one = down.target.closest('.fst-one');
      if (!one || down.pointerType === 'mouse') return;
      let going = false, dx = 0;
      const list = model.lanes.map((lane) => lane.key), at = list.indexOf(personShown().key), started = performance.now();
      const move = (event) => {
        if (event.pointerId !== down.pointerId) return;
        dx = event.clientX - down.clientX;
        const dy = event.clientY - down.clientY;
        if (!going) { if (document.documentElement.classList.contains('fsv-dragging') || Math.abs(dy) > 12) { end(); return; } if (Math.abs(dx) < 12) return; going = swiping = true; hold(true); }
        const edge = !list[at + (dx < 0 ? 1 : -1)] && list[at + (dx < 0 ? 1 : -1)] !== '';
        one.style.translate = `${edge ? dx / 4 : dx}px 0`;
      };
      const end = (event) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
        if (!going) return;
        swiping = false;
        const fast = Math.abs(dx) > 40 && performance.now() - started < 260, next = list[at + (dx < 0 ? 1 : -1)];
        hold(false);
        const from = one.style.translate;
        one.style.translate = '';
        if (event?.type === 'pointerup' && next !== undefined && (fast || Math.abs(dx) > one.clientWidth * .3)) show(next, dx < 0 ? 1 : -1);
        else motion.run(one, [{ translate:from }, { translate:'0 0' }], { duration:200 });
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    }

    /* ---- The tray: who, and when, without dragging ---- */
    let tray = null;
    function closeTray(){
      if (!tray) return;
      const { shade, sheet, escape } = tray;
      tray = null;
      document.removeEventListener('keydown', escape, true);
      motion.run(shade, [{ opacity:1 }, { opacity:0 }], { duration:180, fill:'forwards' }).then(() => shade.remove());
      motion.run(sheet, [{ transform:sheet.style.transform || 'none' }, { transform:'translateY(100%)' }], { duration:200, fill:'forwards' }).then(() => sheet.remove());
    }
    /* The tray follows a finger down, and closes when it is let go far enough or fast enough. */
    function pull(down, sheet){
      let dy = 0;
      const started = performance.now();
      const move = (event) => { if (event.pointerId !== down.pointerId) return; dy = Math.max(0, event.clientY - down.clientY); sheet.style.transform = dy ? `translateY(${dy}px)` : ''; };
      const end = (event) => {
        if (event.pointerId !== down.pointerId) return;
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
        if (tray?.sheet !== sheet) return;
        if (event.type === 'pointerup' && (dy > sheet.clientHeight * .3 || (dy > 30 && performance.now() - started < 260))) { closeTray(); return; }
        const from = sheet.style.transform;
        sheet.style.transform = '';
        if (from) motion.run(sheet, [{ transform:from }, { transform:'none' }], { duration:180 });
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    }
    function openTray(id, from){
      closeTray();
      const item = source.item(id);
      if (!item) return;
      const shade = document.createElement('div'), sheet = document.createElement('div');
      shade.className = 'fst-tray-shade';
      sheet.className = 'fst-tray';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-label', item.title);
      let start = item.start;
      const byDay = item.all_day || !isDay(), length = item.end - item.start, step = (by) => (byDay ? moveDays(start, by) : days.date(+start + by * SNAP * MINUTE));
      const words = () => (byDay ? days.format(start, { weekday:'short', month:'short', day:'numeric' }) : days.time(start));
      const clockOf = (value) => { const at = days.date(value); return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; };
      const typed = () => (byDay ? days.dayKey(start) : clockOf(start));
      const endAt = () => (item.all_day ? moveDays(item.end, days.between(item.start, start)) : days.date(+start + length));
      const draw = () => {
        const lanes = model.lanes.filter((lane) => lane.kind !== 'equipment' && (!lane.key || lane.key === from || model.invited.includes(lane.key)));
        const html = `<div class="fst-tray-top"><div class="fst-tray-grip"></div><div class="fst-tray-head"><b>${esc(called(item))}</b><button type="button" data-close aria-label="${esc(T('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div></div>`
          + `<div class="fst-tray-when"><button type="button" data-step="-1" aria-label="${esc(T('team_earlier', 'Earlier'))}"><i class="fas fa-minus" aria-hidden="true"></i></button><label class="fst-when"><span>${esc(words())}</span><input type="${byDay ? 'date' : 'time'}" data-when value="${typed()}" aria-label="${esc(byDay ? T('team_day', 'Day') : T('team_time', 'Time'))}"></label><button type="button" data-step="1" aria-label="${esc(T('team_later', 'Later'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>${+start !== +item.start ? `<button type="button" class="fst-go" data-save>${esc(T('team_save', 'Save'))}</button>` : ''}</div>`
          + `<div class="fst-tray-who">${lanes.map((lane) => { const seen = judge(item, lane, { start, end:endAt(), all_day:item.all_day }); return `<button type="button" data-give="${esc(lane.key)}" class="${lane.key === from ? 'on' : ''}" style="--c:${lane.color}">${face(lane)}<span>${esc(lane.name)}</span>${seen.clash ? `<em class="bad">${esc(T('team_busy', 'Busy'))}</em>` : seen.away ? `<em>${esc(T('team_off', 'Off'))}</em>` : ''}${lane.key === from ? '<i class="fas fa-check" aria-hidden="true"></i>' : ''}</button>`; }).join('')}</div>`;
        if (window.PlatformUI?.patchChildren && sheet.childElementCount) window.PlatformUI.patchChildren(sheet, html); else sheet.innerHTML = html;
      };
      draw();
      sheet.addEventListener('click', (event) => {
        const move = event.target.closest('[data-step]'), give = event.target.closest('[data-give]');
        if (move) { start = step(Number(move.dataset.step)); draw(); return; }
        if (event.target.closest('[data-close]')) { closeTray(); return; }
        const to = give ? give.dataset.give : event.target.closest('[data-save]') ? from : null;
        if (to === null) return;
        closeTray();
        settle(item, { lane:to, start, end:endAt(), all_day:item.all_day }, from);
      });
      // The shared date and time picker opens from the field; a cleared one keeps what it was.
      sheet.addEventListener('change', (event) => {
        if (!event.target.matches('[data-when]')) return;
        const value = event.target.value;
        if (value && byDay) start = moveDays(start, days.between(start, days.fromKey(value)));
        else if (value) { const [h, m] = value.split(':').map(Number), at = days.date(start); at.setHours(h, m, 0, 0); start = at; }
        draw();
      });
      sheet.addEventListener('pointerdown', (event) => { if (!event.button && event.target.closest('.fst-tray-top') && !event.target.closest('button')) pull(event, sheet); });
      shade.addEventListener('click', closeTray);
      const escape = (event) => { if (event.key === 'Escape') { event.stopPropagation(); closeTray(); } };
      document.addEventListener('keydown', escape, true);
      root.append(shade, sheet);
      tray = { shade, sheet, escape };
      motion.run(shade, [{ opacity:0 }, { opacity:1 }], { duration:200 });
      motion.run(sheet, [{ transform:'translateY(100%)' }, { transform:'none' }], { duration:260 });
      sheet.querySelector('.on')?.scrollIntoView({ block:'nearest' });
    }

    /* ---- Plan route ---- */
    const REASONS = {
      locked:() => T('team_why_locked', 'Locked'), several_assignees:() => T('team_why_several', 'More than one person'), no_address:() => T('team_why_address', 'No address'),
      not_on_map:() => T('team_why_map', 'Address not found'), nobody_free:() => T('team_why_nobody', 'Nobody is free')
    };
    let leftOpen = false;
    function barHtml(){
      if (!plan) return '';
      if (plan.note) return `<div class="fst-plan note" data-key="plan"><i class="fas ${plan.icon}" aria-hidden="true"></i><span>${esc(plan.note)}</span><button type="button" class="fst-x" data-discard aria-label="${esc(T('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>`;
      const { before, after } = plan.drive_minutes, count = plan.changes.length, left = plan.left_out;
      return `<div class="fst-plan" data-key="plan"><div class="fst-left" ${leftOpen ? '' : 'hidden'}>${left.map((entry) => `<button type="button" data-left="${esc(entry.event_id)}"><b>${esc(entry.project_title)}</b><span>${esc(REASONS[entry.reason]?.() || '')}</span></button>`).join('')}</div>`
        + `<div class="fst-plan-row"><span class="fst-plan-sum"><b>${esc(T('team_plan_drive', '{time} driving', { time:span(after) }))}</b>${before !== after ? `<small>${esc(T('team_plan_was', 'was {time}', { time:span(before) }))}</small>` : ''}</span>`
        + `<span class="fst-plan-count">${esc(count === 1 ? T('team_plan_one', '1 visit changes hands') : T('team_plan_many', '{n} visits change hands', { n:count }))}</span>`
        + (left.length ? `<button type="button" class="fst-plan-left" data-left-out aria-expanded="${leftOpen}">${esc(T('team_plan_left', '{n} left out', { n:left.length }))} <i class="fas fa-chevron-up" aria-hidden="true"></i></button>` : '')
        + `<span class="fst-plan-go"><button type="button" data-discard${plan.busy ? ' disabled' : ''}>${esc(T('team_discard', 'Discard'))}</button><button type="button" class="fst-go" data-apply${plan.busy ? ' disabled' : ''}>${plan.busy ? '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ' : ''}${esc(T('team_apply', 'Apply'))}</button></span></div></div>`;
    }
    function drawBar(){
      const html = barHtml(), had = foot.firstElementChild;
      if (!html) { if (had) motion.run(had, [{ transform:'none', opacity:1 }, { transform:'translateY(130%)', opacity:0 }], { duration:200, fill:'forwards' }).then(() => { if (!plan) foot.replaceChildren(); }); }
      else if (had && window.PlatformUI?.patchChildren && had.getAnimations().length === 0) window.PlatformUI.patchChildren(foot, html);
      else { foot.innerHTML = html; motion.run(foot.firstElementChild, [{ transform:'translateY(130%)', opacity:0 }, { transform:'none', opacity:1 }], { duration:260 }); }
      root.classList.toggle('planned', !!plan && !plan.note);
    }
    function setPlan(next){
      clearTimeout(noteTimer);
      plan = next;
      leftOpen = false;
      if (plan?.note) noteTimer = setTimeout(() => { if (plan?.note) setPlan(null); }, 6000);
      drawBar();
      render();
      ctx.headerChanged();
    }
    const note = (text, icon = 'fa-circle-check') => setPlan({ note:text, icon, changes:[] });
    async function preview(){
      if (planning) return;
      const day = model.days[0].key;
      planning = true;
      if (narrow()) render();
      ctx.headerChanged();
      let answer = null;
      try { answer = await source.routes.preview({ day, lanes:model.invited }); } catch (error) { answer = { error }; }
      planning = false;
      if (!alive) return;
      if (!isDay() || model.days[0].key !== day) { render(); ctx.headerChanged(); return; }
      if (answer.error) note(T('team_plan_failed', 'The route could not be planned'), 'fa-triangle-exclamation');
      else if (answer.status === 'no_travel_times') note(T('team_plan_no_times', 'No drive times for these addresses yet'), 'fa-car');
      else if (answer.status === 'no_visits') note(T('team_plan_none', 'No visits left to plan'), 'fa-calendar-check');
      else if (answer.status === 'no_change') note(T('team_plan_best', 'Already the best route'));
      else setPlan({ ...answer, day, key:standing(answer) });
    }
    /* What a plan rests on: when one of its visits changes, it no longer stands. */
    const standing = (answer) => JSON.stringify(answer.changes.map((change) => { const item = source.item(change.event_id); return item && [item.id, +item.start, +item.end, item.locked, item.assignees.map((who) => who.key)]; }));
    async function apply(){
      if (!plan || plan.busy) return;
      const going = plan;
      going.busy = true;
      drawBar();
      const answer = await source.routes.apply(going).catch(() => ({ ok:false, reason:'failed' }));
      if (!alive || plan !== going) return;
      if (answer?.ok === false && answer.reason === 'changed') { setPlan(null); preview(); return; }
      setPlan(null);
    }
    foot.addEventListener('click', (event) => {
      if (event.target.closest('[data-discard]')) setPlan(null);
      else if (event.target.closest('[data-apply]')) apply();
      else if (event.target.closest('[data-left-out]')) { leftOpen = !leftOpen; foot.querySelector('[data-left-out]').setAttribute('aria-expanded', String(leftOpen)); motion.height(foot.querySelector('.fst-left'), leftOpen); }
      else { const left = event.target.closest('[data-left]'); if (left) reveal(left.dataset.left); }
    });

    function reveal(id, lane = null){
      if (narrow()) {
        const holder = model.lanes.find((entry) => (lane === null || entry.key === lane) && (isDay() ? [...entry.whole, ...entry.timed] : entry.bars).some((piece) => piece.item.id === id && !piece.out));
        if (holder) show(holder.key);
      }
      const node = [...grid.querySelectorAll(`[data-item="${CSS.escape(id)}"]`)].find((entry) => lane === null || entry.closest('[data-lane]').dataset.lane === lane);
      if (!node) return;
      node.scrollIntoView({ block:'center', inline:'center', behavior:motion.still() ? 'auto' : 'smooth' });
      motion.run(node, [{ boxShadow:'0 0 0 0 color-mix(in srgb,var(--fsv-brand) 55%,transparent)' }, { boxShadow:'0 0 0 10px transparent' }], { duration:700, iterations:2 });
    }

    grid.addEventListener('pointerdown', onDown);
    grid.addEventListener('click', onClick);
    grid.addEventListener('keydown', onKey);
    grid.addEventListener('pointermove', onHover);
    grid.addEventListener('pointerleave', onLeave);
    const clockTick = window.PlatformAttention?.every(MINUTE, () => { const line = grid.querySelector('.fst-now'); if (line) line.style.setProperty('--x', round((Date.now() - model.days[0].start) / HOUR)); });
    let width = el.clientWidth;
    render({ still:true });
    settled = true;
    toHours();
    if (narrow()) grid.querySelector('.fst-pick.on')?.scrollIntoView({ block:'nearest', inline:'center' });

    return {
      update({ moved = false, direction = 0 } = {}){
        if (moved) { closeTray(); if (plan) { plan = null; drawBar(); } }
        else if (plan && !plan.note && !plan.busy && plan.key !== standing(plan)) { setPlan(null); return; }
        render({ move:moved, direction });
      },
      resize(now){
        const before = width;
        width = now;
        render({ still:before !== now });
        map?.size();
      },
      header(){
        const actions = [], items = [];
        if (isDay() && !ctx.phone()) {
          actions.push({ id:'map', label:T('team_map', 'Map'), icon:'fa-map', on:mapOn(), run:toggleMap });
          if (canPlan()) actions.push({ id:'plan', label:T('team_plan', 'Plan route'), icon:'fa-route', busy:planning, disabled:!!plan && !plan.note, run:preview });
        }
        const flip = (key, on) => () => { ctx.set({ state:{ [key]:on } }); ctx.headerChanged(); };
        if (!narrow() && source.lanes({ equipment:true }).some((lane) => lane.kind === 'equipment')) items.push({ label:T('team_equipment', 'Equipment'), on:state().equipment === true, run:flip('equipment', state().equipment !== true) });
        items.push({ label:T('team_free_rows', 'Free people'), on:state().free !== false, run:flip('free', state().free === false) });
        return { actions, options:[{ items }] };
      },
      target(point, item, show){ const spot = spotAt(point, item); if (show) showLanding(spot, item); return spot && spot.lane.startsWith('equipment:') ? null : spot; },
      clearTarget:clearLanding,
      reveal,
      destroy(){ alive = false; clearTimeout(noteTimer); clockTick?.stop(); if (tray) document.removeEventListener('keydown', tray.escape, true); map?.destroy(); }
    };
  }

  Views.define('team', { ranges:['day', 'week', '2week'], defaultRange:'day', mount });
})();
