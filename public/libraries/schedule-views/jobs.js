/* public/libraries/schedule-views/jobs.js — the Timeline: a row per job (docs/architecture/schedule-views.md, "Timeline").
 *
 * One scroller holds everything: the days run on for years either side and the rows are as many as there are jobs, but
 * only the lines on screen are in the page. A line is keyed, so a refresh, a drag or a sort changes what differs and
 * moves the rest. Days are whole numbers since 1970 (`dayOf`); a bar is placed by them in CSS (`--a` its first day,
 * `--n` how many), so a new scale moves every bar without touching one.
 */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  const { T, esc, clean, days, motion } = Views;
  const DAY = 86400000;
  const YEARS = 5; // how far the days run either side of where the view was opened
  const SORTS = ['start', 'finish', 'crew'];
  // Stages nobody gave a colour: no red or pink (red is trouble here), no green or teal (visits and deliveries).
  const STAGE_HUES = ['#2563eb', '#7c3aed', '#0891b2', '#d97706', '#c026d3'];
  const ASK_DAYS = 7; // how long a job that is over is asked about; after that it counts as finished
  const HUES = { job:'#2563eb', visit:'#16a34a', delivery:'#0f766e', equipment:'#b45309', other:'#64748b' };
  const ICONS = { job:'fa-helmet-safety', visit:'fa-handshake', delivery:'fa-truck', equipment:'fa-truck-pickup', other:'fa-calendar' };
  const REACH = 7; // lines kept drawn past each edge, so a flick does not outrun them

  const dayOf = (value) => { const at = days.date(value); return Math.round(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / DAY); };
  const dateOf = (day) => days.fromKey(new Date(day * DAY).toISOString().slice(0, 10));
  const keyOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
  const weekday = (day) => (day + 4) % 7; // 1970-01-01 was a Thursday
  const plural = (count, one, many) => (count === 1 ? one : many);
  const spans = new WeakMap();
  // The days an item holds: [first, the day after its last).
  function spanOf(item){
    if (!item.start) return null;
    let span = spans.get(item);
    if (!span) {
      const a = dayOf(item.start);
      spans.set(item, span = { a, b:Math.max(a + 1, item.end ? dayOf(+item.end - 1) + 1 : a + 1) });
    }
    return span;
  }
  const clocks = new WeakMap();
  const clock = (item) => { if (!clocks.has(item)) clocks.set(item, days.time(item.start)); return clocks.get(item); };
  const hue = (item) => item.color || HUES[item.kind] || HUES.other;
  const icon = (item) => (item.icon && item.kind !== 'job' ? item.icon : ICONS[item.kind] || ICONS.other);
  // A day in words, kept: hundreds are asked for at once, and wording one is slow.
  const WORDS = { day:{ weekday:'short', month:'short', day:'numeric' }, short:{ month:'short', day:'numeric' }, year:{ month:'short', day:'numeric', year:'numeric' }, week:{ weekday:'short' }, month:{ month:'long' }, monthYear:{ month:'long', year:'numeric' } };
  let words = new Map(), wordsIn = '';
  function say(day, style){
    const lang = globalThis.PlatformLanguage?.formatLocale?.() || '';
    if (lang !== wordsIn || words.size > 5000) { words = new Map(); wordsIn = lang; }
    const key = `${style}${day}`;
    if (!words.has(key)) words.set(key, days.format(dateOf(day), WORDS[style]));
    return words.get(key);
  }
  const rangeText = (a, b) => (b - a === 1 ? say(a, 'day') : `${say(a, 'short')} - ${say(b - 1, 'short')}`);
  const collator = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' });
  const countText = (count) => T('days_count', plural(count, '{count} day', '{count} days'), { count });
  const norm = (text) => clean(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const street = (address) => clean(address).split(',')[0].trim();
  // Near enough for deciding where a label goes, without asking the page to lay anything out.
  const textWidth = (text) => text.length * 6.9;
  const lateText = (count) => T('days_late', plural(count, '{count} day late', '{count} days late'), { count });

  Views.define('jobs', {
    ranges:['2week', '6week', 'quarter'], defaultRange:'6week', defaults:{ sort:'start', group:'', open:[] },
    mount(el, ctx){
      const source = ctx.source, single = !!source.single;
      const canEdit = () => source.canEdit?.() !== false;
      el.innerHTML = `<div class="tj-scroll" tabindex="-1"><div class="tj-canvas">
        <div class="tj-head"><div class="tj-corner"></div><div class="tj-scale"></div></div>
        <div class="tj-landing" aria-hidden="true"><div class="tj-cell"><span class="tj-title"></span></div><div class="tj-lane"></div></div>
        <div class="tj-side" aria-hidden="true"></div>
        <div class="tj-back" aria-hidden="true"><i class="tj-today"></i></div>
        <div class="tj-lines" role="list"></div>
      </div></div><div class="tj-none" hidden>${esc(T('nothing_scheduled', 'Nothing scheduled'))}</div>`;
      const at = (name) => el.querySelector(`.tj-${name}`);
      const scroller = at('scroll'), canvas = at('canvas'), scale = at('scale'), linesEl = at('lines'), landing = at('landing'), empty = at('none');

      let over = false;          // names over the bars instead of a column (a narrow view)
      let d = 30, name = 240, head = 44, shownDays = 42;
      let origin = 0, extent = 0; // the first day of the canvas, and how many it holds
      let left = 0;              // the first day in view
      let lines = [], total = 0, index = new Map(), jobs = [], byItem = new Map();
      let nodes = new Map();     // line key -> element
      let lanes = new Map(), booked = new Set(), off = null;
      let draft = null;          // { id, a, b, moves:Map(id -> { a, b }) }: a drag, or its save under way
      let gesture = false, stale = false, own = false, alive = true, glideTimer = 0;
      let drawnScale = [0, 0], settleTimer = 0, frame = 0, fingers = 0, flash = '';
      let known = null, dropped = 0;
      let grow = 0;              // how much taller a job's row is than its least, when there is room
      const stageHues = new Map();
      let settled = 0, laidOut = 0; // the first day once a scroll has ended, and the one the rows were chosen for

      const today = () => dayOf(new Date());
      const firstDay = () => { const day = dayOf(ctx.date()); return day - weekday(day); };

      /* ---- Measures ---- */
      function measure(){
        const width = el.clientWidth || 800;
        over = width < 560;
        el.classList.toggle('over', over);
        name = over ? 0 : width < 860 ? 156 : Math.max(196, Math.min(280, Math.round(width * .22)));
        shownDays = ctx.period().days;
        const fit = (width - name) / shownDays;
        // Whole pixels, so the lines between days are even; a day narrower than that shares whole weeks.
        d = fit >= 8 ? Math.floor(fit) : Math.max(1, Math.round(fit * 7) / 7);
        shownDays = Math.max(1, Math.ceil((width - name) / d));
        canvas.style.setProperty('--d', `${d}px`);
        canvas.style.setProperty('--name', `${name}px`);
        el.dataset.scale = d >= 40 ? 'wide' : d >= 19 ? 'days' : 'weeks';
      }
      const lineHeight = (line) => {
        if (line.kind === 'group') return 30;
        if (line.kind === 'part') return over ? 46 : 34;
        return (over ? 50 : 46) + grow + (line.job.tracks - 1) * (barHeight(line) + 3);
      };
      const barHeight = (line) => (line.kind === 'part' ? 22 : 26 + Math.round(grow * .55));
      const barTop = (line) => (over ? 22 : line.kind === 'part' ? 6 : Math.round((46 + grow - barHeight(line)) / 2));
      /* Few jobs share the height there is, in steps, so a job more or less seldom changes every row. Rows that open do
       * not count: opening one moves the rest down and resizes nothing. */
      function fitRows(list){
        const count = list.filter((line) => line.kind === 'job').length, groups = list.filter((line) => line.kind === 'group').length;
        const spare = count && !single ? (scroller.clientHeight - head - groups * 30) / count - (over ? 50 : 46) : 0;
        grow = Math.max(0, Math.min(over ? 12 : 24, Math.floor(spare / 6) * 6));
        el.style.setProperty('--tj-bar', `${barHeight({})}px`);
        el.classList.toggle('roomy', grow >= 18 && !over);
      }
      function recentre(){
        origin = left - weekday(left) - 7 * 52 * YEARS; // a Sunday, so the shaded weekends fall where they are
        extent = 7 * 52 * YEARS * 2;
        canvas.style.setProperty('--from', origin);
        canvas.style.width = `${name + extent * d}px`;
        drawnScale = [0, 0];
      }
      const scrollOf = (day) => (day - origin) * d;

      /* ---- What there is to show ---- */
      const ours = (item) => item.kind === 'job' || item.kind === 'delivery' || item.kind === 'equipment';
      let read = null, skyItems = [], skyDrawn = 0;
      const seen = (items) => [...items].concat(source.lanes(), Object.values(source.typesShown?.() || {}), source.sky?.version || 0);
      /* False when nothing differs from what is drawn: an unchanged item is the same object. */
      function build(force){
        ask();
        const items = source.items({}), now = seen(items);
        if (!force && read && read.length === now.length && now.every((entry, at) => entry === read[at])) return false;
        read = now;
        skyItems = items;
        if (skyDrawn !== (source.sky?.version || 0)) { skyDrawn = source.sky.version; drawnScale = [0, 0]; }
        const byProject = new Map();
        byItem = new Map(items.map((item) => [item.id, item]));
        // Work, or while work is filtered out, the visits that are left.
        const work = single || items.some(ours) || source.typesShown?.().production !== false;
        items.forEach((item) => {
          const key = item.project_id ? `p:${item.project_id}` : `i:${item.id}`;
          if (!byProject.has(key)) byProject.set(key, []);
          byProject.get(key).push(item);
        });
        lanes = new Map(source.lanes({ equipment:true }).map((lane) => [lane.key, lane]));
        booked = source.doubleBooked?.(items.filter((item) => !item.done)) || new Set();
        jobs = [];
        byProject.forEach((list, key) => { if (single || !work || list.some(ours)) jobs.push(makeJob(key, list)); });
        if (single && !jobs.length) jobs.push(makeJob(`p:${source.single}`, []));
        return true;
      }
      /* A source that reads as it goes is asked for the days in view and a screen either side. */
      function ask(){ if (!single) source.items({ from:dateOf(left - shownDays), until:dateOf(left + shownDays * 2) }); }
      /* A stage's own colour, else one it is given the first time it is drawn and keeps: the one its id points at, or the
       * next no other stage here has. */
      function stageHue(stage){
        if (!stage || stage.color) return stage?.color || '';
        if (!stageHues.has(stage.id)) {
          let at = [...String(stage.id)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 9973, 7);
          const taken = new Set(stageHues.values());
          for (let tries = 0; tries < STAGE_HUES.length && taken.has(STAGE_HUES[at % STAGE_HUES.length]); tries += 1) at += 1;
          stageHues.set(stage.id, STAGE_HUES[at % STAGE_HUES.length]);
        }
        return stageHues.get(stage.id);
      }
      /* Work is in the colour it was given itself, else its job's stage's, else its kind of work's (what `item.color` also
       * holds: one colour for every roof says nothing here). Anything else is in the colour of what it is. */
      const given = ({ raw }) => raw?.presentation?.color || raw?.event_color || raw?.color || '';
      const colourOf = (item, job) => (item.kind === 'job' && (given(item) || stageHue(job && projectOf(job)?.stage))) || hue(item);
      function makeJob(key, items){
        const ids = new Set(items.map((item) => item.id));
        let bars = items.filter((item) => item.kind === 'job' && !ids.has(item.parent_id));
        if (!bars.length) bars = items.filter((item) => item.kind === 'equipment' && !ids.has(item.parent_id));
        const inBars = new Set(bars);
        const marks = items.filter((item) => !inBars.has(item) && (item.kind === 'delivery' || item.kind === 'visit' || (!bars.length && item.kind === 'other')));
        // Work of one job at the same time sits on tracks of its own.
        const ends = [];
        const tracked = bars.map((item) => {
          const { a, b } = spanOf(item);
          let track = ends.findIndex((end) => end <= a);
          if (track < 0) track = ends.length;
          ends[track] = b;
          return { item, track };
        });
        let a = Infinity, b = -Infinity;
        items.forEach((item) => { const span = spanOf(item); a = Math.min(a, span.a); b = Math.max(b, span.b); });
        let from = a, until = b;
        if (bars.length) { from = Math.min(...bars.map((item) => spanOf(item).a)); until = Math.max(...bars.map((item) => spanOf(item).b)); }
        const lead = bars[0] || items[0] || null;
        const crew = [...new Map(bars.flatMap((item) => item.assignees).map((who) => [who.key, who])).values()];
        const job = { key, items, bars, marks, tracked, tracks:Math.max(1, ends.length), a, b, from, until, lead, crew,
          project_id:clean(lead?.project_id) || (single ? clean(source.single) : ''), info:undefined, parts:null };
        nameJob(job);
        return job;
      }
      const projectOf = (job) => (job.info === undefined ? (job.info = (job.project_id && source.project?.(job.project_id)) || null) : job.info);
      /* What the job is called, and where it is. Many projects are named by their address: the work's own name leads then. */
      function nameJob(job){
        const { lead } = job, project = clean(lead?.project_title) || projectOf(job)?.title || '', address = clean(lead?.address) || clean(projectOf(job)?.address);
        const isPlace = !project || (!!address && (norm(project) === norm(address) || norm(street(project)) === norm(street(address))));
        const own = job.bars.length === 1 ? clean(job.bars[0].title) : '';
        job.title = (!isPlace && project) || own || street(project) || clean(lead?.title);
        job.place = norm(street(address)) === norm(job.title) ? '' : street(address);
      }
      /* Where a job stands once its last day has passed. The platform takes work for finished when its time is up, so
       * `done` alone says little; `finished` is what a person said (true, false, or nothing yet).
       *   late   some of its work is known to be left: a part without a date, or one that was said not to be finished
       *   ask    it is over since a few days and nobody said: one press finishes or extends it
       *   done   somebody said so, its project is closed, or nobody objected */
      function standing(job){
        if (job.standing !== undefined) return job.standing;
        const work = job.bars.filter((item) => item.kind === 'job'), ago = today() - job.until + 1;
        let is = '';
        if (projectOf(job)?.done === true || (work.length && work.every((item) => item.finished === true))) is = 'done';
        else if (work.length && ago > 0) {
          const open = partsOf(job).all.some((item) => item.kind === 'job' && !item.span && (item.finished === false || !item.start)) || work.some((item) => item.finished === false);
          is = open ? 'late' : canEdit() && source.actions.finish && ago <= ASK_DAYS ? 'ask' : 'done';
        }
        return (job.standing = is);
      }
      const isDone = (job) => standing(job) === 'done';
      const lateBy = (job) => (standing(job) === 'late' ? today() - job.until + 1 : 0);
      // Over is finished, except for what is being asked about or was said to be left.
      const finished = (item, job) => item.finished ?? (item.done && !(['ask', 'late'].includes(standing(job)) && spanOf(item)?.b === job.until));
      const lastBar = (job) => job.bars.reduce((last, item) => (!last || spanOf(item).b >= spanOf(last).b ? item : last), null);
      /* How far along, from the pieces of work marked finished; null when nothing says. */
      function progress(job){
        if (isDone(job)) return 1;
        const work = partsOf(job).all.filter((item) => item.kind === 'job' && !item.span);
        const size = (item) => { const span = spanOf(item); return span ? span.b - span.a : Math.max(1, Math.round(item.minutes / 1440)); };
        const whole = work.reduce((sum, item) => sum + size(item), 0), behind = work.filter((item) => finished(item, job)).reduce((sum, item) => sum + size(item), 0);
        return whole && behind ? behind / whole : null;
      }
      /* What the row opens into, in the order it happens: work under a section stays under it. */
      function partsOf(job){
        if (job.parts) return job.parts;
        const shown = new Set(job.items.map((item) => item.id));
        const types = source.typesShown?.() || {};
        const waits = (item) => !item.start && types[item.kind === 'visit' ? 'sales' : item.kind === 'other' ? 'other' : 'production'] !== false;
        const all = [...job.items, ...(job.project_id ? source.projectItems(job.project_id) : []).filter((item) => !shown.has(item.id) && (waits(item) || single))];
        const only = job.bars.length === 1 && job.bars[0].span ? job.bars[0].id : '';
        const list = all.filter((item) => item.id !== only), ids = new Set(list.map((item) => item.id));
        const order = (x, y) => (x.start ? +x.start : Infinity) - (y.start ? +y.start : Infinity) || (x.title < y.title ? -1 : 1);
        const out = [];
        const add = (parent, depth) => list.filter((item) => (parent ? item.parent_id === parent : !ids.has(item.parent_id))).sort(order)
          .forEach((item) => { out.push({ item, depth }); if (depth < 3) add(item.id, depth + 1); });
        add('', 0);
        return job.parts = { all, list:out, opens:out.length > 1 || (out.length === 1 && out[0].item !== job.lead) };
      }
      const isOpen = (job) => (single || (ctx.state().open || []).includes(job.key)) && partsOf(job).opens;

      const crewName = (job) => job.crew[0]?.name || '';
      const byText = (x, y) => collator.compare(x, y);
      const sorters = {
        // What is under way or next, first; what is over goes to the end.
        start:(x, y) => (x.until <= today()) - (y.until <= today()) || x.from - y.from || x.until - y.until,
        finish:(x, y) => y.until - x.until || y.from - x.from,
        crew:(x, y) => !crewName(x) - !crewName(y) || byText(crewName(x), crewName(y)) || x.from - y.from
      };
      const groupers = {
        department(job){
          const id = clean(job.lead?.department_ids?.[0]), known = (source.departments?.() || []);
          const place = known.findIndex((entry) => entry.id === id);
          return place < 0 ? null : { id, label:known[place].name, order:place };
        },
        stage(job){ const stage = projectOf(job)?.stage; return stage ? { id:stage.id, label:stage.label, color:stageHue(stage), order:0 } : null; }
      };
      const groupIn = () => (!single && groupers[ctx.state().group] ? ctx.state().group : '');
      function layout(){
        const until = left + shownDays;
        laidOut = left;
        const sort = SORTS.includes(ctx.state().sort) ? ctx.state().sort : 'start';
        const shown = jobs.filter((job) => single || (job.a < until && (job.b > left || (left <= today() && job.until > left - shownDays && ['late', 'ask'].includes(standing(job)))))).sort((x, y) => sorters[sort](x, y) || byText(x.title, y.title));
        const list = [];
        const addJob = (job) => {
          list.push({ kind:'job', key:job.key, job });
          if (isOpen(job)) partsOf(job).list.forEach(({ item, depth }) => list.push({ kind:'part', key:`${job.key}/${item.id}`, job, item, depth }));
        };
        const by = groupers[groupIn()];
        if (by) {
          const groups = new Map();
          shown.forEach((job) => {
            const group = by(job) || { id:'', label:T('group_other', 'Other'), order:1e9 };
            if (!groups.has(group.id)) groups.set(group.id, { ...group, jobs:[] });
            groups.get(group.id).jobs.push(job);
          });
          [...groups.values()].sort((x, y) => x.order - y.order || byText(x.label, y.label)).forEach((group) => {
            list.push({ kind:'group', key:`g:${group.id}`, group });
            group.jobs.forEach(addJob);
          });
        } else shown.forEach(addJob);
        fitRows(list);
        let top = 0;
        list.forEach((line) => { line.top = top; line.height = lineHeight(line); top += line.height; });
        lines = list;
        total = top;
        index = new Map(list.map((line) => [line.key, line]));
        empty.hidden = shown.length > 0 && (!single || partsOf(shown[0]).all.length > 0);
      }

      /* ---- Drawing a line ---- */
      const laneOf = (who) => lanes.get(who.key) || who;
      function faces(list, most = 2, none = ''){
        if (!list.length) return none;
        const face = (who) => {
          const lane = laneOf(who), label = clean(lane.name || who.name), words = label.split(/[\s–-]+/).filter(Boolean);
          return lane.photo ? `<img class="tj-face" src="${esc(lane.photo)}" alt="" loading="lazy" draggable="false">`
            : `<span class="tj-face${lane.kind === 'person' ? '' : ' team'}" style="background:${esc(lane.color || '#667085')}">${esc(((words[0]?.[0] || '?') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase())}</span>`;
        };
        const more = list.length - most;
        return `<span class="tj-faces" title="${esc(list.map((who) => clean(laneOf(who).name || who.name)).join('\n'))}">${list.slice(0, more === 1 ? most + 1 : most).map(face).join('')}${more > 1 ? `<span class="tj-face more">+${more}</span>` : ''}</span>`;
      }
      const placed = (item) => (draft && (draft.id === item.id ? draft : draft.moves.get(item.id))) || spanOf(item);
      /* What is wrong with an item: 'bad' (two places at once, or before what it waits for) or 'warn' (something missing). */
      function trouble(item){
        const says = [];
        let level = '';
        if (booked.has(item.id)) { level = 'bad'; says.push(clean(source.warnings?.(item)) || T('double_booked', 'Double-booked')); }
        item.depends_on.forEach((link) => {
          const before = byItem.get(link.id) || source.item?.(link.id);
          if (!item.done && before?.start && item.start && (!link.type || link.type === 'finish_to_start') && item.start < before.end) { level = 'bad'; says.push(T('starts_before', 'Starts before {title} is finished', { title:before.title })); }
        });
        (item.warnings || []).forEach((warning) => { const text = clean(warning?.message || warning?.label || warning?.title || (typeof warning === 'string' ? warning : '')); if (text) { level ||= 'warn'; says.push(text); } });
        return { level, says };
      }
      function itemSpec(item, { line, top, kind, key = item.id, label = '', extra = [], ghost = false, span = placed(item), part = null }){
        const alerts = ghost ? { level:'', says:[] } : [item, ...extra].map(trouble).reduce((all, one) => ({ level:all.level === 'bad' || one.level === 'bad' ? 'bad' : all.level || one.level, says:[...all.says, ...one.says] }), { level:'', says:[] });
        const wide = (span.b - span.a) * d, movable = canEdit() && !item.locked && !ghost;
        const late = !ghost && line.kind === 'job' && kind === 'bar' && item === lastBar(line.job) ? lateBy(line.job) : 0;
        const weather = ghost ? [] : [item, ...extra].flatMap((one) => source.sky?.stops(one) || []);
        const isOver = finished(item, line.job) || part === 1, look = `--c:${esc(colourOf(item, line.job))}`;
        const says = [item.title, item.start ? rangeText(span.a, span.b) + (item.all_day ? '' : `, ${clock(item)}`) : '', item.locked ? T('locked', 'Locked') : '', item.assignees.map((who) => who.name).join(', '), item.kind === 'job' ? projectOf(line.job)?.stage?.label : '', late ? lateText(late) : '', ...alerts.says, ...weather.map((stop) => stop.says)].filter(Boolean).join('\n');
        const classes = [`tj-${kind}`, ghost ? 'ghost' : '', alerts.level, isOver ? 'done' : '', movable ? 'movable' : '', draft?.id === item.id && !ghost ? 'held' : '', !ghost && draft?.moves.has(item.id) ? 'follows' : '', flash === item.id ? 'flash' : ''].filter(Boolean).join(' ');
        const badge = wide > 24 && alerts.level ? '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>' : wide > 24 && item.locked ? '<i class="fas fa-lock" aria-hidden="true"></i>' : wide > 24 && isOver ? '<i class="fas fa-check" aria-hidden="true"></i>' : '';
        const inner = kind === 'mark' ? `<i class="fas ${esc(icon(item))}" aria-hidden="true"></i>${extra.length ? `<b>${extra.length + 1}</b>` : ''}`
          : `${part && part < 1 ? `<span class="tj-part" style="width:${Math.round(part * 100)}%"></span>` : ''}<span class="tj-in">${badge}${label && wide >= textWidth(label) + (badge ? 30 : 18) ? `<span>${esc(label)}</span>` : ''}</span>${movable && wide >= 26 ? '<span class="tj-edge start" data-edge="start"></span><span class="tj-edge end" data-edge="end"></span>' : ''}${movable ? '<span class="tj-grip" data-grip></span>' : ''}`;
        return { key:`${ghost ? 'ghost:' : ''}${key}`, a:span.a, n:span.b - span.a, top,
          html:ghost ? `<span class="${classes}" style="${look}" aria-hidden="true">${inner}</span>`
            : `<button type="button" class="${classes}" style="${look}" data-item="${esc(item.id)}"${extra.length ? ' data-many' : ''} title="${esc(says)}" aria-label="${esc(says)}">${inner}</button>`,
          sky:kind === 'bar' && !draft ? weather.map((stop) => dayOf(stop.day)) : [],
          tail:late && !draft ? { a:span.b, n:today() + 1 - span.b } : null };
      }
      function laneSpecs(line){
        const specs = [], add = (spec) => { specs.push(spec); if (spec.tail) specs.push({ key:`late:${spec.key}`, a:spec.tail.a, n:spec.tail.n, top:spec.top, html:'<span class="tj-tail" aria-hidden="true"></span>' }); (spec.sky || []).forEach((day) => specs.push({ key:`sky:${day}:${spec.key}`, a:day, n:1, top:spec.top, html:'<span class="tj-stop" aria-hidden="true"></span>' })); };
        const first = barTop(line), high = barHeight(line);
        const ghosted = (item, kind, top) => { if (draft?.moves.has(item.id)) { add(itemSpec(item, { line, top, kind, span:spanOf(item) })); add(itemSpec(item, { line, top, kind, ghost:true })); return true; } return false; };
        if (off && line.kind !== 'group') daysOff(line).forEach((run) => specs.push({ key:`off:${run.a}`, a:run.a, n:run.n, top:0, html:'<span class="tj-off" aria-hidden="true"></span>' }));
        if (line.kind === 'job') {
          const { job } = line, along = progress(job);
          job.tracked.forEach(({ item, track }) => {
            const top = first + track * (high + 3), own = job.bars.length > 1 || clean(item.title) !== job.title ? item.title : '';
            if (!ghosted(item, 'bar', top)) add(itemSpec(item, { line, top, kind:'bar', label:own, part:job.bars.length === 1 ? along : finished(item, job) ? 1 : null }));
          });
          // Marks too close to tell apart at this scale are one, with how many it stands for.
          const near = Math.max(1, Math.ceil((d >= 20 ? 24 : d >= 9 ? 18 : 9) / d));
          let held = null;
          const marks = [...job.marks].sort((x, y) => placed(x).a - placed(y).a), groups = [];
          marks.forEach((item) => {
            const loose = draft && (draft.id === item.id || draft.moves.has(item.id));
            if (!loose && held && spanOf(item).a - held.day < near) held.list.push(item);
            else { const group = { day:placed(item).a, list:[item] }; groups.push(group); if (!loose) held = group; }
          });
          groups.forEach(({ list:[item, ...extra] }) => { const top = first + Math.round((high - 26) / 2); if (!ghosted(item, 'mark', top)) add(itemSpec(item, { line, top, kind:'mark', extra })); });
          const answer = draft ? null : answerSpec(job, first + Math.round((high - 26) / 2));
          if (answer) specs.push(answer);
        } else if (line.kind === 'part') {
          const { item } = line, span = placed(item);
          if (!span) add({ key:item.id, a:null, top:0, html:`<button type="button" class="tj-wait${canPlace(item) ? ' movable' : ''}" data-item="${esc(item.id)}" data-wait aria-label="${esc(`${item.title}, ${T('no_date', 'No date')}`)}" title="${esc(item.title)}"><i class="fas ${esc(icon(item))}" aria-hidden="true"></i>${esc(item.minutes >= 1440 ? countText(Math.round(item.minutes / 1440)) : T('no_date', 'No date'))}</button>` });
          else {
            const kind = item.kind === 'job' || span.b - span.a > 1 ? 'bar' : 'mark';
            if (!ghosted(item, kind, first)) add(itemSpec(item, { line, top:first, kind }));
          }
        }
        return specs;
      }
      /* A job that is over and not known to be finished: one press says it is, one gives it today. It stands past the bar,
       * and stays in view when the bar is not. */
      function answerSpec(job, top){
        const is = standing(job);
        if (!canEdit() || !['ask', 'late'].includes(is) || !source.actions.finish) return null;
        const last = lastBar(job), button = (what, icon, label) => `<button type="button" data-${what}="${esc(job.key)}" title="${esc(label)}" aria-label="${esc(`${label}: ${job.title}`)}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`;
        return { key:'answer', a:is === 'late' ? today() + 1 : spanOf(last).b, n:1, top:0, // it sticks sideways, so its place down the row is a margin
          html:`<span class="tj-answer" style="margin-top:${top}px">${button('finish', 'fa-check', T('finished', 'Finished'))}${last.locked ? '' : button('extend', 'fa-arrow-right', T('extend', 'Extend'))}</span>` };
      }
      const jobAt = (key) => jobs.find((job) => job.key === key);
      function answer(key, isFinished){
        const job = jobAt(key), last = job && lastBar(job);
        if (!last) return;
        if (isFinished) void source.actions.finish(partsOf(job).all.filter((item) => item.kind === 'job' && item.start && item.finished !== true).map((item) => item.id), true);
        else void source.actions.move(last.id, { start:last.start, end:days.addDays(days.startOfDay(new Date()), 1), all_day:last.all_day });
      }
      const canPlace = (item) => {
        if (!canEdit() || item.locked) return false;
        const parent = item.parent_id && source.item?.(item.parent_id);
        return !(parent && !parent.start); // it is placed with what it waits for
      };
      /* The days the job's crew is off, where its work is or could go. */
      function daysOff(line){
        const crew = line.kind === 'part' ? line.item.assignees : line.job.crew;
        if (!crew.length) return [];
        const sets = crew.map((who) => off.get(who.key)).filter(Boolean);
        if (sets.length < crew.length) return [];
        const runs = [];
        for (let day = left; day < left + shownDays; day += 1) {
          if (weekday(day) % 6 === 0 || !sets.every((set) => set.has(keyOf(day)))) continue;
          const last = runs[runs.length - 1];
          if (last && last.a + last.n === day) last.n += 1; else runs.push({ a:day, n:1 });
        }
        return runs;
      }
      function cellHtml(line){
        if (line.kind === 'group') return `<span class="tj-group">${line.group.color ? `<i style="background:${esc(line.group.color)}"></i>` : ''}${esc(line.group.label)}<b>${line.group.jobs.length}</b></span>`;
        const { job } = line;
        if (line.kind === 'part') {
          const { item } = line, says = !item.start ? '' : item.all_day ? '' : clock(item);
          const tick = item.kind === 'job' && !item.span && item.start && canEdit() && source.actions.finish, is = finished(item, job), tip = is ? T('not_finished', 'Not finished') : T('finished', 'Finished');
          const mark = tick ? `<button type="button" class="tj-tick${is ? ' on' : ''}" style="--in:${line.depth};--c:${esc(colourOf(item, job))}" data-tick="${esc(item.id)}" aria-pressed="${is}" aria-label="${esc(`${T('finished', 'Finished')}: ${item.title}`)}" title="${esc(tip)}"><i class="fas fa-check" aria-hidden="true"></i></button>` : '';
          return `${mark}<button type="button" class="tj-name${tick ? ' ticks' : ''}" data-open="${esc(item.id)}" style="--in:${line.depth}">${tick ? '' : `<i class="fas ${esc(icon(item))} tj-kind" style="--c:${esc(colourOf(item, job))}" aria-hidden="true"></i>`}<span class="tj-title">${esc(item.title)}</span>${says ? `<span class="tj-sub">${esc(says)}</span>` : ''}${faces(item.assignees, 1)}</button>`;
        }
        const opens = partsOf(job).opens && !single, late = lateBy(job);
        const crew = job.crew.map((who) => clean(laneOf(who).name || who.name)).join(', '), ended = standing(job) === 'ask' ? (job.until === today() ? T('ended_yesterday', 'Ended yesterday') : T('ended_on', 'Ended {day}', { day:say(job.until - 1, 'day') })) : '';
        const subs = [late ? lateText(late) : ended, job.place || crew, job.place ? crew : ''].filter(Boolean).slice(0, el.classList.contains('roomy') ? 2 : 1);
        return `<button type="button" class="tj-name" ${opens ? `data-toggle="${esc(job.key)}" aria-expanded="${isOpen(job)}"` : job.project_id && !single ? `data-project="${esc(job.project_id)}"` : 'tabindex="-1"'}>${single ? '' : `<i class="fas fa-chevron-right tj-turn"${opens ? '' : ' hidden'} aria-hidden="true"></i>`}${faces(job.crew, 2, '<span class="tj-faces" aria-hidden="true"><span class="tj-face none"></span></span>')}<span class="tj-words"><span class="tj-title">${esc(job.title)}</span>${subs.map((sub, at) => `<span class="tj-sub${late && !at ? ' late' : ''}">${esc(sub)}</span>`).join('')}</span></button>${opens && job.project_id ? `<button type="button" class="tj-go" data-project="${esc(job.project_id)}" aria-label="${esc(T('open_project', 'Open project'))}" title="${esc(T('open_project', 'Open project'))}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></button>` : ''}`;
      }
      const make = (html) => { const box = document.createElement('template'); box.innerHTML = html; return box.content.firstElementChild; };
      function keepFocus(node, change){
        const active = document.activeElement, held = active && node.contains(active) ? active : null;
        const same = held && ['item', 'toggle', 'tick', 'open', 'project'].find((key) => held.dataset[key]);
        change();
        if (held && !held.isConnected && same) node.querySelector(`[data-${same}="${CSS.escape(held.dataset[same])}"]`)?.focus({ preventScroll:true });
      }
      /* A held finger drags instead of scrolling. The bar says so itself: it is drawn again as the drag begins, and a touch
       * keeps talking to the node it began on, which the page no longer holds. */
      const holdStill = (event) => { if (gesture && event.cancelable) event.preventDefault(); };
      function drawLine(line, node){
        const cell = cellHtml(line);
        node.style.top = `${line.top}px`;
        node.style.height = `${line.height}px`;
        if (node.__cell !== cell) {
          node.__cell = cell;
          const holder = node.firstElementChild, turned = holder.querySelector('.tj-name')?.getAttribute('aria-expanded');
          keepFocus(holder, () => { holder.innerHTML = cell; });
          // The arrow turns instead of being swapped.
          const button = holder.querySelector('.tj-name[aria-expanded]');
          if (button && turned && turned !== button.getAttribute('aria-expanded')) motion.run(button.querySelector('.tj-turn'), [{ rotate:turned === 'true' ? '90deg' : '0deg' }, { rotate:turned === 'true' ? '0deg' : '90deg' }]);
        }
        if (over && line.kind !== 'group') node.style.setProperty('--at', line.kind === 'job' ? (line.job.bars.length ? line.job.from : line.job.a) || left : placed(line.item)?.a ?? left);
        if (line.kind === 'group') return;
        const lane = node.lastElementChild;
        const before = new Map([...lane.children].map((child) => [child.dataset.key, child]));
        keepFocus(lane, () => laneSpecs(line).forEach((spec) => {
          let child = before.get(spec.key);
          before.delete(spec.key);
          if (!child || child.__html !== spec.html) {
            const next = make(spec.html);
            next.__html = spec.html;
            next.dataset.key = spec.key;
            if (next.classList.contains('movable')) next.addEventListener('touchmove', holdStill, { passive:false });
            if (child) child.replaceWith(next); else lane.append(next);
            // Drawn where the old one was, so it still glides to its new place.
            if (child && child.__a !== spec.a && el.classList.contains('glide') && child.__a != null) { set(next, { ...spec, a:child.__a, n:child.__n }); next.getBoundingClientRect(); }
            child = next;
          }
          set(child, spec);
        }));
        before.forEach((child) => child.remove());
      }
      function set(node, spec){
        if (node.__a !== spec.a || node.__n !== spec.n) {
          node.__a = spec.a; node.__n = spec.n;
          if (spec.a != null) { node.style.setProperty('--a', spec.a); node.style.setProperty('--n', spec.n); }
        }
        if (node.__top !== spec.top) { node.__top = spec.top; node.style.top = `${spec.top}px`; }
      }

      /* ---- Only the lines on screen ---- */
      function visible(){
        const top = scroller.scrollTop, bottom = top + scroller.clientHeight - head;
        let low = 0, high = lines.length;
        while (low < high) { const mid = (low + high) >> 1; if (lines[mid].top + lines[mid].height <= top) low = mid + 1; else high = mid; }
        let last = low;
        while (last < lines.length && lines[last].top < bottom) last += 1;
        return lines.slice(Math.max(0, low - REACH), last + REACH);
      }
      function newNode(line){
        const node = document.createElement('div');
        node.className = `tj-line ${line.kind}`;
        node.dataset.line = node.__line = line.key;
        node.setAttribute('role', 'listitem');
        node.innerHTML = `<div class="tj-cell"></div>${line.kind === 'group' ? '' : `<div class="tj-lane"${line.job?.crew.length === 1 ? ` data-lane="${esc(line.job.crew[0].key)}"` : ''}></div>`}`;
        return node;
      }
      /* Draws what is in view. `all` looks at every drawn line again (new data, a drag); a scroll only adds and drops. */
      function paint(all = false){
        const want = visible(), keep = new Set(want.map((line) => line.key));
        nodes.forEach((node, key) => { if (!keep.has(key)) { node.remove(); nodes.delete(key); } });
        // The page holds the lines in the order they are seen, for a keyboard and a screen reader.
        let after = linesEl.firstElementChild;
        const skip = () => { while (after && !(after.__line && keep.has(after.__line))) after = after.nextElementSibling; };
        want.forEach((line) => {
          let node = nodes.get(line.key);
          const added = !node;
          if (added) { node = newNode(line); nodes.set(line.key, node); }
          if (added || all) drawLine(line, node);
          skip();
          if (node === after) { after = after.nextElementSibling; return; }
          const held = node.contains(document.activeElement) ? document.activeElement : null;
          linesEl.insertBefore(node, after);
          held?.focus({ preventScroll:true });
        });
        drawLinks();
        return want;
      }
      function drawScale(){
        const reach = shownDays, from = Math.max(origin, left - reach), until = Math.min(origin + extent, left + shownDays + reach);
        if (drawnScale[0] <= left - Math.min(reach, left - origin) / 2 && drawnScale[1] >= left + shownDays + reach / 2) return;
        drawnScale = [from, until];
        const now = today(), months = [], cells = [], big = el.dataset.scale;
        for (let day = from; day < until; day += 1) {
          const utc = new Date(day * DAY), date = utc.getUTCDate();
          if (day === from || date === 1) months.push({ a:day, n:1, utc }); else months[months.length - 1].n += 1;
          const week = weekday(day);
          // A narrow scale names the weeks, and today.
          if (big === 'weeks' && day !== now && (week !== 0 || Math.abs(day - now) * d < 22)) continue;
          const label = big === 'wide' ? `${esc(say(day, 'week'))} <b>${date}</b>${d >= 62 && source.sky ? source.sky.html(source.sky.day(skyItems, utc.toISOString().slice(0, 10)), 'icon') : ''}` : `<b>${date}</b>`;
          cells.push(`<span class="${week % 6 === 0 && big !== 'weeks' ? 'rest ' : ''}${day === now ? 'now' : ''}" style="--a:${day};--n:${big === 'weeks' ? 7 : 1}">${label}</span>`);
        }
        const year = new Date(now * DAY).getUTCFullYear();
        scale.innerHTML = months.map(({ a, n, utc }) => `<span class="month" style="--a:${a};--n:${n}"><b>${esc(say(a, utc.getUTCFullYear() === year ? 'month' : 'monthYear'))}</b></span>`).join('') + cells.join('') + '<i class="tj-held" hidden></i>';
        const mark = at('today');
        mark.style.setProperty('--a', now);
      }

      /* ---- Links: a line from the end of one item to the start of what waits for it, in an open row ---- */
      function spot(item, end){
        const span = placed(item);
        if (!span) return null;
        const job = jobs.find((entry) => entry.items.includes(item) || entry.parts?.all.includes(item));
        const line = (job && (index.get(`${job.key}/${item.id}`) || index.get(job.key)));
        if (!line) return null;
        const mark = item.kind !== 'job' && span.b - span.a === 1;
        const half = mark ? (d >= 20 ? 11 : d >= 9 ? 8 : 4) : 0;
        const x = mark ? (span.a - origin + .5) * d + (end ? half : -half) : ((end ? span.b : span.a) - origin) * d;
        return { x, y:line.top + barTop(line) + barHeight(line) / 2, line };
      }
      function drawLinks(){
        const open = new Map();
        nodes.forEach((node, key) => { const line = index.get(key); if (line && line.kind !== 'group' && isOpen(line.job)) open.set(line.job.key, line.job); });
        const old = new Map([...linesEl.querySelectorAll(':scope > .tj-links')].map((svg) => [svg.dataset.links, svg]));
        open.forEach((job) => {
          const paths = [];
          partsOf(job).all.forEach((item) => item.depends_on.forEach((link) => {
            const before = partsOf(job).all.find((entry) => entry.id === link.id);
            const from = before && spot(before, true), to = from && spot(item, false);
            if (!from || !to || from.line === to.line) return;
            paths.push({ from, to, item, before, bad:!item.done && item.start < before.end });
          }));
          let svg = old.get(job.key);
          old.delete(job.key);
          if (!paths.length) { svg?.remove(); return; }
          const low = Math.min(...paths.flatMap((path) => [path.from.x, path.to.x])) - 24, high = Math.max(...paths.flatMap((path) => [path.from.x, path.to.x])) + 24;
          const top = index.get(job.key).top, tall = Math.max(...paths.flatMap((path) => [path.from.y, path.to.y])) - top + 20;
          const html = paths.map(({ from, to, item, before, bad }) => {
            const x1 = from.x - low, y1 = from.y - top, x2 = to.x - low, y2 = to.y - top, down = y2 > y1 ? 1 : -1, r = 5;
            const road = x2 - x1 >= 16
              ? `M${x1} ${y1}H${x2 - 8 - r}q${r} 0 ${r} ${r * down}V${y2 - r * down}q0 ${r * down} ${r} ${r * down}H${x2 - 2}`
              : `M${x1} ${y1}h6q${r} 0 ${r} ${r * down}V${(y1 + y2) / 2 - r * down}q0 ${r * down} ${-r} ${r * down}H${x2 - 10 + r}q${-r} 0 ${-r} ${r * down}V${y2 - r * down}q0 ${r * down} ${r} ${r * down}H${x2 - 2}`;
            const label = T('link_remove', 'Remove link: {from} to {to}', { from:before.title, to:item.title });
            return `<g class="tj-link${bad ? ' bad' : ''}"${canEdit() ? ` data-link="${esc(item.id)}" data-after="${esc(before.id)}" role="button" tabindex="0" aria-label="${esc(label)}"` : ''}><path class="hit" d="${road}"/><path d="${road}"/><path class="tip" d="M${x2 - 6} ${y2 - 4}l5 4l-5 4z"/><g class="cut" transform="translate(${x2 - x1 >= 16 ? x2 - 8 : (x1 + x2) / 2} ${(y1 + y2) / 2})"><circle r="8"/><path d="M-3 -3L3 3M3 -3L-3 3"/></g></g>`;
          }).join('');
          const added = !svg;
          if (added) { svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'tj-links'); svg.dataset.links = job.key; linesEl.append(svg); }
          const box = `${low}|${top}|${high - low}|${tall}`;
          if (svg.__box !== box) { svg.__box = box; svg.style.left = `${name + low}px`; svg.style.top = `${top}px`; svg.setAttribute('width', high - low); svg.setAttribute('height', tall); }
          if (svg.__html !== html) { svg.__html = html; svg.innerHTML = html; }
          if (added) motion.run(svg, [{ opacity:0 }, { opacity:0, offset:.6 }, { opacity:1 }], { duration:320 });
        });
        old.forEach((svg) => svg.remove());
      }

      /* ---- Changing what is drawn, with the rows gliding to where they go ---- */
      function glide(){
        if (motion.still()) return;
        el.classList.add('glide');
        clearTimeout(glideTimer);
        glideTimer = setTimeout(() => el.classList.remove('glide'), 300);
      }
      function refresh({ data = true, force = false, anchor = false, animate = true } = {}){
        if (!alive) return;
        if (gesture) { stale = stale || data; return; }
        if (data && !build(force)) { const was = off; readDaysOff(); if (was === off) return; data = false; }
        const before = new Map(lines.map((line) => [line.key, line.top])), wasTop = scroller.scrollTop, oldNodes = new Map(nodes);
        const first = anchor ? lines.find((line) => line.kind === 'job' && line.top + line.height > wasTop) : null;
        if (data) noteNew();
        readDaysOff();
        layout();
        if (animate && before.size) glide();
        canvas.style.height = `${Math.max(head + total + 8, scroller.clientHeight)}px`;
        if (first && index.has(first.key)) scroller.scrollTop = Math.max(0, index.get(first.key).top - (first.top - wasTop));
        const moved = scroller.scrollTop - wasTop;
        drawScale();
        const leaving = [];
        if (animate && before.size && !motion.still()) oldNodes.forEach((node, key) => { if (!index.has(key)) { nodes.delete(key); leaving.push(node); } });
        const want = paint(true);
        if (animate && before.size && !motion.still()) {
          const room = scroller.clientHeight;
          want.forEach((line) => {
            const node = nodes.get(line.key), old = before.get(line.key);
            if (old === undefined) { const from = line.kind === 'part' && before.has(line.job.key); motion.run(node, [{ opacity:0, translate:from ? '0 -10px' : '0 0' }, { opacity:1, translate:'0 0' }], { duration:from ? 220 : 180 }); return; }
            const shift = Math.max(-room, Math.min(room, old - line.top + moved));
            if (Math.abs(shift) > 1) motion.run(node, [{ translate:`0 ${shift}px` }, { translate:'0 0' }], { duration:220 });
          });
          leaving.forEach((node) => { node.style.top = `${parseFloat(node.style.top) + moved}px`; node.classList.add('leaving'); void motion.leave(node, 'fade'); });
        } else leaving.forEach((node) => node.remove());
      }
      const readDaysOff = () => { off = source.daysOff?.({ from:dateOf(left), until:dateOf(left + Math.min(92, shownDays)) }) || null; };
      // A piece of work dropped from the column: shown where it landed.
      function noteNew(){
        const ids = new Set(byItem.keys());
        if (known && Date.now() - dropped < 15000) {
          const added = [...ids].filter((id) => !known.has(id)).map((id) => byItem.get(id));
          const lead = added.find((item) => item.span) || added.find((item) => item.kind === 'job') || added[0];
          if (lead) { dropped = 0; setTimeout(() => alive && reveal(lead.id), 60); }
        }
        known = ids;
      }

      /* ---- Scrolling ---- */
      function onScroll(){
        if (!frame) frame = requestAnimationFrame(() => {
          frame = 0;
          if (!alive) return;
          const day = origin + scroller.scrollLeft / d;
          if (Math.abs(day - left) >= 1) { left = Math.floor(day); drawScale(); el.dataset.moving = ''; }
          paint();
        });
        clearTimeout(settleTimer);
        settleTimer = setTimeout(settle, 160);
      }
      function settle(){
        if (!alive || gesture) return;
        if (fingers) { settleTimer = setTimeout(settle, 160); return; }
        delete el.dataset.moving;
        left = Math.round(origin + scroller.scrollLeft / d);
        if (left === settled && left === laidOut) return;
        settled = left;
        if (left - origin < shownDays * 2 || origin + extent - left < shownDays * 3) { recentre(); scroller.scrollLeft = scrollOf(left); }
        own = true;
        try { ctx.set({ date:dateOf(left) }, { quiet:true }); } finally { own = false; }
        shownDate = left;
        ask();
        refresh({ data:false, anchor:true });
      }
      function goTo(day, { smooth = true } = {}){
        const far = Math.abs(day - left);
        left = settled = day;
        ask();
        if (day - origin < shownDays * 2 || origin + extent - day < shownDays * 3) { recentre(); smooth = false; }
        drawnScale = [0, 0];
        drawScale();
        const to = scrollOf(day);
        if (smooth && far <= shownDays * 2.5 && !motion.still()) scroller.scrollTo({ left:to, behavior:'smooth' });
        else { scroller.scrollLeft = to; if (far) motion.run(linesEl, [{ opacity:.2 }, { opacity:1 }]); }
      }
      const jobOf = (id) => jobs.find((job) => job.items.some((item) => item.id === id) || (job.parts || (job.project_id && source.item?.(id)?.project_id === job.project_id) ? partsOf(job).all.some((item) => item.id === id) : false));
      function reveal(id){
        const job = jobOf(id), item = job && partsOf(job).all.find((entry) => entry.id === id);
        if (!item) return;
        const span = spanOf(item);
        if (!job.bars.includes(item) && !isOpen(job)) { own = true; try { toggle(job.key, true); } finally { own = false; } }
        if (span && (span.a < left || span.a >= left + shownDays - 1)) { goTo(span.a - Math.min(7, Math.floor(shownDays / 4)), { smooth:false }); own = true; try { ctx.set({ date:dateOf(left) }, { quiet:true }); } finally { own = false; } shownDate = left; }
        flash = id;
        refresh({ data:false });
        const line = index.get(`${job.key}/${id}`) || index.get(job.key);
        if (line && (line.top < scroller.scrollTop || line.top + line.height > scroller.scrollTop + scroller.clientHeight - head)) scroller.scrollTo({ top:Math.max(0, line.top - (scroller.clientHeight - head) / 3), behavior:motion.still() ? 'auto' : 'smooth' });
        setTimeout(() => { flash = ''; if (alive && !gesture) paint(true); }, 1400);
      }
      function toggle(key, on = !(ctx.state().open || []).includes(key)){
        const open = (ctx.state().open || []).filter((entry) => entry !== key);
        ctx.set({ state:{ open:on ? [...open, key].slice(-60) : open } });
      }

      /* ---- Dragging ---- */
      // The part of the view where days are, for scrolling on at its edges.
      const field = { getBoundingClientRect(){ const box = scroller.getBoundingClientRect(); return { left:box.left + name, right:box.right, top:box.top + head, bottom:box.bottom }; }, scrollBy:(x, y) => scroller.scrollBy(x * Math.min(1, d / 24 + .2), y) };
      const lineAt = (key) => index.get(key);
      function redraw(ids){
        nodes.forEach((node, key) => { const line = lineAt(key); if (line && line.kind !== 'group' && (ids.has(line.item?.id) || (line.kind === 'job' && partsOf(line.job).all.some((item) => ids.has(item.id))))) drawLine(line, node); });
        drawLinks();
      }
      function hold(span){
        const pill = scale.querySelector('.tj-held');
        if (!pill) return;
        pill.hidden = !span;
        if (span) { pill.style.setProperty('--a', span.a); pill.style.setProperty('--n', span.b - span.a); pill.textContent = rangeText(span.a, span.b); }
      }
      function done(){
        gesture = false;
        hold(null);
        if (stale) { const force = stale === 'all'; stale = false; refresh({ force }); }
      }
      function dragItem(down, item, mode){
        const span = spanOf(item), begin = scroller.scrollLeft;
        let shift = 0, touched = new Set([item.id]);
        const at = () => (mode === 'start' ? { a:Math.min(span.a + shift, span.b - 1), b:span.b } : mode === 'end' ? { a:span.a, b:Math.max(span.b + shift, span.a + 1) } : { a:span.a + shift, b:span.b + shift });
        const dates = (next) => ({ start:days.addDays(item.start, next.a - span.a), end:days.addDays(item.end || item.start, next.b - span.b) });
        const show = () => {
          const next = at();
          const moves = shift ? source.follows?.(item.id, { ...dates(next), all_day:item.all_day })?.moves || [] : [];
          draft = { id:item.id, ...next, moves:new Map(moves.filter((move) => move.id !== item.id && move.start).map((move) => [move.id, spanOf({ start:move.start, end:move.end })])) };
          const ids = new Set([...touched, ...draft.moves.keys()]);
          touched = new Set([item.id, ...draft.moves.keys()]);
          redraw(ids);
          hold(next);
        };
        const finish = (keep) => { const ids = touched; if (!keep) draft = null; glide(); redraw(ids); done(); };
        Views.drag(down, {
          scroller:field,
          start(){ gesture = true; window.PlatformUI?.hideTooltip?.(); show(); },
          move(point){ const next = Math.round((point.x - down.clientX + scroller.scrollLeft - begin) / d); if (next !== shift) { shift = next; show(); } },
          cancel:() => finish(false),
          async drop(){
            const next = at();
            if (next.a === span.a && next.b === span.b) { finish(false); return; }
            finish(true);
            window.PlatformUI?.hideTooltip?.();
            const mine = draft;
            try { await source.actions.move(item.id, { ...dates(next), all_day:item.all_day }); }
            finally { if (draft === mine) { draft = null; if (gesture) stale = 'all'; else refresh({ force:true }); } }
          }
        });
      }
      /* A part with no date is dragged onto a day. */
      function dragWaiting(down, item, node){
        let landed = null;
        const line = index.get(node.closest('.tj-line').dataset.line);
        const n = Math.max(1, Math.round(item.minutes / 1440));
        const clear = () => { landed = null; node.classList.remove('away'); node.closest('.tj-lane')?.querySelector('.tj-bar.ghost')?.remove(); hold(null); };
        Views.drag(down, {
          scroller:field, ghost:() => make(`<div>${esc(item.title)}</div>`),
          start(){ gesture = true; node.classList.add('away'); },
          move(point){
            const day = dayAt(point);
            if (day === landed) return;
            landed = day;
            const lane = nodes.get(line.key)?.lastElementChild;
            let bar = lane?.querySelector('.tj-bar.ghost');
            if (day === null) { bar?.remove(); hold(null); return; }
            if (!bar && lane) { bar = make(`<span class="tj-bar ghost" style="--c:${esc(colourOf(item, line.job))};top:${over ? 22 : 6}px"></span>`); bar.dataset.key = 'landing'; lane.append(bar); }
            bar?.style.setProperty('--a', day);
            bar?.style.setProperty('--n', n);
            hold({ a:day, b:day + n });
          },
          cancel(){ clear(); done(); },
          async drop(){
            const day = landed;
            clear();
            done();
            if (day !== null) await source.actions.schedule(item.id, { start:dateOf(day), end:dateOf(day + n), all_day:true });
          }
        });
      }
      function dragLink(down, item){
        const svg = make('<svg class="tj-linking" aria-hidden="true"><path/><circle r="4"/></svg>');
        let target = null;
        const mark = (node) => { if (target?.node === node) return; target?.node.classList.remove('target'); target = null; if (!node) return; const id = node.dataset.item; const other = id !== item.id && source.item(id); if (!other || !item.project_id || other.project_id !== item.project_id || other.depends_on.some((link) => link.id === item.id)) return; target = { node, id }; node.classList.add('target'); };
        const clear = () => { target?.node.classList.remove('target'); el.classList.remove('linking'); void motion.leave(svg); };
        Views.drag(down, {
          scroller:field,
          start(){ gesture = true; el.classList.add('linking'); el.append(svg); },
          move(point){
            const box = el.getBoundingClientRect(), from = linesEl.querySelector(`[data-item="${CSS.escape(item.id)}"]`)?.getBoundingClientRect();
            const under = document.elementFromPoint(point.x, point.y);
            // On a part's line anywhere is on that part.
            const y = point.y - linesEl.getBoundingClientRect().top, line = lines.find((entry) => entry.kind === 'part' && y >= entry.top && y < entry.top + entry.height);
            mark(el.contains(under) ? under.closest('[data-item]') || (line && nodes.get(line.key)?.querySelector('.tj-lane [data-item]')) || null : null);
            const x1 = (from ? from.right : down.clientX) - box.left, y1 = (from ? (from.top + from.bottom) / 2 : down.clientY) - box.top, x2 = point.x - box.left, y2 = point.y - box.top, bend = Math.max(20, Math.abs(x2 - x1) / 2);
            svg.firstElementChild.setAttribute('d', `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
            svg.lastElementChild.setAttribute('cx', x2);
            svg.lastElementChild.setAttribute('cy', y2);
            svg.classList.toggle('on', !!target);
          },
          cancel(){ clear(); done(); },
          drop(point){
            const to = target?.id, other = !to && source.item(document.elementFromPoint(point.x, point.y)?.closest('[data-item]')?.dataset.item || '');
            clear(); done();
            if (to) void source.actions.link(to, item.id, true);
            else if (other && other.id !== item.id && other.project_id !== item.project_id) source.actions.refused?.(item.id, 'link');
          }
        });
      }
      /* What a press is on. A browser hands a finger to a button nearby, which for a small bar is the name above it; the
       * press still says where the finger is. */
      const barAt = (point) => document.elementsFromPoint(point.clientX, point.clientY).find((node) => node.closest?.('.tj-lane [data-item]') && scroller.contains(node)) || null;
      function pressed(event){
        // A link that crosses a bar gives way to it.
        if (event.target.closest?.('[data-link]')) return barAt(event) || event.target;
        if (event.pointerType !== 'touch') return event.target;
        const under = document.elementFromPoint(event.clientX, event.clientY);
        return under && scroller.contains(under) && under.closest('[data-item]') ? under : event.target;
      }
      function onDown(event){
        if (event.button || !canEdit()) return;
        const under = pressed(event), node = under.closest?.('[data-item]');
        if (!node || node.dataset.many !== undefined) return;
        const item = byItem.get(node.dataset.item) || source.item(node.dataset.item);
        if (!item) return;
        if (under.closest('[data-grip]')) { dragLink(event, item); return; }
        if (!node.classList.contains('movable')) { if (item.locked && source.actions.refused) Views.drag(event, { start:() => source.actions.refused(item.id) }); return; }
        if (!item.start) { dragWaiting(event, item, node); return; }
        dragItem(event, item, under.closest('[data-edge]')?.dataset.edge || 'move');
      }

      /* ---- Placing work from the column ---- */
      function dayAt(point){
        const box = scroller.getBoundingClientRect();
        if (point.x < box.left + name || point.x > box.right || point.y < box.top || point.y > box.bottom) return null;
        return origin + Math.floor((point.x - box.left - name + scroller.scrollLeft) / d);
      }
      let landedDay = null;
      function showLanding(day, item){
        if (day === landedDay) return;
        const opening = landedDay === null;
        landedDay = day;
        if (day === null) { landing.classList.remove('on'); hold(null); return; }
        const n = Math.max(1, Number(item?.days || source.placing?.()?.days) || 1);
        if (opening) { landing.querySelector('.tj-title').textContent = clean(item?.label || item?.title); landing.querySelector('.tj-lane').innerHTML = '<span class="tj-bar ghost"></span>'; }
        const bar = landing.querySelector('.tj-bar');
        bar.style.setProperty('--a', day);
        bar.style.setProperty('--n', n);
        landing.style.setProperty('--at', day);
        landing.classList.add('on');
        hold({ a:day, b:day + n });
      }
      function target(point, item, show = true){
        const day = dayAt(point);
        if (show) showLanding(day, item);
        else if (day !== null) dropped = Date.now();
        return day === null ? null : { start:dateOf(day), end:dateOf(day + 1), all_day:true, assignee:null };
      }

      /* ---- Presses ---- */
      function onClick(event){
        const under = pressed(event), hit = (key) => under.closest?.(`[data-${key}]`);
        const placing = source.placing?.();
        if (placing && canEdit() && event.target.closest('.tj-canvas') && !event.target.closest('.tj-cell,.tj-head')) {
          const drop = target({ x:event.clientX, y:event.clientY }, placing, false);
          if (drop) { event.preventDefault(); event.stopPropagation(); showLanding(null); void source.actions.place(drop); return; }
        }
        const link = hit('link');
        if (link) { void source.actions.link(link.dataset.link, link.dataset.after, false); return; }
        const said = hit('finish') || hit('extend');
        if (said) { answer(said.dataset.finish || said.dataset.extend, !!said.dataset.finish); return; }
        const tick = hit('tick');
        if (tick) { void source.actions.finish([tick.dataset.tick], tick.getAttribute('aria-pressed') !== 'true'); return; }
        const go = hit('project');
        if (go) { source.actions.openProject?.(go.dataset.project); return; }
        const turn = hit('toggle');
        if (turn) { toggle(turn.dataset.toggle); return; }
        const open = hit('open');
        if (open) { source.actions.open(open.dataset.open, open.closest('.tj-line').querySelector('.tj-lane [data-item]') || open); return; }
        const item = hit('item');
        if (!item) return;
        // Several in one mark: the row opens to show them.
        if (item.dataset.many !== undefined) { toggle(item.closest('.tj-line').dataset.line, true); return; }
        source.actions.open(item.dataset.item, item);
      }
      const onHover = (event) => { if (event.pointerType === 'touch' || gesture || event.buttons) return; if (el.classList.contains('on-bar') || event.target.closest?.('[data-link]')) el.classList.toggle('on-bar', !!barAt(event)); const placing = source.placing?.(); if (placing && canEdit()) showLanding(event.target.closest?.('.tj-head') ? null : dayAt({ x:event.clientX, y:event.clientY }), placing); else if (landedDay !== null) showLanding(null); };
      const onLeave = () => { if (landedDay !== null && !gesture) showLanding(null); };
      const onKey = (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.target.closest?.('[data-link]')) { event.preventDefault(); onClick(event); } };
      const touch = (event) => { fingers = event.touches.length; };
      scroller.addEventListener('scroll', onScroll, { passive:true });
      scroller.addEventListener('pointerdown', onDown);
      scroller.addEventListener('click', onClick);
      scroller.addEventListener('pointermove', onHover, { passive:true });
      scroller.addEventListener('pointerleave', onLeave);
      scroller.addEventListener('keydown', onKey);
      // A held finger drags; it does not open the phone's own menu.
      scroller.addEventListener('contextmenu', (event) => { if (fingers || gesture) event.preventDefault(); });
      ['touchstart', 'touchend', 'touchcancel'].forEach((type) => scroller.addEventListener(type, touch, { passive:true }));

      /* ---- Start ---- */
      let scaled = ctx.period().days, shownDate = dayOf(ctx.date()); // the range and the date last asked for
      left = settled = single ? shownDate : firstDay();
      measure();
      recentre();
      refresh({ animate:false });
      scroller.scrollLeft = scrollOf(left);
      // Midnight moves today, and what is late.
      let nowDay = today();
      const tick = window.PlatformAttention?.every?.(60000, () => { if (alive && today() !== nowDay) { nowDay = today(); drawnScale = [0, 0]; refresh({ force:true }); } });

      return {
        update({ reason, moved } = {}){
          if (own) return;
          if (reason === 'set') {
            const range = ctx.period().days, day = single ? dayOf(ctx.date()) : firstDay();
            if (range !== scaled) {
              scaled = range;
              if (dayOf(ctx.date()) !== shownDate) left = settled = day;
              shownDate = dayOf(ctx.date());
              rescale();
              return;
            }
            if (moved) { shownDate = dayOf(ctx.date()); goTo(day); }
            refresh({ data:false });
            return;
          }
          refresh();
        },
        title:() => rangeTitle(),
        header(){
          if (single) return { actions:[], options:[] };
          const state = ctx.state(), pick = (key, id, label, glyph) => ({ label, icon:glyph, on:(state[key] || '') === id, run:() => ctx.set({ state:{ [key]:id } }) });
          const groups = [];
          if (new Set(jobs.map((job) => groupers.department(job)?.id).filter(Boolean)).size > 1) groups.push(pick('group', 'department', T('group_department', 'Department')));
          if (jobs.some((job) => groupers.stage(job))) groups.push(pick('group', 'stage', T('group_stage', 'Stage')));
          return { actions:[], options:[
            { title:T('sort', 'Sort'), radio:true, items:[pick('sort', 'start', T('sort_start', 'Next to start')), pick('sort', 'finish', T('sort_finish', 'Latest finish')), pick('sort', 'crew', T('sort_crew', 'Crew'))] },
            ...(groups.length ? [{ title:T('group', 'Group'), radio:true, items:[pick('group', '', T('group_none', 'None')), ...groups] }] : [])
          ] };
        },
        resize(){ rescale({ animate:false }); },
        target, clearTarget:() => showLanding(null), reveal,
        destroy(){ alive = false; clearTimeout(settleTimer); clearTimeout(glideTimer); cancelAnimationFrame(frame); tick?.stop(); }
      };
      function rangeTitle(){
        // Days are whole pixels wide, so one or two more than the range asks for may fit: the title says the range.
        const fits = Math.max(1, Math.floor((el.clientWidth - name) / d + .2)), asked = ctx.period().days;
        const until = settled + (fits > asked && fits - asked <= Math.max(1, asked * .08) ? asked : fits) - 1, year = (day) => new Date(day * DAY).getUTCFullYear();
        return `${say(settled, year(settled) === year(until) ? 'short' : 'year')} - ${say(until, 'year')}`;
      }
      /* Another range or another width: the first day stays where it is and the bars glide to their new size. */
      function rescale({ animate = true } = {}){
        const change = () => {
          measure();
          recentre();
          ask();
          scroller.scrollLeft = scrollOf(left);
          refresh({ data:false, animate:false });
          scroller.scrollLeft = scrollOf(left);
        };
        if (animate) motion.flip(linesEl, change, { selector:'.tj-lane > [data-key]' }); else change();
      }
    }
  });
})();
