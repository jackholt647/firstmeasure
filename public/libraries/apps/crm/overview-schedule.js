/* public/libraries/apps/crm/overview-schedule.js
 * The overview's schedule widget (docs/architecture/crm-overview.md, "Schedule widget and scheduled actions").
 * Styles: `week` (one week, Monday to Sunday, the full width of the widget; each scheduled action on its day, contact
 * date automations such as birthdays as light chips; previous and next week and a date picker in the tile's own header
 * row) and `agenda` (everything scheduled, by date). "Schedule an action" (also in the header row) picks a list action
 * of this view's menu that can run on its own, then what it says, a date and time, once or every year. A chip opens a
 * card to change, turn off or remove it. Each action reaches this view's rows, another saved view's rows, or no one (a
 * to-do done once); its card and agenda row say how many it would reach now. An outreach view (no rows) schedules what
 * goes out; "Publish a post" has its place in the list and waits for a Facebook or Instagram connection.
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
  // Contact dates (birthdays) are read this far ahead, so any week of the coming year shows them.
  const DATES_DAYS = 370;
  const PER_DAY = 3;
  const ACTION_ICONS = { text: 'fa-comment-sms', email: 'fa-envelope', todo: 'fa-square-check', post: 'fa-share-nodes' };
  const OUTREACH_LABELS = { text: 'Send a text', email: 'Send an email', todo: 'Add a to-do' };
  const T = (key, fallback) => (L) => L(key, fallback);

  // The styles live in this file, so they are always the version of the code that draws them.
  const STYLES = `
.crm-sch{display:flex;flex-direction:column;gap:8px;min-width:0}
.crm-sch-loading{margin:12px 0;text-align:center;color:var(--crm-muted,#667085);font-size:13px}
.crm-sch-off{flex:none;padding:1px 6px;border-radius:99px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085);font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.03em}
.crm-sch-hint{margin:0;color:var(--crm-muted,#667085);font-size:12px}
.crm-sch-link{border:0;background:none;padding:0;font:inherit;font-weight:800;color:var(--primary-readable,#d93025);cursor:pointer}
.crm-sch-link:hover,.crm-sch-link:focus-visible{text-decoration:underline;outline:none}

/* The controls in the tile's own header row */
.crm-sch-head{display:flex;align-items:center;gap:2px;flex:none;min-width:0}
.crm-sch-pick{position:relative;display:inline-flex}
.crm-sch-range{font-variant-numeric:tabular-nums;font-weight:800;white-space:nowrap}
.crm-sch-date-input{position:absolute;left:0;bottom:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none}
.crm-sch-head .crm-sch-new{margin-left:6px}
.crm-sch-head .crm-sch-new i{margin-right:5px}
.crm-sch-audience{flex-direction:column;gap:5px}
.crm-sch-audience span{justify-content:flex-start;padding:0 10px}
.crm-sch-audience select{box-sizing:border-box;width:100%;min-height:32px;padding:4px 8px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px}
.crm-sch-soon{display:block;font-size:11px;font-weight:600;color:var(--crm-muted,#667085)}

/* Week */
/* The widget is as tall as its week: no minimum height from the overview. */
.fmd-tile[data-kind="schedule"]>.fmd-body{min-height:0}
.crm-sch-week{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid var(--crm-line,#eaecf0)}
.crm-sch-wday{min-width:0;display:flex;flex-direction:column;gap:3px;min-height:108px;padding:6px 4px 4px;border-left:1px solid var(--crm-line,#eaecf0)}
.crm-sch-wday:first-child{border-left:0;padding-left:0}
.crm-sch-wday:last-child{padding-right:0}
.crm-sch-wday-head{display:flex;align-items:baseline;gap:5px;padding:0 4px 2px;font-size:11px;font-weight:700;color:var(--crm-muted,#667085);white-space:nowrap}
.crm-sch-wday-head b{font-size:13px;font-weight:800;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-sch-wday.is-today .crm-sch-wday-head b{padding:0 6px;border-radius:99px;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.crm-sch-wday.is-past .crm-sch-wday-head{opacity:.6}
.crm-sch-wday-items{display:flex;flex-direction:column;gap:3px;min-width:0}
.crm-sch-chip{display:flex;align-items:center;gap:5px;width:100%;min-width:0;height:24px;padding:0 6px;border:0;border-radius:6px;background:color-mix(in srgb,var(--primary-readable,#d93025) 10%,var(--fm-surface,#fff));color:var(--fm-text,#101828);font:inherit;font-size:11.5px;font-weight:700;text-align:left;cursor:pointer}
.crm-sch-chip>i{flex:none;font-size:10.5px;color:var(--primary-readable,#d93025)}
.crm-sch-chip>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-chip small{font-weight:600;color:var(--crm-muted,#667085);font-variant-numeric:tabular-nums}
.crm-sch-chip:hover,.crm-sch-chip:focus-visible,.crm-sch-chip[aria-expanded="true"]{outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--primary-readable,#d93025) 30%,transparent)}
.crm-sch-chip.is-off,.crm-sch-chip.is-ran{background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085)}
.crm-sch-chip.is-off>i,.crm-sch-chip.is-ran>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-chip.is-off>span{text-decoration:line-through}
.crm-sch-chip.is-light{background:none;border:1px dashed var(--crm-line-strong,#d0d5dd);color:var(--crm-muted,#667085);font-weight:600;cursor:default}
.crm-sch-chip.is-light>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-chip.is-light:hover{box-shadow:none}
.crm-sch-more{align-self:flex-start;border:0;background:none;padding:0 6px;font:inherit;font-size:11px;font-weight:800;color:var(--crm-muted,#667085);cursor:pointer}
.crm-sch-more:hover,.crm-sch-more:focus-visible{color:var(--primary-readable,#d93025);outline:none}
.crm-sch-daylist{display:flex;flex-direction:column;gap:4px}
.crm-sch-daylist h4{margin:0 0 2px;font-size:12px;font-weight:800;color:var(--fm-text,#101828)}
.crm-sch-error-line{display:flex;align-items:center;gap:8px;margin:0;color:#b42318;font-size:12px;font-weight:700}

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
@container crm-ov (max-width:520px){
  .crm-sch-week{grid-template-columns:minmax(0,1fr)}
  .crm-sch-wday{flex-direction:row;align-items:flex-start;gap:8px;min-height:0;padding:5px 0;border-left:0;border-top:1px solid var(--crm-line,#eaecf0)}
  .crm-sch-wday:first-child{border-top:0}
  .crm-sch-wday-head{flex:none;width:64px;padding-top:4px}
  .crm-sch-wday-items{flex:1}
  .crm-sch-head .crm-sch-new{margin-left:2px}
  .crm-sch-head .crm-sch-new span{display:none}
  .crm-sch-head .crm-sch-new i{margin-right:0}
}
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
    const found = actions.filter((a) => allowed.has(a.id) && !a.unavailable && !seen.has(a.id) && seen.add(a.id))
      .map((a) => ({ id: a.id, label: lib?.ui?.label ? lib.ui.label(a.label) : text(a.label?.fallback || a.label || a.id), icon: text(a.icon) || ACTION_ICONS[a.id] || 'fa-bolt' }));
    // An outreach view has no rows, so its own menu offers nothing: what it sends reaches another view, or no one.
    if (!found.length && view.collection === 'outreach') return arr(schedulable).map((id) => ({ id, label: ctx.L(`ov_sch_action_${id}`, OUTREACH_LABELS[id] || id), icon: ACTION_ICONS[id] || 'fa-bolt' }));
    return found;
  }

  // ---- Weeks -------------------------------------------------------------------------------------------------------
  const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
  /** Monday 00:00 (local) of the week that holds `ms`. */
  const weekOf = (ms) => { const d = new Date(startOfDay(ms)); return addDays(d.getTime(), -((d.getDay() + 6) % 7)); };
  function weekWords(start){
    const end = addDays(start, 6), a = new Date(start), b = new Date(end), thisYear = new Date().getFullYear();
    const year = b.getFullYear() !== thisYear ? `, ${b.getFullYear()}` : '';
    if (a.getMonth() === b.getMonth()) return `${fmt(start, { month: 'short', day: 'numeric' })} – ${b.getDate()}${year}`;
    return `${fmt(start, { month: 'short', day: 'numeric' })} – ${fmt(end, { month: 'short', day: 'numeric' })}${year}`;
  }
  /** When a scheduled action falls on a day of the week starting `start`: a one-off on its date, a yearly one on its
   * month and day every year (the 29th of February is the 28th in other years, as the server runs it). */
  function occurrences(item, start){
    const end = addDays(start, 7);
    const yearly = obj(obj(item.when).yearly);
    if (Number(yearly.month)) {
      const created = startOfDay(Date.parse(item.created_at) || 0);
      const [h, m] = text(yearly.time || '09:00').split(':').map(Number);
      const out = [];
      for (const year of new Set([new Date(start).getFullYear(), new Date(end).getFullYear()])) {
        const last = new Date(year, Number(yearly.month), 0).getDate();
        const at = new Date(year, Number(yearly.month) - 1, Math.min(Number(yearly.day), last), h || 0, m || 0).getTime();
        if (at >= start && at < end && startOfDay(at) >= created) out.push(at);
      }
      return out;
    }
    const at = Date.parse(obj(item.when).at);
    return Number.isFinite(at) && at >= start && at < end ? [at] : [];
  }

  function mount(host, initial){
    ensureStyles();
    let ctx = initial, state = { viewId: '', loading: false, error: '', items: [], dates: [], schedulable: [], audiences: {}, planned: [], reachOf: {}, audienceNames: {}, userId: '', canShare: false, week: weekOf(Date.now()) };
    let loadSeq = 0, destroyed = false;
    const L = (...args) => ctx.L(...args), esc = (v) => ctx.esc(v);
    const ui = () => (ctx.listActions || window.FirstMateListActions)?.ui;
    const reach = () => Number(obj(ctx.result).total ?? arr(obj(ctx.result).rows).length) || 0;
    const isWeek = () => ctx.style !== 'agenda';

    async function load(){
      const viewId = text(obj(ctx.view).id);
      state.viewId = viewId;
      if (!viewId) { state.items = []; state.dates = []; render(); return; }
      const seq = ++loadSeq;
      state.loading = !state.items.length; state.error = '';
      render();
      try {
        const answer = await request(`${base(ctx.orgId, viewId)}?dates=${DATES_DAYS}`);
        if (seq !== loadSeq || destroyed) return;
        state = { ...state, loading: false, items: arr(answer.scheduled_actions), dates: arr(answer.contact_dates), schedulable: arr(answer.schedulable), audiences: obj(answer.audiences), planned: arr(answer.planned), reachOf: obj(answer.reach), audienceNames: obj(answer.audience_names), userId: text(answer.user_id), canShare: !!answer.can_share };
      } catch (error) {
        if (seq !== loadSeq || destroyed) return;
        // A server without scheduled actions yet (404) is an empty week, never an error.
        state = { ...state, loading: false, items: [], dates: [], schedulable: [], error: error?.status === 404 ? '' : failure(error, L) };
      }
      render();
    }

    const icon = (item) => ACTION_ICONS[item.action_id] || 'fa-bolt';
    const statusBadge = (item) => !item.enabled ? `<span class="crm-sch-off">${esc(L('ov_sch_off', 'Off'))}</span>` : '';

    // ---- The tile's header row: week paging, a date picker and "Schedule an action" -------------------------------
    // The overview draws the header (title and the widget menu); this widget's controls sit in it, before the menu, so
    // the widget has one header row. `ctx.head`, when the overview gives one, is the place for them.
    const head = document.createElement('div');
    head.className = 'crm-sch-head';
    function placeHead(){
      if (ctx.head instanceof Element) { if (head.parentNode !== ctx.head) ctx.head.appendChild(head); return true; }
      const row = host.closest('.crm-ov-tile')?.querySelector('.crm-ov-tile-head');
      if (!row) return false;
      if (head.parentNode !== row) row.insertBefore(head, row.querySelector('.crm-ov-dots'));
      return true;
    }
    function headHtml(){
      const canNew = state.viewId && state.schedulable.length;
      const newButton = canNew ? `<button type="button" class="crm-btn small crm-sch-new" data-sch-new title="${esc(L('ov_sch_new', 'Schedule an action'))}"><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(L('ov_sch_new', 'Schedule an action'))}</span></button>` : '';
      if (!isWeek() || !state.viewId) return newButton;
      const thisWeek = state.week === weekOf(Date.now());
      return `<button type="button" class="crm-btn icon ghost small" data-sch-week="-1" aria-label="${esc(L('ov_sch_prev_week', 'Previous week'))}" title="${esc(L('ov_sch_prev_week', 'Previous week'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
        <span class="crm-sch-pick"><button type="button" class="crm-btn ghost small crm-sch-range" data-sch-pick title="${esc(L('ov_sch_pick_week', 'Choose a week'))}">${esc(thisWeek ? L('ov_sch_this_week', 'This week') : weekWords(state.week))}</button><input type="date" class="crm-sch-date-input" tabindex="-1" aria-hidden="true" value="${esc(dayKey(state.week))}"></span>
        <button type="button" class="crm-btn icon ghost small" data-sch-week="1" aria-label="${esc(L('ov_sch_next_week', 'Next week'))}" title="${esc(L('ov_sch_next_week', 'Next week'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>${newButton}`;
    }
    let headDrawn = '';
    function renderHead(){
      const html = headHtml();
      if (!placeHead()) return html;
      if (html !== headDrawn) { head.innerHTML = html; headDrawn = html; }
      return '';
    }

    // ---- One week ---------------------------------------------------------------------------------------------------
    function dayEntries(start){
      const byDay = new Map();
      const add = (key, entry) => { if (!byDay.has(key)) byDay.set(key, []); byDay.get(key).push(entry); };
      for (const item of state.items) for (const at of occurrences(item, start)) add(dayKey(at), { item, at });
      const end = addDays(start, 7);
      for (const m of state.dates) { const ms = fromDayKey(m.date); if (ms >= start && ms < end) add(m.date, { date: m, at: ms }); }
      for (const list of byDay.values()) list.sort((a, b) => (a.date ? 1 : 0) - (b.date ? 1 : 0) || a.at - b.at);
      return byDay;
    }
    function chipHtml(entry){
      if (entry.date) {
        const m = entry.date, n = Number(m.count) || 0;
        return `<span class="crm-sch-chip is-light" title="${esc(L('ov_sch_contact_date', '{title}: {n} on {date}', { title: m.title, n: n.toLocaleString(), date: longDate(entry.at) }))}"><i class="fas fa-cake-candles" aria-hidden="true"></i><span>${esc(m.title)}${n > 1 ? ` <small>${n.toLocaleString()}</small>` : ''}</span></span>`;
      }
      const { item, at } = entry;
      const ran = !Date.parse(item.next_run_at) || at < Date.now();
      const cls = !item.enabled ? ' is-off' : ran ? ' is-ran' : '';
      const tip = `${item.label} · ${longDate(at)} ${clock(at)} · ${reachShort(item)}${!item.enabled ? ` · ${L('ov_sch_off', 'Off')}` : ''}`;
      return `<button type="button" class="crm-sch-chip${cls}" data-sch-item="${esc(item.id)}" aria-haspopup="dialog" title="${esc(tip)}"><i class="fas ${icon(item)}" aria-hidden="true"></i><span><small>${esc(clock(at))}</small> ${esc(item.label)}</span></button>`;
    }
    function weekHtml(){
      const start = state.week, today = startOfDay(Date.now());
      const byDay = dayEntries(start);
      const days = [];
      for (let i = 0; i < 7; i++) {
        const ms = addDays(start, i), key = dayKey(ms), list = byDay.get(key) || [];
        const shown = list.length > PER_DAY ? list.slice(0, PER_DAY - 1) : list;
        const more = list.length - shown.length;
        days.push(`<li class="crm-sch-wday${ms === today ? ' is-today' : ''}${ms < today ? ' is-past' : ''}" data-sch-day="${esc(key)}">
          <div class="crm-sch-wday-head"><span>${esc(fmt(ms, { weekday: 'short' }))}</span><b>${new Date(ms).getDate()}</b></div>
          <div class="crm-sch-wday-items">${shown.map(chipHtml).join('')}${more ? `<button type="button" class="crm-sch-more" data-sch-more="${esc(key)}">${esc(L('ov_sch_more', '+{n} more', { n: more }))}</button>` : ''}</div>
        </li>`);
      }
      return `<ol class="crm-sch-week" aria-label="${esc(L('ov_sch_week_label', 'Week of {date}', { date: longDate(start) }))}">${days.join('')}</ol>`;
    }
    function openDay(anchor, key){
      const lib = ui(); if (!lib) return;
      const list = dayEntries(state.week).get(key) || [];
      const el = lib.popover(anchor, `<div class="crm-sch-daylist"><h4>${esc(longDate(fromDayKey(key)))}</h4>${list.map(chipHtml).join('')}</div>`, { width: 280 });
      el?.querySelectorAll('[data-sch-item]').forEach((button) => button.addEventListener('click', () => {
        const item = state.items.find((entry) => entry.id === button.dataset.schItem);
        lib.close(); if (item) openCard(anchor, item);
      }));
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
      for (const m of state.dates) {
        if (!groups.has(m.date)) groups.set(m.date, { items: [], dates: [] });
        groups.get(m.date).dates.push(m);
      }
      const keys = [...groups.keys()].sort((a, b) => (a || '9999').localeCompare(b || '9999'));
      if (!keys.length) return '';
      return `<div class="crm-sch-agenda">${keys.map((key) => {
        const group = groups.get(key);
        return `<section class="crm-sch-day"><h5>${esc(key ? longDate(fromDayKey(key)) : L('ov_sch_not_again', 'Not scheduled again'))}</h5><ul>
          ${group.items.map((item) => { const at = Date.parse(item.next_run_at); return `<li><button type="button" class="crm-sch-row${item.enabled ? '' : ' is-off'}" data-sch-item="${esc(item.id)}" aria-haspopup="dialog"><i class="fas ${icon(item)}" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(item.label)}</b><small>${esc(Number.isFinite(at) ? clock(at) : lastRunWords(item))}${obj(item.when).yearly ? ` · ${esc(L('ov_sch_yearly', 'Every year'))}` : ''} · ${esc(reachShort(item))}</small></span>${statusBadge(item)}</button></li>`; }).join('')}
          ${group.dates.map((m) => `<li class="crm-sch-row is-light"><i class="fas fa-cake-candles" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(m.title)}</b><small>${esc(L('ov_sch_contacts_n', '{n} contacts', { n: Number(m.count).toLocaleString() }))}</small></span></li>`).join('')}
        </ul></section>`;
      }).join('')}</div>`;
    }

    // ---- Who an action reaches (crm/scheduled-actions.ts audience) ------------------------------------------------
    const isOutreach = () => obj(ctx.view).collection === 'outreach';
    const reachOf = (item) => { const n = state.reachOf[item.id]; return n === null || n === undefined ? null : Number(n); };
    /** Short: "Reaches 42" or "No one". */
    function reachShort(item){
      if (obj(item.audience).kind === 'none') return L('ov_sch_reach_none', 'Once, to no one');
      const n = reachOf(item);
      return n === null ? L('ov_sch_reach_unknown', 'Reach unknown') : L('ov_sch_reach_n', 'Reaches {n}', { n: n.toLocaleString() });
    }
    function reachWords(item){
      const audience = obj(item.audience);
      if (audience.kind === 'none') return L('ov_sch_reaches_none', 'Runs once and reaches no one in particular.');
      const n = reachOf(item);
      if (n === null) return L('ov_sch_reach_gone', 'The view it reaches is gone or you cannot see it.');
      const name = text(state.audienceNames[item.id]);
      return name ? L('ov_sch_would_reach_view', 'Would reach {n} in “{view}” today; that view’s rows are read again when it runs.', { n: n.toLocaleString(), view: name })
        : L('ov_sch_would_reach', 'Would reach {n} rows of this view today; the rows are read again when it runs.', { n: n.toLocaleString() });
    }
    let viewsLoad = null;
    /** The person's saved views with rows, for "Another view". */
    function savedViews(){
      viewsLoad ??= Promise.resolve(window.PlatformAPI?.crm?.views?.(ctx.orgId)).then((answer) => arr(answer?.views).filter((v) => v.collection !== 'outreach')).catch(() => []);
      return viewsLoad;
    }
    function audienceHtml(action, existing, views){
      const kinds = arr(state.audiences[action.id]).length ? arr(state.audiences[action.id]) : ['rows'];
      const current = obj(existing?.audience);
      const others = views.filter((v) => v.id !== state.viewId);
      const choice = current.kind === 'view' && current.view_id !== state.viewId ? 'view' : current.kind === 'none' ? 'none' : isOutreach() ? (kinds.includes('rows') && others.length ? 'view' : 'none') : 'rows';
      const options = [];
      if (kinds.includes('rows') && !isOutreach()) options.push(`<label><input type="radio" name="audience" value="rows" ${choice === 'rows' ? 'checked' : ''}><span>${esc(L('ov_sch_aud_rows', 'This view’s rows ({n} now)', { n: reach().toLocaleString() }))}</span></label>`);
      if (kinds.includes('rows') && others.length) options.push(`<label><input type="radio" name="audience" value="view" ${choice === 'view' ? 'checked' : ''}><span>${esc(L('ov_sch_aud_view', 'Another view'))}</span></label>
          <select name="audience_view" aria-label="${esc(L('ov_sch_aud_view', 'Another view'))}">${others.map((v) => `<option value="${esc(v.id)}" ${v.id === current.view_id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>`);
      if (kinds.includes('none')) options.push(`<label><input type="radio" name="audience" value="none" ${choice === 'none' ? 'checked' : ''}><span>${esc(L('ov_sch_aud_none', 'No one: do it once'))}</span></label>`);
      if (!options.length) return `<p class="crm-sch-note">${esc(L('ov_sch_aud_needs_view', 'This goes to people: save a view of them first, then choose it here.'))}</p>`;
      return `<fieldset class="crm-sch-repeat crm-sch-audience" data-sch-audience><legend>${esc(L('ov_sch_aud', 'Who it reaches'))}</legend>${options.join('')}
          <p class="crm-sch-note">${esc(L('ov_sch_aud_note', 'A view’s rows are read again when it runs, as you, with what you may do then.'))}</p></fieldset>`;
    }
    function readAudience(form){
      const picked = form.querySelector('input[name="audience"]:checked')?.value || (form.querySelector('input[name="audience"]') ? '' : 'rows');
      if (picked === 'view') { const id = text(form.audience_view?.value); return id ? { kind: 'view', view_id: id } : null; }
      if (picked === 'none') return { kind: 'none' };
      if (picked === 'rows') return isOutreach() ? null : { kind: 'rows' };
      return null;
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
      host.dataset.schStyle = isWeek() ? 'week' : 'agenda';
      // Without a header row to sit in (the widget drawn on its own), the controls come first in the body.
      const inline = renderHead();
      let html;
      if (!state.viewId) html = `<p class="crm-sch-hint">${esc(L('ov_sch_save_first', 'Save this view to schedule actions on its rows.'))}</p>`;
      else if (state.loading && !isWeek()) html = `<p class="crm-sch-loading"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('ov_sch_loading', 'Loading the schedule'))}</p>`;
      else html = `${state.error ? `<p class="crm-sch-error-line" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(state.error)} <button type="button" class="crm-sch-link" data-sch-retry>${esc(L('ov_sch_retry', 'Try again'))}</button></p>` : ''}${isWeek() ? weekHtml() : agendaHtml()}`;
      host.innerHTML = `<div class="crm-sch">${inline ? `<div class="crm-sch-head">${inline}</div>` : ''}${html}</div>`;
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
          <p class="crm-sch-card-dim">${esc(item.enabled && item.next_run_at ? reachWords(item) : item.enabled ? L('ov_sch_done', 'It has run and is not scheduled again.') : L('ov_sch_is_off', 'Turned off: it will not run.'))}</p>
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
        // Planned actions (a post to Facebook or Instagram) have their place in the list but cannot be picked yet.
        const planned = state.planned.map((p) => `<button type="button" class="crm-sch-action" disabled aria-disabled="true" data-sch-planned="${esc(p.id)}" title="${esc(L(`ov_sch_planned_${p.id}_needs`, text(p.needs)))}"><i class="fas ${esc(ACTION_ICONS[p.id] || 'fa-bolt')}" aria-hidden="true"></i><span>${esc(L(`ov_sch_planned_${p.id}`, text(p.label)))}<small class="crm-sch-soon">${esc(L('ov_sch_coming', 'Coming later'))}</small></span></button>`).join('');
        if (actions.length > 1 || planned) {
          el.innerHTML = `<div class="crm-sch-form"><h4>${esc(L('ov_sch_pick', 'What should happen?'))}</h4><div class="crm-sch-actions">${actions.map((a) => `<button type="button" class="crm-sch-action" data-sch-action="${esc(a.id)}"><i class="fas ${esc(a.icon)}" aria-hidden="true"></i><span>${esc(a.label)}</span></button>`).join('')}${planned}</div></div>`;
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
      const [setup, views] = await Promise.all([action.id === 'text' ? senders() : null, savedViews()]);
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
          ${audienceHtml(action, existing, views)}
          <p class="crm-sch-error" role="alert" hidden></p>
          <footer class="crm-sch-form-foot"><button type="button" class="fla-btn fla-small" data-sch-cancel>${esc(L('ov_sch_cancel', 'Cancel'))}</button><button type="submit" class="fla-btn fla-small fla-primary">${esc(existing ? L('ov_sch_save', 'Save') : L('ov_sch_schedule', 'Schedule'))}</button></footer>
        </form>`;
      const form = el.querySelector('form');
      const errorBox = (message) => { const box = el.querySelector('.crm-sch-error'); box.textContent = message; box.hidden = !message; };
      el.querySelector('[data-sch-cancel]').addEventListener('click', () => lib.close());
      form.label.focus();
      // Choosing a view in the list chooses "Another view".
      form.audience_view?.addEventListener('change', () => { const radio = form.querySelector('input[name="audience"][value="view"]'); if (radio) radio.checked = true; });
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
          const audience = readAudience(form);
          if (!audience) { button.disabled = false; return errorBox(L('ov_sch_pick_view', 'Choose the view it reaches.')); }
          if (existing) await request(`${base(ctx.orgId, state.viewId)}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: { label: name, input: values, when, audience, expected_revision: existing.revision } });
          else await request(base(ctx.orgId, state.viewId), { method: 'POST', body: { action_id: action.id, label: name, input: values, when, audience } });
          lib.close();
          lib.toast?.(existing ? L('ov_sch_saved', 'Saved.') : L('ov_sch_scheduled', 'Scheduled.'), true);
          await load();
        } catch (error) { errorBox(failure(error, L)); button.disabled = false; }
      });
    }

    function onClick(event){
      const target = event.target.closest('[data-sch-new],[data-sch-item],[data-sch-retry],[data-sch-week],[data-sch-pick],[data-sch-more]');
      if (!target || !(host.contains(target) || head.contains(target))) return;
      if (target.dataset.schNew !== undefined) return void openForm(target);
      if (target.dataset.schRetry !== undefined) return void load();
      if (target.dataset.schWeek !== undefined) { state.week = weekOf(addDays(state.week, 7 * Number(target.dataset.schWeek)) + DAY / 2); return render(); }
      if (target.dataset.schPick !== undefined) {
        const input = target.parentElement?.querySelector('.crm-sch-date-input');
        if (!input) return;
        input.value = dayKey(state.week);
        try { input.showPicker(); } catch (_) { input.focus(); }
        return;
      }
      if (target.dataset.schMore !== undefined) return openDay(target, target.dataset.schMore);
      const item = state.items.find((entry) => entry.id === target.dataset.schItem);
      if (item) openCard(target, item);
    }
    function onChange(event){
      const input = event.target.closest?.('.crm-sch-date-input');
      if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return;
      state.week = weekOf(fromDayKey(input.value));
      render();
    }
    host.addEventListener('click', onClick);
    head.addEventListener('click', onClick);
    host.addEventListener('change', onChange);
    head.addEventListener('change', onChange);

    load();
    return {
      update(next){
        const previous = ctx;
        ctx = next || ctx;
        if (text(obj(ctx.view).id) !== state.viewId) return void load();
        // The style changed or the header row was drawn again: draw from what is loaded (no request).
        if (previous.style !== ctx.style || !head.isConnected) render();
      },
      destroy(){ destroyed = true; head.remove(); host.innerHTML = ''; }
    };
  }

  overview.registerWidget('schedule', {
    title: T('ov_w_schedule', 'Schedule'), icon: 'fa-calendar-days',
    styles: [{ id: 'week', label: T('ov_style_week', 'Week') }, { id: 'agenda', label: T('ov_style_agenda', 'Agenda') }],
    defaultStyle: 'week',
    mount
  });
})();
