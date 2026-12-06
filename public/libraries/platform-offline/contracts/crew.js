/* public/libraries/platform-offline/contracts/crew.js
 *
 * The crew app offline (docs/architecture/offline.md, "Crew app"): what an assignee needs in the field without a
 * connection, after the app was opened once online on the device.
 *
 * Reads, downloaded ahead (`startup`, for a person today's Today answers for; nothing more for anyone else):
 *   - Today for today and tomorrow (`/crew/me/dashboard?date=`), the time clock and their to-dos;
 *   - the schedule's list of assigned work (`/crew/me/projects?limit=1000`, what Scheduling's crew mode asks);
 *   - for each project with assigned work from yesterday to a week ahead (at most PROJECTS_AHEAD): the project,
 *     its visit (with the event the tile names), materials, to-dos and checklists, as the crew tabs ask for them;
 *     the nearest WINDOWS_AHEAD and today's and tomorrow's also what their project window reads when it opens;
 *   - My timesheets' shifts (the published `payroll.timesheets.me` read, hours and approvals only, no pay).
 *   A kept project (`prefetch`) adds the same crew reads.
 *
 * Queued here:
 *   - a time clock tap (`POST /crew/me/time-clock/actions`: clock in, break start and end, clock out). The page
 *     sends the time it was tapped (`metadata.device_occurred_at`, crew-api.js) and the location it had; the server
 *     records a queued tap at that time (workforce/crew_storage.ts deviceClockTime). Every tap of a person is one
 *     scope (`timeclock:<user>`), in order. A clock-in is a `create`, so one the server refuses (already clocked in
 *     elsewhere) holds the break and clock-out taps behind it until the person looks at it.
 *   - completing or reopening a crew to-do (`/crew/me/todos/:node/complete`, `/crew/projects/:p/todos/:node/complete`).
 *   - a receipt photo from the Receipts tab with how it was paid, its project and note (`POST /v1/payments/.../receipts`
 *     with `reimbursement`), each in its own scope. The only payments route kept (contracts/core.js `allow`): the
 *     upload and its file wait on the device, and the server makes one receipt per key and reads it when it lands.
 *
 * Not queued, and why: visit step actions (they send texts and run the visit workflow on the server), materials
 * (the server prices them), change orders and payments. No payments read is saved: Recent needs a connection.
 */
(function () {
  'use strict';

  const WORKFORCE = '/v1/workforce/organizations/:org';
  const CLOCK = WORKFORCE + '/crew/me/time-clock';
  const DASHBOARD = WORKFORCE + '/crew/me/dashboard';
  const MY_PROJECTS = WORKFORCE + '/crew/me/projects';
  const MY_TODOS = WORKFORCE + '/crew/me/todos';
  const PROJECT = WORKFORCE + '/crew/projects/:project';
  const ACTIONS = ['clock_in', 'break_start', 'break_end', 'clock_out'];
  const PROJECTS_AHEAD = 25;
  // The nearest of them also get what the project window reads when it opens (projects.js), so the job opens
  // without a connection. Kept small: start-up runs every ten minutes for every crew member.
  const WINDOWS_AHEAD = 5;
  const DAY = 24 * 3600 * 1000;

  const enc = encodeURIComponent;
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const obj = (value) => (isObject(value) ? value : {});
  const text = (value) => String(value == null ? '' : value).trim();
  const list = (value) => (Array.isArray(value) ? value : []);
  const base = (org) => '/v1/workforce/organizations/' + enc(org);
  const iso = (ms) => new Date(ms).toISOString();
  /** The device's calendar date (what the crew app asks Today for), `days` from `ms`. */
  const localDate = (ms, days) => {
    const date = new Date(ms);
    date.setDate(date.getDate() + (days || 0));
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  };
  const seconds = (from, to) => {
    const start = Date.parse(text(from)), end = Date.parse(text(to));
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.floor((end - start) / 1000) : 0;
  };

  /** True when the crew app has been used on this device by this person (one of its reads is saved). */
  async function usesCrew(ctx) {
    if (typeof ctx.find !== 'function') return false;
    for (const pattern of ['GET ' + DASHBOARD, 'GET ' + CLOCK, 'GET ' + MY_PROJECTS]) {
      if ((await ctx.find(pattern)).length) return true;
    }
    return false;
  }

  /** The crew reads of one project, as the crew tabs ask for them (crew-api.js). */
  function projectReads(org, project, eventId) {
    const p = base(org) + '/crew/projects/' + enc(project);
    return [p, p + '/visit', ...(text(eventId) ? [p + '/visit?event_id=' + enc(eventId)] : []), p + '/materials', p + '/todos', p + '/checklists'];
  }

  /** Projects with assigned work from yesterday to a week ahead, nearest first, from the schedule's list. */
  function projectsAhead(json, now) {
    const from = localDate(now, -1), to = localDate(now, 7);
    const rows = [];
    for (const row of list(obj(json).projects)) {
      const id = text(obj(row.project).id || row.project_id || row.id);
      if (!id) continue;
      let nearest = '';
      for (const event of list(row.assigned_events)) {
        const start = text(event && (event.start_date || event.start_at || event.date)).slice(0, 10);
        const end = text(event && (event.end_date || event.end_at)).slice(0, 10) || start;
        if (!start || end < from || start > to) continue;
        const day = start < from ? from : start;
        if (!nearest || day < nearest) nearest = day;
      }
      if (nearest) rows.push({ id, nearest });
    }
    return rows.sort((a, b) => (a.nearest < b.nearest ? -1 : a.nearest > b.nearest ? 1 : 0)).slice(0, PROJECTS_AHEAD).map((row) => row.id);
  }

  /** What the project window reads when it opens (projects.js); [] where that contract is not loaded. */
  const windowReads = (org, project) => (typeof FMOffline.projectWindowReads === 'function' ? FMOffline.projectWindowReads(org, project) : []);

  /** Today's tiles: every project the person works that day, with the event the visit tab opens, and its window. */
  function dashboardReads(org) {
    return (json) => list(obj(json).projects).flatMap((tile) => {
      const id = text(tile && (tile.project_id || tile.id));
      return id ? [...projectReads(org, id, text(obj(tile.event).id || obj(tile.schedule).event_id)), ...windowReads(org, id)] : [];
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Time clock
  // -------------------------------------------------------------------------------------------------------------

  /** The person's clock as the device shows it (earlier queued taps applied): `{ active, current_shift, latest_shift, events }`. */
  async function knownClock(ctx) {
    const own = await ctx.saved(base(ctx.org) + '/crew/me/time-clock');
    if (own && isObject(own.time_clock)) return own.time_clock;
    for (const found of await ctx.find('GET ' + DASHBOARD)) if (found.json && isObject(found.json.time_clock)) return found.json.time_clock;
    return { active: false, current_shift: null, latest_shift: null, events: [] };
  }

  const tapTime = (ctx) => {
    const sent = Date.parse(text(obj(obj(ctx.body).metadata).device_occurred_at));
    return iso(Number.isFinite(sent) ? Math.min(sent, ctx.now) : ctx.now);
  };

  /** A shift as `shiftView` (crew_storage.ts) answers it, its counts as of `at`. */
  function counted(shift, at) {
    const live = shift.status === 'active' && shift.active_break_started_at ? seconds(shift.active_break_started_at, at) : 0;
    const elapsed = seconds(shift.clocked_in_at, shift.clocked_out_at || at);
    const breaks = (Number(shift.finished_break_seconds) || 0) + live;
    const out = Object.assign({}, shift, { on_break: !!shift.active_break_started_at && shift.status === 'active', elapsed_seconds: elapsed, break_seconds: breaks, worked_seconds: Math.max(0, elapsed - breaks) });
    delete out.finished_break_seconds;
    return out;
  }

  /** Break time already finished in a shift as the device holds it (its break_seconds count a running break up to when it was read). */
  function finishedBreaks(shift, events) {
    let total = 0, open = '';
    for (const event of list(events).slice().sort((a, b) => (text(a.occurred_at) < text(b.occurred_at) ? -1 : 1))) {
      if (!event || text(event.shift_id) && text(event.shift_id) !== text(shift.id)) continue;
      if (event.action === 'break_start') open = text(event.occurred_at);
      else if (event.action === 'break_end') { total += Number(obj(event.data).break_seconds) || seconds(open, event.occurred_at); open = ''; }
    }
    if (!total && !shift.active_break_started_at) total = Number(shift.break_seconds) || 0;
    return total;
  }

  /** What the clock route answers for this tap (crew_storage.ts performCrewTimeClockAction), worked out on the device. */
  function clockAnswer(ctx, clock) {
    const action = text(ctx.body.action).toLowerCase();
    const at = tapTime(ctx);
    const metadata = Object.assign({}, obj(ctx.body.metadata), { source: 'crew_app', time_source: 'device', queued: true });
    const current = clock.active && isObject(clock.current_shift) ? Object.assign({}, clock.current_shift) : null;
    const event = (name, shiftId, data) => ({ id: 'time_event_' + ctx.id + (name === action ? '' : '_' + name), organization_id: ctx.org, user_id: ctx.user, shift_id: shiftId, action: name, occurred_at: at, data, created_at: at });
    let shift = current, made = null, automatic = null;
    if (action === 'clock_in') {
      shift = { schema_version: 1, id: 'time_shift_' + ctx.id, organization_id: ctx.org, user_id: ctx.user, status: 'active', clocked_in_at: at, clocked_out_at: '', active_break_started_at: '', finished_break_seconds: 0, metadata, revision: 1, created_at: at, updated_at: at, deleted_at: '' };
      made = event('clock_in', shift.id, metadata);
    } else if (current) {
      shift = Object.assign({}, current, { finished_break_seconds: finishedBreaks(current, clock.events), revision: (Number(current.revision) || 1) + 1, updated_at: at });
      if (action === 'break_start') { shift.active_break_started_at = at; made = event('break_start', shift.id, metadata); }
      if (action === 'break_end') {
        const added = seconds(shift.active_break_started_at, at);
        shift.finished_break_seconds += added; shift.active_break_started_at = '';
        made = event('break_end', shift.id, Object.assign({}, metadata, { break_seconds: added }));
      }
      if (action === 'clock_out') {
        if (shift.active_break_started_at) {
          const added = seconds(shift.active_break_started_at, at);
          shift.finished_break_seconds += added; shift.active_break_started_at = '';
          automatic = event('break_end', shift.id, { automatic: true, reason: 'clock_out', break_seconds: added });
        }
        shift.status = 'closed'; shift.clocked_out_at = at;
        made = event('clock_out', shift.id, metadata);
      }
    }
    const active = !!shift && shift.status === 'active';
    const view = shift ? counted(shift, at) : null;
    return {
      ok: true, action, event: made, automatic_break_event: automatic, active,
      current_shift: active ? view : null, shift: view || (clock.latest_shift || null), clocked_out: action === 'clock_out',
      tracking: null,
      // What the reads show afterwards.
      time_clock: { active, current_shift: active ? view : null, latest_shift: view || clock.latest_shift || null, events: (action === 'clock_in' ? [] : list(clock.events)).concat([automatic, made].filter(Boolean)) }
    };
  }

  const CLOCK_LABELS = {
    clock_in: ['sync_crew_clock_in', 'Clocked in'],
    break_start: ['sync_crew_break_start', 'Break started'],
    break_end: ['sync_crew_break_end', 'Break ended'],
    clock_out: ['sync_crew_clock_out', 'Clocked out']
  };

  function explainClock(ctx, answer) {
    if (answer.code === 'time_clock_already_active') return FMOffline.label('fail_crew_clock_active', 'Not recorded: you were already clocked in when this was sent (on another device or by the office). Check your timesheet.', '');
    if (answer.code === 'time_clock_not_active') return FMOffline.label('fail_crew_clock_not_active', 'Not recorded: you were not clocked in when this was sent. Check your timesheet.', '');
    if (answer.code === 'time_clock_break_active') return FMOffline.label('fail_crew_break_active', 'Not recorded: a break was already running when this was sent.', '');
    if (answer.code === 'time_clock_break_not_active') return FMOffline.label('fail_crew_break_not_active', 'Not recorded: no break was running when this was sent.', '');
    if (answer.status === 403) return FMOffline.label('fail_crew_clock_forbidden', 'Not recorded: the time clock is no longer on for you. Ask your office to add this time.', '');
    return null;
  }

  // -------------------------------------------------------------------------------------------------------------
  // To-dos
  // -------------------------------------------------------------------------------------------------------------

  const TODO_LISTS = ['GET ' + MY_TODOS, 'GET ' + PROJECT + '/todos'];
  const todoId = (todo) => text(todo && (todo.id || todo.node_id));
  const withTodo = (json, id, change) => {
    if (!json || !Array.isArray(json.todos) || !json.todos.some((todo) => todoId(todo) === id)) return json;
    return Object.assign({}, json, { todos: json.todos.map((todo) => (todoId(todo) === id ? change(todo) : todo)) });
  };
  async function knownTodo(ctx) {
    for (const pattern of TODO_LISTS) for (const found of await ctx.find(pattern)) {
      const todo = list(found.json && found.json.todos).find((item) => todoId(item) === ctx.params.node);
      if (todo) return todo;
    }
    return null;
  }
  const todoChange = (ctx) => {
    const reopen = obj(ctx.body).completed === false;
    const at = iso(ctx.now);
    return (todo) => Object.assign({}, todo, reopen ? { status: 'ready', completed_at: '' } : { status: 'completed', completed_at: at, completed_by_user_id: ctx.user });
  };

  function todoWrite(id, match) {
    return {
      id,
      match,
      when: async (ctx) => !!(await knownTodo(ctx)),
      kind: 'action',
      scope: (ctx) => 'todo:' + ctx.params.node,
      records: (ctx) => [ctx.params.node],
      label: async (ctx) => {
        const todo = await knownTodo(ctx);
        const reopen = obj(ctx.body).completed === false;
        return FMOffline.label(reopen ? 'sync_crew_todo_reopened' : 'sync_crew_todo_done', reopen ? 'To-do reopened' : 'To-do completed', text(todo && (todo.title || todo.name)));
      },
      respond: async (ctx) => ({ ok: true, todo: todoChange(ctx)(await knownTodo(ctx)) }),
      effects: (ctx) => TODO_LISTS.map((pattern) => ({ match: pattern, apply: (json) => withTodo(json, ctx.params.node, todoChange(ctx)) })),
      explain: (ctx, answer) => (answer.status === 404 || answer.status === 403
        ? FMOffline.label('fail_crew_todo_gone', 'Not saved: this to-do was removed or is no longer assigned to you.', '')
        : null)
    };
  }

  function clockWrite(id, kind, which) {
    return {
        id,
        match: 'POST ' + CLOCK + '/actions',
        when: (ctx) => isObject(ctx.body) && ACTIONS.includes(text(ctx.body.action).toLowerCase()) && which(text(ctx.body.action).toLowerCase()),
        // A clock-in is a create: one the server refuses holds the taps after it, which would land on another shift.
        kind,
        // The time of the tap goes with it, also from a page that did not stamp it.
        prepare: (ctx) => (text(obj(ctx.body.metadata).device_occurred_at) ? undefined : Object.assign({}, ctx.body, { metadata: Object.assign({}, obj(ctx.body.metadata), { device_occurred_at: iso(ctx.now) }) })),
        scope: (ctx) => 'timeclock:' + ctx.user,
        records: (ctx) => ['timeclock_' + ctx.user],
        label: (ctx) => {
          const [key, english] = CLOCK_LABELS[text(ctx.body.action).toLowerCase()];
          let detail = '';
          try { detail = new Date(tapTime(ctx)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch (_) { detail = ''; }
          return FMOffline.label(key, english, detail);
        },
        respond: async (ctx) => {
          const answer = clockAnswer(ctx, await knownClock(ctx));
          const out = Object.assign({}, answer);
          delete out.time_clock;
          return out;
        },
        effects: (ctx) => {
          const after = (json) => {
            const next = obj(ctx.response);
            const clock = { active: !!next.active, current_shift: next.current_shift || null, latest_shift: next.shift || null, events: [] };
            const earlier = obj(json && json.time_clock);
            clock.events = (text(next.action) === 'clock_in' ? [] : list(earlier.events)).concat([next.automatic_break_event, next.event].filter(Boolean));
            return clock;
          };
          return [
            { match: 'GET ' + CLOCK, apply: (json) => (json ? Object.assign({}, json, { time_clock: after(json) }) : json), seed: () => ({ ok: true, time_clock: after(null) }) },
            { match: 'GET ' + DASHBOARD, apply: (json) => (json && isObject(json.time_clock) ? Object.assign({}, json, { time_clock: after(json) }) : json) }
          ];
        },
        explain: explainClock
      };
  }

  /** The Monday `weeks` weeks before the week of `ms`, on the device's calendar (crew/app.js mondayKey). */
  const mondayBefore = (ms, weeks) => {
    const date = new Date(ms);
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7) - 7 * weeks);
    return localDate(date.getTime(), 0);
  };
  const TIMESHEETS_ME = 'payroll.timesheets.me';
  const invokePath = (org) => '/v1/publication/organizations/' + enc(org) + '/actions/invoke';
  /**
   * My timesheets' two reads (crew/app.js mountCrewTimesheets, through payroll-api.js's published request): the
   * shifts of the last three weeks and this one, and the newest shift before them. Same bodies, so the same keys.
   */
  function timesheetReads(org, now) {
    const target = { scope: 'organization', organizationId: org };
    const from = mondayBefore(now, 3);
    const dayBefore = (() => { const parts = from.split('-').map(Number); return localDate(new Date(parts[0], parts[1] - 1, parts[2]).getTime(), -1); })();
    return [
      { url: invokePath(org), body: { action: TIMESHEETS_ME, target, input: { from, through: localDate(now, 0), limit: 500 } } },
      { url: invokePath(org), body: { action: TIMESHEETS_ME, target, input: { through: dayBefore, limit: 1 } } }
    ];
  }

  /**
   * Everything else follows from today's Today (`each`): a person the crew app does not answer for downloads nothing
   * more. Asked at start-up, before any page of this device has read anything, so it cannot wait for a saved read.
   */
  function crewDay(org, now) {
    return [
      base(org) + '/crew/me/time-clock',
      base(org) + '/crew/me/todos',
      // Tomorrow, for an early start without a connection, with each tile's project.
      { url: base(org) + '/crew/me/dashboard?date=' + localDate(now, 1), each: (json) => dashboardReads(org)(json) },
      // The schedule's list (Scheduling's crew mode asks exactly this), with the projects of the week ahead.
      { url: base(org) + '/crew/me/projects?limit=1000', each: (json) => projectsAhead(json, now).flatMap((project, index) => [...projectReads(org, project, ''), ...(index < WINDOWS_AHEAD ? windowReads(org, project) : [])]) },
      ...timesheetReads(org, now)
    ];
  }

  // -------------------------------------------------------------------------------------------------------------
  // Receipt photos (the one write under /v1/payments a device keeps: contracts/core.js `allow`)
  // -------------------------------------------------------------------------------------------------------------

  const RECEIPTS = '/v1/payments/organizations/:org/receipts';
  const parsedField = (value) => { if (isObject(value)) return value; try { return obj(JSON.parse(String(value || ''))); } catch (_) { return {}; } };

  /**
   * A receipt the crew Receipts tab uploads with its details (receipts.js sends `reimbursement` with the file when
   * the upload cannot wait for a connection): one file, the person's own, from that tab. Anything else is not
   * queued and fails offline as before.
   */
  function receiptUpload(ctx) {
    const body = obj(ctx.body);
    const file = body.file;
    if (!isObject(file) || !file.blob || Array.isArray(body.file)) return null;
    if (text(parsedField(body.metadata).source) !== 'crew_receipts_app' || !('reimbursement' in body)) return null;
    const owner = parsedField(body.owner);
    if (text(owner.kind) !== 'organization_user' || text(owner.id) !== text(ctx.user)) return null;
    return { file, owner, details: parsedField(body.reimbursement) };
  }
  /** The id the page knows a waiting receipt by until the server's answer names the real one. */
  const waitingReceiptId = (ctx) => 'receipt_offline_' + text(ctx.id).replace(/^fmo1-/, '');

  const receiptWrite = {
    id: 'crew.receipt.upload',
    match: 'POST ' + RECEIPTS,
    when: (ctx) => !!receiptUpload(ctx),
    kind: 'upload',
    // Each receipt on its own: one the server refuses holds nothing else.
    scope: (ctx) => 'receipt:' + ctx.id,
    records: (ctx) => [waitingReceiptId(ctx)],
    // The photo is kept only with the queued upload; it is not answered as a media file.
    media: () => [],
    label: (ctx) => FMOffline.label('sync_crew_receipt', 'Receipt photo', text(receiptUpload(ctx).file.name)),
    explain: (ctx, answer) => (answer.status === 403
      ? FMOffline.label('fail_crew_receipt_forbidden', 'Not uploaded: receipts are no longer on for you. Ask your office.', '')
      : null),
    respond: (ctx) => {
      const upload = receiptUpload(ctx);
      const at = iso(ctx.now);
      const details = upload.details;
      return {
        ok: true, created: true, queued: true,
        receipt: {
          id: waitingReceiptId(ctx), status: 'waiting_upload', offline_waiting: true, organization_id: ctx.org, owner: upload.owner,
          file: { file_name: text(upload.file.name) || 'receipt', content_type: text(upload.file.type), size_bytes: Number(upload.file.size) || 0 },
          uploaded_at: at, created_at: at,
          reimbursement_request: text(details.funding_source) ? { funding_source: text(details.funding_source), project_id: text(details.project_id), note: text(details.note), status: '' } : {}
        }
      };
    }
  };

  FMOffline.contracts.add({
    id: 'crew',
    startup: [
      {
        url: (ctx) => [base(ctx.org) + '/crew/me/dashboard?date=' + localDate(ctx.now || Date.now(), 0)],
        each: (json, ctx) => [...dashboardReads(ctx.org)(json), ...crewDay(ctx.org, ctx.now || Date.now())]
      }
    ],
    prefetch: [
      async (ctx) => (await usesCrew(ctx) ? projectReads(ctx.org, ctx.project, '') : [])
    ],
    reads: [
      {
        // My timesheets reads the person's own shifts through a published read (payroll.timesheets.me): hours,
        // breaks and approvals, no pay. Only this action is kept; every other payroll action stays online-only.
        id: 'crew.timesheets.me',
        match: 'POST /v1/publication/organizations/:org/actions/invoke',
        when: (ctx) => isObject(ctx.body) && text(ctx.body.action) === TIMESHEETS_ME && !text(ctx.body.idempotencyKey),
        key: (ctx) => ({ action: TIMESHEETS_ME, input: obj(ctx.body.input) })
      }
    ],
    writes: [
      clockWrite('crew.clock.in', 'create', (action) => action === 'clock_in'),
      clockWrite('crew.clock', 'action', (action) => action !== 'clock_in'),
      todoWrite('crew.todo.mine', 'POST ' + MY_TODOS + '/:node/complete'),
      todoWrite('crew.todo.project', 'POST ' + PROJECT + '/todos/:node/complete'),
      receiptWrite
    ]
  });

  // For tests: the pure parts.
  FMOffline.crew = { projectsAhead, projectReads, clockAnswer, localDate, timesheetReads, waitingReceiptId };
})();
