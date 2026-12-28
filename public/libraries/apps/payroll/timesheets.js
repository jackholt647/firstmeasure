/* public/libraries/apps/payroll/timesheets.js
 *
 * Timesheets (GP-743; docs/architecture/timesheets.md): a week of everyone's hours, people down the side and days
 * across. A day opens its shifts beside the grid, where they are approved, fixed, rejected or given an end time; a
 * person opens their whole week. The same screen is Payroll's tab, the Timesheets app and the widget; which parts show
 * follows the organization's switches and what this person may do (core.ACTIONS), never where it is.
 *
 * Forms of the one screen: `week` (the grid; in a narrow place, people with a strip of seven days), `list` (the shifts),
 * the layouts other libraries add (core.timesheets, the journey map) and, in a small widget, how many wait and one
 * button. Someone who may not see everyone's hours gets their own weeks, drawn by the same pieces.
 *
 * Times and days are the shift's own time zone (the one the phone reported), as pay and the overnight mark use it.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, arr, num, t, tip, esc, ui, money, dateLabel, addDays, mondayOf } = core;
  const api = () => window.PayrollAPI;
  const LIMIT = 1000;            // the most shifts one read answers with
  const OWN_WEEKS = 8;
  const SEARCH_FROM = 13;        // people; fewer fit on a screen without searching
  const DAYS = [0, 1, 2, 3, 4, 5, 6];

  // ---- Time in a shift's own zone --------------------------------------------------------------------------

  const formats = new Map();
  function format(kind, zone, options, locale){
    const key = `${kind}|${zone}`;
    if (!formats.has(key)) {
      let made;
      try { made = new Intl.DateTimeFormat(locale, { ...options, timeZone:zone || undefined }); } catch (_) { made = new Intl.DateTimeFormat(locale, options); }
      formats.set(key, made);
    }
    return formats.get(key);
  }
  const PARTS = { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' };
  function clockOf(zone){
    const wall = (ms) => { const part = Object.fromEntries(format('parts', zone, PARTS, 'en-CA').formatToParts(new Date(ms)).map((entry) => [entry.type, entry.value])); return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`; };
    const known = (value) => { const ms = Date.parse(clean(value)); return Number.isFinite(ms) ? ms : null; };
    return {
      day:(value) => { const ms = known(value); return ms === null ? '' : format('day', zone, { year:'numeric', month:'2-digit', day:'2-digit' }, 'en-CA').format(ms); },
      time:(value) => { const ms = known(value); return ms === null ? '' : format('time', zone, { hour:'numeric', minute:'2-digit' }, core.locale()).format(ms); },
      input:(value) => { const ms = known(value); return ms === null ? '' : wall(ms); },
      /** The moment a date and time typed in this zone means. */
      iso(value){
        const asked = Date.parse(`${clean(value)}Z`);
        if (!Number.isFinite(asked)) return '';
        const off = (ms) => Date.parse(`${wall(ms)}Z`) - Math.floor(ms / 60000) * 60000;
        const near = asked - off(asked);
        return new Date(asked - off(near)).toISOString();
      }
    };
  }
  const clocks = new Map();
  const clockFor = (shift) => { const zone = clean(shift.time_zone) || clean(obj(shift.metadata).timezone); if (!clocks.has(zone)) clocks.set(zone, clockOf(zone)); return clocks.get(zone); };

  /** 8h, 7h 30, 45m: as short as it can be said. */
  function hm(seconds){
    const minutes = Math.max(0, Math.round(num(seconds) / 60)), whole = Math.floor(minutes / 60), rest = minutes % 60;
    return !whole ? `${rest}m` : rest ? `${whole}h ${String(rest).padStart(2, '0')}` : `${whole}h`;
  }
  const weekday = (day, width = 'short') => core.dateFormat({ weekday:width }).format(new Date(`${day}T12:00:00`));
  /** "Dec 21 \u2013 27"; the year only for a week far enough away to be mistaken, once, at its end. */
  function weekLabel(from){
    const through = addDays(from, 6), end = core.dateNear(through);
    return `${dateLabel(from, { year:false })} \u2013 ${from.slice(0, 7) === through.slice(0, 7) && end === dateLabel(through, { year:false }) ? Number(through.slice(8)) : end}`;
  }
  function distance(meters){
    const miles = /-(US|GB|LR|MM)\b/i.test(clean(core.locale()) || navigator.language || '');
    if (miles) return meters < 305 ? `${Math.round(meters * 3.281)} ft` : `${(meters / 1609.34).toFixed(1)} mi`;
    return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
  }

  // ---- Shifts, days and people -----------------------------------------------------------------------------

  /*
   * Where a shift is, most pressing first. `stop`: nobody has settled when it ended, so it can't be approved. `wait` is
   * everything else a manager still decides, whatever another part of the time clock calls it (`hold` says why, and a
   * held one is decided by itself, never with the others).
   */
  const STATES = {
    stop:['ts_end_to_decide', 'End time to decide', 'warn'],
    wait:['needs_approval', 'Needs approval', 'warn'],
    active:['on_the_clock', 'On the clock', 'info'],
    rejected:['rejected', 'Rejected', 'danger'],
    approved:['approved', 'Approved', 'ok']
  };
  const ORDER = Object.keys(STATES);
  const stateLabel = (state) => t(STATES[state][0], STATES[state][1]);
  function read(shift){
    const clock = clockFor(shift), approval = clean(shift.approval_status) || 'pending';
    const state = clean(obj(shift.clock_out_review).status) === 'open' && clean(shift.status) === 'closed' ? 'stop'
      : clean(shift.status) === 'active' ? 'active' : approval === 'approved' ? 'approved' : approval === 'rejected' ? 'rejected' : 'wait';
    const held = state === 'wait' && !['pending', 'active'].includes(approval) ? clean(shift.approval_reason) || approval.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '';
    return { shift, id:clean(shift.id), clock, state, held, user:clean(shift.user_id || shift.user?.id), name:clean(shift.user?.name) || clean(shift.user_id), day:clock.day(shift.clocked_in_at), at:clean(shift.clocked_in_at), seconds:Math.max(0, num(shift.worked_seconds)) };
  }
  const canBulk = (view) => view.state === 'wait' && !view.held && view.seconds >= 1;
  const canApprove = (view) => ['wait', 'rejected'].includes(view.state) && view.seconds >= 1;
  /* What adds up: not a shift still running, one that was rejected, or one whose end nobody has settled (the clock may have closed it hours late). */
  const hoursOf = (views) => views.reduce((sum, view) => sum + (['rejected', 'active', 'stop'].includes(view.state) ? 0 : view.seconds), 0);
  const spanOf = (view) => `${view.clock.time(view.shift.clocked_in_at)} \u2013 ${view.shift.clocked_out_at ? view.clock.time(view.shift.clocked_out_at) : t('now', 'now')}`;

  /** Rows of a week grid, built in one pass: a row per person, or (your own) per week. */
  function rowsOf(views, own){
    const rows = new Map();
    for (const view of views) {
      const week = mondayOf(view.day), id = own ? week : view.user;
      if (!id) continue;
      let row = rows.get(id);
      if (!row) rows.set(id, row = { id, week, user:view.user, name:own ? weekLabel(week) : view.name, days:new Map(), views:[] });
      row.views.push(view);
      const cell = row.days.get(view.day) || { views:[], state:'approved' };
      cell.views.push(view);
      if (ORDER.indexOf(view.state) < ORDER.indexOf(cell.state)) cell.state = view.state;
      row.days.set(view.day, cell);
    }
    for (const row of rows.values()) {
      row.views.sort((a, b) => a.at.localeCompare(b.at));
      for (const cell of row.days.values()) { cell.views.sort((a, b) => a.at.localeCompare(b.at)); cell.seconds = hoursOf(cell.views); }
      row.seconds = hoursOf(row.views);
      row.approved = row.views.reduce((sum, view) => sum + (view.state === 'approved' ? view.seconds : 0), 0);
    }
    return [...rows.values()];
  }

  function cellTip(cell){
    return cell.views.map((view) => [spanOf(view), clean(view.shift.project?.title), view.state === 'approved' ? '' : view.held || stateLabel(view.state)].filter(Boolean).join(' \u00b7 ')).join('\n');
  }
  /** One day of one row: its hours, coloured by where they are. `strip` is the small form, with the day's initial. */
  function dayHtml(row, day, { strip = false, on = false, act = 'open-day' } = {}){
    const cell = row?.days.get(day), initial = strip ? `<small aria-hidden="true">${esc(weekday(day, 'narrow'))}</small>` : '';
    if (!cell) return `<span class="fmp-ts-day none" aria-label="${esc(`${dateLabel(day, { weekday:true })}: ${t('ts_no_hours', 'no hours')}`)}">${initial}<b aria-hidden="true">\u00b7</b></span>`;
    const bad = cell.views.every((view) => view.state === 'rejected');
    const shown = cell.state === 'stop' ? ui.icon('fa-clock') : cell.state === 'active' ? (strip ? '<i class="fmp-ts-live" aria-hidden="true"></i>' : `<i class="fmp-ts-live" aria-hidden="true"></i>${esc(t('ts_now', 'Now'))}`)
      : esc(strip ? core.hoursShort(bad ? cell.views[0].seconds : cell.seconds) : hm(bad ? cell.views.reduce((sum, view) => sum + view.seconds, 0) : cell.seconds));
    const label = `${row.name}, ${dateLabel(day, { weekday:true })}: ${[cell.seconds ? hm(cell.seconds) : '', stateLabel(cell.state)].filter(Boolean).join(', ')}`;
    return `<button type="button" class="fmp-ts-day ${cell.state}${cell.views.length > 1 ? ' many' : ''}${on ? ' on' : ''}" data-ts-act="${act}" data-row="${esc(row.id)}" data-day="${esc(day)}" aria-label="${esc(label)}"${on ? ' aria-current="true"' : ''}${strip ? '' : tip(cellTip(cell))}>${initial}<b>${shown}</b>${cell.views.length > 1 ? `<sup>${cell.views.length}</sup>` : ''}</button>`;
  }
  const stripHtml = (row, from, options = {}) => `<span class="fmp-ts-strip">${DAYS.map((index) => { const day = addDays(from, index); return dayHtml(row, day, { strip:true, ...options, on:options.day === day }); }).join('')}</span>`;

  /*
   * How often hours are paid. Pay rules post an earning to the pay schedule that pays it, so with none chosen nothing
   * is worked out. Payroll chooses it in its settings; where Timesheets pays hours itself it is chosen here, written
   * with Payroll's own writers (a pay schedule, and the organization's choice of it for hourly earnings).
   */
  const PAY_EVERY = [
    ['weekly', 'ts_pay_weekly', 'Every week, on Friday', { frequency:'weekly', weekday:5 }],
    ['biweekly', 'ts_pay_biweekly', 'Every two weeks, on Friday', { frequency:'biweekly', weekday:5 }],
    ['semi_monthly', 'ts_pay_semi_monthly', 'Twice a month, on the 15th and the last day', { frequency:'semi_monthly', days:[15, -1] }],
    ['monthly', 'ts_pay_monthly', 'Every month, on the last day', { frequency:'monthly', day:-1 }]
  ];
  const payEveryLabel = ([, key, fallback]) => t(key, fallback);
  async function savePayEvery(orgId, choice){
    const recurrence = { ...choice[3], ...(choice[0] === 'biweekly' ? { anchor_date:addDays(mondayOf(core.dayKey()), 4) } : {}) };
    const schedule = await api().schedules.create(orgId, { name:payEveryLabel(choice), recurrence, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
    const subject = { type:'organization', id:orgId };
    const current = obj(await api().pay.default(orgId, subject).catch(() => ({})));
    const pick = (value, keys) => Object.fromEntries(keys.filter((name) => value[name] !== undefined && value[name] !== null && value[name] !== '').map((name) => [name, value[name]]));
    await api().pay.saveDefault(orgId, {
      subject,
      entries:arr(current.entries).map((entry) => pick(obj(entry), ['kind', 'plan_id', 'rule_id', 'params', 'replacement_rule_id', 'effective_from', 'effective_through', 'note'])),
      ...(arr(current.distribution).length ? { distribution:current.distribution } : {}),
      // Every hour not yet paid is paid on it, however long ago it was worked.
      schedules:[...arr(current.schedules).map((entry) => pick(obj(entry), ['effective_from', 'effective_through', 'earning_kind', 'schedule_id', 'timing_basis', 'clawback_cap_percent', 'note'])), { effective_from:'2000-01-01', earning_kind:'hourly', schedule_id:clean(obj(schedule.schedule).id) }],
      ...(num(current.revision) ? { expected_revision:num(current.revision) } : {})
    });
  }

  /*
   * Earnings are worked out when someone asks (pay-rules.md, "When a refresh happens"): Timesheets asks once a page for
   * each person whose pay it shows, and again for the people whose shifts it changed.
   */
  const askedFor = new Set();
  async function refreshPay(orgId, users, again = true){
    const need = again ? users : users.filter((id) => !askedFor.has(`${orgId}|${id}`));
    let answer = null;
    for (let at = 0; at < need.length; at += 100) {
      const some = need.slice(at, at + 100);
      some.forEach((id) => askedFor.add(`${orgId}|${id}`));
      const result = obj(await api().pay.refreshEarnings(orgId, some.map((id) => ({ type:'organization_user', id }))));
      answer = Object.fromEntries(['posted_count', 'held_count', 'unresolved_count'].map((key) => [key, num(obj(answer)[key]) + num(result[key])]));
    }
    return answer;
  }

  // ---- The screen ------------------------------------------------------------------------------------------

  function mount(host, ctx){
    const orgId = ctx.orgId, all = ctx.can('timesheets.all'), widget = ctx.params.widget === true;
    const showPay = all && ctx.can('timesheets.pay'), markPaid = all && ctx.can('timesheets.mark_paid');
    const thisWeek = () => mondayOf(core.dayKey());
    const asked = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(clean(value)) ? mondayOf(value) : thisWeek());

    // Given a period (a dashboard's month), it opens on the last week of it that has begun.
    const through = clean(ctx.params.through), today = core.dayKey();
    let week = asked(ctx.params.week || (through && clean(ctx.params.from) <= today ? (through < today ? through : today) : ctx.params.from)), layout = clean(ctx.params.layout), only = '', query = '';
    let weeksBack = OWN_WEEKS, sort = null;
    let landing = all && !['week', 'from', 'through', 'worker', 'person'].some((name) => clean(ctx.params[name]));
    let active = true, dead = false, stale = false, error = '', payError = '';
    let working = 0;                                   // writes of ours running: what they announce is read once, after
    let views = null, before = [];                     // this week's shifts; what waits in the week before
    let pays = null;                                   // user id -> what their hours are worth, for the week shown
    let claims = null, small = false, moved = '';
    const kept = new Map(), going = new Set(), drafts = new Map();

    host.innerHTML = `<div class="fmp-tools fmp-ts-tools" data-ts="tools"></div><div data-ts="ask"></div><div class="fmp-scroll fmp-ts-main" data-ts="main"></div><div class="fmp-ts-ext" data-ts="ext" hidden></div><div class="fmp-ts-foot" data-ts="foot"></div><div class="fmp-ts-tile" data-ts="tile" hidden></div><div class="fmp-ts-said-aloud" role="status" data-ts="status"></div>`;
    const part = (name) => host.querySelector(`:scope > [data-ts="${name}"]`);

    // -- Reading --

    async function readShifts(from, through){
      if (!all) return arr((await api().timesheets.mine(orgId, { from, through })).timesheets);
      const result = await api().timesheets.list(orgId, { from, through, limit:LIMIT, ...ctx.data.args });
      const counts = obj(result.summary);
      // As many as one read holds: there may be more, so the days are read in two halves.
      if (from < through && num(counts.active) + num(counts.pending) + num(counts.approved) + num(counts.rejected) + num(counts.clock_out_reviews) >= LIMIT) {
        const days = Math.round((Date.parse(through) - Date.parse(from)) / 86400000), middle = addDays(from, Math.floor(days / 2));
        return (await Promise.all([readShifts(from, middle), readShifts(addDays(middle, 1), through)])).flat();
      }
      return arr(result.timesheets);
    }
    const keyOf = (list) => list.map((view) => `${view.id}|${num(view.shift.revision)}|${view.state}|${view.state === 'active' ? '' : view.seconds}|${view.name}`).join(';');
    const shownKey = () => `${views ? keyOf(views) : 'none'}/${keyOf(before)}/${error}`;
    let reading = null, again = false;
    function load(){
      if (dead) return Promise.resolve();
      if (reading) { again = true; return reading; }
      const forWeek = week, first = all ? addDays(week, -7) : addDays(thisWeek(), -7 * (weeksBack - 1));
      // A day either side: the server cuts at midnight UTC, a shift belongs to its own zone's day.
      reading = readShifts(addDays(first, -1), addDays(all ? week : thisWeek(), 7)).then((list) => {
        const read_ = list.map(read), inWeek = (from) => read_.filter((view) => view.day >= from && view.day <= addDays(from, 6)).sort((a, b) => a.at.localeCompare(b.at));
        const now = all ? inWeek(forWeek) : read_.filter((view) => view.day >= first), earlier = all ? inWeek(first) : [];
        kept.set(forWeek, { views:now, before:earlier });
        // The week before was read for what waits in it: going back shows it at once.
        if (all && !kept.has(first)) kept.set(first, { views:earlier, before:[] });
        return '';
      }, (failure) => clean(failure?.message) || t('unavailable', 'This could not be loaded.')).then((failed) => {
        reading = null;
        if (dead) return undefined;
        if (again || (all && forWeek !== week)) { again = false; return load(); }
        const known = kept.get(week), was = shownKey();
        error = failed;
        // Opened with no week named (a Monday): with nothing to approve in this week, it opens on the one before that has.
        if (landing && known) {
          landing = false;
          const waits = (list) => arr(list).some((view) => canBulk(view) || view.state === 'stop');
          if (week === thisWeek() && !waits(known.views) && waits(known.before)) { const back = addDays(week, -7); if (ctx.routed) { setWeek(back); return undefined; } week = back; return load(); }
        }
        if (known) ({ views, before } = known);
        if (was !== shownKey()) draw();
        return showPay ? readPay() : undefined;
      });
      return reading;
    }
    let paySeq = 0;
    async function readPay(){
      const users = [...new Set(arr(views).map((view) => view.user))], mine = ++paySeq, forWeek = week;
      if (!users.length) { pays = new Map(); return; }
      try {
        working += 1;
        await refreshPay(orgId, users, false).catch(() => null).finally(() => { working -= 1; });
        const answers = await Promise.all(Array.from({ length:Math.ceil(users.length / 100) }, (_, at) => api().timesheets.pay(orgId, { from:forWeek, through:addDays(forWeek, 6), userIds:users.slice(at * 100, at * 100 + 100), ...ctx.data.args })));
        if (dead || mine !== paySeq || forWeek !== week) return;
        pays = new Map(answers.flatMap((answer) => arr(answer?.people)).map((row) => [clean(row.user_id), row])); payError = '';
      } catch (failure) {
        if (dead || mine !== paySeq) return;
        payError = clean(failure?.message) || t('ts_pay_unavailable', 'Pay for these hours could not be read.');
      }
      draw();
    }
    let timer = 0;
    function onUpdated(){
      if (working) return;
      if (!active) { stale = true; return; }
      clearTimeout(timer); timer = setTimeout(load, 150);
    }
    window.addEventListener('fm:payroll:updated', onUpdated);
    document.addEventListener('firstmate:payroll-timesheets-extended', draw);
    const watch = ctx.data.watch(['views', ...(all ? ['structure'] : []), ...(markPaid ? ['configuration'] : [])], () => draw());
    core.view('time-claims').then((loaded) => { claims = loaded; draw(); }).catch(() => {});

    // -- What is shown --

    const viewData = () => core.viewOf('timesheets', ctx.data.get('views'));
    /** The layouts there are, or those the view (data) offers, in its order. One another library adds (the map) says itself when it is there. */
    const offered = (list) => { const named = arr(viewData().layouts); return named.length ? [...named.map((id) => list.find((entry) => entry.id === id)), ...list.filter((entry) => entry.entry && !named.includes(entry.id))].filter(Boolean) : list; };
    const layouts = () => (!all ? [] : offered([{ id:'week', label:t('ts_week', 'Week'), icon:'fa-table-cells' }, { id:'list', label:t('ts_list', 'List'), icon:'fa-list' }, ...core.timesheets.views(all).map((entry) => ({ id:clean(entry.id), label:clean(entry.label) || clean(entry.id), icon:clean(entry.icon) || 'fa-layer-group', entry }))]));
    const layoutNow = () => { const wanted = layout || clean(viewData().default_layout); return layouts().find((entry) => entry.id === wanted) || layouts()[0] || { id:'week' }; };
    const inView = () => { const text = query.toLowerCase(); return arr(views).filter((view) => !text || `${view.name} ${clean(view.shift.project?.title)}`.toLowerCase().includes(text)); };
    const waiting = () => (all && ctx.can('timesheets.approve') ? inView().filter(canBulk) : []);
    const payOf = (user) => obj(pays?.get(user));
    const problemsOf = (pay) => arr(pay.unresolved);
    const owes = (pay) => pay.worked_out && !problemsOf(pay).length && num(pay.owed_cents) > 0;
    const payeeOf = (row) => ({ type:'organization_user', id:row.user, name:row.name });

    const figure = (cents, currency) => (num(cents) ? esc(money(cents, currency)) : `<span class="fmp-muted">${esc(money(0, currency))}</span>`);
    // Hours paid by the week are worked out once the week is over (overtime needs all of it), in the company's own time zone: until then, not $0.00.
    const notYet = (row, pay) => row.approved > 0 && !num(pay.earned_cents) && core.dayKey() <= addDays(week, 7);
    const NOT_YET = () => t('ts_earned_not_yet', 'Worked out when the week ends');
    function earnedHtml(row){
      if (payError) return `<span class="fmp-muted"${tip(payError)}>\u2014</span>`;
      if (!pays) return '<i class="fmp-ts-wait" aria-hidden="true"></i>';
      const pay = payOf(row.user), problems = problemsOf(pay);
      if (problems.length) return ui.flag({ label:t('ts_no_amount', 'No amount'), icon:'fa-circle-question', attrs:`data-ts-act="pay" data-row="${esc(row.id)}"`, tooltip:problems.map((problem) => [clean(problem.rule_name), clean(problem.reason)].filter(Boolean).join(': ')).join('\n') });
      if (!pay.worked_out) return row.approved > 0 ? ui.flag({ label:t('ts_no_rate', 'No rate'), icon:'fa-circle-question', attrs:`data-ts-act="pay" data-row="${esc(row.id)}"`, tooltip:t('ts_no_hourly_pay', 'No hourly pay set up') }) : '<span class="fmp-muted">\u2014</span>';
      return notYet(row, pay) ? `<span class="fmp-muted"${tip(NOT_YET())}>\u2014</span>` : figure(pay.earned_cents, pay.currency);
    }
    function owedHtml(row){
      const pay = payOf(row.user);
      if (!pays && !payError) return '<i class="fmp-ts-wait" aria-hidden="true"></i>';
      if (payError || !pay.worked_out || problemsOf(pay).length) return '<span class="fmp-muted">\u2014</span>';
      return `<span${tip(pay.last_paid_on ? t('ts_last_paid', 'Last paid {date}', { date:dateLabel(pay.last_paid_on) }) : '')}>${figure(pay.owed_cents, pay.currency)}</span>`;
    }
    const sumOf = (rows, field) => { const known = rows.map((row) => payOf(row.user)).filter((pay) => pay.worked_out && !problemsOf(pay).length); return known.length ? esc(money(core.sum(known, (pay) => pay[field]), known[0].currency)) : ''; };

    function weekColumns(){
      const strip = { id:'strip', cardOnly:true, inCard:true, render:(row) => stripHtml(row, all ? week : row.week) };
      const today = core.dayKey();
      const declared = [
        { id:'person', label:all ? t('person', 'Person') : t('ts_week', 'Week'), lead:true, sortable:true, min:172, width:'minmax(172px,1.9fr)', value:(row) => (all ? row.name : row.week), render:(row) => (all ? ui.person(payeeOf(row)) : `<b class="fmp-ts-own">${esc(row.name)}</b>`), total:all ? (rows) => esc(rows.length === 1 ? t('ts_one_person', '1 person') : t('ts_people_count', '{count} people', { count:rows.length })) : null },
        ...DAYS.map((index) => { const day = addDays(week, index); return { id:`day${index}`, dynamic:true, label:all ? `${weekday(day)} ${Number(day.slice(8))}` : weekday(day), align:'center', cls:`fmp-ts-cell${all && day === today ? ' today' : ''}`, min:58, width:'minmax(58px,1fr)', priority:0, render:(row) => dayHtml(row, addDays(all ? week : row.week, index), { on:opened?.row === row.id && opened.day === addDays(all ? week : row.week, index) }) }; }),
        { id:'total', label:t('ts_total', 'Total'), type:'number', main:true, sortable:true, min:98, width:'minmax(98px,.9fr)', value:(row) => row.seconds, render:(row) => esc(hm(row.seconds)), total:all ? (rows) => esc(hm(core.sum(rows, (row) => row.seconds))) : null },
        ...(showPay ? [
          { id:'earned', label:t('ts_earned', 'Earned'), type:'money', sortable:true, priority:6, min:124, tooltip:t('ts_earned_tip_week', 'Approved hours of this week, at their pay rules.'), value:(row) => num(payOf(row.user).earned_cents), render:earnedHtml, total:(rows) => (rows.some((row) => notYet(row, payOf(row.user))) && !core.sum(rows, (row) => payOf(row.user).earned_cents) ? `<span class="fmp-muted"${tip(NOT_YET())}>\u2014</span>` : sumOf(rows, 'earned_cents')) },
          { id:'owed', label:t('ts_owed_word', 'Owed'), type:'money', sortable:true, priority:7, min:114, tooltip:t('ts_owed_tip', 'Earned for hours and not paid yet, whenever it was earned.'), value:(row) => num(payOf(row.user).owed_cents), render:owedHtml, total:(rows) => sumOf(rows, 'owed_cents') }
        ] : [])
      ];
      return [...core.columnsFor('timesheets', declared, ctx.data.get('views')), strip];
    }
    const noteOf = (view) => view.held || clean(view.shift.manager_note);
    function farHtml(view){
      const far = obj(view.shift.far_from_job), meters = far.clock_in_meters ?? far.clock_out_meters;
      return meters === null || meters === undefined ? '' : `<span class="fmp-ts-far"${tip(far.clock_in_meters != null ? t('ts_far_in', 'Clocked in this far from the job') : t('ts_far_out', 'Clocked out this far from the job'))}>${ui.icon('fa-location-dot')}${esc(distance(num(meters)))}</span>`;
    }
    const listColumns = () => core.columnsFor('shifts', [
      { id:'person', label:t('person', 'Person'), lead:true, sortable:true, value:(view) => view.name, render:(view) => ui.person({ type:'organization_user', id:view.user, name:view.name }), total:(rows) => esc(rows.length === 1 ? t('ts_one_shift', '1 shift') : t('ts_shift_count', '{count} shifts', { count:rows.length })) },
      { id:'day', label:t('day', 'Day'), sortable:true, min:104, priority:1, value:(view) => view.at, render:(view) => esc(dateLabel(view.day, { weekday:true })) },
      { id:'span', label:t('in_out', 'In \u2013 out'), min:150, priority:1, render:(view) => esc(spanOf(view)) },
      { id:'break', label:t('break', 'Break'), type:'number', min:64, priority:6, value:(view) => num(view.shift.break_seconds), render:(view) => (num(view.shift.break_seconds) ? esc(hm(view.shift.break_seconds)) : '<span class="fmp-muted">\u2013</span>') },
      { id:'worked', label:t('worked', 'Worked'), type:'number', main:true, sortable:true, min:76, value:(view) => view.seconds, render:(view) => (view.state === 'active' ? esc(t('ts_now', 'Now')) : esc(hm(view.seconds))), total:(rows) => esc(hm(hoursOf(rows))) },
      { id:'project', label:t('project', 'Project'), min:150, width:'minmax(150px,2.2fr)', priority:5, hideEmpty:true, value:(view) => clean(view.shift.project?.title), render:(view) => `<span${tip(clean(view.shift.project?.title))}>${esc(clean(view.shift.project?.title))}</span>` },
      { id:'far', label:t('ts_from_job', 'From the job'), min:88, priority:7, hideEmpty:true, value:(view) => (view.shift.far_from_job ? 1 : 0), render:farHtml },
      // Its group already says where a shift is; this is what else there is to say.
      { id:'note', label:t('note', 'Note'), min:150, priority:2, hideEmpty:true, value:noteOf, render:(view) => `<span${tip(noteOf(view))}>${esc(noteOf(view))}</span>` }
    ], ctx.data.get('views'));

    // -- Drawing --

    let grid = null, gridFor = '';
    let ext = { id:'', handle:null };
    function dropExt(){ if (!ext.id) return; try { ext.handle?.destroy?.(); } catch (_) {} ext = { id:'', handle:null }; part('ext').replaceChildren(); }
    let extParams = {};
    /* A layout another library added: its host stays as it is while this one draws; it is told what changed. */
    function drawExt(entry){
      const slot = part('ext'), person = opened?.row || '';
      const shifts = inView().filter((view) => !person || view.user === person).map((view) => view.shift);
      const data = { orgId, from:week, through:addDays(week, 6), person, params:{ ...extParams }, shifts };
      if (ext.id === entry.id) { try { ext.handle?.update?.(data); } catch (failure) { console.warn('[timesheets] a layout failed to update', failure); } return; }
      dropExt();
      ext = { id:entry.id, handle:null };
      try { ext.handle = entry.mount(slot, data) || null; }
      catch (failure) { console.warn('[timesheets] a layout failed', failure); slot.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:t('ts_view_failed', 'This view could not be shown.') }); }
    }
    function drawMain(){
      const now = layoutNow(), main = part('main'), slot = part('ext');
      const isExt = !!now.entry;
      main.hidden = isExt; slot.hidden = !isExt;
      if (isExt) { grid?.destroy(); grid = null; gridFor = ''; drawExt(now.entry); return; }
      dropExt();
      if (error && !views) { grid?.destroy(); grid = null; gridFor = ''; ui.patch(main, ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true })); return; }
      const list = now.id === 'list', loading = !views;
      const rows = list ? inView().filter((view) => !only || view.state === only) : rowsOf(inView(), !all);
      const earlier = before.filter((view) => canBulk(view) || view.state === 'stop').length;
      const options = {
        label:t('timesheets', 'Timesheets'), loading, rows, cls:`fmp-ts-grid${list ? ' list' : ''}`, cardWidth:list ? 560 : 676,   // the name, seven days and the total: a day never leaves on its own
       
        columns:list ? listColumns() : weekColumns(),
        sort:sort?.for === now.id ? sort : list ? { id:'day', dir:'desc' } : all ? viewData().sort || { id:'person', dir:'asc' } : { id:'person', dir:'desc' },
        onSort:(next) => { sort = { ...next, for:now.id }; },
        selected:list ? (opened?.shift || '') : opened?.row || '',
        onOpen:list ? (view) => open(view.user, view.day, view.id) : (row) => open(row.id),
        ...(list ? { rowId:(view) => view.id, rowLabel:(view) => `${view.name || ''}, ${dateLabel(view.day, { weekday:true })}, ${spanOf(view)}`, detail:(view) => `${dateLabel(view.day, { weekday:true })} \u00b7 ${spanOf(view)}`, groups:ORDER.map((id) => ({ id, label:stateLabel(id) })), groupOf:(view) => view.state } : { rowId:(row) => row.id, rowLabel:(row) => row.name || '' }),
        empty:{ icon:'fa-business-time', title:query || only ? t('ts_none_match', 'Nothing matches') : all ? t('ts_no_hours_week', 'No hours this week') : t('ts_no_hours_yet', 'No hours yet'), action:!query && !only && earlier ? ui.button({ label:t('ts_waiting_before', '{count} to approve the week before', { count:earlier }), icon:'fa-arrow-left', attrs:'data-ts-act="prev"' }) : '' }
      };
      if (grid && gridFor === now.id) grid.update(options);
      else { grid?.destroy(); main.replaceChildren(); const box = document.createElement('div'); if (views) box.className = 'fmp-enter'; main.appendChild(box); grid = window.FirstMateDataGrid.create(box, options); gridFor = now.id; }
      if (!all) moreWeeks(main);
      if (moved && views) { const name = moved; moved = ''; main.classList.remove('to-next', 'to-prev'); void main.offsetWidth; main.classList.add(name); }
    }
    function moreWeeks(main){
      let more = main.querySelector(':scope > .fmp-ts-more');
      if (!more) { more = document.createElement('div'); more.className = 'fmp-ts-more'; more.innerHTML = ui.button({ label:t('ts_earlier_weeks', 'Earlier weeks'), icon:'fa-clock-rotate-left', tone:'quiet', attrs:'data-ts-act="more"' }); main.appendChild(more); }
      more.hidden = !views;
    }
    /* It says Approved and leaves once its shifts are approved; another week or view just shows its own. */
    let approveFor = '', swift = false;
    function approveButton(count){
      return ui.button({ label:count ? t('ts_approve_count', 'Approve {count}', { count }) : t('approved', 'Approved'), icon:count ? 'fa-check-double' : 'fa-check', tone:`primary fmp-ts-approve${count ? '' : ' gone'}${swift ? ' swift' : ''}`, attrs:`data-ts-act="approve-all"${count ? '' : ' tabindex="-1"'}` });
    }
    function drawTools(){
      if (!all) { part('tools').hidden = true; part('foot').hidden = true; return; }
      const now = layoutNow(), items = layouts(), count = waiting().length, isExt = !!now.entry;
      const people = new Set(arr(views).map((view) => view.user)).size, stops = isExt ? [] : inView().filter((view) => view.state === 'stop');
      const earlier = before.filter((view) => canBulk(view) || view.state === 'stop').length;
      const branches = core.branchOptions(ctx.data.get('structure'));
      const owing = markPaid && pays ? rowsOf(inView(), false).filter((row) => owes(payOf(row.user))) : [];
      const back = earlier ? t('ts_week_before_waiting', 'The week before: {count} to approve', { count:earlier }) : t('ts_week_before', 'The week before');
      part('tools').classList.toggle('list', now.id === 'list');
      const place = `${week}|${now.id}`;
      if (approveFor !== place) { approveFor = place; swift = true; } else if (count) swift = false;
      const paid = owing.length && !isExt ? ui.button({ label:t('ts_mark_paid_amount', 'Mark {amount} paid', { amount:money(core.sum(owing, (row) => payOf(row.user).owed_cents), payOf(owing[0].user).currency) }), icon:'fa-money-check-dollar', tone:'fmp-ts-paid', attrs:'data-ts-act="paid-all"', collapse:true }) : '';
      ui.patch(part('tools'), [
        `<div class="fmp-ts-week" role="group" aria-label="${esc(t('ts_dates', 'Dates'))}">
          <button type="button" class="fmp-icon-btn" data-ts-act="prev" aria-label="${esc(back)}"${tip(back)}>${ui.icon('fa-chevron-left')}${earlier ? `<b class="fmp-count">${earlier}</b>` : ''}</button>
          <label class="fmp-ts-date"${tip(t('ts_choose_week', 'Choose a week'))}><span>${esc(weekLabel(week))}</span><input type="date" data-ts-date data-picker-near value="${esc(week)}" aria-label="${esc(t('ts_choose_week', 'Choose a week'))}"></label>
          ${ui.iconButton({ label:t('ts_week_after', 'The week after'), icon:'fa-chevron-right', attrs:'data-ts-act="next"' })}
          ${week === thisWeek() ? '' : `<button type="button" class="fmp-btn quiet fmp-ts-today" data-ts-act="now">${esc(t('ts_this_week', 'This week'))}</button>`}
        </div>`,
        '<span class="fmp-gap"></span>',
        stops.length ? `<button type="button" class="fmp-btn warn collapse fmp-ts-stops" data-ts-act="stops" aria-label="${esc(t('ts_ends_to_decide', 'End times to decide'))}"${tip(t('ts_ends_to_decide', 'End times to decide'))}>${ui.icon('fa-clock')}<span>${esc(t('ts_end_times', 'End times'))}</span><b class="fmp-count">${stops.length}</b></button>` : '',
        people >= SEARCH_FROM || query ? ui.search({ value:query, attrs:'data-ts-search' }) : '',
        now.id === 'list' ? ui.button({ label:only ? stateLabel(only) : t('all', 'All'), icon:'fa-filter', tone:only ? 'fmp-ts-filtered' : '', attrs:'data-ts-act="filter" aria-haspopup="menu"', collapse:true }) : '',
        branches.length ? `<span class="fmp-ts-branch">${ui.select({ name:'branch', value:ctx.branch, options:branches, label:core.branchWords().Branch })}</span>` : '',
        showPay && ctx.can('timesheets.refresh_pay') && !isExt ? `<button type="button" class="fmp-icon-btn fmp-ts-repay" data-ts-act="repay" aria-label="${esc(t('ts_refresh_pay', 'Refresh pay'))}"${tip(t('ts_refresh_pay', 'Refresh pay'))}>${ui.icon('fa-rotate')}</button>` : '',
        items.length > 1 ? ui.segments(items, now.id, { attr:'data-ts-layout', label:t('ts_view', 'View'), icons:true }) : '',
        paid,
        approveButton(isExt ? 0 : count)
      ].join(''));
      part('foot').classList.toggle('swift', swift);
      part('foot').classList.toggle('open', !!paid || (!isExt && count > 0));
      ui.patch(part('foot'), `${paid}${approveButton(isExt ? 0 : count)}`);
      fitTools();
    }
    /*
     * One row of tools for as long as they fit: then the buttons give up their words, then what narrows the list goes to
     * a row of its own. Measured, because the words, the branches and what waits differ by organization and language.
     */
    let fitted = '';
    function fitTools(){
      const row = part('tools'), now = `${row.clientWidth}|${row.textContent}|${row.childElementCount}`;
      if (!row.clientWidth || now === fitted) return;
      for (const [tight, two] of [[false, false], [true, false], [true, true]]) {
        row.classList.toggle('tight', tight); row.classList.toggle('two', two);
        if (row.scrollWidth <= row.clientWidth) break;
      }
      fitted = `${row.clientWidth}|${row.textContent}|${row.childElementCount}`;
    }
    const toolsWidth = all ? new ResizeObserver(fitTools) : null;
    toolsWidth?.observe(part('tools'));
    // Approve grows and leaves in its own time.
    part('tools').addEventListener('transitionend', (event) => { if (event.target.classList.contains('fmp-ts-approve')) { fitted = ''; fitTools(); } });
    function hoursScheduleChosen(){
      const config = ctx.data.get('configuration');
      if (!config) return true;
      const today = core.dayKey();
      return arr(config.schedule_choices).some((choice) => ['*', 'hourly'].includes(clean(choice.earning_kind) || '*') && (!clean(choice.effective_through) || clean(choice.effective_through) >= today));
    }
    function drawAsk(){
      const ask = markPaid && !hoursScheduleChosen();
      ui.patch(part('ask'), ask ? `<div class="fmp-ts-ask fmp-enter"><b>${esc(t('ts_pay_every_title', 'How often do you pay for hours?'))}</b>${ui.button({ label:t('choose', 'Choose'), icon:'fa-calendar-days', attrs:'data-ts-act="pay-every" aria-haspopup="menu"', tooltip:t('ts_pay_every_tip', 'Hours are priced by pay period, so amounts show once you choose.') })}</div>` : '');
    }
    /* A small widget: how many wait, the week's hours, one button. */
    function drawTile(){
      const count = waiting().length, stops = arr(views).filter((view) => view.state === 'stop').length;
      const own = all ? null : rowsOf(arr(views), true).find((row) => row.week === thisWeek());
      ui.patch(part('tile'), !views ? (error ? ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }) : ui.skeleton(3)) : `<button type="button" class="fmp-ts-tile-main" data-ts-act="visit">
          <small>${esc(weekLabel(all ? week : thisWeek()))}</small>
          <b>${all ? count : esc(hm(own?.seconds || 0))}</b>
          <span>${esc(all ? t('ts_to_approve', 'to approve') : t('ts_worked_so_far', 'worked'))}</span>
        </button>
        <div class="fmp-ts-tile-foot"><span${tip(all ? t('ts_hours_week', 'Hours this week') : t('approved', 'Approved'))}>${ui.icon(all ? 'fa-business-time' : 'fa-check')}${esc(all ? hm(hoursOf(arr(views))) : hm(own?.approved || 0))}</span>${stops ? `<span class="warn"${tip(t('ts_ends_to_decide', 'End times to decide'))}>${ui.icon('fa-clock')}${stops}</span>` : ''}${all ? approveButton(count) : ''}</div>`);
    }
    function draw(){
      if (dead) return;
      host.classList.toggle('small', small);
      for (const name of ['main', 'foot', 'tools', 'ask']) part(name).classList.toggle('away', small);
      part('tile').hidden = !small;
      if (small) { part('ext').hidden = true; drawTile(); return; }
      drawTools(); drawAsk(); drawMain();
      if (panel) drawPanel();
      ctx.changed();
    }

    // -- One person's week, or a day of it, beside the grid --

    let opened = null, panel = null;                   // { row, day, shift, name }; the open panel
    const wide = new Set();                            // shifts whose detail is open
    const rowFor = (id) => rowsOf(arr(views), !all).find((row) => row.id === id) || null;
    const viewFor = (id) => arr(views).find((view) => view.id === id) || null;
    const draftOf = (id) => { if (!drafts.has(id)) drafts.set(id, { mode:'', claim:{} }); return drafts.get(id); };
    /** Something was typed for a shift and not saved. */
    const typed = () => [...drafts.values()].some((draft) => ['in', 'out', 'break', 'note', 'why'].some((name) => draft[name] !== undefined) || ['out', 'note'].some((name) => draft.claim[name] !== undefined));
    const routeKey = (row, day) => (row ? `${row}${day ? `~${day}` : ''}` : '');

    function open(row, day = '', shift = ''){
      if (ctx.routed && all) {
        const target = routeKey(row, day);
        if (shift) wide.add(shift);
        ctx.go({ worker:target }, { replace:!!opened });
        if (shift && opened) { opened.shift = shift; draw(); }
        return;
      }
      openHere(row, day, shift);
    }
    function openHere(row, day = '', shift = ''){
      const known = rowFor(row), name = known?.name || (opened?.row === row ? opened.name : '');
      if (opened?.row !== row || opened?.day !== day) { wide.clear(); if (day) arr(known?.days.get(day)?.views).forEach((view) => wide.add(view.id)); }
      if (shift) wide.add(shift);
      opened = { row, day, shift, name };
      if (panel?.isOpen()) {
        // Another day pressed in the list: closing goes back to that one.
        const from = document.activeElement;
        if (from && from !== document.body && !panel.el.contains(from)) Object.assign(panel.focusBack, { el:from, row:from.parentElement?.closest('[tabindex]') });
        panel.header(panelHead(), name); draw(); return;
      }
      panel = ctx.panel({ id:'timesheet', label:name || t('timesheets', 'Timesheets'), width:480, header:panelHead(),
        mount(body){ body.classList.add('fmp-in-panel', 'fmp-ts-panel'); ui.patch(body, panelHtml()); return {}; },
        canClose(_reason, self){
          if (!typed()) return true;
          ui.discard(self.el.querySelector('[data-sp-close]')).then((yes) => { if (yes) { drafts.clear(); self.close('close'); } });
          return false;
        },
        onClose(reason){
          panel = null; opened = null; drafts.clear(); wide.clear();
          if (reason === 'host') return;
          if (ctx.routed && all && reason !== 'replaced') ctx.go({ worker:'' }, { replace:true });
          draw();
        }
      });
      draw();
    }
    function closePanel(){ if (panel) panel.close('close'); }
    function panelHead(){
      const row = rowFor(opened.row), from = all ? week : opened.row;
      const when = opened.day ? dateLabel(opened.day, { weekday:true }) : weekLabel(from), worked = num(opened.day ? row?.days.get(opened.day)?.seconds : row?.seconds);
      if (!all) return `<div class="fmp-ts-head"><b>${esc(when)}</b>${worked ? `<small>${esc(core.hours(worked))}</small>` : ''}</div>`;
      if (!row && !opened.name && !views) return ui.skeletonRows(1, { lead:true });
      return ui.person({ type:'organization_user', id:opened.row, name:row?.name || opened.name || opened.row }, { size:34, sub:row && worked ? `${when} \u00b7 ${core.hours(worked)}` : when });
    }
    function payLine(row){
      if (!showPay || (!pays && !payError)) return '';
      const pay = payOf(row.user), flag = problemsOf(pay).length || (!pay.worked_out && row.approved > 0);
      if (payError) return `<div class="fmp-ts-pay"><span class="fmp-muted">${esc(payError)}</span></div>`;
      if (flag) return `<div class="fmp-ts-pay">${ui.flag({ label:problemsOf(pay).length ? clean(problemsOf(pay)[0].reason) || t('ts_not_worked_out', 'Could not be worked out') : t('ts_no_hourly_pay', 'No hourly pay set up'), icon:'fa-circle-question', attrs:`data-ts-act="pay" data-row="${esc(row.id)}"` })}</div>`;
      if (!pay.worked_out) return '';
      return `<div class="fmp-ts-pay"><button type="button" class="fmp-ts-figures" data-ts-act="pay" data-row="${esc(row.id)}"${tip(t('ts_see_pay', 'See their pay'))}>${ui.figure({ label:t('ts_earned_week', 'Earned this week'), ...(notYet(row, pay) ? { value:'\u2014', tooltip:NOT_YET() } : { value:money(pay.earned_cents, pay.currency) }) })}${ui.figure({ label:t('ts_owed', 'Owed for hours'), value:money(pay.owed_cents, pay.currency) })}</button>${markPaid && owes(pay) ? ui.button({ label:t('ts_mark_paid', 'Mark paid'), attrs:`data-ts-act="paid" data-row="${esc(row.id)}"`, tooltip:t('ts_mark_paid_tip', 'Record that you paid what they are owed for hours.') }) : ''}</div>`;
    }
    const reveal = (on, inner, cls = '') => `<div class="fmp-ts-reveal${on ? ' open' : ''}${cls}"${on ? '' : ' inert'}><div>${inner}</div></div>`;
    function shiftHtml(view, many){
      const { shift, id } = view, key = esc(id), draft = drafts.get(id) || { mode:'', claim:{} }, isOpen = wide.has(id);
      const review = obj(shift.clock_out_review), marks = [];
      const mark = (label, tooltip, icon) => marks.push(`<span${tip(tooltip)}>${ui.icon(icon)}${esc(label)}</span>`);
      if (shift.overnight) mark(view.state === 'active' ? t('ts_open_days', 'Open {count} days', { count:Math.max(1, num(shift.days_open)) }) : t('ts_overnight', 'Overnight'), view.state === 'active' ? t('ts_open_days_tip', 'Clocked in on an earlier day and still not clocked out.') : t('ts_overnight_tip', 'This shift ends on a later day than it started.'), 'fa-moon');
      if (shift.corrected || arr(shift.audit).some((entry) => clean(entry?.action) === 'corrected')) mark(t('corrected', 'Corrected'), t('corrected_tip', 'A manager changed the times.'), 'fa-pen');
      if (review.status === 'accepted') mark(t('ts_stop_accepted', 'Stop time from location'), clean(obj(review.evidence).reason) === 'device_tap' ? t('ts_stop_device_tip', 'The phone recorded this clock-out offline; it arrived after the clock had closed the shift.') : t('ts_stop_accepted_tip', 'They said when they stopped and the location tracker showed them leaving then.'), 'fa-location-dot');
      else if (review.status === 'approved' || review.status === 'rejected') mark(review.status === 'approved' ? t('ts_stop_approved', 'End time settled') : t('ts_stop_kept', 'Recorded end kept'), clean(review.decision_note), 'fa-clock');
      if (shift.clock_in_location && clean(obj(shift.clock_in_location).status) !== 'captured') mark(t('ts_no_location', 'No location'), t('no_location_tip', 'No location was recorded when they clocked in.'), 'fa-location-crosshairs');
      const closed = clean(shift.status) === 'closed', manage = all && closed, fix = draft.mode === 'fix', zone = clean(shift.time_zone);
      const elsewhere = zone && view.clock.input(shift.clocked_in_at) !== core.localInput(shift.clocked_in_at) ? zone.split('/').pop().replace(/_/g, ' ') : '';
      const field = (name, label, type, value, extra = '') => `<label class="fmp-ts-field${type === 'text' ? ' wide' : ''}"><span>${esc(label)}</span><input type="${type}" data-ts-field="${name}" data-id="${key}" value="${esc(draft[name] ?? value)}" autocomplete="off" ${extra}></label>`;
      const actions = [
        manage && many && canApprove(view) && ctx.can('timesheets.approve') ? ui.button({ label:t('approve', 'Approve'), icon:'fa-check', attrs:`data-ts-act="approve" data-id="${key}"` }) : '',
        manage && view.state !== 'stop' && ctx.can('timesheets.correct') ? ui.button({ label:t('fix', 'Fix'), icon:'fa-pen', tone:'quiet', attrs:`data-ts-act="fix" data-id="${key}" aria-expanded="${fix}"` }) : '',
        manage && view.state !== 'rejected' && ctx.can('timesheets.reject') ? ui.button({ label:t('reject', 'Reject'), icon:'fa-ban', tone:'quiet', attrs:`data-ts-act="reject" data-id="${key}" aria-expanded="${draft.mode === 'reject'}"` }) : '',
        ...core.timesheets.actions(shift, all).map((action) => ui.button({ label:clean(action.label), icon:clean(action.icon), tone:'quiet', attrs:`data-ts-act="ext" data-id="${key}" data-ext="${esc(action.id)}"`, tooltip:clean(action.tooltip) }))
      ].join('');
      const project = clean(shift.project?.title), places = [project ? `<button type="button" class="fmp-ts-place" data-ts-act="project" data-id="${key}">${ui.icon('fa-house')}<span>${esc(project)}</span></button>` : '', farHtml(view), `<span class="fmp-ts-note">${ui.icon('fa-mug-hot')}${esc(num(shift.break_seconds) ? t('ts_break_of', '{time} break', { time:hm(shift.break_seconds) }) : t('ts_no_break', 'No break'))}</span>`, elsewhere ? `<span class="fmp-ts-note">${ui.icon('fa-earth-americas')}${esc(t('ts_zone', '{place} time', { place:elsewhere }))}</span>` : ''].join('');
      return `<li class="fmp-ts-shift ${view.state}${going.has(id) ? ' going' : ''}" data-key="${key}">
        <button type="button" class="fmp-ts-shift-head" data-ts-act="toggle" data-id="${key}" aria-expanded="${isOpen}">
          <i class="fmp-dot ${STATES[view.state][2]}"${tip(stateLabel(view.state))}></i>
          <span><b>${esc(opened.day ? spanOf(view) : dateLabel(view.day, { weekday:true }))}</b><small>${esc([opened.day ? '' : spanOf(view), view.held || (opened.day || view.state === 'stop' ? stateLabel(view.state) : '')].filter(Boolean).join(' \u00b7 '))}</small></span>
          <b class="fmp-num">${view.state === 'active' ? esc(t('ts_now', 'Now')) : esc(core.hours(view.seconds))}</b>${ui.icon('fa-chevron-down')}
        </button>
        ${reveal(isOpen, `<div class="fmp-ts-detail">
          ${view.state === 'stop' && all && ctx.can('timesheets.correct') && claims ? claims.html(shift, view.clock, draft.claim) : ''}
          <div class="fmp-ts-places">${places}</div>
          ${manage ? reveal(fix, `<div class="fmp-ts-form">${field('in', t('clocked_in', 'Clocked in'), 'datetime-local', view.clock.input(shift.clocked_in_at))}${field('out', t('clocked_out', 'Clocked out'), 'datetime-local', view.clock.input(shift.clocked_out_at))}${field('break', t('break_minutes', 'Break (minutes)'), 'number', String(Math.round(num(shift.break_seconds) / 60)), 'min="0" inputmode="numeric"')}${field('note', t('note_optional', 'Note (optional)'), 'text', clean(shift.manager_note))}<div class="fmp-ts-row">${ui.button({ label:t('cancel', 'Cancel'), tone:'quiet', attrs:`data-ts-act="fix" data-id="${key}"` })}${ui.button({ label:t('save', 'Save'), tone:'primary', attrs:`data-ts-act="save" data-id="${key}"` })}</div></div>`) : ''}
          ${manage ? reveal(draft.mode === 'reject', `<div class="fmp-ts-form">${field('why', t('ts_why_told', 'Why (they are told)'), 'text', '')}<div class="fmp-ts-row">${ui.button({ label:t('cancel', 'Cancel'), tone:'quiet', attrs:`data-ts-act="reject" data-id="${key}"` })}${ui.button({ label:t('reject', 'Reject'), tone:'primary', attrs:`data-ts-act="reject-now" data-id="${key}"` })}</div></div>`) : ''}
          ${clean(shift.manager_note) ? `<p class="fmp-ts-said">${ui.icon('fa-comment')}<span>${esc(shift.manager_note)}</span></p>` : ''}
          ${marks.length ? `<div class="fmp-ts-marks">${marks.join('')}</div>` : ''}
          ${reveal(!draft.mode && !!actions, `<div class="fmp-ts-row start">${actions}</div>`)}
        </div>`)}
      </li>`;
    }
    const scopeViews = () => { const row = rowFor(opened.row); return !row ? [] : opened.day ? arr(row.days.get(opened.day)?.views) : row.views; };
    function panelHtml(){
      const row = rowFor(opened.row), from = all ? week : opened.row;
      const list = scopeViews(), bulk = all && ctx.can('timesheets.approve') ? list.filter(canBulk) : [], many = list.filter(canApprove).length > 1 || list.filter(canApprove).length > bulk.length;
      const blank = row || { id:opened.row, name:opened.name, days:new Map(), user:opened.row, approved:0 };
      return `${stripHtml(blank, from, { day:opened.day, act:'pick-day' })}
        ${row && all ? payLine(row) : ''}
        ${list.length ? `<ul class="fmp-ts-shifts">${list.map((view) => shiftHtml(view, many)).join('')}</ul>` : ui.state({ icon:'fa-business-time', title:t('ts_no_hours_week', 'No hours this week') })}
        <div class="fmp-ts-panel-foot${panelSwift ? ' swift' : ''}${bulk.length && !list.some((view) => drafts.get(view.id)?.mode) ? ' open' : ''}">${ui.button({ label:bulk.length > 1 ? t('ts_approve_count', 'Approve {count}', { count:bulk.length }) : bulk.length ? t('approve', 'Approve') : t('approved', 'Approved'), icon:bulk.length ? 'fa-check-double' : 'fa-check', tone:'primary', attrs:'data-ts-act="approve-scope"' })}</div>`;
    }
    // Like the button above the list: somebody else's shift never looks as if it was just approved.
    let panelOf = '', panelSwift = false;
    function drawPanel(){ const now = `${opened.row}|${opened.day || ''}`; panelSwift = panelOf !== now; panelOf = now; panel.header(panelHead(), rowFor(opened.row)?.name); ui.patch(panel.body, panelHtml()); }

    // -- Doing --

    const say = (text) => { part('status').textContent = text; };
    /** What the server answered for one shift, put in place at once: its cell and row change where they are. */
    function settle(id, answer){
      const next = obj(answer?.timesheet || answer), swap = (view) => (view.id === id && clean(next.id) === id ? read({ ...view.shift, ...next, user:view.shift.user, project:view.shift.project }) : view);
      views = arr(views).map(swap);
      kept.set(week, { views, before });
    }
    /** A write to shifts: the answers show at once; the people's pay is worked out again after, without holding anything. */
    async function write(users, work, options = {}){
      working += 1;
      let done = null;
      try { done = await ctx.perform(work, options); } finally { working -= 1; }
      draw();
      void afterWrite(done === null ? [] : users);
      return done;
    }
    async function afterWrite(users){
      if (showPay && users.length && ctx.can('timesheets.refresh_pay')) {
        working += 1;
        await refreshPay(orgId, [...new Set(users)]).catch(() => null).finally(() => { working -= 1; });
      }
      await load();
    }
    async function approve(list){
      const todo = [...list], failures = [];
      if (!todo.length) return;
      // A big week answers faster than a phone can draw it: what has come in is drawn a few times a second.
      let due = 0;
      const soon = () => { if (list.length < 20) draw(); else due = due || setTimeout(() => { due = 0; if (!dead) draw(); }, 250); };
      const next = async () => {
        for (let view = todo.shift(); view; view = todo.shift()) {
          going.add(view.id); soon();
          try { settle(view.id, await api().timesheets.approve(orgId, view.id, { expected_revision:num(view.shift.revision) })); }
          catch (failure) { failures.push(failure); }
          going.delete(view.id); soon();
        }
      };
      // A few at a time: a week of a crew is settled in moments and the server is not flooded.
      await write(list.map((view) => view.user), async () => {
        await Promise.all([next(), next(), next()]);
        clearTimeout(due);
        const done = list.length - failures.length;
        if (done) say(done === 1 ? t('approved_shift', 'Shift approved') : t('approved_count', '{count} shifts approved', { count:done }));
        if (failures.length) throw new Error(failures.length === 1 ? clean(failures[0]?.message) : t('ts_some_not_approved', '{count} shifts were not approved. {reason}', { count:failures.length, reason:clean(failures[0]?.message) }));
      });
    }
    async function save(view){
      const draft = draftOf(view.id), { shift, clock } = view;
      const time = (name, before_) => (draft[name] === undefined || draft[name] === clock.input(before_) ? clean(before_) : clock.iso(draft[name]));
      const from = time('in', shift.clocked_in_at), to = time('out', shift.clocked_out_at);
      if (!from || !to) { core.toast(t('ts_times_needed', 'Set when it started and ended.'), '', false); return; }
      // Letters leave a number field empty: they are not a shift without a break.
      const minutes = host.querySelector(`[data-ts-field="break"][data-id="${CSS.escape(view.id)}"]`);
      if (minutes?.validity.badInput || num(draft.break) < 0) { minutes?.focus(); core.toast(t('ts_break_minutes_needed', 'Enter the break in minutes.'), '', false); return; }
      const pause = draft.break === undefined ? num(shift.break_seconds) : Math.round(num(draft.break) * 60), note = clean(draft.note);
      const done = await write([view.user], async () => settle(view.id, await api().timesheets.update(orgId, view.id, { expected_revision:num(shift.revision), clocked_in_at:from, clocked_out_at:to, break_seconds:pause, ...(note ? { manager_note:note } : {}) })) ?? true);
      if (done !== null) { drafts.delete(view.id); draw(); }
    }
    async function reject(view){
      const why = clean(draftOf(view.id).why);
      if (!why) { host.querySelector(`[data-ts-field="why"][data-id="${CSS.escape(view.id)}"]`)?.focus(); core.toast(t('ts_say_why', 'Say why. They are told.'), '', false); return; }
      const done = await write([view.user], async () => settle(view.id, await api().timesheets.reject(orgId, view.id, { expected_revision:num(view.shift.revision), manager_note:why })) ?? true);
      if (done !== null) { drafts.delete(view.id); draw(); }
    }
    async function decide(view, pick){
      const draft = draftOf(view.id);
      let payload;
      try { payload = claims.payload(view.shift, view.clock, { ...draft.claim, ...(pick ? { pick } : {}) }); }
      catch (missing) { core.toast(clean(missing.message), '', false); host.querySelector(`[data-ts-claim-field="note"][data-id="${CSS.escape(view.id)}"]`)?.focus(); return; }
      const done = await write([view.user], async () => settle(view.id, await api().timesheets.decideClockOut(orgId, view.id, payload)) ?? true);
      if (done !== null) { drafts.delete(view.id); draw(); }
    }
    async function repay(){
      const users = [...new Set(arr(views).map((view) => view.user))];
      if (!users.length) return;
      const button = host.querySelector('.fmp-ts-repay');
      button?.classList.add('turning');
      working += 1;
      let result = null;
      try { result = await ctx.perform(() => refreshPay(orgId, users)); } finally { working -= 1; button?.classList.remove('turning'); }
      if (result) core.refreshed(result);
      await readPay();
    }
    /*
     * Marking hours paid records what was owed for hours as a payment made outside a pay run (payroll.offCycle.record,
     * kind hourly), the same record Payroll keeps for "we paid Sam $500 on the 10th": if the organization later turns
     * Payroll on, its pay runs count it as already paid. The amount is what the pay rules say right now: each person's
     * pay is worked out again first, and a person whose amount moved since the screen was drawn is left for a second look.
     */
    async function markHoursPaid(rows, anchor){
      const names = new Map(rows.map((row) => [row.user, row.name]));
      const shown = new Map(rows.map((row) => [row.user, payOf(row.user)]).filter(([, pay]) => owes(pay)));
      if (!shown.size) return;
      const first = [...shown.values()][0], amount = money(core.sum([...shown.values()], (pay) => pay.owed_cents), first.currency), single = shown.size === 1 ? [...shown.keys()][0] : '';
      working += 1;
      let values = null;
      const changed = [];
      try {
        values = await ui.form(anchor, {
          title:single ? t('ts_mark_paid_title', 'Mark {amount} paid to {name}', { amount, name:names.get(single) || t('someone', 'Someone') }) : t('ts_mark_all_paid_title', 'Mark {amount} paid to {count} people', { amount, count:shown.size }),
          submitLabel:t('ts_mark_paid', 'Mark paid'),
          fields:[{ id:'paid_on', label:t('paid_on', 'Paid on'), type:'date', value:core.dayKey(), required:true }, { id:'reference', label:t('reference_optional', 'Reference (optional)'), value:'' }],
          submit:async (form) => {
            const users = [...shown.keys()];
            await refreshPay(orgId, users).catch(() => null);
            const now = new Map((await Promise.all(Array.from({ length:Math.ceil(users.length / 100) }, (_, at) => api().timesheets.pay(orgId, { from:week, through:addDays(week, 6), userIds:users.slice(at * 100, at * 100 + 100), ...ctx.data.args })))).flatMap((answer) => arr(answer?.people)).map((row) => [clean(row.user_id), row]));
            changed.length = 0;
            for (const [id, was] of [...shown]) {
              const is = now.get(id);
              if (!is || num(is.owed_cents) !== num(was.owed_cents) || problemsOf(is).length) { changed.push(names.get(id) || id); continue; }
              await api().offCycle.record(orgId, { payee:{ type:'organization_user', id }, kind:'hourly', amount_cents:num(is.owed_cents), paid_on:form.paid_on, ...(form.reference ? { reference:form.reference } : {}), note:t('ts_mark_paid_record_note', 'Hours marked paid in Timesheets') });
              // Marked once: a second try after one that failed leaves this one alone.
              shown.delete(id);
            }
          }
        });
      } finally { working -= 1; }
      await readPay();
      // Drawn again first: the new amount is what they look at, and only then mark.
      if (values && changed.length) core.toast(t('ts_pay_changed', 'Not marked paid: {names}', { names:changed.join(', ') }), t('ts_pay_changed_check', 'Their pay just changed. Check the new amount.'), false);
      else if (values) core.toast(t('ts_marked_paid', 'Marked paid'));
    }
    function payEvery(anchor){
      ui.menu(anchor, { label:t('ts_pay_every_title', 'How often do you pay for hours?'), align:'end', items:PAY_EVERY.map((choice) => ({ id:choice[0], label:payEveryLabel(choice) })), onSelect:async (item) => {
        const choice = PAY_EVERY.find(([id]) => id === item.id);
        const users = [...new Set(arr(views).map((view) => view.user))];
        const done = await write(users, () => savePayEvery(orgId, choice).then(() => true), { done:t('ts_pay_every_saved', 'Pay period saved') });
        if (done) window.dispatchEvent(new CustomEvent('fm:payroll:settings'));
      } });
    }

    /** What was pressed left with what it did: the keyboard goes on from the shift, or from the first person, not from the top of the page. */
    function keepFocus(id = ''){
      if (dead || (document.activeElement && document.activeElement !== document.body && !document.activeElement.closest('[inert],.gone'))) return;
      const shift = id ? `[data-ts-act="toggle"][data-id="${CSS.escape(id)}"]` : '[data-ts-act="toggle"]';
      ((panel && host.querySelector(shift)) || host.querySelector('[data-dg-row]'))?.focus({ preventScroll:true });
    }

    // -- Going places --

    function setWeek(next, { fromRoute = false } = {}){
      const target = mondayOf(next);
      if (target === week) return;
      if (ctx.routed && !fromRoute) { ctx.go({ week:target === thisWeek() ? '' : target, ...(opened?.day ? { worker:routeKey(opened.row, '') } : {}) }, { replace:true }); return; }
      landing = false;
      moved = target > week ? 'to-next' : 'to-prev';
      week = target; pays = null; payError = ''; extParams = {}; ctx.params.week = week;
      const known = kept.get(week);
      views = known?.views || null; before = known?.before || [];
      if (opened) { opened.day = ''; opened.shift = ''; wide.clear(); drafts.clear(); }
      draw(); load(); ctx.changed();
    }
    function setLayout(next){ if (next === layoutNow().id) return; layout = next; ctx.params.layout = next; extParams = {}; draw(); ctx.changed(); }

    async function onClick(event){
      const seg = event.target.closest('[data-ts-layout]');
      if (seg) { setLayout(seg.dataset.tsLayout); return; }
      const pickClaim = event.target.closest('[data-ts-claim]');
      if (pickClaim) {
        const view = viewFor(pickClaim.dataset.id), claim = view && draftOf(view.id).claim;
        if (!view) return;
        if (pickClaim.dataset.tsClaim === 'claimed') { await decide(view, 'claimed'); keepFocus(view.id); return; }
        claim.pick = claim.pick === pickClaim.dataset.tsClaim ? '' : pickClaim.dataset.tsClaim;
        draw();
        return;
      }
      if (event.target.closest('[data-act="retry"]')) { error = ''; draw(); load(); return; }
      const el = event.target.closest('[data-ts-act]');
      if (!el || !host.contains(el)) return;
      const act = el.dataset.tsAct, view = el.dataset.id ? viewFor(el.dataset.id) : null;
      if (act === 'prev') setWeek(addDays(week, -7));
      else if (act === 'next') setWeek(addDays(week, 7));
      else if (act === 'now') setWeek(thisWeek());
      else if (act === 'more') { weeksBack += OWN_WEEKS; await load(); }
      else if (act === 'open-day') open(el.dataset.row, el.dataset.day);
      else if (act === 'pick-day') open(el.dataset.row, opened?.day === el.dataset.day ? '' : el.dataset.day);
      else if (act === 'toggle' && view) { if (wide.has(view.id)) wide.delete(view.id); else wide.add(view.id); draw(); }
      else if (act === 'approve-all') { await approve(waiting()); keepFocus(); }
      else if (act === 'approve-scope') { await approve(scopeViews().filter(canBulk)); keepFocus(); }
      else if (act === 'approve' && view) { await approve([view]); keepFocus(view.id); }
      else if ((act === 'fix' || act === 'reject') && view) { const draft = draftOf(view.id), mode = draft.mode === act ? '' : act; drafts.set(view.id, { claim:draft.claim, mode }); draw(); if (mode) host.querySelector(`[data-ts-field="${mode === 'fix' ? 'in' : 'why'}"][data-id="${CSS.escape(view.id)}"]`)?.focus({ preventScroll:true }); else keepFocus(view.id); }
      else if (act === 'save' && view) { await save(view); keepFocus(view.id); }
      else if (act === 'reject-now' && view) { await reject(view); keepFocus(view.id); }
      else if (act === 'decide' && view) { await decide(view); keepFocus(view.id); }
      else if (act === 'stops') { const list = inView().filter((entry) => entry.state === 'stop'), at = list.findIndex((entry) => entry.user === opened?.row && entry.day === opened?.day), next = list[(at + 1) % list.length]; if (next) open(next.user, next.day, next.id); }
      else if (act === 'pay') { const row = rowFor(el.dataset.row); if (row) ctx.openPerson(payeeOf(row), { tab:payOf(row.user).worked_out && !problemsOf(payOf(row.user)).length ? '' : 'pay' }); }
      else if (act === 'paid') { const row = rowFor(el.dataset.row); if (row) await markHoursPaid([row], el); keepFocus(); }
      else if (act === 'paid-all') { await markHoursPaid(rowsOf(inView(), false), el); keepFocus(); }
      else if (act === 'repay') await repay();
      else if (act === 'pay-every') payEvery(el);
      else if (act === 'project' && view) window.Portal?.navigation?.navigate?.({ project:clean(view.shift.project?.id) }, { source:'timesheets', ownedKeys:['project'] });
      else if (act === 'visit') window.Portal?.navigation?.navigate?.(core.feature('apps.payroll') ? { tab:'payroll', payrollView:'timesheets' } : { tab:'timesheets' }, { source:'timesheets-widget', ownedKeys:['tab', 'payrollView'] });
      else if (act === 'filter') {
        const count = (id) => inView().filter((entry) => entry.state === id).length;
        ui.menu(el, { label:t('status', 'Status'), align:'end', items:[{ id:'', label:t('all', 'All'), hint:String(inView().length), chosen:!only }, ...ORDER.filter((id) => count(id) || id === only).map((id) => ({ id, label:stateLabel(id), hint:String(count(id)), chosen:only === id }))], onSelect:(item) => { only = clean(item.id); draw(); } });
      }
      else if (act === 'ext' && view) {
        const action = core.timesheets.actions(view.shift, all).find((entry) => clean(entry.id) === el.dataset.ext);
        try { await action?.run?.(view.shift, { orgId, anchor:el, showView(viewId, params = {}){ layout = ctx.params.layout = clean(viewId); extParams = { ...obj(params) }; closePanel(); draw(); ctx.changed(); } }); }
        catch (failure) { core.toast(t('not_done', 'That did not work'), clean(failure?.message), false); }
      }
    }
    let typing = 0;
    function onInput(event){
      const el = event.target;
      if (el.matches?.('[data-ts-search]')) { query = el.value; clearTimeout(typing); typing = setTimeout(draw, 120); }
      else if (el.matches?.('[data-ts-field]')) draftOf(el.dataset.id)[el.dataset.tsField] = el.value;
      else if (el.matches?.('[data-ts-claim-field]')) draftOf(el.dataset.id).claim[el.dataset.tsClaimField] = el.value;
    }
    function onChange(event){
      if (event.target.matches?.('[data-ts-date]') && event.target.value) setWeek(event.target.value);
      else if (event.target.matches?.('select[name="branch"]')) { ctx.setBranch(event.target.value); ctx.changed(); }
    }
    function onKeydown(event){
      if (event.key !== 'Enter' || event.isComposing) return;
      const field = event.target.closest?.('input[type="text"][data-ts-field],input[type="number"][data-ts-field],input[type="text"][data-ts-claim-field]');
      if (field) { event.preventDefault(); field.closest('.fmp-ts-form')?.querySelector('.fmp-btn.primary')?.click(); }
    }
    host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('change', onChange); host.addEventListener('keydown', onKeydown);

    // A widget too small for a list of people says how many wait. A place that grows with its content is never too low:
    // only one whose own height cuts the list off is.
    let sizes = null;
    if (widget) {
      const fit = () => {
        const wide_ = host.clientWidth, high = host.clientHeight, main = part('main');
        const next = clean(ctx.params.size) === 'small' || (wide_ > 0 && wide_ < 260) || (high > 0 && high < 230 && (small || main.scrollHeight > main.clientHeight + 4));
        if (next !== small) { small = next; draw(); }
      };
      sizes = new ResizeObserver(fit); sizes.observe(host);
    }
    draw(); load();

    let payOpen = '', payPanel = null;
    /** Moves the open screen: { week, worker (a user id, or <user id>~<day>), layout, person (their pay) }. `person` may name the worker too. */
    function show(target = {}){
      const has = (name) => Object.prototype.hasOwnProperty.call(target, name);
      if (clean(target.layout)) setLayout(clean(target.layout));
      if (has('week') || ctx.routed) setWeek(asked(target.week), { fromRoute:true });
      const person = clean(target.person);
      if (person.includes(':')) {
        if (payOpen === person) return;
        payOpen = person;
        const [type, ...rest] = person.split(':'), id = rest.join(':');
        ctx.openPersonHere({ type, id, name:rowFor(id)?.name || '' }, { tab:clean(target.personTab), onClose:(reason) => { if (payOpen !== person) return; payOpen = ''; payPanel = null; if (reason !== 'host' && ctx.routed) ctx.go({ person:'' }, { replace:true }); } })
          .then((panel) => { if (payOpen === person) payPanel = panel; else panel?.close('host'); });
        return;
      }
      // Back, or a link to the week alone: the pay that was open goes away.
      if (payOpen && ctx.routed) { const panel = payPanel; payOpen = ''; payPanel = null; panel?.close('host'); }
      const worker = clean(target.worker) || person;
      if (worker) { const [row, day = ''] = worker.split('~'); if (opened?.row !== row || opened?.day !== day || !panel) openHere(row, day); }
      else if (ctx.routed && all && (panel || opened)) closePanel();
    }
    return {
      show,
      refresh:() => load(),
      setActive(value){ active = !!value; watch.pause(!active); if (active && stale) { stale = false; load(); } },
      serialize:() => ({ ...(week === thisWeek() ? {} : { week }), ...(layout ? { layout } : {}) }),
      context(){
        const list = arr(views), count = list.filter(canBulk).length, stops = list.filter((view) => view.state === 'stop').length;
        if (!all) return { suggest:'own', week_from:addDays(thisWeek(), -7 * (weeksBack - 1)), week_through:addDays(thisWeek(), 6) };
        return {
          suggest:count || stops ? 'waiting' : 'clear', week_from:week, week_through:addDays(week, 6), layout:layoutNow().id,
          waiting_shifts:count, end_times_to_decide:stops, on_the_clock:list.filter((view) => view.state === 'active').length,
          people:new Set(list.map((view) => view.user)).size, waiting_week_before:before.filter(canBulk).length,
          ...(opened ? { person:rowFor(opened.row)?.name || opened.name, person_id:opened.row, ...(opened.day ? { day:opened.day } : {}) } : {})
        };
      },
      destroy(){
        dead = true; clearTimeout(timer); clearTimeout(typing); watch.stop(); sizes?.disconnect(); toolsWidth?.disconnect(); dropExt(); grid?.destroy();
        window.removeEventListener('fm:payroll:updated', onUpdated); document.removeEventListener('firstmate:payroll-timesheets-extended', draw);
        host.removeEventListener('click', onClick); host.removeEventListener('input', onInput); host.removeEventListener('change', onChange); host.removeEventListener('keydown', onKeydown);
      }
    };
  }

  core.defineView('timesheets', { mount });
})();
