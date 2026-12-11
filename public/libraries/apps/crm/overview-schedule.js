/* public/libraries/apps/crm/overview-schedule.js
 * The overview's schedule widget (docs/architecture/crm-overview.md, "Schedule widget and scheduled actions").
 * Styles: `timeline` (a horizontal axis from now through the next ~90 days, scrollable, one marker per scheduled action
 * with how many rows it reaches, contact date automations such as birthdays as light markers) and `agenda` (a list by
 * date). "Schedule an action" picks a list action of this view's menu that can run on its own, then what it says, a
 * date and time, once or every year. A marker opens a card to change, turn off or remove it.
 * Reads and writes `/v1/crm/organizations/:orgId/views/:viewId/scheduled-actions`; nothing runs from the browser:
 * the platform worker runs each one as whoever scheduled it.
 */
(function(){
  'use strict';
  const overview = window.FirstMateCrmOverview;
  if (!overview?.registerWidget) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const DAY = 86_400_000;
  const RANGE_DAYS = 90;
  const ACTION_ICONS = { text: 'fa-comment-sms', email: 'fa-envelope', todo: 'fa-square-check' };
  const T = (key, fallback) => (L) => L(key, fallback);

  // The styles live in this file, so they are always the version of the code that draws them.
  const STYLES = `
.crm-sch{display:flex;flex-direction:column;gap:8px;min-width:0}
.crm-sch-bar{display:flex;align-items:center;gap:8px;min-width:0}
.crm-sch-reach{flex:1;min-width:0;color:var(--crm-muted,#667085);font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-loading{margin:24px 0;text-align:center;color:var(--crm-muted,#667085);font-size:13px}
.crm-sch-empty{min-height:140px}
.crm-sch-hint{margin:0;color:var(--crm-muted,#667085);font-size:12px}
.crm-sch-link{border:0;background:none;padding:0;font:inherit;font-weight:800;color:var(--primary-readable,#d93025);cursor:pointer}
.crm-sch-link:hover,.crm-sch-link:focus-visible{text-decoration:underline;outline:none}

/* Timeline */
.crm-sch-scroll{overflow-x:auto;overflow-y:hidden;touch-action:pan-x pan-y;scrollbar-width:thin;border:1px solid var(--crm-line,#eaecf0);border-radius:12px;background:var(--fm-surface-muted,#f9fafb)}
.crm-sch-scroll:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:2px}
.crm-sch-track{position:relative;min-height:150px;padding-bottom:6px}
.crm-sch-axis{position:relative;height:40px;border-bottom:1px solid var(--crm-line,#eaecf0)}
.crm-sch-month{position:absolute;top:3px;padding-left:6px;border-left:2px solid var(--crm-line-strong,#d0d5dd);font-size:11px;font-weight:900;color:var(--fm-text,#101828);white-space:nowrap}
.crm-sch-tick{position:absolute;bottom:0;height:6px;border-left:1px solid var(--crm-line-strong,#d0d5dd)}
.crm-sch-tick small{position:absolute;bottom:4px;left:3px;font-size:10px;color:var(--crm-faint,#98a2b3);font-variant-numeric:tabular-nums}
.crm-sch-now{position:absolute;top:40px;bottom:0;width:0;border-left:2px solid var(--primary-readable,#d93025);z-index:1}
.crm-sch-now::before{content:"";position:absolute;top:-4px;left:-5px;width:8px;height:8px;border-radius:50%;background:var(--primary-readable,#d93025)}
.crm-sch-lanes{position:relative;min-height:56px}
.crm-sch-marker{position:absolute;z-index:2;display:flex;align-items:center;gap:8px;width:160px;height:34px;padding:0 8px;border:1px solid var(--crm-line-strong,#d0d5dd);border-left:3px solid var(--primary-readable,#d93025);border-radius:9px;background:var(--fm-surface,#fff);font:inherit;text-align:left;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.06)}
.crm-sch-marker>i{flex:none;width:14px;text-align:center;font-size:12px;color:var(--primary-readable,#d93025)}
.crm-sch-marker-text{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.15}
.crm-sch-marker-text b{font-size:12px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-marker-text small{font-size:10.5px;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.crm-sch-marker:hover,.crm-sch-marker:focus-visible,.crm-sch-marker[aria-expanded="true"]{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#d93025) 16%,transparent),0 8px 20px rgba(15,23,42,.08)}
.crm-sch-marker.is-off{border-left-color:var(--crm-faint,#98a2b3);opacity:.7}
.crm-sch-marker.is-off>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-off{flex:none;padding:1px 6px;border-radius:99px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085);font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.03em}
.crm-sch-dates{position:relative;height:22px;margin-top:4px;border-top:1px dashed var(--crm-line,#eaecf0)}
.crm-sch-date{position:absolute;top:4px;display:inline-flex;align-items:center;gap:2px;font-size:10px;color:var(--crm-faint,#98a2b3);cursor:default}
.crm-sch-date small{font-size:9.5px;font-weight:800;font-variant-numeric:tabular-nums}

/* Agenda */
.crm-sch-agenda{display:flex;flex-direction:column;gap:10px;max-height:260px;overflow:auto}
.crm-sch-day h5{margin:0 0 4px;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--crm-muted,#667085)}
.crm-sch-day ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.crm-sch-row{display:flex;align-items:center;gap:10px;width:100%;min-height:40px;padding:4px 8px;border:0;border-radius:8px;background:none;font:inherit;text-align:left;cursor:pointer;color:var(--crm-soft,#344054)}
.crm-sch-row>i{width:14px;text-align:center;color:var(--primary-readable,#d93025);font-size:12px}
.crm-sch-row:hover,.crm-sch-row:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-sch-row.is-off{opacity:.7}
.crm-sch-row.is-light{cursor:default;color:var(--crm-muted,#667085)}
.crm-sch-row.is-light>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-row-text{flex:1;min-width:0;display:flex;flex-direction:column}
.crm-sch-row-text b{font-size:13px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-row.is-light .crm-sch-row-text b{font-weight:600;color:var(--crm-muted,#667085)}
.crm-sch-row-text small{font-size:11.5px;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* The card and the form (drawn in a list-actions popover) */
.crm-sch-card,.crm-sch-form{display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--crm-soft,#344054)}
.crm-sch-card-head{display:flex;align-items:center;gap:8px;padding-right:22px}
.crm-sch-card-head>i{color:var(--primary-readable,#d93025)}
.crm-sch-card-head b{flex:1;min-width:0;font-size:13.5px;color:var(--fm-text,#101828)}
.crm-sch-card p{margin:0}
.crm-sch-card-when{font-weight:800;color:var(--fm-text,#101828)}
.crm-sch-card-detail{padding:6px 8px;border-radius:8px;background:var(--fm-surface-muted,#f2f4f7);white-space:pre-wrap;overflow-wrap:anywhere;max-height:96px;overflow:auto}
.crm-sch-card-dim{color:var(--crm-muted,#667085);font-size:12px}
.crm-sch-card-foot,.crm-sch-form-foot{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;padding-top:8px;border-top:1px solid var(--crm-line,#eaecf0)}
.crm-sch-danger,.crm-sch-danger:hover{color:#b42318}
.crm-sch-card-foot .fla-btn i,.crm-sch-form-foot .fla-btn i{margin-right:5px}
.crm-sch-form h4{display:flex;align-items:center;gap:8px;margin:0;padding-right:22px;font-size:13.5px;color:var(--fm-text,#101828)}
.crm-sch-form h4 i{color:var(--primary-readable,#d93025)}
.crm-sch-actions{display:flex;flex-direction:column;gap:4px}
.crm-sch-action{display:flex;align-items:center;gap:10px;width:100%;min-height:38px;padding:6px 10px;border:1px solid var(--crm-line,#eaecf0);border-radius:9px;background:var(--fm-surface,#fff);font:inherit;font-weight:700;text-align:left;cursor:pointer;color:var(--fm-text,#101828)}
.crm-sch-action i{width:16px;text-align:center;color:var(--primary-readable,#d93025)}
.crm-sch-action:hover,.crm-sch-action:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-sch-field{display:flex;flex-direction:column;gap:3px;min-width:0}
.crm-sch-field>span{font-size:11.5px;font-weight:800;color:var(--crm-muted,#667085)}
.crm-sch-field input,.crm-sch-field select,.crm-sch-field textarea{box-sizing:border-box;width:100%;min-height:34px;padding:6px 9px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px}
.crm-sch-field textarea{resize:vertical;min-height:72px}
.crm-sch-field input:focus,.crm-sch-field select:focus,.crm-sch-field textarea:focus{outline:none;border-color:var(--primary-readable,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#d93025) 14%,transparent)}
.crm-sch-repeat{display:flex;gap:6px;margin:0;padding:0;border:0}
.crm-sch-repeat legend{padding:0;margin-bottom:3px;font-size:11.5px;font-weight:800;color:var(--crm-muted,#667085)}
.crm-sch-repeat label{flex:1;position:relative}
.crm-sch-repeat input{position:absolute;opacity:0;pointer-events:none}
.crm-sch-repeat span{display:flex;align-items:center;justify-content:center;height:32px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;font-weight:700;cursor:pointer;background:var(--fm-surface,#fff)}
.crm-sch-repeat input:checked+span{border-color:var(--primary-readable,#d93025);color:var(--primary-readable,#d93025);background:color-mix(in srgb,var(--primary-readable,#d93025) 8%,var(--fm-surface,#fff))}
.crm-sch-repeat input:focus-visible+span{box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#d93025) 16%,transparent)}
.crm-sch-when{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:8px}
.crm-sch-note{margin:0;color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.4}
.crm-sch-error{margin:0;color:#b42318;font-size:12px;font-weight:700}
@container crm-ov (max-width:420px){.crm-sch-marker{width:136px}.crm-sch-reach{display:none}}
@media (prefers-reduced-motion:reduce){.crm-sch *{transition:none!important}}
`;

  function ensureStyles(){
    if (document.getElementById('crm-overview-schedule-styles')) return;
    const style = document.createElement('style');
    style.id = 'crm-overview-schedule-styles'; style.textContent = STYLES;
    document.head.appendChild(style);
  }

  // ---- Server ------------------------------------------------------------------------------------------------------
  const apiUrl = (path) => `${location.origin}/v1${path}`;
  const request = (path, init) => window.PlatformAPI?.request ? window.PlatformAPI.request(apiUrl(path), init) : Promise.reject(new Error('offline'));
  const base = (orgId, viewId) => `/crm/organizations/${encodeURIComponent(orgId)}/views/${encodeURIComponent(viewId)}/scheduled-actions`;
  const failure = (error, L) => text(error?.data?.message || error?.message) || L('ov_sch_failed', 'That did not work. Try again.');

  // ---- Dates -------------------------------------------------------------------------------------------------------
  const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const fromDayKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  const fmt = (ms, options) => new Intl.DateTimeFormat(undefined, options).format(new Date(ms));
  const longDate = (ms) => fmt(ms, { weekday: 'short', month: 'short', day: 'numeric', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const clock = (ms) => fmt(ms, { hour: 'numeric', minute: '2-digit' });
  function whenWords(item, L){
    const yearly = obj(obj(item.when).yearly);
    if (Number(yearly.month)) {
      const sample = new Date(2000, Number(yearly.month) - 1, Number(yearly.day), ...text(yearly.time || '09:00').split(':').map(Number));
      return L('ov_sch_every_year', 'Every year on {date} at {time}', { date: fmt(sample.getTime(), { month: 'long', day: 'numeric' }), time: clock(sample.getTime()) });
    }
    const at = Date.parse(obj(item.when).at);
    return Number.isFinite(at) ? L('ov_sch_once_on', 'Once, {date} at {time}', { date: longDate(at), time: clock(at) }) : '';
  }

  // ---- The action list ---------------------------------------------------------------------------------------------
  /** The view's menu (FirstMateListActions) cut to the actions the server can run unattended. */
  async function schedulableActions(ctx, schedulable){
    const lib = ctx.listActions || window.FirstMateListActions;
    const allowed = new Set(arr(schedulable));
    const view = obj(ctx.view);
    const subjectTypes = view.collection === 'contacts' ? ['contact'] : undefined;
    let actions = [];
    try {
      const menu = await lib.menu('crm.view', { kind: 'view', view: { id: text(view.id), name: text(view.name), collection: text(view.collection) } }, { orgId: ctx.orgId, subjectTypes });
      actions = [...arr(menu.main), ...arr(menu.more), ...arr(menu.hidden)];
    } catch (_) { actions = []; }
    const seen = new Set();
    return actions.filter((a) => allowed.has(a.id) && !a.unavailable && !seen.has(a.id) && seen.add(a.id))
      .map((a) => ({ id: a.id, label: lib?.ui?.label ? lib.ui.label(a.label) : text(a.label?.fallback || a.label || a.id), icon: text(a.icon) || ACTION_ICONS[a.id] || 'fa-bolt' }));
  }

  // ---- Lanes: markers that would overlap move down a row -----------------------------------------------------------
  function lanes(items, width){
    const ends = [];
    return items.map((item) => {
      let lane = ends.findIndex((end) => end + 8 <= item.x);
      if (lane < 0) { lane = ends.length; ends.push(0); }
      ends[lane] = item.x + width;
      return { ...item, lane };
    });
  }

  function mount(host, initial){
    ensureStyles();
    let ctx = initial, state = { viewId: '', loading: false, error: '', items: [], dates: [], schedulable: [], userId: '', canShare: false };
    let loadSeq = 0, destroyed = false;
    const L = (...args) => ctx.L(...args), esc = (v) => ctx.esc(v);
    const ui = () => (ctx.listActions || window.FirstMateListActions)?.ui;
    const reach = () => Number(obj(ctx.result).total ?? arr(obj(ctx.result).rows).length) || 0;

    async function load(){
      const viewId = text(obj(ctx.view).id);
      state.viewId = viewId;
      if (!viewId) { state.items = []; state.dates = []; render(); return; }
      const seq = ++loadSeq;
      state.loading = !state.items.length; state.error = '';
      render();
      try {
        const answer = await request(`${base(ctx.orgId, viewId)}?dates=${RANGE_DAYS + 30}`);
        if (seq !== loadSeq || destroyed) return;
        state = { ...state, loading: false, items: arr(answer.scheduled_actions), dates: arr(answer.contact_dates), schedulable: arr(answer.schedulable), userId: text(answer.user_id), canShare: !!answer.can_share };
      } catch (error) {
        if (seq !== loadSeq || destroyed) return;
        // A server without scheduled actions yet (404) shows the empty state, never an error.
        state = { ...state, loading: false, items: [], dates: [], schedulable: [], error: error?.status === 404 ? '' : failure(error, L) };
      }
      render();
    }

    const toolbar = () => `<div class="crm-sch-bar"><span class="crm-sch-reach">${esc(L('ov_sch_reach', 'Reaches {n} rows today', { n: reach().toLocaleString() }))}</span>${state.viewId && state.schedulable.length ? `<button type="button" class="crm-btn small" data-sch-new><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ov_sch_new', 'Schedule an action'))}</button>` : ''}</div>`;
    const icon = (item) => ACTION_ICONS[item.action_id] || 'fa-bolt';
    const statusBadge = (item) => !item.enabled ? `<span class="crm-sch-off">${esc(L('ov_sch_off', 'Off'))}</span>` : '';

    function emptyHtml(message, iconName = 'fa-calendar-days'){
      return `<div class="crm-ov-empty crm-sch-empty"><i class="fas ${iconName}" aria-hidden="true"></i><p>${esc(message)}</p></div>`;
    }

    function timelineHtml(){
      const now = Date.now(), start = startOfDay(now), end = start + (RANGE_DAYS + 1) * DAY;
      const width = Number(obj(ctx.size).width) || host.clientWidth || 600;
      const perDay = Math.max(12, Math.min(28, Math.round(width / 40)));
      const x = (ms) => Math.round((ms - start) / DAY * perDay);
      const total = (RANGE_DAYS + 1) * perDay;
      const upcoming = state.items.filter((item) => { const at = Date.parse(item.next_run_at); return Number.isFinite(at) && at < end; })
        .sort((a, b) => Date.parse(a.next_run_at) - Date.parse(b.next_run_at));
      const later = state.items.filter((item) => { const at = Date.parse(item.next_run_at); return Number.isFinite(at) && at >= end; }).length;
      const placed = lanes(upcoming.map((item) => ({ item, x: Math.max(0, x(Date.parse(item.next_run_at))) })), 168);
      const laneCount = Math.max(1, ...placed.map((p) => p.lane + 1));
      const months = [], ticks = [];
      for (let day = 0; day <= RANGE_DAYS; day++) {
        const ms = start + day * DAY, d = new Date(ms);
        if (d.getDate() === 1 || day === 0) months.push(`<span class="crm-sch-month" style="left:${x(ms)}px">${esc(fmt(ms, { month: 'short', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) }))}</span>`);
        if (d.getDay() === 1) ticks.push(`<span class="crm-sch-tick" style="left:${x(ms)}px"><small>${d.getDate()}</small></span>`);
      }
      const dates = state.dates.filter((m) => { const ms = fromDayKey(m.date); return ms >= start && ms < end; });
      const markers = placed.map(({ item, x: left, lane }) => {
        const at = Date.parse(item.next_run_at);
        return `<button type="button" class="crm-sch-marker${item.enabled ? '' : ' is-off'}" data-sch-item="${esc(item.id)}" style="left:${left}px;top:${8 + lane * 40}px" aria-haspopup="dialog" title="${esc(`${item.label} · ${longDate(at)} ${clock(at)}`)}">
          <i class="fas ${icon(item)}" aria-hidden="true"></i><span class="crm-sch-marker-text"><b>${esc(item.label)}</b><small>${esc(longDate(at))}${item.enabled ? ` · ${esc(L('ov_sch_rows', '{n} rows', { n: reach().toLocaleString() }))}` : ''}</small></span>${statusBadge(item)}</button>`;
      }).join('');
      const light = dates.map((m) => `<span class="crm-sch-date" style="left:${x(fromDayKey(m.date)) + Math.round(perDay / 2) - 5}px" title="${esc(L('ov_sch_contact_date', '{title}: {n} on {date}', { title: m.title, n: Number(m.count).toLocaleString(), date: longDate(fromDayKey(m.date)) }))}"><i class="fas fa-cake-candles" aria-hidden="true"></i>${Number(m.count) > 1 ? `<small>${Number(m.count)}</small>` : ''}</span>`).join('');
      const lanesHeight = 8 + laneCount * 40;
      return `${toolbar()}<div class="crm-sch-scroll" tabindex="0" aria-label="${esc(L('ov_sch_timeline', 'Timeline of the next 90 days'))}"><div class="crm-sch-track" style="width:${total}px;--sch-lanes:${lanesHeight}px">
          <div class="crm-sch-axis">${months.join('')}${ticks.join('')}</div>
          <span class="crm-sch-now" style="left:${x(now)}px" title="${esc(L('ov_sch_now', 'Now'))}"></span>
          <div class="crm-sch-lanes" style="height:${lanesHeight}px">${markers}</div>
          ${light ? `<div class="crm-sch-dates">${light}</div>` : ''}
        </div></div>
        ${!upcoming.length ? `<p class="crm-sch-hint">${esc(state.items.length ? L('ov_sch_none_in_range', 'Nothing scheduled in the next 90 days.') : L('ov_sch_none', 'Nothing is scheduled for this view yet. Schedule a text, an email or a to-do for a date, once or every year.'))}</p>` : ''}
        ${later ? `<p class="crm-sch-hint">${esc(L('ov_sch_later', '{n} more later', { n: later }))} <button type="button" class="crm-sch-link" data-sch-agenda>${esc(L('ov_sch_see_all', 'See all'))}</button></p>` : ''}`;
    }

    function agendaHtml(){
      const sorted = [...state.items].sort((a, b) => (Date.parse(a.next_run_at) || Infinity) - (Date.parse(b.next_run_at) || Infinity));
      const groups = new Map();
      for (const item of sorted) {
        const at = Date.parse(item.next_run_at);
        const key = Number.isFinite(at) ? dayKey(at) : '';
        if (!groups.has(key)) groups.set(key, { items: [], dates: [] });
        groups.get(key).items.push(item);
      }
      const end = startOfDay(Date.now()) + (RANGE_DAYS + 1) * DAY;
      for (const m of state.dates) {
        if (fromDayKey(m.date) >= end) continue;
        if (!groups.has(m.date)) groups.set(m.date, { items: [], dates: [] });
        groups.get(m.date).dates.push(m);
      }
      const keys = [...groups.keys()].sort((a, b) => (a || '9999').localeCompare(b || '9999'));
      if (!keys.length) return `${toolbar()}${emptyHtml(L('ov_sch_none', 'Nothing is scheduled for this view yet. Schedule a text, an email or a to-do for a date, once or every year.'))}`;
      return `${toolbar()}<div class="crm-sch-agenda">${keys.map((key) => {
        const group = groups.get(key);
        return `<section class="crm-sch-day"><h5>${esc(key ? longDate(fromDayKey(key)) : L('ov_sch_not_again', 'Not scheduled again'))}</h5><ul>
          ${group.items.map((item) => { const at = Date.parse(item.next_run_at); return `<li><button type="button" class="crm-sch-row${item.enabled ? '' : ' is-off'}" data-sch-item="${esc(item.id)}" aria-haspopup="dialog"><i class="fas ${icon(item)}" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(item.label)}</b><small>${esc(Number.isFinite(at) ? clock(at) : lastRunWords(item))}${obj(item.when).yearly ? ` · ${esc(L('ov_sch_yearly', 'Every year'))}` : ''}</small></span>${statusBadge(item)}</button></li>`; }).join('')}
          ${group.dates.map((m) => `<li class="crm-sch-row is-light"><i class="fas fa-cake-candles" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(m.title)}</b><small>${esc(L('ov_sch_contacts_n', '{n} contacts', { n: Number(m.count).toLocaleString() }))}</small></span></li>`).join('')}
        </ul></section>`;
      }).join('')}</div>`;
    }

    function lastRunWords(item){
      const run = obj(item.last_run);
      if (!run.status) return '';
      const at = Date.parse(run.at);
      const when = Number.isFinite(at) ? `${longDate(at)} ${clock(at)}` : '';
      if (run.status === 'done') return L('ov_sch_ran', 'Ran {when}: {n} done', { when, n: Number(run.done || 0).toLocaleString() });
      if (run.status === 'skipped') return L('ov_sch_skipped', 'Skipped {when}: {reason}', { when, reason: text(run.reason) });
      return L('ov_sch_run_failed', 'Did not run {when}: {reason}', { when, reason: text(run.reason) });
    }

    function render(){
      if (destroyed) return;
      host.dataset.schStyle = ctx.style === 'agenda' ? 'agenda' : 'timeline';
      let html;
      if (!state.viewId) html = emptyHtml(L('ov_sch_save_first', 'Save this view to schedule actions on its rows.'));
      else if (state.loading) html = `<p class="crm-sch-loading"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('ov_sch_loading', 'Loading the schedule'))}</p>`;
      else if (state.error) html = `${emptyHtml(state.error, 'fa-triangle-exclamation')}<div class="crm-ov-foot"><button type="button" class="crm-btn small" data-sch-retry>${esc(L('ov_sch_retry', 'Try again'))}</button></div>`;
      else html = ctx.style === 'agenda' ? agendaHtml() : timelineHtml();
      const scroll = host.querySelector('.crm-sch-scroll'), left = scroll ? scroll.scrollLeft : 0;
      host.innerHTML = `<div class="crm-sch">${html}</div>`;
      const next = host.querySelector('.crm-sch-scroll'); if (next && left) next.scrollLeft = left;
    }

    // ---- The card on a marker ------------------------------------------------------------------------------------
    function openCard(anchor, item){
      const lib = ui(); if (!lib) return;
      const mine = item.created_by === state.userId;
      const canChange = mine || state.canShare;
      const action = ACTION_ICONS[item.action_id] ? item.action_id : '';
      const detail = action === 'text' ? text(item.input?.template) : action === 'email' ? text(item.input?.subject) : action === 'todo' ? text(item.input?.title) : '';
      const last = lastRunWords(item);
      const el = lib.popover(anchor, `<div class="crm-sch-card">
          <div class="crm-sch-card-head"><i class="fas ${icon(item)}" aria-hidden="true"></i><b>${esc(item.label)}</b>${statusBadge(item)}</div>
          <p class="crm-sch-card-when">${esc(whenWords(item, L))}</p>
          ${detail ? `<p class="crm-sch-card-detail">${esc(detail)}</p>` : ''}
          <p class="crm-sch-card-dim">${esc(item.enabled && item.next_run_at ? L('ov_sch_would_reach', 'Would reach {n} rows of this view today; the rows are read again when it runs.', { n: reach().toLocaleString() }) : item.enabled ? L('ov_sch_done', 'It has run and is not scheduled again.') : L('ov_sch_is_off', 'Turned off: it will not run.'))}</p>
          ${last ? `<p class="crm-sch-card-dim">${esc(last)}</p>` : ''}
          ${!mine ? `<p class="crm-sch-card-dim">${esc(L('ov_sch_runs_as_other', 'It runs as the person who scheduled it.'))}</p>` : ''}
          <p class="crm-sch-error" role="alert" hidden></p>
          ${canChange ? `<div class="crm-sch-card-foot">
            <button type="button" class="fla-btn fla-small" data-sch-edit><i class="fas fa-pen" aria-hidden="true"></i>${esc(L('ov_sch_edit', 'Change'))}</button>
            <button type="button" class="fla-btn fla-small" data-sch-toggle>${esc(item.enabled ? L('ov_sch_turn_off', 'Turn off') : L('ov_sch_turn_on', 'Turn on'))}</button>
            <button type="button" class="fla-btn fla-small crm-sch-danger" data-sch-delete><i class="fas fa-trash" aria-hidden="true"></i>${esc(L('ov_sch_delete', 'Delete'))}</button>
          </div>` : ''}
        </div>`, { width: 320 });
      if (!el) return;
      const errorBox = (message) => { const box = el.querySelector('.crm-sch-error'); if (box) { box.textContent = message; box.hidden = !message; } };
      el.querySelector('[data-sch-edit]')?.addEventListener('click', () => { lib.close(); openForm(anchor, item); });
      el.querySelector('[data-sch-toggle]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget; button.disabled = true;
        try { await request(`${base(ctx.orgId, state.viewId)}/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { enabled: !item.enabled, expected_revision: item.revision } }); lib.close(); await load(); }
        catch (error) { errorBox(failure(error, L)); button.disabled = false; }
      });
      el.querySelector('[data-sch-delete]')?.addEventListener('click', async () => {
        // The confirmation is its own dialog: the card closes first, and a failure is a toast.
        lib.close();
        const ok = await lib.confirm(L('ov_sch_delete_confirm', 'Delete “{label}”? It will not run again.', { label: item.label }), { title: L('ov_sch_delete', 'Delete'), danger: true, confirmLabel: L('ov_sch_delete', 'Delete') });
        if (!ok) return;
        try { await request(`${base(ctx.orgId, state.viewId)}/${encodeURIComponent(item.id)}?expected_revision=${encodeURIComponent(item.revision)}`, { method: 'DELETE' }); await load(); }
        catch (error) { lib.toast?.(failure(error, L), false); }
      });
    }

    // ---- Schedule or change one ---------------------------------------------------------------------------------
    let textSetup = null;
    async function senders(){
      if (!textSetup) textSetup = request(`/comms/organizations/${encodeURIComponent(ctx.orgId)}/list-actions/text-setup`).catch((error) => ({ allowed: false, senders: [], error: failure(error, L) }));
      return textSetup;
    }
    function inputFields(actionId, input, setup){
      if (actionId === 'text') {
        const list = arr(setup?.senders);
        if (!list.length) return `<p class="crm-sch-note">${esc(text(setup?.error) || (setup?.allowed === false ? L('ov_sch_text_denied', 'You need permission to manage phone settings and send messages to schedule a text.') : L('ov_sch_text_no_line', 'There is no registered text line you can send from yet.')))}</p>`;
        return `<label class="crm-sch-field"><span>${esc(L('ov_sch_from', 'From'))}</span><select name="sender">${list.map((s) => `<option value="${esc(s.id)}" ${s.id === input.sender_identity_id ? 'selected' : ''}>${esc(s.label === s.address ? s.address : `${s.label} · ${s.address}`)}</option>`).join('')}</select></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_message', 'Message'))}</span><textarea name="template" rows="4" maxlength="1600" required>${esc(input.template || '')}</textarea></label>
          <p class="crm-sch-note">${esc(L('ov_sch_text_rules', 'Goes only to people who agreed to marketing texts, during your sending hours.'))}</p>`;
      }
      if (actionId === 'email') return `<label class="crm-sch-field"><span>${esc(L('ov_sch_subject', 'Subject'))}</span><input type="text" name="subject" maxlength="300" value="${esc(input.subject || '')}" required></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_message', 'Message'))}</span><textarea name="body" rows="5" maxlength="20000" required>${esc(input.body || '')}</textarea></label>
          <p class="crm-sch-note">${esc(L('ov_sch_email_rules', 'Each person gets their own email with a link to stop marketing email. People who used it are skipped.'))}</p>`;
      if (actionId === 'todo') return `<label class="crm-sch-field"><span>${esc(L('ov_sch_todo_title', 'What needs doing?'))}</span><input type="text" name="title" maxlength="160" value="${esc(input.title || '')}" required></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_todo_for', 'For'))}</span><select name="who"><option value="">${esc(L('ov_sch_anyone', 'Anyone'))}</option><option value="user:${esc(state.userId)}" ${input.who === `user:${state.userId}` ? 'selected' : ''}>${esc(L('ov_sch_me', 'Me'))}</option>${input.who && input.who !== `user:${state.userId}` ? `<option value="${esc(input.who)}" selected>${esc(input.who.replace(/^(user|role):/, ''))}</option>` : ''}</select></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_due_days', 'Due after (days)'))}</span><input type="number" name="due_days" min="0" max="365" step="1" value="${esc(input.due_days ?? '')}"></label>`;
      return '';
    }
    function readInput(actionId, form){
      if (actionId === 'text') return form.sender ? { sender_identity_id: form.sender.value, template: text(form.template.value) } : null;
      if (actionId === 'email') return { subject: text(form.subject.value), body: text(form.body.value) };
      if (actionId === 'todo') { const due = text(form.due_days.value); return { title: text(form.title.value), who: form.who.value, ...(due !== '' ? { due_days: Math.max(0, Math.min(365, Math.round(Number(due)))) } : {}) }; }
      return {};
    }

    async function openForm(anchor, existing){
      const lib = ui(); if (!lib) return;
      let actions;
      if (existing) actions = [{ id: existing.action_id, label: existing.action_id, icon: icon(existing) }];
      else {
        const el = lib.popover(anchor, `<p class="crm-sch-loading"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('ov_sch_loading_actions', 'Loading actions'))}</p>`, { width: 360 });
        actions = await schedulableActions(ctx, state.schedulable);
        if (!el?.isConnected) return;
        if (!actions.length) { el.innerHTML = `<p class="crm-sch-note">${esc(L('ov_sch_no_actions', 'None of this view’s actions can run on their own. Texts, emails and to-dos can be scheduled.'))}</p>`; return; }
        if (actions.length > 1) {
          el.innerHTML = `<div class="crm-sch-form"><h4>${esc(L('ov_sch_pick', 'What should happen?'))}</h4><div class="crm-sch-actions">${actions.map((a) => `<button type="button" class="crm-sch-action" data-sch-action="${esc(a.id)}"><i class="fas ${esc(a.icon)}" aria-hidden="true"></i><span>${esc(a.label)}</span></button>`).join('')}</div></div>`;
          el.querySelectorAll('[data-sch-action]').forEach((button) => button.addEventListener('click', () => drawForm(el, actions.find((a) => a.id === button.dataset.schAction))));
          return;
        }
        return drawForm(el, actions[0]);
      }
      const el = lib.popover(anchor, '', { width: 380 });
      if (el) drawForm(el, actions[0], existing);
    }

    async function drawForm(el, action, existing){
      const lib = ui();
      const input = obj(existing?.input);
      const setup = action.id === 'text' ? await senders() : null;
      if (!el.isConnected) return;
      const yearly = obj(obj(existing?.when).yearly);
      const isYearly = !!Number(yearly.month);
      const at = Date.parse(obj(existing?.when).at);
      const defaultAt = Number.isFinite(at) ? at : startOfDay(Date.now() + DAY) + 9 * 3_600_000;
      const dateValue = isYearly ? `${new Date().getFullYear()}-${String(yearly.month).padStart(2, '0')}-${String(yearly.day).padStart(2, '0')}` : dayKey(defaultAt);
      const timeValue = isYearly ? text(yearly.time) : `${String(new Date(defaultAt).getHours()).padStart(2, '0')}:${String(new Date(defaultAt).getMinutes()).padStart(2, '0')}`;
      const label = text(existing?.label) || text(action.label);
      el.innerHTML = `<form class="crm-sch-form" novalidate>
          <h4><i class="fas ${esc(action.icon)}" aria-hidden="true"></i>${esc(existing ? L('ov_sch_change_title', 'Change the scheduled action') : L('ov_sch_new_title', 'Schedule: {action}', { action: action.label }))}</h4>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_name', 'Name'))}</span><input type="text" name="label" maxlength="160" value="${esc(label)}" required></label>
          ${inputFields(action.id, input, setup)}
          <fieldset class="crm-sch-repeat"><legend>${esc(L('ov_sch_repeat', 'How often'))}</legend>
            <label><input type="radio" name="repeat" value="once" ${isYearly ? '' : 'checked'}><span>${esc(L('ov_sch_once', 'Once'))}</span></label>
            <label><input type="radio" name="repeat" value="yearly" ${isYearly ? 'checked' : ''}><span>${esc(L('ov_sch_every_year_short', 'Every year'))}</span></label>
          </fieldset>
          <div class="crm-sch-when"><label class="crm-sch-field"><span>${esc(L('ov_sch_date', 'Date'))}</span><input type="date" name="date" value="${esc(dateValue)}" required></label>
            <label class="crm-sch-field"><span>${esc(L('ov_sch_time', 'Time'))}</span><input type="time" name="time" value="${esc(timeValue || '09:00')}" required></label></div>
          <p class="crm-sch-note">${esc(L('ov_sch_rows_note', 'It runs on the rows this view has then, as you, with what you may do then. Now that is {n} rows.', { n: reach().toLocaleString() }))}</p>
          <p class="crm-sch-error" role="alert" hidden></p>
          <footer class="crm-sch-form-foot"><button type="button" class="fla-btn fla-small" data-sch-cancel>${esc(L('ov_sch_cancel', 'Cancel'))}</button><button type="submit" class="fla-btn fla-small fla-primary">${esc(existing ? L('ov_sch_save', 'Save') : L('ov_sch_schedule', 'Schedule'))}</button></footer>
        </form>`;
      const form = el.querySelector('form');
      const errorBox = (message) => { const box = el.querySelector('.crm-sch-error'); box.textContent = message; box.hidden = !message; };
      el.querySelector('[data-sch-cancel]').addEventListener('click', () => lib.close());
      form.label.focus();
      form.addEventListener('submit', async (event) => {
        event.preventDefault(); errorBox('');
        const values = readInput(action.id, form);
        if (!values) return errorBox(L('ov_sch_cannot', 'This action cannot be scheduled by you.'));
        if (Object.entries(values).some(([key, value]) => ['template', 'subject', 'body', 'title'].includes(key) && !value)) return errorBox(L('ov_sch_fill', 'Fill in what this action needs.'));
        const name = text(form.label.value); if (!name) return errorBox(L('ov_sch_name_needed', 'Give it a name.'));
        const date = text(form.date.value), time = text(form.time.value);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return errorBox(L('ov_sch_when_needed', 'Choose a date and a time.'));
        const [y, m, d] = date.split('-').map(Number);
        let when;
        if (form.repeat.value === 'yearly') when = { yearly: { month: m, day: d, time } };
        else {
          const instant = new Date(y, m - 1, d, ...time.split(':').map(Number));
          if (instant.getTime() <= Date.now()) return errorBox(L('ov_sch_future', 'Choose a time in the future.'));
          when = { at: instant.toISOString() };
        }
        const button = form.querySelector('[type=submit]'); button.disabled = true;
        try {
          if (existing) await request(`${base(ctx.orgId, state.viewId)}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: { label: name, input: values, when, expected_revision: existing.revision } });
          else await request(base(ctx.orgId, state.viewId), { method: 'POST', body: { action_id: action.id, label: name, input: values, when } });
          lib.close();
          lib.toast?.(existing ? L('ov_sch_saved', 'Saved.') : L('ov_sch_scheduled', 'Scheduled.'), true);
          await load();
        } catch (error) { errorBox(failure(error, L)); button.disabled = false; }
      });
    }

    host.addEventListener('click', (event) => {
      const target = event.target.closest('[data-sch-new],[data-sch-item],[data-sch-retry],[data-sch-agenda]');
      if (!target || !host.contains(target)) return;
      if (target.dataset.schNew !== undefined) return void openForm(target);
      if (target.dataset.schRetry !== undefined) return void load();
      if (target.dataset.schAgenda !== undefined) { ctx = { ...ctx, style: 'agenda' }; return render(); }
      const item = state.items.find((entry) => entry.id === target.dataset.schItem);
      if (item) openCard(target, item);
    });

    load();
    return {
      update(next){
        const previous = ctx;
        ctx = next || ctx;
        if (text(obj(ctx.view).id) !== state.viewId) return void load();
        // The row count, the style or the width changed: draw again from what is loaded (no request).
        if (previous.style !== ctx.style || Number(obj(previous.result).total) !== Number(obj(ctx.result).total) || obj(previous.size).width !== obj(ctx.size).width) render();
      },
      destroy(){ destroyed = true; host.innerHTML = ''; }
    };
  }

  overview.registerWidget('schedule', {
    title: T('ov_w_schedule', 'Schedule'), icon: 'fa-calendar-days',
    styles: [{ id: 'timeline', label: T('ov_style_timeline', 'Timeline') }, { id: 'agenda', label: T('ov_style_agenda', 'Agenda') }],
    defaultStyle: 'timeline',
    mount
  });
})();
