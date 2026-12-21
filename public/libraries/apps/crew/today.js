/* public/libraries/apps/crew/today.js
 * The crew Today home (portal.crew_overview). crew/app.js registers the tab and shares its helpers on
 * window.FirstMateCrew; everything Today draws lives here.
 *
 * Phone first: one column, 44px targets, sections that fold (Assigned today open; Upcoming, Still needs doing and
 * Past folded, each with a count). Which sections a person keeps open is remembered on this device only.
 * A job's icon and colour come from its board (scope template) as the server sends them: never a hard-coded trade.
 * Travel into each timed stop is the scheduler's own leg calculation, computed by the server (routing/travel_legs.ts).
 * Colours are the shell's theme tokens (portal/theme.css, --fm-*) with their light values as fallbacks, so dark mode
 * applies; the org's brand (--primary) marks only what is interactive.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  const Portal = window.Portal;
  if (!Portal) return;

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => clean(value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
  const shared = () => window.FirstMateCrew || {};
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.('en-US') || undefined;

  /* Messages live in catalog-source.json under "crew". The fallback is the US message filled in here, so the page
   * reads right before the catalog arrives. A message with variables is ICU: {name} and {n, plural, one {..} other {..}}. */
  function fill(message, vars = {}){
    const plural = (n, branches) => {
      const rule = new Intl.PluralRules('en-US').select(Number(n));
      const pick = branches.match(new RegExp(`(?:^|\\s)${rule}\\s*\\{([^{}]*)\\}`)) || branches.match(/(?:^|\s)other\s*\{([^{}]*)\}/);
      return (pick ? pick[1] : '').replace(/#/g, String(n));
    };
    return String(message)
      .replace(/\{(\w+),\s*plural,\s*((?:[^{}]|\{[^{}]*\})*)\}/g, (_, name, branches) => plural(vars[name], branches))
      .replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
  }
  function tx(key, message, vars){
    const fallback = vars ? fill(message, vars) : message;
    const lang = globalThis.PlatformLanguage;
    const out = vars ? lang?.text?.('crew', key, fallback, vars) : lang?.text?.('crew', key, fallback);
    return out ?? fallback;
  }
  const th = (key, message, vars) => esc(tx(key, message, vars));

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/;
  const toDate = (value) => {
    const text = clean(value);
    const parts = text.match(dateOnly);
    const date = parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) : new Date(text);
    return text && Number.isFinite(date.getTime()) ? date : null;
  };
  const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const daysBetween = (fromKey, toKey) => {
    const from = toDate(fromKey), to = toDate(toKey);
    return from && to ? Math.round((to.getTime() - from.getTime()) / 86400000) : 0;
  };
  const timeOf = (value) => toDate(value)?.toLocaleTimeString(locale(), { hour:'numeric', minute:'2-digit' }) || '';
  const monthDay = (value) => toDate(value)?.toLocaleDateString(locale(), { month:'short', day:'numeric' }) || '';
  const weekday = (value) => toDate(value)?.toLocaleDateString(locale(), { weekday:'short' }) || '';

  const css = `
    .ct-today{--ct-bg:var(--fm-bg,#f0f2f5);--ct-surface:var(--fm-surface,#fff);--ct-soft:var(--fm-surface-2,#f8fafc);--ct-chip:var(--fm-surface-3,#f2f4f7);--ct-text:var(--fm-text,#101828);--ct-text-2:var(--fm-text-2,#344054);--ct-muted:var(--fm-text-3,#667085);--ct-faint:var(--fm-text-4,#98a2b3);--ct-line:var(--fm-border,#e4e7ec);--ct-danger:var(--fm-danger,#b42318);--ct-danger-soft:var(--fm-danger-soft,#fef3f2);--ct-shadow:var(--fm-shadow-sm,0 1px 2px rgba(16,24,40,.06));
      height:100%;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;background:var(--ct-bg);color:var(--ct-text);font-family:inherit;padding:10px 14px calc(18px + env(safe-area-inset-bottom))}
    .ct-page{width:min(720px,100%);margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
    .ct-date{margin:2px 2px 0;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;color:var(--ct-muted);font-size:13px;font-weight:700;line-height:1.3}.ct-date strong{color:var(--ct-text-2);font-weight:800}
    .ct-sec{border:1px solid var(--ct-line);border-radius:16px;background:var(--ct-surface);box-shadow:var(--ct-shadow);overflow:hidden}
    .ct-sec-head{width:100%;min-height:52px;border:0;background:transparent;color:inherit;display:flex;align-items:center;gap:10px;padding:0 14px;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .ct-sec-head:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px;border-radius:16px}
    .ct-sec-title{flex:1;min-width:0;font-size:15px;font-weight:800;letter-spacing:-.01em}
    .ct-count{min-width:24px;height:24px;border-radius:999px;background:var(--ct-chip);color:var(--ct-text-2);display:inline-grid;place-items:center;padding:0 8px;box-sizing:border-box;font-size:12px;font-weight:800;font-variant-numeric:tabular-nums}
    .ct-count.alert{background:var(--ct-danger-soft);color:var(--ct-danger)}
    .ct-chev{width:24px;height:24px;display:grid;place-items:center;color:var(--ct-faint);font-size:12px;transition:transform .2s ease}.ct-sec.open .ct-chev{transform:rotate(180deg)}
    .ct-sec-body{display:none;padding:0 10px 10px}.ct-sec.open .ct-sec-body{display:grid;gap:8px}
    .ct-empty{padding:14px 6px 8px;color:var(--ct-muted);font-size:13px;font-weight:600;text-align:center}
    .ct-tile{--ct-type:var(--ct-muted);width:100%;min-height:64px;border:1px solid var(--ct-line);border-radius:13px;background:var(--ct-surface);color:inherit;display:grid;grid-template-columns:40px minmax(0,1fr) auto;align-items:center;gap:12px;padding:10px 12px;font:inherit;text-align:left;cursor:pointer;box-sizing:border-box;-webkit-tap-highlight-color:transparent;transition:background .15s ease,border-color .15s ease}
    .ct-tile:hover{background:var(--ct-soft)}.ct-tile:active{background:var(--fm-pressed,rgba(16,24,40,.08))}.ct-tile:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    .ct-ico{position:relative;width:40px;height:40px;border-radius:11px;display:grid;place-items:center;font-size:16px;background:color-mix(in srgb,var(--ct-type) 14%,var(--ct-surface));color:color-mix(in srgb,var(--ct-type) 82%,var(--ct-text))}
    .ct-mark{position:absolute;right:-3px;top:-3px;width:12px;height:12px;border-radius:999px;background:var(--ct-danger);border:2px solid var(--ct-surface)}
    .ct-tile-copy{min-width:0;display:grid;gap:2px}
    .ct-tile-copy strong{font-size:14px;font-weight:800;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ct-tile-copy span{font-size:12px;font-weight:600;color:var(--ct-muted);line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ct-tile-copy .ct-late{color:var(--ct-danger);font-weight:700}
    .ct-when{display:grid;justify-items:end;gap:1px;text-align:right;white-space:nowrap}
    .ct-when small{font-size:10px;font-weight:700;color:var(--ct-muted);text-transform:uppercase;letter-spacing:.04em}
    .ct-when strong{font-size:14px;font-weight:800;font-variant-numeric:tabular-nums}
    .ct-tile.past .ct-tile-copy strong,.ct-tile.past .ct-when strong{color:var(--ct-text-2)}.ct-tile.past .ct-ico{opacity:.72}
    .ct-leg{display:flex;align-items:center;gap:8px;min-height:28px;margin:-2px 0;padding:0 0 0 30px;position:relative;color:var(--ct-muted);font-size:12px;font-weight:650}
    .ct-leg:before{content:"";position:absolute;left:31px;top:-4px;bottom:-4px;border-left:2px dotted var(--ct-line)}
    .ct-leg i{position:relative;z-index:1;width:24px;height:24px;margin-left:-11px;border-radius:999px;background:var(--ct-chip);color:var(--ct-text-2);display:grid;place-items:center;font-size:11px}
    .ct-leg b{color:var(--ct-text-2);font-weight:750}
    /* Shared Crew pieces drawn on Today (to-dos, equipment, the clock bar) take the theme here too. */
    .ct-today .crew-todo-item,.ct-today .crew-row{background:var(--ct-surface);border-color:var(--ct-line);color:var(--ct-text)}
    .ct-today .crew-todo-copy span,.ct-today .crew-row-copy span{color:var(--ct-muted)}
    .ct-today .crew-todo-due{color:var(--ct-text-2)}.ct-today .crew-todo-due.past{color:var(--ct-danger)}
    .ct-today .crew-cl-check{width:28px;height:28px;background:var(--ct-surface);border-color:var(--fm-border-strong,#d0d5dd)}
    .ct-today .crew-btn{min-height:44px;background:var(--ct-surface);border-color:var(--fm-border-strong,#d0d5dd);color:var(--ct-text-2)}
    .ct-today .crew-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .ct-today .crew-btn.danger{background:var(--ct-danger-soft);border-color:var(--fm-danger-line,#fecdca);color:var(--ct-danger)}
    .ct-today .crew-clock{margin-top:2px;background:color-mix(in srgb,var(--fm-elevated,#fff) 94%,transparent);border-color:var(--ct-line);color:var(--ct-text);box-shadow:var(--fm-shadow-lg,0 18px 48px rgba(15,23,42,.16))}
    .ct-today .crew-clock-copy span{color:var(--ct-muted)}
    .ct-today .crew-clock .crew-project-icon{background:var(--ct-chip);color:var(--ct-text-2)}
    @media(min-width:720px){.ct-today{padding:20px 24px 28px}.ct-page{gap:14px}}
  `;
  Portal.util?.injectCSS?.('crew_today', css);

  const SECTION_DEFAULTS = { today:true, upcoming:false, overdue:false, past:false, todos:true, equipment:true };

  function scope(tile){
    const value = obj(tile.scope);
    const icon = clean(value.icon).replace(/^fa[srlb]?\s+/, '');
    return { icon: /^fa-[\w-]+$/.test(icon) ? icon : 'fa-location-dot', color: clean(value.color), name: clean(value.name) };
  }

  function tileIcon(tile, overdue){
    const type = scope(tile);
    return `<span class="ct-ico"><i class="fas ${esc(type.icon)}" aria-hidden="true"></i>${overdue ? `<span class="ct-mark" role="img" aria-label="${th('m_cda60f7c71e465', 'Overdue')}"></span>` : ''}</span>`;
  }

  function tileStyle(tile){
    const color = scope(tile).color;
    return /^#[0-9a-f]{3,8}$|^(?:rgb|hsl)a?\([\d\s.,%]+\)$/i.test(color) ? ` style="--ct-type:${esc(color)}"` : '';
  }

  function scheduleOf(tile){ return obj(tile.schedule); }

  function todayWhen(tile){
    const schedule = scheduleOf(tile);
    if (tile.shared_by_checklist) return `<small>&nbsp;</small><strong>${th('m_c0e1c0020eb1c5', 'Checklist')}</strong>`;
    if (schedule.specific_time === true && clean(schedule.start_at)) return `<small>${th('m_e5cbee17586e1d', 'Arrive')}</small><strong>${esc(timeOf(schedule.start_at))}</strong>`;
    const total = Number(schedule.total_days) || 1;
    if (total > 1) return `<small>${th('m_42b02bf1587e27', 'All day')}</small><strong>${th('m_1eaa36b1386d5f', 'Day {day} of {total}', { day:Number(schedule.day_number) || 1, total })}</strong>`;
    return `<small>&nbsp;</small><strong>${th('m_42b02bf1587e27', 'All day')}</strong>`;
  }

  function subLine(tile){
    const parts = [clean(tile.address), scope(tile).name].filter(Boolean);
    return parts.length ? `<span>${esc(parts.join(' · '))}</span>` : '';
  }

  function tileButton(tile, { kind, when, extra = '' }){
    const overdue = kind === 'overdue';
    return `<button type="button" class="ct-tile ${kind}" data-crew-project="${esc(clean(tile.id || tile.project_id))}"${tileStyle(tile)}>
      ${tileIcon(tile, overdue)}
      <span class="ct-tile-copy"><strong>${esc(clean(tile.title) || 'Project')}</strong>${subLine(tile)}${extra}</span>
      <span class="ct-when">${when}</span>
    </button>`;
  }

  function legHtml(tile){
    const travel = obj(tile.travel);
    const minutes = Math.round(Number(travel.minutes));
    if (!(minutes > 0)) return '';
    // The stop it comes from is the tile right above, so the line names only the drive. A stored Google time is
    // stated; a map-point estimate says "About".
    const drive = travel.source === 'cached'
      ? tx('m_fc1a99a677e60f', '{minutes} min drive', { minutes })
      : tx('m_f4747958711f0b', 'About {minutes} min drive', { minutes });
    const start = toDate(scheduleOf(tile).start_at);
    const leave = start ? new Date(start.getTime() - minutes * 60000) : null;
    const leaveText = leave ? tx('m_86ccba4a40dabc', 'Leave by {time}', { time:leave.toLocaleTimeString(locale(), { hour:'numeric', minute:'2-digit' }) }) : '';
    return `<div class="ct-leg"><i class="fas fa-car-side" aria-hidden="true"></i><span>${esc(drive)}${leaveText ? ` · <b>${esc(leaveText)}</b>` : ''}</span></div>`;
  }

  function todayList(tiles){
    return tiles.map((tile) => `${legHtml(tile)}${tileButton(tile, { kind:'today', when:todayWhen(tile) })}`).join('');
  }

  function overdueList(tiles, targetDate){
    return tiles.map((tile) => {
      const due = clean(scheduleOf(tile).end_date);
      const late = Math.max(1, daysBetween(due, targetDate));
      const words = [due ? tx('m_f6116c0d422111', 'Due {date}', { date:monthDay(due) }) : '', tx('m_a2067a6327d108', '{days, plural, one {# day late} other {# days late}}', { days:late })].filter(Boolean).join(' · ');
      return tileButton(tile, {
        kind:'overdue',
        when:'',
        extra:`<span class="ct-late">${esc(words)}</span>`
      });
    }).join('');
  }

  function upcomingList(tiles){
    return tiles.map((tile) => {
      const schedule = scheduleOf(tile);
      const start = clean(schedule.start_at) && schedule.specific_time === true ? schedule.start_at : schedule.start_date;
      const time = schedule.specific_time === true ? timeOf(schedule.start_at) : '';
      return tileButton(tile, {
        kind:'upcoming',
        when:`<small>${esc(weekday(start))}</small><strong>${esc(monthDay(start))}</strong>`,
        extra:time ? `<span>${esc(time)}</span>` : ''
      });
    }).join('');
  }

  function pastList(tiles){
    return tiles.map((tile) => tileButton(tile, {
      kind:'past',
      when:`<small>${th('m_8cb6b086a0e69c', 'Done')}</small><strong>${esc(monthDay(scheduleOf(tile).end_date))}</strong>`
    })).join('');
  }

  function mount(root, context = {}){
    const crew = shared();
    if (!crew.orgId) { root.innerHTML = ''; return { destroy(){} }; }
    let destroyed = false;
    let dashboard = null;
    let clock = {};
    let timer = null;
    let myTodos = [];
    const orgId = crew.orgId(context);
    const timeClockEnabled = context.params?.time_clock_enabled === true;
    const supervisorVariant = clean(context.params?.variant) === 'supervisor';
    const storageKey = `fm.crew.today.sections:${orgId}:${crew.userId(context)}`;
    const openState = (() => {
      try { return { ...SECTION_DEFAULTS, ...obj(JSON.parse(localStorage.getItem(storageKey) || '{}')) }; }
      catch (_) { return { ...SECTION_DEFAULTS }; }
    })();
    const remember = () => { try { localStorage.setItem(storageKey, JSON.stringify(openState)); } catch (_) { /* private mode: state lasts for the visit */ } };

    root.innerHTML = `<div class="ct-today"><div class="ct-page">
      <p class="ct-date" data-today-date></p>
      <div data-dashboard style="display:grid;grid-template-columns:minmax(0,1fr);gap:12px">${crew.stateHtml('loading', tx('m_efa049112bce9f', 'Loading your day'))}</div>
      <div data-my-todos></div>
      <div data-clock></div>
    </div></div>`;
    const dateRoot = root.querySelector('[data-today-date]');
    const dashboardRoot = root.querySelector('[data-dashboard]');
    const todosRoot = root.querySelector('[data-my-todos]');
    const clockRoot = root.querySelector('[data-clock]');

    const section = (id, title, count, body, { alert = false, showCount = true } = {}) => `<section class="ct-sec ${openState[id] ? 'open' : ''}" data-ct-section="${id}">
      <button type="button" class="ct-sec-head" aria-expanded="${openState[id] ? 'true' : 'false'}" aria-controls="ct-sec-${id}">
        <span class="ct-sec-title">${esc(title)}</span>${showCount ? `<span class="ct-count ${alert && count ? 'alert' : ''}">${String(count)}</span>` : ''}<span class="ct-chev"><i class="fas fa-chevron-down" aria-hidden="true"></i></span>
      </button>
      <div class="ct-sec-body" id="ct-sec-${id}">${body}</div>
    </section>`;
    const bindSections = (scopeRoot) => scopeRoot.querySelectorAll('[data-ct-section]').forEach((node) => {
      node.querySelector('.ct-sec-head')?.addEventListener('click', (event) => {
        const id = node.dataset.ctSection;
        openState[id] = !openState[id];
        node.classList.toggle('open', openState[id]);
        event.currentTarget.setAttribute('aria-expanded', openState[id] ? 'true' : 'false');
        remember();
      });
    });

    const bindTiles = (scopeRoot, tiles) => scopeRoot.querySelectorAll('[data-crew-project]').forEach((button) => button.addEventListener('click', () => {
      const tile = tiles.find((item) => clean(item.id || item.project_id) === button.dataset.crewProject);
      if (tile) crew.openProject(tile);
    }));

    const renderDate = (todayCount) => {
      if (!dateRoot) return;
      const date = new Date().toLocaleDateString(locale(), { weekday:'long', month:'long', day:'numeric' });
      const count = supervisorVariant
        ? tx('m_c34b27d2fd7146', '{count, plural, one {# project running today} other {# projects running today}}', { count:todayCount })
        : tx('m_30204bc44c7f6f', '{count, plural, one {# stop today} other {# stops today}}', { count:todayCount });
      dateRoot.innerHTML = `<strong>${esc(date)}</strong><span aria-hidden="true">·</span><span>${esc(count)}</span>`;
    };

    const fieldMeterEntryOn = () => window.PlatformAPI?.appFlags?.has?.('equipment', 'meters') === true;
    const equipmentUnits = (tiles) => {
      const seen = new Set();
      const units = [];
      tiles.forEach((tile) => arr(tile.equipment).forEach((unit) => {
        const id = clean(unit?.id);
        if (!id || seen.has(id)) return;
        seen.add(id);
        units.push({ id, name:clean(unit?.name) || id, project:clean(tile.title) });
      }));
      return units;
    };
    const equipmentHtml = (units) => units.map((unit) => `<div class="crew-row has-actions"><div class="crew-row-copy"><strong><i class="fas fa-truck-pickup" style="margin-right:7px;color:var(--ct-muted)"></i>${esc(unit.name)}</strong><span>${esc(unit.project)}</span></div>
      ${fieldMeterEntryOn() && window.EquipmentAPI ? `<div class="crew-row-actions"><button class="crew-btn" type="button" data-equipment-meter="${esc(unit.id)}" data-equipment-meter-name="${esc(unit.name)}"><i class="fas fa-gauge-high"></i>${(globalThis.PlatformLanguage?.htmlText("crew","m_24724e052f3eaf"," Log hours") ?? " Log hours")}</button></div>` : ''}</div>`).join('');
    const bindEquipment = (mountRoot) => mountRoot.querySelectorAll('[data-equipment-meter]').forEach((button) => button.addEventListener('click', async () => {
      const value = Number(clean(window.prompt(((v0) => globalThis.PlatformLanguage?.text("crew","m_5052f31096e229",`Current meter hours for ${v0}:`,{v0}) ?? `Current meter hours for ${v0}:`)(clean(button.dataset.equipmentMeterName)))));
      if (!Number.isFinite(value) || value <= 0) return;
      try {
        await window.EquipmentAPI.recordMeterEntry(orgId, clean(button.dataset.equipmentMeter), { kind:'hours', value, source:'assignment' });
        crew.showToast((globalThis.PlatformLanguage?.text("crew","m_2813f320a63b94","Equipment") ?? "Equipment"), (globalThis.PlatformLanguage?.text("crew","m_fd6df01df05391","Meter reading logged.") ?? "Meter reading logged."), true);
      } catch (error) {
        crew.showToast((globalThis.PlatformLanguage?.text("crew","m_2813f320a63b94","Equipment") ?? "Equipment"), crew.statusError(error, 'The reading could not be saved.'), false);
      }
    }));

    const rows = () => crew.responseRows(dashboard, 'projects', 'assignments', 'items');
    const renderDashboard = () => {
      const all = rows();
      const today = Array.isArray(dashboard?.today) ? dashboard.today : all.filter((tile) => tile.overdue !== true);
      const overdue = Array.isArray(dashboard?.overdue) ? dashboard.overdue : all.filter((tile) => tile.overdue === true);
      const upcoming = arr(dashboard?.upcoming);
      const past = arr(dashboard?.past);
      const targetDate = clean(dashboard?.date) || dayKey(new Date());
      renderDate(today.length);
      const emptyToday = supervisorVariant
        ? tx('m_776103b4737fc6', 'No projects are being worked on today.')
        : tx('m_f5666f639e2e46', 'Nothing assigned to you today.');
      const units = equipmentUnits(all);
      dashboardRoot.innerHTML = [
        section('today', supervisorVariant ? tx('m_1e40f85d8d71bd', 'Ongoing projects') : tx('m_c78e980dcab202', 'Assigned today'), today.length,
          today.length ? todayList(today) : `<div class="ct-empty">${esc(emptyToday)}</div>`),
        upcoming.length ? section('upcoming', tx('m_96f54b251f8d7d', 'Upcoming'), upcoming.length, upcomingList(upcoming)) : '',
        overdue.length ? section('overdue', tx('m_ca0bd2c922dcad', 'Still needs doing'), overdue.length, overdueList(overdue, targetDate), { alert:true }) : '',
        past.length ? section('past', tx('m_f5d82c21df6331', 'Past'), past.length, pastList(past)) : '',
        units.length ? `<div class="ct-equipment">${section('equipment', (globalThis.PlatformLanguage?.text("crew","m_df3b05b5b01d4b","My equipment today") ?? "My equipment today"), units.length, `<div class="crew-row-list">${equipmentHtml(units)}</div>`)}</div>` : ''
      ].join('');
      bindSections(dashboardRoot);
      bindTiles(dashboardRoot, [...today, ...overdue, ...upcoming, ...past]);
      bindEquipment(dashboardRoot);
      clock = crew.clockState(dashboard);
      if (timeClockEnabled) renderClock();
      else if (clockRoot) clockRoot.innerHTML = '';
    };

    const renderMyTodos = () => {
      if (!todosRoot) return;
      if (!myTodos.length) { todosRoot.innerHTML = ''; return; }
      todosRoot.innerHTML = `<div class="ct-todos">${section('todos', (globalThis.PlatformLanguage?.text("crew","m_99f046ad5a9f1f","Your to-dos") ?? "Your to-dos"), myTodos.length, `<div class="crew-todo-list">${myTodos.map((todo) => crew.todoRowHtml(todo, { showProject:true })).join('')}</div>`)}</div>`;
      bindSections(todosRoot);
      crew.bindTodoRows(todosRoot, myTodos, context, loadMyTodos);
    };
    const loadMyTodos = async () => {
      if (!todosRoot || typeof window.CrewAPI?.me?.todos !== 'function') return;
      try {
        const result = await window.CrewAPI.me.todos(orgId);
        if (destroyed) return;
        myTodos = crew.crewTodos(result);
        renderMyTodos();
      } catch (_) { /* the to-do feed is additive; the day still works */ }
    };

    const renderClock = () => {
      if (!clockRoot) return;
      const status = clean(clock.status || (clock.clock_in_at || clock.started_at ? 'active' : 'clocked_out')).toLowerCase();
      const active = ['active','clocked_in','working','on_break','break'].includes(status);
      const onBreak = ['on_break','break'].includes(status) || clock.on_break === true || !!clock.active_break || !!clock.active_break_started_at;
      const clockProjects = rows().filter((item) => item.overdue !== true);
      const projectIdOf = (item) => clean(item.id || item.project_id);
      const selectedProjectId = clean(obj(clock.metadata).project_id || (clockProjects.length === 1 ? projectIdOf(clockProjects[0]) : ''));
      const projectPicker = !active && clockProjects.length > 1 ? `<select class="crew-btn" data-clock-project aria-label="${(globalThis.PlatformLanguage?.htmlText("crew","m_c31bee40ee256a","Project for this shift") ?? "Project for this shift")}"><option value="">${(globalThis.PlatformLanguage?.htmlText("crew","m_18844f001f61f9","General labor") ?? "General labor")}</option>${clockProjects.map((item) => `<option value="${esc(projectIdOf(item))}" ${projectIdOf(item) === selectedProjectId ? 'selected' : ''}>${esc(item.title)}</option>`).join('')}</select>` : '';
      clockRoot.innerHTML = `<div class="crew-clock"><div class="crew-clock-main">${active ? `<span class="crew-clock-dot ${onBreak ? 'break' : ''}"></span>` : '<span class="crew-project-icon" style="width:38px;height:38px"><i class="fas fa-clock"></i></span>'}<div class="crew-clock-copy"><strong>${active ? (onBreak ? 'On break' : 'Clocked in') : 'Ready to start?'}</strong><span>${active ? `Started ${esc(timeOf(clock.clock_in_at || clock.clocked_in_at || clock.started_at))}` : 'Your time will be added to today\'s shift.'}</span></div></div>${active ? `<div class="crew-clock-time" data-clock-elapsed>${esc(crew.durationText(crew.activeShiftSeconds(clock)))}</div>` : ''}<div class="crew-clock-actions">${projectPicker}${active ? `<button class="crew-btn" type="button" data-clock-action="${onBreak ? 'break_end' : 'break_start'}"><i class="fas ${onBreak ? 'fa-play' : 'fa-mug-hot'}"></i>${onBreak ? 'Resume' : 'Break'}</button><button class="crew-btn danger" type="button" data-clock-action="clock_out"><i class="fas fa-right-from-bracket"></i>${(globalThis.PlatformLanguage?.htmlText("crew","m_a955f5181dc29d","Clock out") ?? "Clock out")}</button>` : `<button class="crew-btn primary" type="button" data-clock-action="clock_in"><i class="fas fa-play"></i>${(globalThis.PlatformLanguage?.htmlText("crew","m_98d45878b887ff"," Clock in") ?? " Clock in")}</button>`}</div></div>`;
      clockRoot.querySelectorAll('[data-clock-action]').forEach((button) => button.addEventListener('click', async () => {
        const action = button.dataset.clockAction;
        button.disabled = true;
        try {
          const projectIdForShift = clean(obj(clock.metadata).project_id || clockRoot.querySelector('[data-clock-project]')?.value || (clockProjects.length === 1 ? projectIdOf(clockProjects[0]) : ''));
          // Every view of the clock (this card, the New button's time clock) follows fm:crew:time-updated.
          const result = await window.CrewAPI.me.clock(orgId, action, { projectId:projectIdForShift, source:'today', clockedInAt:clean(clock.clock_in_at || clock.clocked_in_at) });
          // Cancelled the "Did you forget to clock out?" question: nothing changed.
          if (result?.cancelled) { button.disabled = false; return; }
          if (action === 'clock_out') crew.shiftSummaryModal(result);
        } catch (error) {
          crew.showToast((globalThis.PlatformLanguage?.text("crew","m_dbf79908eea881","Time clock") ?? "Time clock"), crew.statusError(error, 'Could not update your shift.'), false);
          button.disabled = false;
        }
      }));
    };

    const load = async () => {
      try {
        dashboard = await window.CrewAPI.me.dashboard(orgId, dayKey(new Date()));
        if (!destroyed) renderDashboard();
      } catch (error) {
        if (!destroyed) dashboardRoot.innerHTML = crew.stateHtml('error', crew.statusError(error, tx('m_ad14027daf6d4e', 'Could not load your day.')));
      }
      void loadMyTodos();
    };
    const tickClock = () => {
      const node = root.querySelector('[data-clock-elapsed]');
      const text = crew.durationText(crew.activeShiftSeconds(clock));
      if (node && node.textContent !== text) node.textContent = text;
    };
    timer = timeClockEnabled ? (window.PlatformAttention?.every?.(1000, tickClock) || { stop:clearInterval.bind(null, setInterval(tickClock, 1000)) }) : null; // PlatformAttention fallback
    // Clocking from here or from the New button's time clock (GP-565): the card shows the answer.
    const onTimeUpdated = (event) => {
      if (destroyed || !timeClockEnabled) return;
      clock = crew.clockState(event.detail);
      renderClock();
    };
    window.addEventListener('fm:crew:time-updated', onTimeUpdated);
    load();
    return { destroy(){ destroyed = true; timer?.stop(); window.removeEventListener('fm:crew:time-updated', onTimeUpdated); root.innerHTML = ''; } };
  }

  window.FirstMateCrewToday = { mount };
})();
