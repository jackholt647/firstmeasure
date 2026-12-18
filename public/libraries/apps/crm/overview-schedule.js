/* public/libraries/apps/crm/overview-schedule.js
 * The overview's schedule widget: a mini week calendar of action events (docs/architecture/schedule-events.md,
 * "Action events and layers"; docs/architecture/crm-overview.md, "Schedule widget").
 * Styles: `week` (Monday to Sunday, the full width of the widget) and `agenda` (the next four weeks, by date).
 * - Click a day to place an action on it: pick what (the schedule layers' types: text, email or a to-do for the leads
 *   of this view, a social media post), its time, whether it repeats, and what it says.
 * - Drag an item to another day to move it; click it to change, pause or delete it.
 * - Previous and next week (they slide), swipe or scroll sideways to page, a date picker, and "Repeating" in the tile's
 *   own header row.
 * Contact date automations of the view's rows (birthdays) are light chips. Every item is an event on the one schedule,
 * also shown in Scheduling; the platform worker runs each as whoever planned it. Nothing runs from the browser.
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
  const AGENDA_DAYS = 28;
  // The automation marks' topic icons (libraries/automation-marks/marks.js), used when that library is not loaded.
  const MARK_ICONS = { text: 'fa-comment-sms', email: 'fa-envelope', call: 'fa-phone', task: 'fa-list-check', notify: 'fa-bell', document: 'fa-file-lines', payment: 'fa-credit-card', move: 'fa-diagram-next', feedback: 'fa-star', post: 'fa-bullhorn', other: 'fa-gear' };
  const T = (key, fallback) => (L) => L(key, fallback);

  // The styles live in this file, so they are always the version of the code that draws them.
  const STYLES = `
.crm-sch{display:flex;flex-direction:column;gap:8px;min-width:0;container:crm-sch/inline-size}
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

/* Week */
.fmd-tile[data-kind="schedule"]>.fmd-body{min-height:0}
.crm-sch-weekwrap{overflow:hidden;touch-action:pan-y}
.crm-sch-week{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid var(--crm-line,#eaecf0)}
.crm-sch-week.is-from-next{animation:crm-sch-from-next .22s ease-out}
.crm-sch-week.is-from-prev{animation:crm-sch-from-prev .22s ease-out}
@keyframes crm-sch-from-next{from{transform:translateX(36px);opacity:.15}to{transform:none;opacity:1}}
@keyframes crm-sch-from-prev{from{transform:translateX(-36px);opacity:.15}to{transform:none;opacity:1}}
.crm-sch-wday{position:relative;min-width:0;display:flex;flex-direction:column;gap:3px;min-height:108px;padding:6px 4px 4px;border-left:1px solid var(--crm-line,#eaecf0);cursor:pointer;transition:background-color .12s}
.crm-sch-wday:first-child{border-left:0}
.crm-sch-wday:hover{background:color-mix(in srgb,var(--primary-readable,#d93025) 4%,transparent)}
.crm-sch-wday:hover .crm-sch-add{opacity:1}
.crm-sch-wday.is-drop{background:color-mix(in srgb,var(--primary-readable,#d93025) 10%,transparent);box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--primary-readable,#d93025) 40%,transparent)}
.crm-sch-wday.is-past{cursor:default}
.crm-sch-wday.is-past:hover{background:none}
.crm-sch-wday-head{display:flex;align-items:baseline;gap:5px;padding:0 4px 2px;font-size:11px;font-weight:700;color:var(--crm-muted,#667085);white-space:nowrap}
.crm-sch-wday-head b{font-size:13px;font-weight:800;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-sch-wday.is-today .crm-sch-wday-head b{padding:0 6px;border-radius:99px;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.crm-sch-wday.is-past .crm-sch-wday-head{opacity:.6}
.crm-sch-add{position:absolute;top:4px;right:4px;width:20px;height:20px;display:grid;place-items:center;border:0;border-radius:6px;background:none;color:var(--crm-muted,#667085);font-size:11px;opacity:0;cursor:pointer}
.crm-sch-add:focus-visible{opacity:1;outline:2px solid var(--primary-readable,#d93025)}
.crm-sch-wday-items{display:flex;flex-direction:column;gap:3px;min-width:0}
.crm-sch-chip{--c:var(--primary-readable,#d93025);display:flex;align-items:center;gap:5px;width:100%;min-width:0;height:24px;padding:0 6px 0 4px;border:0;border-left:3px solid var(--c);border-radius:6px;background:color-mix(in srgb,var(--c) 12%,var(--fm-surface,#fff));color:var(--fm-text,#101828);font:inherit;font-size:11.5px;font-weight:700;text-align:left;cursor:pointer;touch-action:none;user-select:none}
.crm-sch-chip>i{flex:none;width:12px;text-align:center;font-size:10.5px;color:var(--c)}
.crm-sch-chip>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-chip small{font-weight:600;color:var(--crm-muted,#667085);font-variant-numeric:tabular-nums}
.crm-sch-chip:hover,.crm-sch-chip:focus-visible,.crm-sch-chip[aria-expanded="true"]{outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--c) 35%,transparent)}
.crm-sch-chip.is-off,.crm-sch-chip.is-ran{background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085);border-left-color:var(--crm-faint,#98a2b3)}
.crm-sch-chip.is-off>i,.crm-sch-chip.is-ran>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-chip.is-off>span{text-decoration:line-through}
.crm-sch-chip.is-failed{border-left-color:#b42318}
.crm-sch-chip.is-light{background:none;border:1px dashed var(--crm-line-strong,#d0d5dd);color:var(--crm-muted,#667085);font-weight:600;cursor:default;touch-action:auto}
.crm-sch-chip.is-light>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-chip.is-light:hover{box-shadow:none}
.crm-sch-chip.is-dragging{opacity:.35}
.crm-sch-ghost{position:fixed;z-index:2147483300;pointer-events:none;width:150px;box-shadow:0 8px 24px rgba(16,24,40,.18);transform:rotate(-2deg)}
.crm-sch-more{align-self:flex-start;border:0;background:none;padding:0 6px;font:inherit;font-size:11px;font-weight:800;color:var(--crm-muted,#667085);cursor:pointer}
.crm-sch-more:hover,.crm-sch-more:focus-visible{color:var(--primary-readable,#d93025);outline:none}
.crm-sch-daylist{display:flex;flex-direction:column;gap:4px}
.crm-sch-daylist h4{margin:0 0 2px;font-size:12px;font-weight:800;color:var(--fm-text,#101828)}
.crm-sch-error-line{display:flex;align-items:center;gap:8px;margin:0;color:#b42318;font-size:12px;font-weight:700}

/* Agenda */
.crm-sch-agenda{display:flex;flex-direction:column;gap:10px;max-height:260px;overflow:auto}
.crm-sch-day h5{margin:0 0 4px;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--crm-muted,#667085)}
.crm-sch-day ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.crm-sch-row{--c:var(--primary-readable,#d93025);display:flex;align-items:center;gap:10px;width:100%;min-height:40px;padding:4px 8px;border:0;border-radius:8px;background:none;font:inherit;text-align:left;cursor:pointer;color:var(--crm-soft,#344054)}
.crm-sch-row>i{width:14px;text-align:center;color:var(--c);font-size:12px}
.crm-sch-row:hover,.crm-sch-row:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-sch-row.is-off{opacity:.7}
.crm-sch-row.is-light{cursor:default;color:var(--crm-muted,#667085)}
.crm-sch-row.is-light>i{color:var(--crm-faint,#98a2b3)}
.crm-sch-row-text{flex:1;min-width:0;display:flex;flex-direction:column}
.crm-sch-row-text b{font-size:13px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-sch-row.is-light .crm-sch-row-text b{font-weight:600;color:var(--crm-muted,#667085)}
.crm-sch-row-text small{font-size:11.5px;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* The card and the placement (drawn in a list-actions popover) */
.crm-sch-form{container:crm-sch-form/inline-size}
.crm-sch-card,.crm-sch-form{display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--crm-soft,#344054)}
.crm-sch-card-head{display:flex;align-items:center;gap:8px;padding-right:22px}
.crm-sch-card-head>i{color:var(--c,var(--primary-readable,#d93025))}
.crm-sch-card-head b{flex:1;min-width:0;font-size:13.5px;color:var(--fm-text,#101828)}
.crm-sch-card p{margin:0}
.crm-sch-card-when{font-weight:800;color:var(--fm-text,#101828)}
.crm-sch-card-detail{padding:6px 8px;border-radius:8px;background:var(--fm-surface-muted,#f2f4f7);white-space:pre-wrap;overflow-wrap:anywhere;max-height:96px;overflow:auto}
.crm-sch-card-dim{color:var(--crm-muted,#667085);font-size:12px}
.crm-sch-card-foot,.crm-sch-form-foot{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;padding-top:8px;border-top:1px solid var(--crm-line,#eaecf0)}
.crm-sch-danger,.crm-sch-danger:hover{color:#b42318}
.crm-sch-card-foot .fla-btn i,.crm-sch-form-foot .fla-btn i{margin-right:5px}
.crm-sch-form h4{display:flex;align-items:center;gap:8px;margin:0;padding-right:22px;font-size:13.5px;color:var(--fm-text,#101828)}
.crm-sch-form h4 i{color:var(--c,var(--primary-readable,#d93025))}
.crm-sch-form h4 small{margin-left:auto;font-weight:700;color:var(--crm-muted,#667085)}
.crm-sch-actions{display:flex;flex-direction:column;gap:4px}
.crm-sch-layer{margin:4px 0 0;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--crm-muted,#667085)}
.crm-sch-action{--c:var(--primary-readable,#d93025);display:flex;align-items:center;gap:10px;width:100%;min-height:38px;padding:6px 10px;border:1px solid var(--crm-line,#eaecf0);border-radius:9px;background:var(--fm-surface,#fff);font:inherit;font-weight:700;text-align:left;cursor:pointer;color:var(--fm-text,#101828)}
.crm-sch-action i{width:26px;height:26px;display:grid;place-items:center;border-radius:7px;background:color-mix(in srgb,var(--c) 14%,var(--fm-surface,#fff));color:var(--c)}
.crm-sch-action small{display:block;font-weight:600;color:var(--crm-muted,#667085);font-size:11.5px}
.crm-sch-action:hover,.crm-sch-action:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-sch-action:disabled{opacity:.5;cursor:not-allowed}
.crm-sch-field{display:flex;flex-direction:column;gap:3px;min-width:0}
.crm-sch-field>span{font-size:11.5px;font-weight:800;color:var(--crm-muted,#667085)}
.crm-sch-field input,.crm-sch-field select,.crm-sch-field textarea{box-sizing:border-box;width:100%;min-height:34px;padding:6px 9px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px}
.crm-sch-field textarea{resize:vertical;min-height:72px}
.crm-sch-field input:focus,.crm-sch-field select:focus,.crm-sch-field textarea:focus{outline:none;border-color:var(--primary-readable,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#d93025) 14%,transparent)}
.crm-sch-when{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.2fr);gap:8px}
.crm-sch-note{margin:0;color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.4}
.crm-sch-error{margin:0;color:#b42318;font-size:12px;font-weight:700}
/* The widget's own width (a phone, or a narrow tile): one day per row. */
@container crm-sch (max-width:520px){
  .crm-sch-week{grid-template-columns:minmax(0,1fr)}
  .crm-sch-wday{flex-direction:row;align-items:flex-start;gap:8px;min-height:30px;padding:5px 26px 5px 0;border-left:0;border-top:1px solid var(--crm-line,#eaecf0)}
  .crm-sch-wday:first-child{border-top:0}
  .crm-sch-wday-head{flex:none;width:64px;padding-top:4px}
  .crm-sch-wday-items{flex:1}
  .crm-sch-add{opacity:1}
}
/* The header controls follow the dashboard's width; the form its own. */
@container fmd (max-width:520px){
  .crm-sch-head .crm-sch-new{margin-left:2px}
  .crm-sch-head .crm-sch-new span{display:none}
  .crm-sch-head .crm-sch-new i{margin-right:0}
}
@container crm-sch-form (max-width:340px){.crm-sch-when{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){.crm-sch *{transition:none!important;animation:none!important}}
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
  const base = (orgId) => `/crm/organizations/${encodeURIComponent(orgId)}/schedule-actions`;
  const failure = (error, L) => text(error?.data?.message || error?.message) || L('ov_sch_failed', 'That did not work. Try again.');

  // ---- Dates -------------------------------------------------------------------------------------------------------
  const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const fromDayKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  const fmt = (ms, options) => new Intl.DateTimeFormat(undefined, options).format(new Date(ms));
  const longDate = (ms) => fmt(ms, { weekday: 'short', month: 'short', day: 'numeric', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const clock = (ms) => fmt(ms, { hour: 'numeric', minute: '2-digit' });
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
  /** Monday 00:00 (local) of the week that holds `ms`. */
  const weekOf = (ms) => { const d = new Date(startOfDay(ms)); return addDays(d.getTime(), -((d.getDay() + 6) % 7)); };
  function weekWords(start){
    const end = addDays(start, 6), a = new Date(start), b = new Date(end), thisYear = new Date().getFullYear();
    const year = b.getFullYear() !== thisYear ? `, ${b.getFullYear()}` : '';
    if (a.getMonth() === b.getMonth()) return `${fmt(start, { month: 'short', day: 'numeric' })} – ${b.getDate()}${year}`;
    return `${fmt(start, { month: 'short', day: 'numeric' })} – ${fmt(end, { month: 'short', day: 'numeric' })}${year}`;
  }
/** The planner's own zone: a repeating action keeps its local time through daylight saving there. */
  const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; } };
  const REPEATS = ['', 'daily', 'weekly', 'monthly', 'yearly'];
  function repeatWords(repeat, L){
    const r = obj(repeat), n = Math.max(1, Number(r.interval) || 1);
    const words = { daily: L('ov_sch_r_daily', 'Every day'), weekly: L('ov_sch_r_weekly', 'Every week'), monthly: L('ov_sch_r_monthly', 'Every month'), yearly: L('ov_sch_every_year_short', 'Every year') };
    if (!words[r.frequency]) return L('ov_sch_once', 'Once');
    const base = n > 1 ? L('ov_sch_r_every_n', 'Every {n} {unit}', { n, unit: { daily: L('ov_sch_r_days', 'days'), weekly: L('ov_sch_r_weeks', 'weeks'), monthly: L('ov_sch_r_months', 'months'), yearly: L('ov_sch_r_years', 'years') }[r.frequency] }) : words[r.frequency];
    return text(r.until) ? L('ov_sch_r_until', '{repeat}, until {date}', { repeat: base, date: longDate(fromDayKey(r.until)) }) : base;
  }

  function markIcon(key){
    const marks = window.FirstMateAutomationMarks;
    if (marks?.legend) {
      const topic = arr(marks.legend((k, f) => f)).find((group) => group.group === 'topic');
      const item = arr(topic?.items).find((entry) => entry.key === key);
      if (item?.icon) return item.icon;
    }
    return MARK_ICONS[key] || MARK_ICONS.other;
  }

  function mount(host, initial){
    ensureStyles();
    let ctx = initial;
    let state = { viewId: '', loading: false, error: '', items: [], dates: [], layers: [], userId: '', canManage: false, week: weekOf(Date.now()), range: '' };
    let loadSeq = 0, destroyed = false, slide = '';
    const L = (...args) => ctx.L(...args), esc = (v) => ctx.esc(v);
    const ui = () => (ctx.listActions || window.FirstMateListActions)?.ui;
    const isWeek = () => ctx.style !== 'agenda';
    const types = () => state.layers.flatMap((layer) => arr(layer.types).map((type) => ({ ...type, layer })));
    const typeOf = (id) => types().find((type) => type.id === id) || null;

    /** The range on screen: the week, or the agenda's next four weeks. */
    function wanted(){
      if (isWeek()) return { from: state.week, until: addDays(state.week, 7) };
      const today = startOfDay(Date.now());
      return { from: today, until: addDays(today, AGENDA_DAYS) };
    }
    async function load(options = {}){
      const viewId = text(obj(ctx.view).id);
      const changedView = viewId !== state.viewId;
      state.viewId = viewId;
      const { from, until } = wanted();
      const key = `${from}:${until}`;
      if (!options.force && !changedView && key === state.range && !state.error) return render();
      const seq = ++loadSeq;
      state.loading = !state.items.length; state.error = '';
      render();
      const datesWanted = viewId && (changedView || !state.datesFor || state.datesFor !== viewId);
      const query = `?from=${encodeURIComponent(new Date(from).toISOString())}&until=${encodeURIComponent(new Date(until).toISOString())}${datesWanted ? `&view_id=${encodeURIComponent(viewId)}&dates=${DATES_DAYS}` : ''}`;
      try {
        const answer = await request(`${base(ctx.orgId)}${query}`);
        if (seq !== loadSeq || destroyed) return;
        state = { ...state, loading: false, range: key, items: arr(answer.items), layers: arr(answer.layers), userId: text(answer.user_id), canManage: !!answer.can_manage,
          ...(datesWanted ? { dates: arr(answer.contact_dates), datesFor: viewId } : {}) };
      } catch (error) {
        if (seq !== loadSeq || destroyed) return;
        state = { ...state, loading: false, items: [], error: error?.status === 404 ? '' : failure(error, L) };
      }
      render();
    }

    // ---- The tile's header row: week paging, a date picker and "Repeating" ---------------------------------------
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
      const canNew = types().length > 0;
      const repeating = canNew ? `<button type="button" class="crm-btn small crm-sch-new" data-sch-repeating title="${esc(L('ov_sch_new_repeating', 'Plan a repeating action'))}"><i class="fas fa-repeat" aria-hidden="true"></i><span>${esc(L('ov_sch_repeating', 'Repeating'))}</span></button>` : '';
      if (!isWeek()) return repeating;
      const thisWeek = state.week === weekOf(Date.now());
      return `<button type="button" class="crm-btn icon ghost small" data-sch-week="-1" aria-label="${esc(L('ov_sch_prev_week', 'Previous week'))}" title="${esc(L('ov_sch_prev_week', 'Previous week'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
        <span class="crm-sch-pick"><button type="button" class="crm-btn ghost small crm-sch-range" data-sch-pick title="${esc(L('ov_sch_pick_week', 'Choose a week'))}">${esc(thisWeek ? L('ov_sch_this_week', 'This week') : weekWords(state.week))}</button><input type="date" class="crm-sch-date-input" tabindex="-1" aria-hidden="true" value="${esc(dayKey(state.week))}"></span>
        <button type="button" class="crm-btn icon ghost small" data-sch-week="1" aria-label="${esc(L('ov_sch_next_week', 'Next week'))}" title="${esc(L('ov_sch_next_week', 'Next week'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>${repeating}`;
    }
    let headDrawn = '';
    function renderHead(){
      const html = headHtml();
      if (!placeHead()) return html;
      if (html !== headDrawn) { head.innerHTML = html; headDrawn = html; }
      return '';
    }

    // ---- Items -------------------------------------------------------------------------------------------------------
    const itemKey = (item) => `${item.project_id || ''}:${item.event_id}`;
    const findItem = (key) => state.items.find((item) => itemKey(item) === key) || null;
    const ran = (item) => !!obj(item.run).status;
    const canMove = (item) => !!item.action?.may_change && !ran(item) && Date.parse(item.start_at) > Date.now();
    function itemClass(item){
      const run = obj(item.run);
      return item.paused ? ' is-off' : run.status === 'failed' ? ' is-ran is-failed' : run.status ? ' is-ran' : '';
    }
    function itemIcon(item){ return markIcon(typeOf(item.type_id)?.mark || 'other'); }
    function itemColor(item){ return text(item.color) || text(typeOf(item.type_id)?.color) || ''; }

    function dayEntries(start){
      const byDay = new Map();
      const add = (key, entry) => { if (!byDay.has(key)) byDay.set(key, []); byDay.get(key).push(entry); };
      const end = addDays(start, 7);
      for (const item of state.items) { const at = Date.parse(item.start_at); if (at >= start && at < end) add(dayKey(at), { item, at }); }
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
      const color = itemColor(item);
      const tip = `${item.title} · ${longDate(at)} ${clock(at)}${item.paused ? ` · ${L('ov_sch_paused', 'Paused')}` : ''}${item.recurring ? ` · ${L('ov_sch_repeats', 'Repeats')}` : ''}`;
      return `<button type="button" class="crm-sch-chip${itemClass(item)}" data-sch-item="${esc(itemKey(item))}" ${canMove(item) ? 'data-sch-drag' : ''} aria-haspopup="dialog" title="${esc(tip)}"${color ? ` style="--c:${esc(color)}"` : ''}><i class="fas ${esc(itemIcon(item))}" aria-hidden="true"></i><span><small>${esc(clock(at))}</small> ${esc(item.title)}</span>${item.recurring ? '<i class="fas fa-repeat" aria-hidden="true" style="color:var(--crm-faint,#98a2b3);font-size:9px"></i>' : ''}</button>`;
    }
    function weekHtml(){
      const start = state.week, today = startOfDay(Date.now());
      const byDay = dayEntries(start);
      const days = [];
      for (let i = 0; i < 7; i++) {
        const ms = addDays(start, i), key = dayKey(ms), list = byDay.get(key) || [];
        const shown = list.length > PER_DAY ? list.slice(0, PER_DAY - 1) : list;
        const more = list.length - shown.length;
        const past = ms < today;
        days.push(`<li class="crm-sch-wday${ms === today ? ' is-today' : ''}${past ? ' is-past' : ''}" data-sch-day="${esc(key)}">
          <div class="crm-sch-wday-head"><span>${esc(fmt(ms, { weekday: 'short' }))}</span><b>${new Date(ms).getDate()}</b></div>
          ${past || !types().length ? '' : `<button type="button" class="crm-sch-add" data-sch-place="${esc(key)}" aria-label="${esc(L('ov_sch_place_on', 'Plan an action on {date}', { date: longDate(ms) }))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`}
          <div class="crm-sch-wday-items">${shown.map(chipHtml).join('')}${more ? `<button type="button" class="crm-sch-more" data-sch-more="${esc(key)}">${esc(L('ov_sch_more', '+{n} more', { n: more }))}</button>` : ''}</div>
        </li>`);
      }
      const cls = slide ? ` is-from-${slide}` : '';
      slide = '';
      return `<div class="crm-sch-weekwrap"><ol class="crm-sch-week${cls}" aria-label="${esc(L('ov_sch_week_label', 'Week of {date}', { date: longDate(start) }))}">${days.join('')}</ol></div>`;
    }
    function openDay(anchor, key){
      const lib = ui(); if (!lib) return;
      const list = dayEntries(state.week).get(key) || [];
      const el = lib.popover(anchor, `<div class="crm-sch-daylist"><h4>${esc(longDate(fromDayKey(key)))}</h4>${list.map(chipHtml).join('')}</div>`, { width: 280 });
      el?.querySelectorAll('[data-sch-item]').forEach((button) => button.addEventListener('click', () => {
        const item = findItem(button.dataset.schItem);
        lib.close(); if (item) openCard(anchor, item);
      }));
    }

    function agendaHtml(){
      const groups = new Map();
      for (const item of state.items) {
        const key = dayKey(Date.parse(item.start_at));
        if (!groups.has(key)) groups.set(key, { items: [], dates: [] });
        groups.get(key).items.push(item);
      }
      const { from, until } = wanted();
      for (const m of state.dates) {
        const ms = fromDayKey(m.date); if (ms < from || ms >= until) continue;
        if (!groups.has(m.date)) groups.set(m.date, { items: [], dates: [] });
        groups.get(m.date).dates.push(m);
      }
      const keys = [...groups.keys()].sort();
      if (!keys.length) return '';
      return `<div class="crm-sch-agenda">${keys.map((key) => {
        const group = groups.get(key);
        return `<section class="crm-sch-day"><h5>${esc(longDate(fromDayKey(key)))}</h5><ul>
          ${group.items.map((item) => { const color = itemColor(item); return `<li><button type="button" class="crm-sch-row${item.paused ? ' is-off' : ''}" data-sch-item="${esc(itemKey(item))}" aria-haspopup="dialog"${color ? ` style="--c:${esc(color)}"` : ''}><i class="fas ${esc(itemIcon(item))}" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(item.title)}</b><small>${esc(clock(Date.parse(item.start_at)))}${item.action ? ` · ${esc(audienceWords(item))}` : ''}${item.recurring ? ` · ${esc(repeatWords(item.action?.repeat, L))}` : ''}</small></span>${item.paused ? `<span class="crm-sch-off">${esc(L('ov_sch_paused', 'Paused'))}</span>` : ''}</button></li>`; }).join('')}
          ${group.dates.map((m) => `<li class="crm-sch-row is-light"><i class="fas fa-cake-candles" aria-hidden="true"></i><span class="crm-sch-row-text"><b>${esc(m.title)}</b><small>${esc(L('ov_sch_contacts_n', '{n} contacts', { n: Number(m.count).toLocaleString() }))}</small></span></li>`).join('')}
        </ul></section>`;
      }).join('')}</div>`;
    }

    function audienceWords(item){
      const a = obj(item.action?.audience);
      if (a.kind === 'view') return item.action.audience_name ? L('ov_sch_aud_view', 'Everyone in “{name}”', { name: item.action.audience_name }) : L('ov_sch_aud_view_gone', 'A view you cannot see');
      if (a.kind === 'project') return item.project_title || L('ov_sch_aud_lead', 'One lead');
      if (a.kind === 'broadcast') return a.channel === 'email' ? L('ov_sch_aud_email_blast', 'A prepared email blast') : L('ov_sch_aud_text_blast', 'A prepared text blast');
      return L('ov_sch_aud_none', 'No one is messaged');
    }
    function lastRunWords(item){
      const run = obj(item.run);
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
      if (state.loading && !isWeek()) html = `<p class="crm-sch-loading"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(L('ov_sch_loading', 'Loading the schedule'))}</p>`;
      else html = `${state.error ? `<p class="crm-sch-error-line" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(state.error)} <button type="button" class="crm-sch-link" data-sch-retry>${esc(L('ov_sch_retry', 'Try again'))}</button></p>` : ''}${isWeek() ? weekHtml() : agendaHtml()}`;
      host.innerHTML = `<div class="crm-sch">${inline ? `<div class="crm-sch-head">${inline}</div>` : ''}${html}</div>`;
    }

    function page(delta){
      if (!delta) return;
      ui()?.close?.();
      slide = delta > 0 ? 'next' : 'prev';
      state.week = weekOf(addDays(state.week, 7 * delta) + DAY / 2);
      load();
    }

    // ---- The card on an item -----------------------------------------------------------------------------------
    function inputWords(item){
      const input = obj(item.action?.input), action = item.action?.action_id;
      return action === 'text' ? text(input.template) : action === 'email' ? text(input.subject) : action === 'todo' ? text(input.title) : action === 'post' ? text(input.post?.text || input.text) : '';
    }
    function openCard(anchor, item){
      const lib = ui(); if (!lib) return;
      const action = item.action;
      const at = Date.parse(item.start_at);
      const canChange = !!action?.may_change;
      const color = itemColor(item);
      const detail = inputWords(item);
      const last = lastRunWords(item);
      const mine = action?.created_by === state.userId;
      const el = lib.popover(anchor, `<div class="crm-sch-card"${color ? ` style="--c:${esc(color)}"` : ''}>
          <div class="crm-sch-card-head"><i class="fas ${esc(itemIcon(item))}" aria-hidden="true"></i><b>${esc(item.title)}</b>${item.paused ? `<span class="crm-sch-off">${esc(L('ov_sch_paused', 'Paused'))}</span>` : ''}</div>
          <p class="crm-sch-card-when">${esc(`${longDate(at)} · ${clock(at)}`)}${item.recurring ? ` · ${esc(repeatWords(action?.repeat, L))}` : ''}</p>
          ${action ? `<p class="crm-sch-card-dim">${esc(audienceWords(item))}</p>` : ''}
          ${action?.input?.post ? `<p class="crm-sch-card-dim">${esc(arr(action.input.post.channels).map(k=>[k,action.input.post.accounts?.[k]].filter(Boolean).join(' · ')).join(' · '))}</p>
            ${arr(action.input.post.media_ids).map((id,i)=>`<a target="_blank" rel="noopener" href="${esc(window.PlatformAPI.media.fileUrl(ctx.orgId,id,'original'))}">${esc(L('ov_sch_post_media','Attachment'))} ${i+1}</a>`).join(' · ')}` : ''}
          ${detail ? `<p class="crm-sch-card-detail">${esc(detail)}</p>` : ''}
          ${last ? `<p class="crm-sch-card-dim">${esc(last)}</p>` : ''}
          ${action && !mine ? `<p class="crm-sch-card-dim">${esc(L('ov_sch_runs_as_other', 'It runs as the person who scheduled it.'))}</p>` : ''}
          ${!action ? `<p class="crm-sch-card-dim">${esc(L('ov_sch_no_action', 'What this runs is no longer there, so it will not run.'))}</p>` : ''}
          <p class="crm-sch-error" role="alert" hidden></p>
          ${canChange ? `<div class="crm-sch-card-foot">
            ${ran(item) || action?.audience?.kind === 'broadcast' ? '' : `<button type="button" class="fla-btn fla-small" data-sch-edit><i class="fas fa-pen" aria-hidden="true"></i>${esc(L('ov_sch_edit', 'Change'))}</button>`}
            <button type="button" class="fla-btn fla-small" data-sch-toggle>${esc(item.paused ? L('ov_sch_resume', 'Resume') : L('ov_sch_pause', 'Pause'))}</button>
            <button type="button" class="fla-btn fla-small crm-sch-danger" data-sch-delete><i class="fas fa-trash" aria-hidden="true"></i>${esc(item.recurring ? L('ov_sch_delete_all', 'Delete all') : L('ov_sch_delete', 'Delete'))}</button>
          </div>` : ''}
        </div>`, { width: 320 });
      if (!el) return;
      const errorBox = (message) => { const box = el.querySelector('.crm-sch-error'); if (box) { box.textContent = message; box.hidden = !message; } };
      el.querySelector('[data-sch-edit]')?.addEventListener('click', () => { lib.close(); openPlacement(anchor, { item }); });
      el.querySelector('[data-sch-toggle]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget; button.disabled = true;
        try { await request(`${base(ctx.orgId)}/${encodeURIComponent(action.id)}`, { method: 'PATCH', body: { enabled: !!item.paused, expected_revision: action.revision } }); lib.close(); await load({ force: true }); }
        catch (error) { errorBox(failure(error, L)); button.disabled = false; }
      });
      el.querySelector('[data-sch-delete]')?.addEventListener('click', async () => {
        lib.close();
        const message = item.recurring ? L('ov_sch_delete_all_confirm', 'Delete “{label}” and every time it repeats?', { label: item.title }) : L('ov_sch_delete_confirm', 'Delete “{label}”? It will not run again.', { label: item.title });
        const ok = await lib.confirm(message, { title: L('ov_sch_delete', 'Delete'), danger: true, confirmLabel: L('ov_sch_delete', 'Delete') });
        if (!ok) return;
        try { await request(`${base(ctx.orgId)}/${encodeURIComponent(action.id)}?expected_revision=${encodeURIComponent(action.revision)}`, { method: 'DELETE' }); await load({ force: true }); }
        catch (error) { lib.toast?.(failure(error, L), false); }
      });
    }

    // ---- Placing an action on a day (or changing one) ----------------------------------------------------------------
    let textSetup = null;
    async function senders(){
      if (!textSetup) textSetup = request(`/comms/organizations/${encodeURIComponent(ctx.orgId)}/list-actions/text-setup`).catch((error) => ({ allowed: false, senders: [], error: failure(error, L) }));
      return textSetup;
    }
    function inputFields(action, input, setup){
      if (action === 'text') {
        const list = arr(setup?.senders);
        if (!list.length) return `<p class="crm-sch-note">${esc(text(setup?.error) || (setup?.allowed === false ? L('ov_sch_text_denied', 'You need permission to manage phone settings and send messages to schedule a text.') : L('ov_sch_text_no_line', 'There is no registered text line you can send from yet.')))}</p>`;
        return `<label class="crm-sch-field"><span>${esc(L('ov_sch_from', 'From'))}</span><select name="sender">${list.map((s) => `<option value="${esc(s.id)}" ${s.id === input.sender_identity_id ? 'selected' : ''}>${esc(s.label === s.address ? s.address : `${s.label} · ${s.address}`)}</option>`).join('')}</select></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_message', 'Message'))}</span><textarea name="template" rows="4" maxlength="1600" required>${esc(input.template || '')}</textarea></label>
          <p class="crm-sch-note">${esc(L('ov_sch_text_rules', 'Goes only to people who agreed to marketing texts, during your sending hours.'))}</p>`;
      }
      if (action === 'email') return `<label class="crm-sch-field"><span>${esc(L('ov_sch_subject', 'Subject'))}</span><input type="text" name="subject" maxlength="300" value="${esc(input.subject || '')}" required></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_message', 'Message'))}</span><textarea name="body" rows="5" maxlength="20000" required>${esc(input.body || '')}</textarea></label>
          <p class="crm-sch-note">${esc(L('ov_sch_email_rules_at', 'Goes out at the time you choose. Each person gets their own email with a link to stop marketing email; people who used it are skipped.'))}</p>`;
      if (action === 'todo') return `<label class="crm-sch-field"><span>${esc(L('ov_sch_todo_title', 'What needs doing?'))}</span><input type="text" name="title" maxlength="160" value="${esc(input.title || '')}" required></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_todo_for', 'For'))}</span><select name="who"><option value="">${esc(L('ov_sch_anyone', 'Anyone'))}</option><option value="user:${esc(state.userId)}" ${input.who === `user:${state.userId}` ? 'selected' : ''}>${esc(L('ov_sch_me', 'Me'))}</option>${input.who && input.who !== `user:${state.userId}` ? `<option value="${esc(input.who)}" selected>${esc(input.who.replace(/^(user|role):/, ''))}</option>` : ''}</select></label>`;
      if (action === 'post') return `<label class="crm-sch-field"><span>${esc(L('ov_sch_post_text', 'The post'))}</span><textarea name="post" rows="4" maxlength="5000" required>${esc(input.text || '')}</textarea></label>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_post_where', 'Where (optional)'))}</span><input type="text" name="channels" maxlength="200" value="${esc(arr(input.channels).join(', '))}" placeholder="${esc(L('ov_sch_post_where_hint', 'Facebook, Instagram'))}"></label>
          <p class="crm-sch-note">${esc(L('ov_sch_post_rules', 'At its time you get a to-do with this text to publish it.'))}</p>`;
      return '';
    }
    function readInput(action, form){
      if (action === 'text') return form.sender ? { sender_identity_id: form.sender.value, template: text(form.template.value) } : null;
      if (action === 'email') return { subject: text(form.subject.value), body: text(form.body.value) };
      if (action === 'todo') return { title: text(form.title.value), who: form.who.value };
      if (action === 'post') return { text: text(form.post.value), channels: text(form.channels.value).split(',').map(text).filter(Boolean).slice(0, 10) };
      return {};
    }

    /** The placement: pick what (when new), then what it says, the time and whether it repeats. `day` places it on a day. */
    async function openPlacement(anchor, { day = '', repeating = false, item = null } = {}){
      const lib = ui(); if (!lib) return;
      const viewId = state.viewId;
      const offered = types().filter((type) => arr(type.audiences).includes('none') || (viewId && arr(type.audiences).includes('view')));
      if (item) {
        const type = typeOf(item.type_id) || { id: item.type_id, title: item.title, action: item.action?.action_id, mark: 'other', layer: {} };
        const el = lib.popover(anchor, '', { width: 380 });
        if (el) drawForm(el, type, { item, day: dayKey(Date.parse(item.start_at)) });
        return;
      }
      if (!offered.length) return;
      const el = lib.popover(anchor, '', { width: 360 });
      if (!el) return;
      const byLayer = new Map();
      for (const type of offered) { if (!byLayer.has(type.layer.id)) byLayer.set(type.layer.id, []); byLayer.get(type.layer.id).push(type); }
      const date = day ? longDate(fromDayKey(day)) : '';
      el.innerHTML = `<div class="crm-sch-form"><h4>${esc(repeating ? L('ov_sch_pick_repeating', 'What should repeat?') : L('ov_sch_pick', 'What should happen?'))}${date ? `<small>${esc(date)}</small>` : ''}</h4>
        <div class="crm-sch-actions">${[...byLayer.values()].map((list) => `<p class="crm-sch-layer">${esc(list[0].layer.title)}</p>${list.map((type) => `<button type="button" class="crm-sch-action" data-sch-type="${esc(type.id)}" style="--c:${esc(type.color)}"><i class="fas ${esc(markIcon(type.mark))}" aria-hidden="true"></i><span>${esc(type.title)}<small>${esc(type.description || '')}</small></span></button>`).join('')}`).join('')}</div></div>`;
      el.querySelectorAll('[data-sch-type]').forEach((button) => button.addEventListener('click', () => drawForm(el, offered.find((type) => type.id === button.dataset.schType), { day, repeating })));
    }

    async function drawForm(el, type, { item = null, day = '', repeating = false } = {}){
      const lib = ui();
      const action = text(type.action);
      const existing = item?.action || null;
      const input = obj(existing?.input);
      const setup = action === 'text' ? await senders() : null;
      if (!el.isConnected) return;
      const at = item ? Date.parse(item.start_at) : 0;
      const tomorrow = startOfDay(Date.now() + DAY) + 9 * 3_600_000;
      const dateValue = item ? dayKey(at) : day || dayKey(tomorrow);
      const timeValue = item ? hhmm(at) : (day === dayKey(Date.now()) ? hhmm(Math.ceil((Date.now() + 15 * 60_000) / (15 * 60_000)) * 15 * 60_000) : '09:00');
      const repeat = obj(existing?.repeat);
      const frequency = existing ? text(repeat.frequency) : repeating ? 'weekly' : '';
      const audienceNote = action === 'post' ? '' : `<p class="crm-sch-note">${esc(existing?.audience?.kind === 'project'
        ? L('ov_sch_rows_lead', 'It runs for this lead, as you, with what you may do then.')
        : L('ov_sch_rows_view', 'It runs on the rows “{view}” has then, as you, with what you may do then.', { view: existing ? (existing.audience_name || '') : text(obj(ctx.view).name) }))}</p>`;
      el.innerHTML = `<form class="crm-sch-form" novalidate style="--c:${esc(type.color || '')}">
          <h4><i class="fas ${esc(markIcon(type.mark))}" aria-hidden="true"></i>${esc(existing ? L('ov_sch_change_title', 'Change the scheduled action') : type.title)}</h4>
          <label class="crm-sch-field"><span>${esc(L('ov_sch_name', 'Name'))}</span><input type="text" name="label" maxlength="160" value="${esc(text(existing?.label) || text(type.title))}" required></label>
          ${action==='post' && !existing && !repeating ? `<button type="button" class="fla-btn" data-post-creator><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(L('ov_sch_create_post','Create with FirstMate'))}</button>` : ''}
          ${inputFields(action, input.post || input, setup)}
          <div class="crm-sch-when">
            <label class="crm-sch-field"><span>${esc(L('ov_sch_date', 'Date'))}</span><input type="date" name="date" value="${esc(dateValue)}" required ${item?.recurring ? 'disabled' : ''}></label>
            <label class="crm-sch-field"><span>${esc(L('ov_sch_time', 'Time'))}</span><input type="time" name="time" value="${esc(timeValue)}" required ${item?.recurring ? 'disabled' : ''}></label>
            <label class="crm-sch-field"><span>${esc(L('ov_sch_repeat', 'How often'))}</span><select name="repeat">${REPEATS.map((value) => `<option value="${value}" ${value === frequency ? 'selected' : ''}>${esc(value ? repeatWords({ frequency: value }, L) : L('ov_sch_once', 'Once'))}</option>`).join('')}</select></label>
          </div>
          ${item?.recurring ? `<p class="crm-sch-note">${esc(L('ov_sch_series_note', 'Changes apply to every time it repeats. Drag one day to move only that one.'))}</p>` : ''}
          ${audienceNote}
          <p class="crm-sch-error" role="alert" hidden></p>
          <footer class="crm-sch-form-foot"><button type="button" class="fla-btn fla-small" data-sch-cancel>${esc(L('ov_sch_cancel', 'Cancel'))}</button><button type="submit" class="fla-btn fla-small fla-primary">${esc(existing ? L('ov_sch_save', 'Save') : L('ov_sch_schedule', 'Schedule'))}</button></footer>
        </form>`;
      const form = el.querySelector('form');
      const errorBox = (message) => { const box = el.querySelector('.crm-sch-error'); box.textContent = message; box.hidden = !message; };
      el.querySelector('[data-sch-cancel]').addEventListener('click', () => lib.close());
      el.querySelector('[data-post-creator]')?.addEventListener('click', async event=>{
        const button=event.currentTarget;
        button.disabled=true;
        try {
          if (!window.FirstMateAgenticFlow?.open) await new Promise((resolve,reject)=>{
            const tag=document.createElement('script');
            tag.src='/libraries/flows/agentic.js?v=20261218-meta-social';tag.onload=resolve;tag.onerror=reject;document.head.appendChild(tag);
          });
          window.FirstMateAgenticFlow.open(null,{orgId:ctx.orgId,flowId:'social_post',initialDate:form.date.value+'T'+form.time.value,
            initialCaption:form.post.value,initialChannels:form.channels.value});
          lib.close();
        } catch (_) { button.disabled=false;errorBox(L('ov_sch_post_unavailable','Could not open the post creator. Try again.')); }
      });
      form.label.focus();
      form.addEventListener('submit', async (event) => {
        event.preventDefault(); errorBox('');
        const raw = readInput(action, form);
        const values = action==='post' && input.post ? {post:{...input.post,...raw,channels:raw.channels.map(v=>v.toLowerCase()),accounts:Object.fromEntries(Object.entries(input.post.accounts||{}).filter(([k])=>raw.channels.some(v=>v.toLowerCase()===k)))}} : raw;
        if (!values) return errorBox(L('ov_sch_cannot', 'This action cannot be scheduled by you.'));
        if (Object.entries(values).some(([key, value]) => ['template', 'subject', 'body', 'title', 'text'].includes(key) && !value)) return errorBox(L('ov_sch_fill', 'Fill in what this action needs.'));
        const name = text(form.label.value); if (!name) return errorBox(L('ov_sch_name_needed', 'Give it a name.'));
        const date = text(form.date.value), time = text(form.time.value);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return errorBox(L('ov_sch_when_needed', 'Choose a date and a time.'));
        const [y, m, d] = date.split('-').map(Number);
        const instant = new Date(y, m - 1, d, ...time.split(':').map(Number));
        const freq = form.repeat.value;
        if (!freq && instant.getTime() <= Date.now()) return errorBox(L('ov_sch_future', 'Choose a time in the future.'));
        const repeatBody = freq ? { frequency: freq, interval: Math.max(1, Number(repeat.interval) || 1), until: text(repeat.until) } : null;
        const button = form.querySelector('[type=submit]'); button.disabled = true;
        try {
          if (existing) {
            const body = { label: name, input: values, expected_revision: existing.revision };
            if ((existing.repeat?.frequency || '') !== freq) Object.assign(body, { repeat: repeatBody, start_at: instant.toISOString() });
            else if (!item.recurring && instant.getTime() !== at) body.start_at = instant.toISOString();
            await request(`${base(ctx.orgId)}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body });
          } else {
            const audience = action === 'post' ? { kind: 'none' } : { kind: 'view', view_id: state.viewId };
            await request(base(ctx.orgId), { method: 'POST', body: { type_id: type.id, label: name, input: values, audience, start_at: instant.toISOString(), repeat: repeatBody, time_zone: browserZone() } });
          }
          lib.close();
          lib.toast?.(existing ? L('ov_sch_saved', 'Saved.') : L('ov_sch_scheduled', 'Scheduled.'), true);
          if (!existing && isWeek() && weekOf(instant.getTime()) !== state.week) { slide = weekOf(instant.getTime()) > state.week ? 'next' : 'prev'; state.week = weekOf(instant.getTime()); }
          await load({ force: true });
        } catch (error) { errorBox(failure(error, L)); button.disabled = false; }
      });
    }

    // ---- Dragging an item to another day ----------------------------------------------------------------------------
    let drag = null;
    function dayUnder(x, y){
      const el = document.elementFromPoint(x, y)?.closest?.('[data-sch-day]');
      return el && host.contains(el) && !el.classList.contains('is-past') ? el : null;
    }
    function onPointerDown(event){
      const chip = event.target.closest?.('[data-sch-drag]');
      if (!chip || event.button !== 0 || !host.contains(chip)) return;
      drag = { chip, item: findItem(chip.dataset.schItem), x: event.clientX, y: event.clientY, id: event.pointerId, moving: false, ghost: null, over: null };
    }
    function onPointerMove(event){
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.moving) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
        drag.moving = true;
        try { drag.chip.setPointerCapture(drag.id); } catch (_) {}
        drag.ghost = drag.chip.cloneNode(true);
        drag.ghost.classList.add('crm-sch-ghost');
        document.body.appendChild(drag.ghost);
        drag.chip.classList.add('is-dragging');
      }
      drag.ghost.style.left = `${event.clientX - 20}px`; drag.ghost.style.top = `${event.clientY - 12}px`;
      const over = dayUnder(event.clientX, event.clientY);
      if (over !== drag.over) { drag.over?.classList.remove('is-drop'); over?.classList.add('is-drop'); drag.over = over; }
    }
    async function onPointerUp(event){
      if (!drag || event.pointerId !== drag.id) return;
      const current = drag; drag = null;
      if (!current.moving) return;
      current.ghost?.remove(); current.chip.classList.remove('is-dragging'); current.over?.classList.remove('is-drop');
      // A drag is not a click. The browser sends a click after the drop only when it lands where it started, so the
      // guard lives for this task only and never eats a later, real click.
      const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
      host.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => host.removeEventListener('click', swallow, { capture: true }), 0);
      const item = current.item, target = current.over?.dataset.schDay;
      if (!item?.action || !target || target === dayKey(Date.parse(item.start_at))) return;
      const at = new Date(Date.parse(item.start_at));
      const [y, m, d] = target.split('-').map(Number);
      const moved = new Date(y, m - 1, d, at.getHours(), at.getMinutes());
      if (moved.getTime() <= Date.now()) { ui()?.toast?.(L('ov_sch_future', 'Choose a time in the future.'), false); return; }
      const previous = item.start_at;
      item.start_at = moved.toISOString(); render();
      try {
        await request(`${base(ctx.orgId)}/${encodeURIComponent(item.action.id)}`, { method: 'PATCH', body: { start_at: moved.toISOString(), ...(item.recurring ? { event_id: item.event_id } : {}), expected_revision: item.action.revision } });
        await load({ force: true });
      } catch (error) { item.start_at = previous; render(); ui()?.toast?.(failure(error, L), false); }
    }
    function onPointerCancel(){ if (drag?.moving) { drag.ghost?.remove(); drag.chip.classList.remove('is-dragging'); drag.over?.classList.remove('is-drop'); } drag = null; }

    // ---- Paging: buttons, a swipe, a sideways scroll --------------------------------------------------------------
    let swipe = null, wheel = 0, wheelAt = 0;
    function onSwipeStart(event){
      if (!isWeek() || event.pointerType !== 'touch' || event.target.closest?.('[data-sch-drag]')) return;
      swipe = { x: event.clientX, y: event.clientY, id: event.pointerId };
    }
    function onSwipeEnd(event){
      if (!swipe || event.pointerId !== swipe.id) return;
      const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y; swipe = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) page(dx < 0 ? 1 : -1);
    }
    function onWheel(event){
      if (!isWeek() || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      const now = Date.now();
      if (now - wheelAt > 400) wheel = 0;
      wheelAt = now; wheel += event.deltaX;
      if (Math.abs(wheel) > 80) { page(wheel > 0 ? 1 : -1); wheel = 0; wheelAt = now + 500; }
    }

    function onClick(event){
      const target = event.target.closest('[data-sch-repeating],[data-sch-item],[data-sch-retry],[data-sch-week],[data-sch-pick],[data-sch-more],[data-sch-place],[data-sch-day]');
      if (!target || !(host.contains(target) || head.contains(target))) return;
      if (target.dataset.schRepeating !== undefined) return void openPlacement(target, { repeating: true });
      if (target.dataset.schRetry !== undefined) return void load({ force: true });
      if (target.dataset.schWeek !== undefined) return page(Number(target.dataset.schWeek));
      if (target.dataset.schPick !== undefined) {
        const input = target.parentElement?.querySelector('.crm-sch-date-input');
        if (!input) return;
        input.value = dayKey(state.week);
        try { input.showPicker(); } catch (_) { input.focus(); }
        return;
      }
      if (target.dataset.schMore !== undefined) return openDay(target, target.dataset.schMore);
      if (target.dataset.schPlace !== undefined) return void openPlacement(target, { day: target.dataset.schPlace });
      if (target.dataset.schItem !== undefined) { const item = findItem(target.dataset.schItem); if (item) openCard(target, item); return; }
      // A click on the empty part of a day places an action on it.
      if (target.dataset.schDay !== undefined && !target.classList.contains('is-past') && types().length) openPlacement(target.querySelector('.crm-sch-wday-head') || target, { day: target.dataset.schDay });
    }
    function onChange(event){
      const input = event.target.closest?.('.crm-sch-date-input');
      if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return;
      const next = weekOf(fromDayKey(input.value));
      if (next === state.week) return;
      slide = next > state.week ? 'next' : 'prev';
      state.week = next;
      load();
    }
    host.addEventListener('click', onClick);
    head.addEventListener('click', onClick);
    host.addEventListener('change', onChange);
    head.addEventListener('change', onChange);
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', onPointerUp);
    host.addEventListener('pointercancel', onPointerCancel);
    host.addEventListener('pointerdown', onSwipeStart);
    host.addEventListener('pointerup', onSwipeEnd);
    host.addEventListener('wheel', onWheel, { passive: false });

    load();
    const scheduled=e=>{if(e.detail?.orgId===ctx.orgId)void load({force:true});};
    window.addEventListener('fm:social-scheduled',scheduled);
    return {
      update(next){
        const previous = ctx;
        ctx = next || ctx;
        if (text(obj(ctx.view).id) !== state.viewId || previous.style !== ctx.style) return void load();
        // The header row was drawn again: draw from what is loaded (no request).
        if (!head.isConnected) render();
      },
      destroy(){ window.removeEventListener('fm:social-scheduled',scheduled); destroyed = true; drag?.ghost?.remove(); head.remove(); host.innerHTML = ''; }
    };
  }

  overview.registerWidget('schedule', {
    title: T('ov_w_schedule', 'Schedule'), icon: 'fa-calendar-days',
    styles: [{ id: 'week', label: T('ov_style_week', 'Week') }, { id: 'agenda', label: T('ov_style_agenda', 'Agenda') }],
    defaultStyle: 'week',
    mount
  });
})();
