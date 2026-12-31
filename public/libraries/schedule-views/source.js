/* public/libraries/schedule-views/source.js
 * A schedule source that needs no app on the page: it reads the published schedule (`schedule`, docs/architecture/
 * schedule-views.md "The published schedule") and saves through `schedule.changes.apply`, so a view in a dashboard, a chat
 * or beside the assistant shows and does what it does in the Scheduling tab.
 *
 *   const source = FirstMateScheduleViews.source({ orgId, query:{ who, kinds, type_ids, department_ids, project_id, text } });
 *   FirstMateScheduleViews.mount('team', el, { source, ... })
 *
 * `read({ from, until })` instead of a query gives the items itself (a saved view's own filter, view-kind.js).
 *
 * Views that ask the same thing share one source, and so one read. A refresh compares each record with what it had: an item
 * that did not change stays the same object, and when nothing changed nobody is told. What a person moves shows at once and
 * is put back when the server refuses it. Every saved change can be undone (Ctrl+Z, or Undo in its message).
 */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  if (!Views || Views.source) return;
  const { T, days, clean } = Views;
  const DAY = 86400000, MAX_DAYS = 180;
  // Said on the page after a published action changed something (platform-undo.js): `{ domain }`.
  const CHANGED = 'fm:published:changed';
  const api = () => window.PlatformAPI;
  const newKey = () => window.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const split = (key) => { const at = String(key).indexOf(':'); return { kind:String(key).slice(0, at), id:String(key).slice(at + 1) }; };

  /* ---- Published data ---- */
  async function read(orgId, name, args = {}){
    const result = await api().publication.read(orgId, { provider:'schedule', export:name, args, target:{ scope:'organization', organizationId:orgId } });
    if (result?.status !== 'ready') throw Object.assign(new Error(clean(result?.message) || T('source_failed', 'The schedule could not be loaded')), { denied:result?.status === 'denied' });
    return result.value;
  }
  const invoke = (orgId, action, input) => api().publication.invoke(orgId, action, { scope:'organization', organizationId:orgId }, input, { idempotencyKey:`${action}:${newKey()}` });

  /* A published item in the shape views draw: its times as dates in the company's time. */
  function itemOf(row){
    return {
      ...row,
      start:row.start ? days.date(row.start) : null, end:row.end ? days.date(row.end) : null,
      depends_on:(row.depends_on || []).map((link) => ({ id:link.id, type:link.type, lag:Math.round((link.lag_minutes || 0) / 1440 * 100) / 100 })),
      cancelled:false, confirmation:row.confirmation || null, warnings:[], raw:row
    };
  }

  function toast(title, detail, ok, undo){
    const ui = window.PlatformUI;
    if (!ui?.showToast) return;
    ui.showToast(title, detail || '', ok);
    const holder = undo && document.getElementById('fmToastT2');
    if (!holder) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fsv-toast-undo';
    button.textContent = T('undo', 'Undo');
    button.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); ui.hideToast?.(); undo(); }, { once:true });
    holder.append(button);
  }
  /** "Wed, Oct 14, 10:00 AM" for a time, "Wed, Oct 14" for whole days. */
  const whenText = (start, allDay) => (start ? `${days.format(start, { weekday:'short', month:'short', day:'numeric' })}${allDay ? '' : `, ${days.time(start)}`}` : '');

  function make(orgId, query, options){
    const listeners = new Set();
    const project = clean(query.project_id);
    let rows = new Map();            // id -> { key, item }: what the server said, `key` compares one read with the next
    let held = null;                 // [from, until) as day keys that `rows` covers
    let wanted = null, reading = null, again = false, failed = null, loadedAt = 0;
    let lanes = [], departments = [], lanesKey = '', canEdit = false;
    let waiting = null, waitingKey = '', waitingRead = null, waitingFailed = null;
    let picked = null;               // the waiting row picked to be placed
    const shadow = new Map();        // id -> fields shown while their save is on its way
    const wholes = new Map();        // project id -> its items, dated or not
    const drives = new Map();
    let daysOffRead = { key:'', value:null };
    let told = 0;

    /* Views redraw once for everything that lands in the same moment. */
    const tell = () => { if (told) return; told = 1; queueMicrotask(() => { told = 0; [...listeners].forEach((listener) => { try { listener(); } catch (error) { console.error(error); } }); }); };

    const sky = Views.sky({ orgId:() => orgId, changed:() => tell() });

    /* ---- Reading ---- */
    const covers = (range, from, until) => !!range && range.from <= from && range.until >= until;
    /** Asks for days that are not here yet. Days next to what is here widen it, so stepping back is instant. */
    function need(from, until){
      if (project || covers(held, from, until) || covers(wanted, from, until)) return;
      const base = wanted || held;
      const near = base && from <= base.until && until >= base.from;
      let next = near ? { from:from < base.from ? from : base.from, until:until > base.until ? until : base.until } : { from, until };
      if (days.between(days.fromKey(next.from), days.fromKey(next.until)) > MAX_DAYS) next = { from, until };
      wanted = next;
      queueMicrotask(() => void load());
    }
    async function load(){
      if (reading) { again = true; return reading; }
      const range = wanted || held;
      if (!range && !project) return null;
      reading = (async () => {
        try {
          const args = { ...query, include:['lanes', 'departments'], ...(project ? {} : { from:range.from, until:days.dayKey(days.addDays(days.fromKey(range.until), -1)) }) };
          // A saved view asks its own question (`options.read`): its items come from there, who there is from the schedule.
          if (options.read) {
            const who = options.who?.() || [];
            const [items, about] = await Promise.all([options.read({ from:days.fromKey(range.from), until:days.fromKey(range.until) }), read(orgId, 'items', { include:args.include, from:range.from, until:range.from, limit:1, ...(who.length ? { who } : {}) })]);
            take({ ...about, items }, range);
          } else take(await read(orgId, 'items', args), range);
          failed = null;
        } catch (error) {
          // What is on screen stays; an empty view says it could not be loaded.
          const first = !failed;
          failed = error;
          if (wanted === range) wanted = null;
          if (first) tell();
        }
      })();
      await reading;
      reading = null;
      if (again || (wanted && wanted !== held && !failed)) { again = false; return load(); }
      return null;
    }
    function take(value, range){
      const next = new Map();
      let changed = !loadedAt || !!failed || (!project && !covers(held, range.from, range.until)); // days with nothing new on them have still arrived
      for (const row of value.items || []) {
        const key = JSON.stringify(row), known = rows.get(row.id);
        if (known?.key === key) next.set(row.id, known); else { next.set(row.id, { key, item:itemOf(row) }); changed = true; }
      }
      if (next.size !== rows.size) changed = true;
      rows = next;
      held = range; if (wanted === range) wanted = null;
      loadedAt = Date.now();
      const about = JSON.stringify([value.lanes, value.departments]);
      if (about !== lanesKey) {
        lanesKey = about; changed = true;
        lanes = Views.colored((value.lanes || []).map((lane) => ({ ...lane, raw:lane })));
        departments = (value.departments || []).map((entry) => ({ ...entry, shown:!query.department_ids?.length || query.department_ids.includes(entry.id) }));
      }
      const edit = options.canEdit ? options.canEdit() : value.can_edit === true;
      if (edit !== canEdit) { canEdit = edit; changed = true; }
      if (changed) tell();
    }
    async function loadWaiting(){
      if (waitingRead) return waitingRead;
      waitingRead = (async () => {
        try {
          const { rows:list = [] } = await read(orgId, 'waiting', Object.fromEntries(Object.entries(query).filter(([name]) => ['department_ids', 'kinds', 'project_id', 'text'].includes(name))));
          const key = JSON.stringify(list);
          const had = !!picked && !!waiting?.some((row) => row.id === picked.id);
          if (key !== waitingKey) { waitingKey = key; waitingFailed = null; waiting = list.map((row) => ({ ...row, start:row.start ? days.date(row.start) : null })); if (had && !waiting.some((row) => row.id === picked.id)) picked = null; tell(); }
        } catch (error) { if (!waiting) { waiting = []; waitingKey = ''; waitingFailed = error; tell(); } }
      })();
      await waitingRead;
      waitingRead = null;
      return waiting;
    }
    async function loadProject(id){
      const entry = wholes.get(id) || { items:[], key:'' };
      wholes.set(id, entry);
      try {
        const { items = [] } = await read(orgId, 'items', { project_id:id });
        const key = JSON.stringify(items);
        if (key !== entry.key) { entry.key = key; entry.items = items.map(itemOf); tell(); }
      } catch (_) { /* what the range already holds of it is shown */ }
    }
    /** Reads everything that is shown again; nobody is told when nothing changed. */
    const reload = () => Promise.all([load(), waiting ? loadWaiting() : null, ...[...wholes.keys()].map(loadProject)]);

    const shown = (item) => { const over = shadow.get(item.id); return over ? { ...item, ...over } : item; };
    const find = (id) => { const known = rows.get(id)?.item; if (known) return shown(known); for (const entry of wholes.values()) { const item = entry.items.find((one) => one.id === id); if (item) return shown(item); } return null; };
    const laneOf = (key) => lanes.find((lane) => lane.key === key) || null;
    const personOf = (key) => { const lane = laneOf(key), ref = split(key); return { key, kind:ref.kind, id:ref.id, name:lane?.name || '', unit_id:'' }; };

    /* ---- Saving ---- */
    function handedOver(item, from, to){
      const equipment = (key) => String(key || '').startsWith('equipment:');
      const people = item.assignees.filter((who) => who.key !== from || equipment(from)), things = item.equipment.filter((unit) => unit.key !== from);
      if (to && !equipment(to) && !people.some((who) => who.key === to)) people.push(personOf(to));
      if (equipment(to) && !things.some((unit) => unit.key === to)) things.push({ key:to, id:split(to).id, name:laneOf(to)?.name || '' });
      return { assignees:people, equipment:things };
    }
    /* A date for whole days (the end is the last day, included), an instant for a time. */
    const asked = (range) => (range.all_day === false
      ? { start:range.start.toISOString(), ...(range.end ? { end:range.end.toISOString() } : {}), all_day:false }
      : { start:days.dayKey(range.start), ...(range.end ? { end:days.dayKey(days.addDays(range.end, range.end > days.startOfDay(range.end) ? 0 : -1)) } : {}), all_day:true });
    /** Saves changes as one, with what they moved, and offers to take them back. `over`: what to show until it is saved. */
    async function save(changes, { label = '', over = new Map(), said = '' } = {}){
      over.forEach((fields, id) => shadow.set(id, { ...shadow.get(id), ...fields }));
      if (over.size) tell();
      let done = null;
      try {
        done = await invoke(orgId, 'schedule.changes.apply', { changes, ...(label ? { label } : {}) });
      } catch (error) {
        over.forEach((_, id) => shadow.delete(id));
        tell();
        toast(T('not_saved', 'Not saved'), clean(error?.message), false);
        if (error?.status === 409 || error?.statusCode === 409) void reload();
        return { ok:false, reason:error?.status === 409 ? 'changed' : 'failed', error };
      }
      const value = done?.value || done || {};
      changedHere();
      await reload();
      over.forEach((_, id) => shadow.delete(id));
      if (over.size) tell();
      const undo = offerUndo(orgId, value.undo);
      const clash = (value.warnings || []).find((note) => note.code === 'double_booked') || (value.warnings || [])[0];
      toast(said || value.label || T('saved', 'Saved'), clash?.message || '', clash ? { tone:'warn' } : true, undo);
      return { ok:true, value };
    }

    const source = {
      orgId:() => orgId,
      get single(){ return project; },
      canEdit:() => canEdit,
      escape:Views.esc,
      /** Not on screen yet, read, or could not be read: `{ loading, error }`; with a range, of those days. */
      status({ from, until } = {}){
        const here = !!loadedAt && (!from || !until || !!project || covers(held, days.dayKey(from), days.dayKey(until > days.startOfDay(until) ? days.addDays(until, 1) : until)));
        return { loading:!here && !failed, error:!here && failed ? failed : null };
      },
      subscribe(listener){
        listeners.add(listener);
        if (listeners.size === 1) follow();
        return () => { listeners.delete(listener); if (!listeners.size) rest(); };
      },
      sky,
      items({ from, until } = {}){
        if (from && until) need(days.dayKey(from), days.dayKey(until > days.startOfDay(until) ? days.addDays(until, 1) : until));
        else if (project && !loadedAt && !reading) void load();
        return [...rows.values()].map((row) => shown(row.item))
          .filter((item) => item.start && (!until || item.start < until) && (!from || (item.end || item.start) > from || +item.start === +from))
          .sort((a, b) => a.start - b.start);
      },
      item:find,
      projectItems(id){
        if (id === project) return [...rows.values()].map((row) => shown(row.item));
        if (!wholes.has(id)) void loadProject(id);
        const whole = wholes.get(id).items;
        return (whole.length ? whole : [...rows.values()].map((row) => row.item).filter((item) => item.project_id === id)).map(shown);
      },
      project(id){
        const item = [...rows.values()].map((row) => row.item).find((one) => one.project_id === id) || waiting?.find((row) => row.project_id === id);
        return item ? { id, title:item.project_title, address:item.address, place:item.place || null, stage:item.stage || null, done:false } : null;
      },
      lanes:({ equipment = false } = {}) => (equipment ? lanes : lanes.filter((lane) => lane.kind !== 'equipment')),
      departments:() => departments,
      typesShown(){ const kinds = query.kinds || [], has = (...names) => !kinds.length || names.some((name) => kinds.includes(name)); return { sales:has('visit'), production:has('job', 'delivery', 'equipment'), other:has('other') }; },
      availability:(key, day) => (window.FirstMateAvailability ? window.FirstMateAvailability.rowOn(orgId, key, day, tell) : null),
      daysOff({ from, until } = {}){
        if (!window.FirstMateAvailability || !from || !until) return null;
        const key = `${from.toISOString()}|${until.toISOString()}`;
        if (daysOffRead.key === key) return daysOffRead.value;
        const asking = daysOffRead = { key, value:null };
        window.FirstMateAvailability.effective(orgId, { from:from.toISOString(), until:until.toISOString() }).then(({ rows:list = [] }) => {
          const off = new Map();
          list.filter((row) => row.off?.length).forEach((row) => {
            const free = (row.available || []).map((span) => [Date.parse(span.from), Date.parse(span.until)]), closed = new Set();
            for (let day = days.startOfDay(from); day < until; day = days.addDays(day, 1)) {
              const start = +day, end = +days.addDays(day, 1);
              if (!free.some((span) => span[0] < end && span[1] > start)) closed.add(days.dayKey(day));
            }
            if (closed.size) off.set(row.assignee_id, closed);
          });
          asking.value = off;
          if (daysOffRead === asking && off.size) tell();
        }).catch(() => {});
        return null;
      },
      /** What waits for a date or a person; null while it is read. */
      waiting(){ if (!waiting) void loadWaiting(); return waiting; },
      waitingError:() => waitingFailed,
      placing:() => picked,
      doubleBooked:(items) => doubleBooked(items),
      warnings(item){
        const other = [...rows.values()].map((row) => shown(row.item)).filter((one) => one.id !== item.id && one.start && doubleBooked([item, one]).size)[0];
        const who = other && item.assignees.find((entry) => other.assignees.some((one) => one.key === entry.key));
        return other ? T('also_on', '{who} is also on {what}', { who:who?.name || '', what:other.project_title || other.title }) : '';
      },
      /** Which items a move takes along: those under it by the same step. Links are worked out by the server when saved. */
      follows(id, range = {}){
        const item = find(id);
        if (!item?.start || !range.start) return { moves:[], blocked:[] };
        const step = +range.start - +item.start, all = source.projectItems(item.project_id), moves = [];
        const walk = (parent) => all.filter((one) => one.parent_id === parent && one.start && !one.locked).forEach((one) => { moves.push({ id:one.id, start:days.date(+one.start + step), end:days.date(+one.end + step) }); walk(one.id); });
        if (step) walk(id);
        return { moves, blocked:[] };
      },
      actions:{
        async move(id, change = {}){
          const item = find(id);
          if (!item || !canEdit) return { ok:false };
          const allDay = change.all_day ?? item.all_day, over = {}, ask = { id, ...(item.project_id ? { project_id:item.project_id } : {}), revision:item.revision };
          if (change.start || change.end) {
            const start = change.start || item.start, end = change.end || days.date(+start + (+item.end - +item.start));
            if (+start !== +item.start || +end !== +item.end || allDay !== item.all_day) { Object.assign(over, { start, end, all_day:allDay, minutes:Math.round((end - start) / 60000) }); Object.assign(ask, asked(over)); }
          }
          if (change.from !== undefined || change.to !== undefined) {
            Object.assign(over, handedOver(item, change.from, change.to));
            if (change.from) ask.remove = [change.from];
            if (change.to) ask.add = [change.to];
          }
          if (!Object.keys(over).length) return { ok:true };
          const said = over.start ? T('moved_to', 'Moved to {when}', { when:whenText(over.start, allDay) }) : change.to ? T('given_to', 'Given to {who}', { who:laneOf(change.to)?.name || '' }) : T('nobody_on', 'Nobody on it now');
          const shows = new Map([[id, over]]);
          if (over.start) source.follows(id, over).moves.forEach((move) => shows.set(move.id, { start:move.start, end:move.end }));
          return save([ask], { over:shows, said });
        },
        async moveAll(changes, label){
          const asks = [], over = new Map();
          for (const { id, ...change } of changes) {
            const item = find(id);
            if (!item) continue;
            const fields = { ...(change.start ? { start:change.start, end:change.end || days.date(+change.start + (+item.end - +item.start)), all_day:change.all_day ?? item.all_day } : {}), ...('from' in change || 'to' in change ? handedOver(item, change.from, change.to) : {}) };
            over.set(id, fields);
            asks.push({ id, ...(item.project_id ? { project_id:item.project_id } : {}), revision:item.revision, ...(fields.start ? asked(fields) : {}), ...(change.from ? { remove:[change.from] } : {}), ...(change.to ? { add:[change.to] } : {}) });
          }
          return asks.length ? save(asks, { label, over, said:label }) : { ok:true };
        },
        schedule:(id, target) => source.actions.move(id, target),
        select(id){ const row = waiting?.find((one) => one.id === id) || null; picked = row && picked?.id !== id ? { ...row, label:row.project_title || row.title } : null; tell(); return Promise.resolve(!!picked); },
        /** Picks a row another widget holds (one of `waiting` from the same organization), to be placed by a click here. */
        pick(row){ picked = row || null; placingChanged(); tell(); },
        cancelPlacing(){ if (picked) { picked = null; placingChanged(); tell(); } },
        async place(target = {}, which = ''){
          const row = which?.id ? which : which ? waiting?.find((one) => one.id === which) : picked;
          if (!row || !target.start || !canEdit) return { ok:false };
          const allDay = target.all_day !== false, length = target.end ? target.end - target.start : allDay ? (row.days || 1) * DAY : (row.minutes || 60) * 60000;
          // A click on a day gives a day; work that takes longer keeps its length.
          const end = allDay && length <= DAY && row.days > 1 ? days.addDays(target.start, row.days) : days.date(+target.start + length);
          const result = await save([{ id:row.id, ...(row.project_id ? { project_id:row.project_id } : {}), ...asked({ start:target.start, end, all_day:allDay }), ...(target.assignee ? { add:[target.assignee] } : {}) }],
            { said:T('placed_on', 'Scheduled for {when}', { when:whenText(target.start, allDay) }) });
          if (result.ok) { picked = null; placingChanged(); }
          tell();
          return result;
        },
        unschedule:(id) => change(id, { unschedule:true }, { said:T('unscheduled', 'Waiting to be scheduled') }),
        lock:(id, locked) => change(id, { locked:!!locked }, { over:{ locked:!!locked }, said:locked ? T('locked', 'Locked') : T('unlocked', 'Unlocked') }),
        /** Says work is finished, or that it is not after all. One change, however many items. */
        finish(ids, on = true){
          const mine = ids.map(find).filter(Boolean);
          if (!mine.length || !canEdit) return Promise.resolve({ ok:false });
          return save(mine.map((item) => ({ id:item.id, ...(item.project_id ? { project_id:item.project_id } : {}), revision:item.revision, finished:!!on })),
            { over:new Map(mine.map((item) => [item.id, { finished:!!on, done:!!on }])), said:on ? T('finished', 'Finished') : T('not_finished', 'Not finished') });
        },
        link:(id, afterId, on = true) => change(id, on ? { after:[{ id:afterId }] } : { not_after:[afterId] }, { said:on ? T('linked', 'Linked') : T('unlinked', 'Link removed') }).then((result) => result.ok),
        holdEquipment(id, from, to){ const item = find(id); return item ? change(id, { ...(from ? { remove:[from] } : {}), ...(to ? { add:[to] } : {}) }, { over:handedOver(item, from, to), said:to ? laneOf(to)?.name || T('saved', 'Saved') : T('equipment_off', 'Taken off') }) : null; },
        async toggleAvailability(key, day){
          if (!window.FirstMateAvailability || !canEdit) return;
          try { const change = await window.FirstMateAvailability.flipDay(orgId, key, day); tell(); toast(change.off ? T('day_off', 'Day off') : T('day_on', 'Working'), [clean(laneOf(key)?.name), days.format(days.fromKey(day), { weekday:'short', month:'short', day:'numeric' })].filter(Boolean).join(' · '), true, change.undo); } catch (error) { toast(T('not_saved', 'Not saved'), clean(error?.message), false); }
        },
        open(id, element = null){
          const item = find(id);
          if (!item) return;
          if (options.open?.(item, element)) return;
          bringForward(id, item.project_id);
        },
        /** What waits, opened where it is scheduled by hand: its own editor, or the project's Schedule tab when nothing was made for it yet. */
        openWaiting(row){ if (row?.event_id) bringForward(row.event_id, row.project_id); else if (row?.project_id) source.actions.openProject(row.project_id); },
        openAssignees:(id, element) => source.actions.open(id, element),
        openProject,
        openDay:(day) => window.Portal?.navigation?.navigate?.({ tab:'scheduling', scheduleView:'day', date:day }, { source:'schedule-widget' }),
        /** Something new at a time: the New appointment window, with its day and time filled in. */
        async create(target = {}){
          if (!canEdit || !target.start) return;
          try {
            if (!window.FirstMateBooking) await script('/libraries/appointment-booking/booking.js');
            await window.FirstMateBooking.open({ orgId, ...(project ? { projectId:project } : {}), prefill:{ date:days.dayKey(target.start), ...(target.all_day === false ? { time:target.start.toISOString() } : {}) } });
            changedHere();
            await reload();
          } catch (error) { toast(T('not_opened', 'Could not be opened'), clean(error?.message), false); }
        },
        reload
      }
    };
    /* One item changed in one way. */
    function change(id, fields, { over = null, said = '' } = {}){
      const item = find(id);
      if (!item || !canEdit) return Promise.resolve({ ok:false });
      return save([{ id, ...(item.project_id ? { project_id:item.project_id } : {}), revision:item.revision, ...fields }], { over:over ? new Map([[id, over]]) : new Map(), said });
    }

    /* ---- The day's driving (public/v1/routing), where the browser has it ---- */
    if (api()?.routing?.preview) source.routes = {
      drive(day){
        let entry = drives.get(day);
        if (!entry) {
          drives.set(day, entry = { at:new Map(), minutes:[], read:false, failed:false });
          api().routing.travel(orgId, day).then((answer) => { entry.at = new Map((answer.event_ids || []).map((id, index) => [String(id), index])); entry.minutes = answer.minutes || []; entry.read = true; }, () => { entry.failed = true; }).finally(tell);
        }
        return (from, to) => (entry.read ? entry.minutes[entry.at.get(from)]?.[entry.at.get(to)] ?? null : entry.failed ? null : undefined);
      },
      preview:({ day, lanes:who }) => api().routing.preview(orgId, { date:day, ...(who ? { assignees:who } : {}) }),
      async apply(plan){
        const over = new Map();
        const asks = plan.changes.map((entry) => { const item = find(entry.event_id); if (item) over.set(item.id, handedOver(item, entry.from, entry.to)); return { id:entry.event_id, ...(entry.project_id ? { project_id:entry.project_id } : {}), ...(entry.from ? { remove:[entry.from] } : {}), add:[entry.to], revision:entry.event_revision }; });
        const result = await save(asks, { label:T('route_plan', 'Route plan'), over, said:T('route_planned', 'Route planned') });
        return result.ok ? { ok:true } : { ok:false, reason:result.reason };
      }
    };

    /* ---- Following changes: only while something shows this source ---- */
    let stops = [], due = 0;
    function follow(){
      const soon = () => { clearTimeout(due); due = setTimeout(() => { drives.clear(); void reload(); }, 250); };
      const live = window.PlatformRealtime;
      if (live?.subscribe) for (const topic of ['published.projects', 'projects.changed']) stops.push(live.subscribe(orgId, topic, soon, { onResync:soon }));
      for (const name of ['fm:projects:refresh', 'fm:calendar:refresh', 'fm:project-schedule:changed', CHANGED]) {
        const heard = (event) => { if (event.detail?.source !== source && (name !== CHANGED || event.detail?.domain === 'scheduling')) soon(); };
        window.addEventListener(name, heard);
        stops.push(() => window.removeEventListener(name, heard));
      }
      const away = () => { daysOffRead = { key:'', value:null }; tell(); };
      window.addEventListener('fm:availability:changed', away);
      stops.push(() => window.removeEventListener('fm:availability:changed', away));
      // Events of the company (no project) are not announced: a look now and then, never while nobody sees the page.
      const stop = window.PlatformAttention?.every?.(120000, () => { if (Date.now() - loadedAt > 100000) void reload(); });
      if (typeof stop === 'function') stops.push(stop);
      if (loadedAt && Date.now() - loadedAt > 5000) soon();
    }
    function rest(){ clearTimeout(due); stops.forEach((stop) => stop()); stops = []; }
    const placingChanged = () => window.dispatchEvent(new CustomEvent('fm:schedule:placing', { detail:{ source } }));
    function changedHere(){ window.dispatchEvent(new CustomEvent(CHANGED, { detail:{ domain:'scheduling', source } })); }
    return source;
  }

  /* Two of one assignee's things at once: the library's own check, or the same here until every page has it. */
  function doubleBooked(items){
    if (Views.doubleBooked) return Views.doubleBooked(items);
    const ids = new Set(), byLane = new Map(), family = (a, b) => a.parent_id === b.id || b.parent_id === a.id || (!!a.parent_id && a.parent_id === b.parent_id && a.all_day !== b.all_day);
    items.forEach((item) => { if (item.start) item.assignees.forEach(({ key }) => { if (!byLane.has(key)) byLane.set(key, []); byLane.get(key).push(item); }); });
    byLane.forEach((list) => { list.sort((a, b) => a.start - b.start); list.forEach((item, at) => { for (let next = at + 1; next < list.length && list[next].start < item.end; next += 1) if (!family(item, list[next])) { ids.add(item.id); ids.add(list[next].id); } }); });
    return ids;
  }
  const scripts = new Map();
  function script(src){
    if (!scripts.has(src)) scripts.set(src, new Promise((resolve, reject) => { const node = document.createElement('script'); node.src = src; node.onload = resolve; node.onerror = () => { scripts.delete(src); node.remove(); reject(new Error(T('not_opened', 'Could not be opened'))); }; document.head.append(node); }));
    return scripts.get(src);
  }

  /* An event's own editor, which is Scheduling's: the tab comes forward with it open. Without the tab, its project. */
  const openProject = (id) => window.Portal?.navigation?.navigate?.({ project:id, projectTab:'schedule' }, { source:'schedule-widget' });
  function bringForward(id, projectId){
    const portal = window.Portal, offered = !portal?.tabs?.list || portal.tabs.list().some((tab) => (tab.id || tab) === 'scheduling');
    if (offered && portal?.tabs?.activateTab) {
      if (portal.tabs.activeId !== 'scheduling') portal.tabs.activateTab('scheduling', false, { history:'push', source:'schedule-widget' });
      if (window.FirstMateScheduleEvent?.open) requestAnimationFrame(() => window.FirstMateScheduleEvent.open(id, { projectId }));
      else (window.__fmScheduleEventQueue ||= []).push({ eventId:id, projectId });
    } else if (projectId) openProject(projectId);
  }

  /* ---- Undo ---- */
  /** Registers how a saved change is taken back; the answer takes it back now. */
  function offerUndo(orgId, undo){ return window.PlatformUndo?.recordPublished ? window.PlatformUndo.recordPublished(orgId, undo) : null; }

  /* One source for each organization and question. */
  const made = new Map();
  Views.source = function source({ orgId, query = {}, canEdit = null, open = null, read = null, who = null } = {}){
    const org = clean(orgId);
    if (!org) throw new Error('A schedule source needs an organization');
    const kept = Object.fromEntries(Object.entries(query).filter(([, value]) => (Array.isArray(value) ? value.length : value)).sort(([a], [b]) => a.localeCompare(b)));
    if (canEdit || open || read) return make(org, kept, { canEdit, open, read, who });
    const key = `${org}|${JSON.stringify(kept)}`;
    if (!made.has(key)) made.set(key, make(org, kept, {}));
    return made.get(key);
  };
  Views.source.whenText = whenText;
  Views.source.open = bringForward;
})();
