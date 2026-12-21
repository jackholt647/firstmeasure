/*
 * The availability editor: weekly hours and time off for one target (a person, group, outside company, role, group
 * type, company type, department, branch or everyone). Mounted in People's windows (the `availability` slot), in the
 * Availability window People's lists open for any target, and in the scheduling day view.
 *
 *   FirstMateAvailability.mountEditor(host, { orgId, target: { kind, id }, name, readOnly, date? }) -> { refresh(), destroy() }
 *   FirstMateAvailability.openWindow({ orgId, target?, date?, opener? })   pick any target, then edit it
 *   FirstMateAvailability.blockForm(host, { orgId, target, date?, onDone })  the add-time-off form alone
 *   FirstMateAvailability.targets(orgId) -> Promise<[{ kind, id, name, group }]>   everything a target can be
 *
 * Every change saves itself. The layout follows the space it is given (container queries).
 */
(function () {
  'use strict';
  const A = window.FirstMateAvailability;
  if (!A || A.mountEditor) return;
  const T = A.T;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const can = () => { try { return window.Portal?.util?.hasPerm?.('manage_schedule') === true; } catch (_) { return false; } };
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return dateKey(new Date(y, m - 1, d + n)); };
  const today = () => dateKey(new Date());
  const WEEK = [1, 2, 3, 4, 5, 6, 0];
  const dayName = (n, style = 'short') => new Intl.DateTimeFormat(undefined, { weekday: style }).format(new Date(2027, 0, 3 + n));
  const fmtDate = (key, opts = { month: 'short', day: 'numeric' }) => { const [y, m, d] = key.split('-').map(Number); return new Intl.DateTimeFormat(undefined, { ...opts, ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}) }).format(new Date(y, m - 1, d)); };
  const fmtClock = (hhmm) => { if (hhmm === '24:00') hhmm = '00:00'; const [h, m] = hhmm.split(':').map(Number); return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: m ? '2-digit' : undefined }).format(new Date(2027, 0, 1, h, m)); };
  const fmtInstant = (iso) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const wholeDay = (ranges) => ranges.length === 1 && ranges[0].start === '00:00' && ['24:00', '00:00'].includes(ranges[0].end);
  const sameTarget = (a, b) => a && b && a.kind === b.kind && a.id === b.id;
  const KIND_ICON = { organization: 'fa-building', branch: 'fa-code-branch', department: 'fa-sitemap', role: 'fa-id-badge', group_type: 'fa-layer-group', company_type: 'fa-tags', assignee: 'fa-user' };
  const CATEGORY_ICON = { day_off: 'fa-mug-hot', holiday: 'fa-star', hold: 'fa-hand', vacation: 'fa-umbrella-beach', time_off: 'fa-calendar-xmark', sick: 'fa-briefcase-medical' };
  const CATEGORIES = () => [['day_off', T('day_off', 'Day off')], ['vacation', T('vacation', 'Vacation')], ['holiday', T('holiday', 'Holiday')], ['hold', T('hold', 'Hold')]];
  const categoryLabel = (id) => (CATEGORIES().find(([key]) => key === id) || [id, id ? id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : T('time_off', 'Time off')])[1];
  const uid = () => Math.random().toString(36).slice(2, 9);

  function ensureStyles() {
    if (document.getElementById('fm_availability_css')) return;
    const style = document.createElement('style');
    style.id = 'fm_availability_css';
    style.textContent = `
      .fa-av{--av-text:var(--pp-text,#101828);--av-strong:var(--pp-strong,#344054);--av-muted:var(--pp-muted,#667085);--av-faint:var(--pp-faint,#98a2b3);--av-line:var(--pp-line,#e4e7ec);--av-soft:var(--pp-soft,#f8fafc);--av-panel:var(--pp-panel,#fff);--av-accent:var(--pp-accent,var(--primary,#d93025));--av-ok:#067647;--av-ok-bg:#ecfdf3;--av-off:#b42318;--av-off-bg:#fef3f2;
        container-type:inline-size;container-name:fa-av;display:grid;gap:18px;color:var(--av-text);font-size:13px}
      @container fa-av (min-width:700px){.fa-av-cols{grid-template-columns:minmax(300px,1fr) minmax(280px,1fr)}}
      .fa-av-cols{display:grid;gap:18px;align-items:start}
      .fa-av-sec{display:grid;gap:8px;min-width:0}
      .fa-av-head{display:flex;align-items:center;gap:8px;min-height:30px}
      .fa-av-head h3{margin:0;font-size:13px;font-weight:700;color:var(--av-strong);letter-spacing:.01em}
      .fa-av-head .fa-av-grow{flex:1}
      .fa-av-src{display:inline-flex;align-items:center;gap:5px;max-width:100%;height:22px;padding:0 8px;border-radius:999px;background:var(--av-soft);border:1px solid var(--av-line);color:var(--av-muted);font-size:11px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fa-av-src i{font-size:10px}
      .fa-av-icon{display:inline-grid;place-items:center;width:28px;height:28px;flex:none;border:0;border-radius:8px;background:transparent;color:var(--av-muted);cursor:pointer}
      .fa-av-icon:hover{background:var(--av-soft);color:var(--av-text)}
      .fa-av-icon:focus-visible,.fa-av-btn:focus-visible,.fa-av-switch:focus-visible,.fa-av-chip:focus-visible{outline:2px solid var(--av-accent);outline-offset:1px}
      .fa-av-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 11px;border:1px solid var(--av-line);border-radius:8px;background:var(--av-panel);color:var(--av-strong);font:inherit;font-weight:650;cursor:pointer}
      .fa-av-btn:hover{background:var(--av-soft)}
      .fa-av-btn.primary{background:var(--av-accent);border-color:var(--av-accent);color:var(--on-primary,#fff)}
      .fa-av-btn[disabled]{opacity:.55;cursor:default}
      .fa-av-week{display:grid;border:1px solid var(--av-line);border-radius:12px;overflow:hidden;background:var(--av-panel)}
      .fa-av-week.inherited .fa-av-day{background:var(--av-soft)}
      .fa-av-week.inherited .fa-av-range input,.fa-av-week.inherited .fa-av-any{color:var(--av-muted)}
      .fa-av-day{display:grid;grid-template-columns:46px 34px minmax(0,1fr);align-items:center;gap:8px;min-height:40px;padding:4px 10px;border-top:1px solid var(--av-line)}
      .fa-av-day:first-child{border-top:0}
      .fa-av-day>b{font-weight:650;color:var(--av-strong)}
      .fa-av-day.closed>b{color:var(--av-faint)}
      .fa-av-ranges{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0}
      .fa-av-range{display:inline-flex;align-items:center;gap:3px}
      .fa-av-range input{width:auto;min-width:112px;height:28px;padding:0 6px;border:1px solid var(--av-line);border-radius:7px;background:var(--av-panel);color:var(--av-text);font:inherit;font-variant-numeric:tabular-nums}
      .fa-av-range .fa-av-icon{width:22px;height:22px;font-size:11px;opacity:0;transition:opacity .12s}
      .fa-av-day:hover .fa-av-range .fa-av-icon,.fa-av-range .fa-av-icon:focus-visible{opacity:1}
      .fa-av-any{color:var(--av-muted);font-weight:600}
      .fa-av-switch{position:relative;width:30px;height:18px;flex:none;border:0;border-radius:999px;background:#d0d5dd;cursor:pointer;transition:background .15s}
      .fa-av-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .15s}
      .fa-av-switch[aria-checked="true"]{background:var(--av-ok)}
      .fa-av-switch[aria-checked="true"]::after{transform:translateX(12px)}
      .fa-av-switch[disabled]{opacity:.5;cursor:default}
      .fa-av-list{display:grid;gap:6px;margin:0;padding:0;list-style:none}
      .fa-av-item{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:10px;min-height:46px;padding:6px 6px 6px 10px;border:1px solid var(--av-line);border-radius:10px;background:var(--av-panel)}
      .fa-av-item>i{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;background:var(--av-off-bg);color:var(--av-off);font-size:13px}
      .fa-av-item.works>i{background:var(--av-ok-bg);color:var(--av-ok)}
      .fa-av-item strong{display:block;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fa-av-item small{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;color:var(--av-muted);font-size:12px}
      .fa-av-empty{display:grid;place-items:center;gap:6px;min-height:84px;border:1px dashed var(--av-line);border-radius:10px;color:var(--av-faint)}
      .fa-av-empty i{font-size:18px}
      .fa-av-form{display:grid;gap:10px;padding:12px;border:1px solid var(--av-line);border-radius:12px;background:var(--av-soft)}
      .fa-av-form .fa-av-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .fa-av-form label.fa-av-field{display:grid;gap:3px;font-size:11px;font-weight:650;color:var(--av-muted)}
      .fa-av-form input[type=date],.fa-av-form input[type=time],.fa-av-form input[type=datetime-local],.fa-av-form input[type=text],.fa-av-form select{min-width:0;height:30px;padding:0 8px;border:1px solid var(--av-line);border-radius:7px;background:var(--av-panel);color:var(--av-text);font:inherit}
      .fa-av-form input[type=text]{min-width:0;flex:1}
      .fa-av-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--av-line);border-radius:999px;background:var(--av-panel);color:var(--av-strong);font:inherit;font-size:12px;font-weight:650;cursor:pointer}
      .fa-av-chip[aria-pressed="true"]{border-color:var(--av-accent);background:color-mix(in srgb,var(--av-accent) 10%,var(--av-panel));color:var(--av-accent)}
      .fa-av-chip.day{width:34px;justify-content:center;padding:0}
      .fa-av-toggle{display:inline-flex;align-items:center;gap:7px;font-weight:650;color:var(--av-strong);cursor:pointer}
      .fa-av-status{font-size:11px;font-weight:650;color:var(--av-muted)}
      .fa-av-status[data-state=error]{color:var(--av-off)}
      .fa-av-loading{display:grid;place-items:center;min-height:120px;color:var(--av-faint)}
      .fa-av-dialog-back{position:fixed;inset:0;z-index:2147483400;display:grid;place-items:center;padding:24px;background:rgba(16,24,40,.46)}
      .fa-av-dialog{display:grid;grid-template-columns:260px minmax(0,1fr);width:min(1060px,100%);height:min(700px,100%);border-radius:16px;background:var(--pp-panel,#fff);box-shadow:0 32px 80px rgba(16,24,40,.32);overflow:hidden;container-type:inline-size}
      @container (max-width:720px){.fa-av-dialog{grid-template-columns:1fr;grid-template-rows:minmax(140px,38%) 1fr}}
      @media (max-width:760px){.fa-av-dialog-back{padding:0}.fa-av-dialog{height:100%;border-radius:0;grid-template-columns:1fr;grid-template-rows:minmax(140px,38%) 1fr}}
      .fa-av-picker{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--pp-line,#e4e7ec);background:var(--pp-soft,#f8fafc)}
      .fa-av-picker input{margin:14px 12px 8px;height:34px;padding:0 10px;border:1px solid var(--pp-line,#e4e7ec);border-radius:9px;font:inherit}
      .fa-av-picker ul{flex:1;min-height:0;margin:0;padding:0 8px 12px;list-style:none;overflow:auto}
      .fa-av-picker li.group{padding:10px 8px 4px;color:var(--pp-faint,#98a2b3);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
      .fa-av-picker button{display:flex;align-items:center;gap:9px;width:100%;min-height:34px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--pp-text,#101828);font:inherit;text-align:left;cursor:pointer}
      .fa-av-picker button i{width:16px;color:var(--pp-muted,#667085);text-align:center}
      .fa-av-picker button:hover{background:var(--pp-hover,#f2f4f7)}
      .fa-av-picker button[aria-current="true"]{background:var(--pp-panel,#fff);box-shadow:inset 0 0 0 1px var(--pp-line,#e4e7ec);font-weight:650}
      .fa-av-pane{display:flex;flex-direction:column;min-width:0;min-height:0}
      .fa-av-pane>header{display:flex;align-items:center;gap:10px;min-height:58px;padding:0 12px 0 20px;border-bottom:1px solid var(--pp-line,#e4e7ec)}
      .fa-av-pane>header h2{flex:1;margin:0;font-size:16px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fa-av-pane>div{flex:1;min-height:0;padding:18px 20px;overflow:auto}
    `;
    document.head.appendChild(style);
  }

  // ---- Everything a target can be ----
  const targetCache = new Map();
  async function targets(orgId, { force = false } = {}) {
    if (force) targetCache.delete(orgId);
    if (!targetCache.has(orgId)) {
      const read = (provider, exportId) => window.PlatformAPI.publication.read(orgId, { provider, export: exportId, target: { scope: 'organization', organizationId: orgId } })
        .then((response) => { const result = response?.result || response; return result?.status && result.status !== 'ready' ? null : result?.value; }).catch(() => null);
      const pending = Promise.all([read('assignee-directory', 'assignees'), read('assignee-directory', 'types'), read('workforce-departments', 'catalog'), read('organization-branches', 'structure')]).then(([rows, types, catalog, structure]) => {
        const list = [{ kind: 'organization', id: '', name: T('everyone', 'Everyone'), group: '' }];
        const branches = Array.isArray(structure?.branches) ? structure.branches : [];
        if (structure?.multiple) for (const branch of branches) list.push({ kind: 'branch', id: branch.id, name: branch.name || T('main_branch', 'Main branch'), group: T('branches', 'Branches') });
        for (const department of (catalog?.departments || []).filter((row) => row.status !== 'archived')) list.push({ kind: 'department', id: department.id, name: department.label || department.name || department.id, group: T('departments', 'Departments') });
        const roles = new Map();
        for (const row of rows || []) if (row.kind === 'organization_user') (row.type_ids || []).forEach((id, index) => roles.set(id, row.type_names?.[index] || id));
        for (const [id, name] of [...roles].sort((a, b) => a[1].localeCompare(b[1]))) list.push({ kind: 'role', id, name, group: T('roles', 'Roles') });
        for (const type of (types || []).filter((row) => row.status !== 'archived')) list.push({ kind: type.kind === 'resource_group' ? 'group_type' : 'company_type', id: type.id, name: type.name || type.id, group: type.kind === 'resource_group' ? T('group_types', 'Group types') : T('company_types', 'Company types') });
        const people = (rows || []).filter((row) => row.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name));
        for (const row of people.filter((r) => r.kind === 'resource_group')) list.push({ kind: 'assignee', id: row.id, name: row.name, group: T('groups', 'Groups'), icon: 'fa-users' });
        for (const row of people.filter((r) => r.kind === 'organization_connection')) list.push({ kind: 'assignee', id: row.id, name: row.name, group: T('companies', 'Outside companies'), icon: 'fa-building-user' });
        for (const row of people.filter((r) => r.kind === 'organization_user')) list.push({ kind: 'assignee', id: row.id, name: row.name, group: T('people', 'People'), icon: 'fa-user' });
        return list;
      });
      pending.catch(() => targetCache.delete(orgId));
      targetCache.set(orgId, pending);
    }
    return targetCache.get(orgId);
  }
  async function nameOf(orgId, target) {
    if (target.kind === 'organization') return T('everyone', 'Everyone');
    const found = (await targets(orgId).catch(() => [])).find((entry) => sameTarget(entry, target));
    return found?.name || target.id;
  }
  const iconOf = (target) => target.kind === 'assignee' ? (String(target.id).startsWith('resource_group:') ? 'fa-users' : String(target.id).startsWith('organization_connection:') ? 'fa-building-user' : 'fa-user') : KIND_ICON[target.kind] || 'fa-circle';

  // ---- Describing an entry ----
  function whenText(entry) {
    if (entry.kind === 'block') {
      if (entry.all_day) return entry.start_date === entry.end_date ? fmtDate(entry.start_date, { weekday: 'short', month: 'short', day: 'numeric' }) : `${fmtDate(entry.start_date)} – ${fmtDate(entry.end_date)}`;
      return `${fmtInstant(entry.from)} – ${new Date(entry.from).toDateString() === new Date(entry.until).toDateString() ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(entry.until)) : fmtInstant(entry.until)}`;
    }
    if (entry.kind === 'recurring_block') {
      const days = [...entry.days].sort((a, b) => WEEK.indexOf(a) - WEEK.indexOf(b)).map((d) => dayName(d)).join(', ');
      const every = (entry.every_weeks || 1) > 1 ? T('every_n_weeks', 'Every {n} weeks').replace('{n}', entry.every_weeks) : T('every_week', 'Every week');
      const hours = entry.start ? ` · ${fmtClock(entry.start)} – ${fmtClock(entry.end)}` : '';
      return `${every} · ${days}${hours}${entry.ends_on ? ` · ${T('until', 'until')} ${fmtDate(entry.ends_on)}` : ''}`;
    }
    if (entry.kind === 'day_hours') return `${fmtDate(entry.date, { weekday: 'short', month: 'short', day: 'numeric' })} · ${entry.ranges.length ? entry.ranges.map((r) => wholeDay([r]) ? T('all_day', 'All day') : `${fmtClock(r.start)} – ${fmtClock(r.end)}`).join(', ') : T('not_working', 'Not working')}`;
    return '';
  }
  const entryEnds = (entry) => entry.kind === 'block' ? (entry.all_day ? entry.end_date : clean(entry.until).slice(0, 10)) : entry.kind === 'recurring_block' ? (entry.ends_on || '9999-12-31') : entry.kind === 'day_hours' ? entry.date : '9999-12-31';
  const entryStarts = (entry) => entry.kind === 'block' ? (entry.all_day ? entry.start_date : clean(entry.from).slice(0, 10)) : entry.kind === 'recurring_block' ? entry.starts_on : entry.kind === 'day_hours' ? entry.date : '';

  // ---- The add-time-off form ----
  function blockForm(host, { orgId, target, date, onDone, onCancel }) {
    ensureStyles();
    const start = date || today();
    const state = { category: 'day_off', allDay: true, repeat: false, days: [new Date(`${start}T12:00:00`).getDay()], every: 1 };
    const id = uid();
    host.innerHTML = `<form class="fa-av-form" data-av-form>
      <div class="fa-av-row" role="group" aria-label="${esc(T('kind', 'Kind'))}">${CATEGORIES().map(([key, label]) => `<button type="button" class="fa-av-chip" data-cat="${esc(key)}" aria-pressed="${key === state.category}"><i class="fas ${CATEGORY_ICON[key] || 'fa-calendar-xmark'}" aria-hidden="true"></i>${esc(label)}</button>`).join('')}</div>
      <div class="fa-av-row">
        <label class="fa-av-toggle"><button type="button" class="fa-av-switch" role="switch" aria-checked="true" data-all-day aria-labelledby="${id}_ad"></button><span id="${id}_ad">${esc(T('all_day', 'All day'))}</span></label>
        <label class="fa-av-toggle"><button type="button" class="fa-av-switch" role="switch" aria-checked="false" data-repeat aria-labelledby="${id}_rp"></button><span id="${id}_rp">${esc(T('repeats', 'Repeats'))}</span></label>
      </div>
      <div class="fa-av-row" data-when></div>
      <div class="fa-av-row"><input type="text" data-reason maxlength="300" placeholder="${esc(T('reason', 'Reason'))}" aria-label="${esc(T('reason', 'Reason'))}"></div>
      <div class="fa-av-row"><span class="fa-av-status" data-form-status role="status"></span><span style="flex:1"></span><button type="button" class="fa-av-btn" data-cancel>${esc(T('cancel', 'Cancel'))}</button><button type="submit" class="fa-av-btn primary">${esc(T('save', 'Save'))}</button></div>
    </form>`;
    const form = host.querySelector('form');
    const when = form.querySelector('[data-when]');
    const drawWhen = () => {
      const field = (label, html) => `<label class="fa-av-field"><span>${esc(label)}</span>${html}</label>`;
      if (state.repeat) {
        when.innerHTML = `<div class="fa-av-row" role="group" aria-label="${esc(T('days', 'Days'))}">${WEEK.map((d) => `<button type="button" class="fa-av-chip day" data-day="${d}" aria-pressed="${state.days.includes(d)}" aria-label="${esc(dayName(d, 'long'))}">${esc(dayName(d, 'narrow'))}</button>`).join('')}</div>
          ${field(T('every', 'Every'), `<select data-every>${[1, 2, 3, 4].map((n) => `<option value="${n}" ${n === state.every ? 'selected' : ''}>${esc(n === 1 ? T('week', 'week') : T('n_weeks', '{n} weeks').replace('{n}', n))}</option>`).join('')}</select>`)}
          ${state.allDay ? '' : field(T('from_time', 'From'), `<input type="time" data-start value="09:00">`) + field(T('to_time', 'To'), `<input type="time" data-end value="12:00">`)}
          ${field(T('starting', 'Starting'), `<input type="date" data-starts value="${esc(start)}">`)}${field(T('ending', 'Ending'), `<input type="date" data-ends>`)}`;
      } else if (state.allDay) {
        when.innerHTML = field(T('first_day', 'First day'), `<input type="date" data-start-date value="${esc(start)}" required>`) + field(T('last_day', 'Last day'), `<input type="date" data-end-date value="${esc(start)}">`);
      } else {
        when.innerHTML = field(T('from', 'From'), `<input type="datetime-local" data-from value="${esc(start)}T09:00" required>`) + field(T('until', 'Until'), `<input type="datetime-local" data-until value="${esc(start)}T12:00" required>`);
      }
    };
    drawWhen();
    form.addEventListener('click', (event) => {
      const cat = event.target.closest('[data-cat]');
      if (cat) { state.category = cat.dataset.cat; form.querySelectorAll('[data-cat]').forEach((b) => b.setAttribute('aria-pressed', String(b === cat))); }
      const day = event.target.closest('[data-day]');
      if (day) { const d = Number(day.dataset.day); state.days = state.days.includes(d) ? state.days.filter((x) => x !== d) : [...state.days, d]; day.setAttribute('aria-pressed', String(state.days.includes(d))); }
      if (event.target.closest('[data-all-day]')) { state.allDay = !state.allDay; event.target.closest('[data-all-day]').setAttribute('aria-checked', String(state.allDay)); drawWhen(); }
      if (event.target.closest('[data-repeat]')) { state.repeat = !state.repeat; event.target.closest('[data-repeat]').setAttribute('aria-checked', String(state.repeat)); drawWhen(); }
      if (event.target.closest('[data-cancel]')) { host.innerHTML = ''; onCancel?.(); }
    });
    form.addEventListener('change', (event) => { if (event.target.matches('[data-every]')) state.every = Number(event.target.value) || 1; if (event.target.matches('[data-start-date]')) { const end = form.querySelector('[data-end-date]'); if (end && end.value < event.target.value) end.value = event.target.value; } });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const value = (selector) => clean(form.querySelector(selector)?.value);
      const reason = value('[data-reason]');
      const base = { target, category: state.category, ...(reason ? { reason } : { reason: categoryLabel(state.category) }) };
      let entry;
      if (state.repeat) {
        if (!state.days.length) return;
        entry = { ...base, kind: 'recurring_block', days: state.days, starts_on: value('[data-starts]') || start, ...(value('[data-ends]') ? { ends_on: value('[data-ends]') } : {}), ...(state.every > 1 ? { every_weeks: state.every } : {}), ...(state.allDay ? {} : { start: value('[data-start]'), end: value('[data-end]') }) };
      } else if (state.allDay) {
        entry = { ...base, kind: 'block', all_day: true, start_date: value('[data-start-date]'), end_date: value('[data-end-date]') || value('[data-start-date]') };
      } else {
        entry = { ...base, kind: 'block', all_day: false, from: new Date(value('[data-from]')).toISOString(), until: new Date(value('[data-until]')).toISOString() };
      }
      const status = form.querySelector('[data-form-status]');
      status.removeAttribute('data-state'); status.textContent = T('saving', 'Saving…');
      form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try { const saved = await A.save(orgId, entry); host.innerHTML = ''; onDone?.(saved); }
      catch (error) { status.dataset.state = 'error'; status.textContent = error?.message || T('save_failed', 'Availability was not saved.'); form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
    });
    form.querySelector('[data-cat]')?.focus();
    return form;
  }

  // ---- The editor ----
  function mountEditor(host, options) {
    ensureStyles();
    const { orgId } = options;
    const target = { kind: options.target.kind, id: options.target.id || '' };
    const readOnly = options.readOnly === true || !can();
    let destroyed = false;
    let model = null;
    let status = { state: '', text: '' };
    host.innerHTML = `<div class="fa-av" data-availability-editor><div class="fa-av-loading" aria-busy="true"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i></div></div>`;
    const root = host.firstElementChild;

    async function load() {
      const all = await A.entries(orgId, { force: true });
      const own = all.filter((entry) => sameTarget(entry.target, target));
      const ownWeek = own.find((entry) => entry.kind === 'weekly_hours' && (!entry.ends_on || entry.ends_on >= today()) && (!entry.starts_on || entry.starts_on <= today()));
      let inherited = null, inheritedFrom = null, offIds = new Set();
      if (target.kind === 'assignee') {
        const from = new Date(); from.setHours(0, 0, 0, 0);
        const until = new Date(from); until.setDate(until.getDate() + 90);
        const value = await A.effective(orgId, { from: from.toISOString(), until: until.toISOString(), assignees: [target.id] }, { force: true });
        const row = (value.rows || [])[0];
        for (const off of row?.off || []) if (off.entry_id) offIds.add(off.entry_id);
        if (!ownWeek) {
          // The weekly entry that sets this assignee's hours on each upcoming day.
          const weekly = new Map(all.filter((entry) => entry.kind === 'weekly_hours').map((entry) => [entry.id, entry]));
          const source = (row?.hours || []).map((day) => weekly.get(day.entry_id)).find(Boolean);
          if (source) { inherited = source; inheritedFrom = source.target; }
        }
      } else if (!ownWeek && target.kind !== 'organization') {
        const org = all.find((entry) => entry.kind === 'weekly_hours' && entry.target.kind === 'organization');
        if (org) { inherited = org; inheritedFrom = org.target; }
      }
      const reaching = all.filter((entry) => entry.kind !== 'weekly_hours' && (sameTarget(entry.target, target) || offIds.has(entry.id)) && entryEnds(entry) >= today())
        .sort((a, b) => entryStarts(a).localeCompare(entryStarts(b)));
      model = { all, ownWeek, inherited, inheritedFrom, inheritedName: inheritedFrom ? await nameOf(orgId, inheritedFrom) : '', reaching, names: new Map() };
      await Promise.all(reaching.filter((entry) => !sameTarget(entry.target, target)).map(async (entry) => model.names.set(entry.id, await nameOf(orgId, entry.target))));
    }

    const weekDays = () => { const week = model.ownWeek || model.inherited; return week ? WEEK.map((d) => [d, week.days?.[String(d)] || []]) : null; };
    function weekHtml() {
      const days = weekDays();
      const inherited = !model.ownWeek;
      const rows = WEEK.map((d) => {
        const ranges = days ? (days.find(([n]) => n === d)?.[1] || []) : [{ start: '00:00', end: '24:00' }];
        const works = ranges.length > 0;
        const rangeHtml = !works ? '' : wholeDay(ranges) ? `<span class="fa-av-any">${esc(T('all_day', 'All day'))}</span>${readOnly ? '' : `<button type="button" class="fa-av-icon" data-set-hours="${d}" aria-label="${esc(T('set_hours', 'Set hours'))}" title="${esc(T('set_hours', 'Set hours'))}"><i class="fas fa-clock" aria-hidden="true"></i></button>`}`
          : ranges.map((range, index) => `<span class="fa-av-range"><input type="time" data-day="${d}" data-index="${index}" data-edge="start" value="${esc(range.start === '24:00' ? '00:00' : range.start)}" aria-label="${esc(`${dayName(d, 'long')} ${T('start', 'start')}`)}" ${readOnly ? 'disabled' : ''}><span aria-hidden="true">–</span><input type="time" data-day="${d}" data-index="${index}" data-edge="end" value="${esc(range.end === '24:00' ? '00:00' : range.end)}" aria-label="${esc(`${dayName(d, 'long')} ${T('end', 'end')}`)}" ${readOnly ? 'disabled' : ''}>${readOnly ? '' : `<button type="button" class="fa-av-icon" data-remove-range="${d}:${index}" aria-label="${esc(T('remove_hours', 'Remove these hours'))}" title="${esc(T('remove_hours', 'Remove these hours'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</span>`).join('')
            + (readOnly ? '' : `<button type="button" class="fa-av-icon" data-add-range="${d}" aria-label="${esc(T('add_hours', 'Add hours'))}" title="${esc(T('add_hours', 'Add hours'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`);
        return `<div class="fa-av-day ${works ? '' : 'closed'}"><b>${esc(dayName(d))}</b><button type="button" class="fa-av-switch" role="switch" data-works="${d}" aria-checked="${works}" aria-label="${esc(`${dayName(d, 'long')}`)}" ${readOnly ? 'disabled' : ''}></button><div class="fa-av-ranges">${rangeHtml}</div></div>`;
      }).join('');
      const source = inherited && model.inheritedFrom ? `<span class="fa-av-src" title="${esc(model.inheritedName)}"><i class="fas ${iconOf(model.inheritedFrom)}" aria-hidden="true"></i>${esc(model.inheritedName)}</span>` : '';
      const reset = !inherited && !readOnly ? `<button type="button" class="fa-av-icon" data-reset-week aria-label="${esc(T('use_wider_hours', 'Remove these hours'))}" title="${esc(T('use_wider_hours', 'Remove these hours'))}"><i class="fas fa-rotate-left" aria-hidden="true"></i></button>` : '';
      return `<section class="fa-av-sec" aria-labelledby="fa_av_week_${target.kind}"><div class="fa-av-head"><h3 id="fa_av_week_${target.kind}">${esc(T('weekly_hours', 'Weekly hours'))}</h3>${source}<span class="fa-av-grow"></span><span class="fa-av-status" data-state="${esc(status.state)}" role="status">${esc(status.text)}</span>${reset}</div><div class="fa-av-week ${inherited ? 'inherited' : ''}">${rows}</div></section>`;
    }
    function offHtml() {
      const items = model.reaching.map((entry) => {
        const own = sameTarget(entry.target, target);
        const works = entry.kind === 'day_hours' && entry.ranges.length > 0;
        const icon = works ? 'fa-briefcase' : entry.kind === 'recurring_block' ? 'fa-repeat' : CATEGORY_ICON[entry.category] || 'fa-calendar-xmark';
        const title = entry.kind === 'day_hours' ? (works ? T('working', 'Working') : T('not_working', 'Not working')) : (entry.reason || categoryLabel(entry.category));
        const from = own ? '' : `<span class="fa-av-src"><i class="fas ${iconOf(entry.target)}" aria-hidden="true"></i>${esc(model.names.get(entry.id) || '')}</span>`;
        const remove = readOnly ? '' : `<button type="button" class="fa-av-icon" data-remove="${esc(entry.id)}" aria-label="${esc(T('remove', 'Remove'))}" title="${esc(own ? T('remove', 'Remove') : T('remove_for_everyone', 'Remove for everyone it reaches'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>`;
        return `<li class="fa-av-item ${works ? 'works' : ''}" data-entry="${esc(entry.id)}"><i class="fas ${icon}" aria-hidden="true"></i><div><strong>${esc(title)}</strong><small><span>${esc(whenText(entry))}</span>${from}</small></div>${remove}</li>`;
      }).join('');
      return `<section class="fa-av-sec" aria-labelledby="fa_av_off_${target.kind}"><div class="fa-av-head"><h3 id="fa_av_off_${target.kind}">${esc(T('time_off', 'Time off'))}</h3><span class="fa-av-grow"></span>${readOnly ? '' : `<button type="button" class="fa-av-btn" data-add-off><i class="fas fa-plus" aria-hidden="true"></i>${esc(T('add_time_off', 'Time off'))}</button>`}</div><div data-off-form></div>${items ? `<ul class="fa-av-list">${items}</ul>` : `<div class="fa-av-empty"><i class="fas fa-calendar-check" aria-hidden="true"></i></div>`}</section>`;
    }
    function draw() {
      if (destroyed || !model) return;
      const focus = document.activeElement && root.contains(document.activeElement) ? document.activeElement.getAttribute('data-works') || document.activeElement.getAttribute('data-add-range') : null;
      root.innerHTML = `<div class="fa-av-cols">${weekHtml()}${offHtml()}</div>`;
      if (focus) root.querySelector(`[data-works="${focus}"],[data-add-range="${focus}"]`)?.focus();
    }
    function setStatus(state, text) { status = { state, text }; const el = root.querySelector('.fa-av-status[role=status]'); if (el) { el.dataset.state = state; el.textContent = text; } }

    // Weekly hours: an edit makes (or changes) the target's own entry, starting from what it shows now.
    let saving = Promise.resolve();
    function editWeek(change) {
      const current = weekDays();
      const days = Object.fromEntries(WEEK.map((d) => [String(d), current ? JSON.parse(JSON.stringify(current.find(([n]) => n === d)?.[1] || [])) : [{ start: '00:00', end: '24:00' }]]));
      change(days);
      const entry = { kind: 'weekly_hours', target, days, ...(model.ownWeek ? { id: model.ownWeek.id, expected_revision: model.ownWeek.revision } : {}) };
      model.ownWeek = { ...(model.ownWeek || {}), ...entry, revision: model.ownWeek?.revision };
      draw();
      setStatus('', T('saving', 'Saving…'));
      saving = saving.then(async () => {
        try {
          const saved = await A.save(orgId, { ...entry, ...(model.ownWeek?.id ? { id: model.ownWeek.id, expected_revision: model.ownWeek.revision } : {}) });
          model.ownWeek = saved;
          setStatus('saved', T('saved', 'Saved'));
          options.onSaved?.();
        } catch (error) {
          setStatus('error', error?.message || T('save_failed', 'Availability was not saved.'));
          await refresh();
        }
      });
    }
    const firstWorked = () => { const current = weekDays(); const found = current?.find(([, ranges]) => ranges.length && !wholeDay(ranges)); return found ? JSON.parse(JSON.stringify(found[1])) : [{ start: '09:00', end: '17:00' }]; };
    root.addEventListener('click', async (event) => {
      if (readOnly) return;
      const works = event.target.closest('[data-works]');
      if (works) { const d = works.dataset.works; const on = works.getAttribute('aria-checked') !== 'true'; editWeek((days) => { days[d] = on ? firstWorked() : []; }); return; }
      const setHours = event.target.closest('[data-set-hours]');
      if (setHours) { const d = setHours.dataset.setHours; editWeek((days) => { days[d] = firstWorked(); }); return; }
      const add = event.target.closest('[data-add-range]');
      if (add) { const d = add.dataset.addRange; editWeek((days) => { const last = days[d].at(-1); const start = last ? last.end : '09:00'; const [h, m] = start.split(':').map(Number); days[d].push({ start, end: `${pad(Math.min(23, h + 2))}:${pad(m)}` }); }); return; }
      const removeRange = event.target.closest('[data-remove-range]');
      if (removeRange) { const [d, index] = removeRange.dataset.removeRange.split(':'); editWeek((days) => { days[d].splice(Number(index), 1); }); return; }
      if (event.target.closest('[data-reset-week]') && model.ownWeek?.id) {
        setStatus('', T('saving', 'Saving…'));
        try { await A.remove(orgId, model.ownWeek.id); await refresh(); setStatus('saved', T('saved', 'Saved')); } catch (error) { setStatus('error', error?.message || T('save_failed', 'Availability was not saved.')); }
        return;
      }
      if (event.target.closest('[data-add-off]')) {
        const slot = root.querySelector('[data-off-form]');
        if (slot.firstChild) return;
        blockForm(slot, { orgId, target, date: options.date, onDone: () => { refresh(); options.onSaved?.(); } });
        return;
      }
      const remove = event.target.closest('[data-remove]');
      if (remove) {
        remove.disabled = true;
        try { await A.remove(orgId, remove.dataset.remove); await refresh(); options.onSaved?.(); }
        catch (error) { remove.disabled = false; setStatus('error', error?.message || T('save_failed', 'Availability was not saved.')); }
      }
    });
    root.addEventListener('change', (event) => {
      const input = event.target.closest('input[type=time][data-day]');
      if (!input || readOnly) return;
      const { day, index, edge } = input.dataset;
      const value = input.value || (edge === 'end' ? '24:00' : '00:00');
      editWeek((days) => { if (days[day][Number(index)]) days[day][Number(index)][edge] = value; });
    });
    async function refresh() {
      try { await load(); draw(); }
      catch (error) { if (!destroyed) root.innerHTML = `<div class="fa-av-empty" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${esc(error?.message || T('load_failed', 'Availability could not be loaded.'))}</span></div>`; }
    }
    const onChanged = (event) => { if (event.detail?.orgId === orgId && !root.contains(document.activeElement)) refresh(); };
    window.addEventListener('fm:availability:changed', onChanged);
    refresh();
    return { refresh, destroy() { destroyed = true; window.removeEventListener('fm:availability:changed', onChanged); } };
  }

  // ---- A window for any target ----
  function openWindow({ orgId, target = { kind: 'organization', id: '' }, date, opener } = {}) {
    ensureStyles();
    const back = document.createElement('div');
    back.className = 'fa-av-dialog-back';
    back.innerHTML = `<div class="fa-av-dialog" role="dialog" aria-modal="true" aria-label="${esc(T('availability', 'Availability'))}">
      <nav class="fa-av-picker" aria-label="${esc(T('who', 'Who'))}"><input type="search" data-search placeholder="${esc(T('search', 'Search'))}" aria-label="${esc(T('search', 'Search'))}"><ul data-targets></ul></nav>
      <div class="fa-av-pane"><header><i class="fas" data-icon aria-hidden="true"></i><h2 data-title></h2><button type="button" class="fa-av-icon" data-close aria-label="${esc(T('close', 'Close'))}" title="${esc(T('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div data-editor></div></div>
    </div>`;
    document.body.appendChild(back);
    let current = target, editor = null, list = [];
    const ul = back.querySelector('[data-targets]');
    const drawList = () => {
      const query = clean(back.querySelector('[data-search]').value).toLowerCase();
      let group = null;
      ul.innerHTML = list.filter((entry) => !query || entry.name.toLowerCase().includes(query)).map((entry) => {
        const head = entry.group !== group ? (group = entry.group, entry.group ? `<li class="group">${esc(entry.group)}</li>` : '') : '';
        return `${head}<li><button type="button" data-kind="${esc(entry.kind)}" data-id="${esc(entry.id)}" aria-current="${sameTarget(entry, current)}"><i class="fas ${entry.icon || KIND_ICON[entry.kind]}" aria-hidden="true"></i><span>${esc(entry.name)}</span></button></li>`;
      }).join('');
    };
    const select = async (next) => {
      current = next;
      editor?.destroy();
      back.querySelector('[data-title]').textContent = await nameOf(orgId, next);
      back.querySelector('[data-icon]').className = `fas ${iconOf(next)}`;
      editor = mountEditor(back.querySelector('[data-editor]'), { orgId, target: next, date });
      drawList();
    };
    let modalHandle = null;
    const close = () => {
      if (!back.isConnected) return;
      modalHandle?.unregister?.(); modalHandle = null;
      editor?.destroy(); back.remove(); document.removeEventListener('keydown', onKey, true); opener?.focus?.();
    };
    const onKey = (event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); } };
    // On the portal's window stack, Escape closes only the top window (this one over a day window, say).
    modalHandle = window.Portal?.modals?.register?.(back, { id: 'availability-window', closeOnEscape: true, closeOnBackdrop: true, onClose: () => close() }) || null;
    if (!modalHandle) document.addEventListener('keydown', onKey, true);
    back.addEventListener('click', (event) => {
      if (event.target === back || event.target.closest('[data-close]')) return close();
      const button = event.target.closest('[data-kind]');
      if (button) select({ kind: button.dataset.kind, id: button.dataset.id });
    });
    back.querySelector('[data-search]').addEventListener('input', drawList);
    targets(orgId).then((found) => { list = found; drawList(); }).catch(() => {});
    select(target);
    back.querySelector('[data-search]').focus();
    return { close };
  }

  // ---- People's windows: the Availability tab ----
  const SLOT_TARGET = { access_role: 'role', resource_group_kind: 'group_type', organization_connection_type: 'company_type', department: 'department', branch: 'branch' };
  function registerPeopleSlot() {
    const People = window.FirstMatePeople;
    if (!People?.slots?.register || registerPeopleSlot.done) return;
    registerPeopleSlot.done = true;
    People.slots.register('availability', {
      mount(container, context) {
        const entity = context.entity || {};
        const kind = ['organization_user', 'resource_group', 'organization_connection'].includes(entity.kind) ? 'assignee' : SLOT_TARGET[entity.kind];
        if (!kind) return {};
        const editor = mountEditor(container, { orgId: context.orgId, target: { kind, id: kind === 'assignee' ? entity.key : entity.id }, name: entity.name, readOnly: context.readOnly, onSaved: () => context.setStatus?.('', '') });
        return { destroy: () => editor.destroy() };
      }
    });
  }
  registerPeopleSlot();
  if (!registerPeopleSlot.done) window.addEventListener('DOMContentLoaded', registerPeopleSlot, { once: true });

  Object.assign(A, { mountEditor, openWindow, blockForm, targets, nameOf, registerPeopleSlot, describe: whenText, categoryLabel });
})();
