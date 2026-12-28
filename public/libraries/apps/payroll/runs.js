/* public/libraries/apps/payroll/runs.js
 *
 * Pay runs (GP-743): every pay run, coming and past, in one list by date with Today between them, beside the one that is
 * open. A pay run is people down the side, what they earned across the top, and one button for its next step.
 *
 *   Wide     the list is a rail; the run has the rest of the page
 *   Narrow   the list is the screen and a run slides in over it (a phone, the page beside an open assistant)
 *   Tile     a small widget: only the next pay run, its steps and its button
 *
 * A run is one pay date of one schedule. Before it is drafted it is the server's preview of that date (`occurrence`);
 * drafting makes the `batch` that fixes who is in it. Its id here, `<schedule>~<date>`, is the same before and after, so
 * nothing jumps when it is drafted; the route names it core.runKey(run), which becomes the batch's id.
 *
 * A step is drawn as taken at once and put back if the server refuses it (`ahead`). Someone who only approves sees the
 * runs waiting for them (`approvals`) and nothing else of Payroll.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, arr, num, sum, t, esc, tip, money, moneyShort, minus, dateLabel, dateTimeLabel, dayIn, periodLabel, addDays, dayKey, payeeKey, payeeName, kindLabel, runStatus, sectionOf, ui } = core;
  const api = () => window.PayrollAPI;
  const NARROW = 720, PAST_FIRST = 14, PAST_MORE = 30, PAGE = 100;
  /* How far a run is, as a small dial: a quarter filled for each step taken, a tick once paid. Its colour says whether it
     waits for a person; what it means is its tooltip. */
  const MARKS = { none:['none', 0], draft:['warn', 25], pending:['warn', 25], rejected:['danger', 'fa-xmark'], approved:['info', 50], run:['info', 75], partial:['info', 75], bills:['info', 75], paid:['ok', 'fa-check'], void:['none', 'fa-ban'] };
  const markHtml = ({ key, label }) => { const [tone, at] = MARKS[key]; return `<i class="fmp-mark ${tone}${typeof at === 'string' ? ' full' : ''}" aria-hidden="true"${typeof at === 'string' ? '' : ` style="--at:${at}%"`}${tip(label)}>${typeof at === 'string' ? ui.icon(at) : ''}</i>`; };
  /* Runs whose people can still be changed by fixing what is wrong. */
  const OPEN = ['none', 'draft', 'pending', 'rejected', 'approved'];
  const dash = '<span class="fmp-dash">\u2013</span>';

  // ---- Words and guesses -----------------------------------------------------------------------------------

  /** A pay or due date: its year only where it could be mistaken for another. */
  const near = core.dateNear;
  const payDay = (date) => near(date, { weekday:true });
  const list = (names) => { try { return new Intl.ListFormat(core.locale(), { type:'conjunction' }).format(names); } catch (_) { return names.join(', '); } };

  // ---- A step taken before the server has answered ---------------------------------------------------------

  const withItems = (batch, change, more = {}) => ({ ...batch, items:arr(batch.items).map((item) => ({ ...item, ...change(item) })), ...more });
  const approvalOf = (batch) => obj(batch?.approval);
  const GUESS = {
    draft:(run) => ({ id:'', status:'draft', approval:{ status:'draft' }, schedule_id:run.schedule.id, pay_date:run.date, period_start:run.occurrence.period_start, period_end:run.occurrence.period_end, currency:run.currency,
      items:[...arr(run.occurrence.employees), ...arr(run.occurrence.subcontractors)].filter((item) => num(obj(item.accrued).entry_count)).map((item) => ({ id:'', payee:item.payee, status:'draft', net_cents:num(item.accrued.net_cents), subgroup_totals:item.accrued.subgroup_totals, metadata:{ paid_through:item.paid_through, due_date:item.due_date, payment_terms:item.payment_terms } })) }),
    approve:({ batch }) => ({ ...batch, approval:{ ...approvalOf(batch), status:'finalized' } }),
    accept:({ batch }, me) => { const approval = approvalOf(batch), decisions = [...arr(approval.decisions), { user_id:me, decision:'approved' }]; return { ...batch, approval:{ ...approval, decisions, status:arr(approval.requested_approvers).every((person) => decisions.some((entry) => entry.user_id === person.user_id && entry.decision === 'approved')) ? 'approved' : 'pending' } }; },
    reopen:({ batch }) => withItems(batch, () => ({ status:'draft' }), { status:'draft', approval:{ status:'draft' } }),
    void:({ batch }) => ({ ...batch, status:'void' }),
    run:({ batch }) => withItems(batch, (item) => ({ status:item.status === 'paid' ? 'paid' : 'run' }), { status:'run', approval:{ ...approvalOf(batch), status:'finalized' } }),
    paid:({ batch }) => withItems(batch, (item) => ({ status:sectionOf(item) === 'bills' && item.status !== 'paid' ? 'run' : 'paid' }), { status:arr(batch.items).some((item) => sectionOf(item) === 'bills' && item.status !== 'paid') ? 'run' : 'paid', approval:{ ...approvalOf(batch), status:'finalized' } }),
    person:({ batch }, itemId) => { const next = withItems(batch, (item) => (item.id === itemId ? { status:'paid' } : {})); return { ...next, status:next.items.every((item) => item.status === 'paid') ? 'paid' : 'partial', approval:{ ...approvalOf(batch), status:'finalized' } }; }
  };

  function mount(host, ctx){
    const data = ctx.data, today = dayKey(), me = core.meOf();
    const pinned = clean(ctx.params.run_id);
    const inWidget = ctx.params.widget === true;
    /* The dashboard's Next pay run: that run at every size, with its people where they fit. */
    const nextOnly = ctx.params.tile === 'payroll_next_run';
    /* Only what waits for this person: all that someone who only approves has, and what the Approvals widget is about. */
    const approver = !ctx.can('view.runs') || (inWidget && !pinned && clean(ctx.params.view) === 'approvals');
    /* The Past pay runs widget: nothing coming, so nothing that is slow to work out is asked for either. */
    const pastOnly = inWidget && !pinned && !approver && clean(ctx.params.view) === 'history';
    /* The period it was given (a dashboard's), else every one. */
    const dates = pastOnly && clean(ctx.params.from) && clean(ctx.params.through) ? { from:clean(ctx.params.from), through:clean(ctx.params.through) } : null;
    const needs = approver ? ['approvals'] : pastOnly ? ['batches'] : ['dashboard', 'batches'];
    const views = ctx.can('view.review') ? core.view('attention') : null;

    host.innerHTML = `<div class="fmp-stage">
      <nav class="fmp-rail" aria-label="${esc(t('pay_runs', 'Pay runs'))}"><div class="fmp-rail-head" data-rail-head></div><div class="fmp-scroll" data-rail></div></nav>
      <section class="fmp-run" aria-label="${esc(t('pay_run', 'Pay run'))}"><div class="fmp-run-head" data-head></div><div class="fmp-scroll fmp-run-body" data-body><div data-grid></div><div data-foot></div></div></section>
    </div>`;
    const el = (name) => host.querySelector(`[data-${name}]`);
    const stage = host.firstElementChild, rail = stage.children[0], section = stage.children[1];

    let runs = [], selected = '', routed = '', showing = false, person = '', personTab = '', personPanel = null, settling = false, focus = clean(ctx.params.view), sort = { id:'person', dir:'asc' };
    let past = PAST_FIRST, older = [], olderDone = false, olderBusy = false, grid = null, panelDraw = null, dead = false, placed = false, missing = '', refreshing = false;
    const ahead = new Map();      // run id -> { batch, real }: a step taken here that the store does not show yet
    const details = new Map();    // batch id -> { revision, batch }: a run read on its own, for what its reimbursements are

    const narrow = () => host.clientWidth > 0 && host.clientWidth < NARROW;
    const settings = () => obj(obj(data.get('configuration')).settings);
    const approvalOff = () => settings().approval_required === false;
    const loading = () => needs.some((name) => data.loading(name));

    // -- The pay runs --
    const newest = (...batches) => batches.filter(Boolean).sort((a, b) => num(b.revision) - num(a.revision))[0] || null;
    function current(id, stored){
      const step = ahead.get(id);
      if (!step) return stored;
      // An approver keeps what they decided on screen, until they are asked again.
      const askedAt = (batch) => clean(approvalOf(batch).submitted_at);
      const passed = stored && (approver ? askedAt(stored) > askedAt(step.batch) : num(stored.revision) >= num(step.batch.revision));
      if (step.real && passed) { ahead.delete(id); return stored; }
      return step.batch;
    }
    function build(){
      const schedules = new Map([...arr(data.get('schedules')), ...arr(obj(data.get('dashboard')).schedules)].map((schedule) => [clean(schedule.id), schedule]));
      const out = new Map();
      const add = (occurrence, stored) => {
        const schedule = obj(occurrence?.schedule).id ? occurrence.schedule : schedules.get(clean(stored.schedule_id)) || { id:clean(stored.schedule_id), name:clean(stored.schedule_name) };
        const date = clean(occurrence?.pay_date || stored.pay_date), id = `${clean(schedule.id)}~${date}`;
        if (out.has(id)) return;
        const batch = current(id, stored);
        const items = batch ? arr(batch.items) : [...arr(occurrence.employees), ...arr(occurrence.subcontractors)];
        // A date with nothing to pay on it yet, only what is still to be taken off someone, is no pay run.
        if (!batch && !items.some((item) => num(obj(item.accrued).gross_cents) || num(obj(item.accrued).net_cents) || num(obj(item.projected).gross_cents))) return;
        out.set(id, { id, date, schedule, occurrence, batch, status:runStatus(batch), currency:clean(batch?.currency || schedule.currency || 'USD'),
          total:sum(items, (item) => (batch ? item.net_cents : obj(item.accrued).net_cents)), projected:batch ? 0 : num(occurrence.projected_additional_cents),
          apart:clean(batch?.run_type) === 'off_cycle', name:clean(batch?.run_type) === 'off_cycle' ? t('extra_run', 'Extra pay run') : clean(schedule.name) || t('pay_run', 'Pay run'), keys:new Set(items.map((item) => payeeKey(item.payee))) });
      };
      if (approver) {
        for (const run of arr(obj(data.get('approvals')).approvals)) add(null, run);
        for (const [, step] of ahead) add(null, step.batch);
      } else {
        const known = new Map([...older, ...arr(data.get('batches'))].map((batch) => [clean(batch.id), batch]));
        for (const occurrence of arr(obj(data.get('dashboard')).upcoming)) {
          const stored = newest(occurrence.batch, known.get(clean(occurrence.batch?.id)));
          known.delete(clean(stored?.id));
          add(occurrence, stored);
        }
        for (const batch of known.values()) add(null, batch);
      }
      runs = [...out.values()].sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
      if (pastOnly) runs = runs.filter((run) => run.date < today);
      // The server also lists what this person has decided and others have not: only the one just decided stays, while it is open.
      if (approver && !pinned) runs = runs.filter((run) => waitsForMe(run) || (run.id === selected && ahead.has(run.id)));
      if (dates) runs = runs.filter((run) => run.date >= dates.from && run.date <= dates.through);
    }
    // By its id, its schedule and day, or the day alone ("the December 18 run").
    const find = (key) => runs.find((run) => run.id === key || (key && clean(run.batch?.id) === key)) || (/^\d{4}-\d\d-\d\d$/.test(key) && runs.find((run) => run.id.endsWith(`~${key}`))) || null;
    const open = () => find(selected);
    const linesOf = (run) => core.runLines(run).sort((a, b) => payeeName(a.payee).localeCompare(payeeName(b.payee)));
    const waitsForMe = (run) => run.status.key === 'pending' && arr(approvalOf(run.batch).requested_approvers).some((entry) => clean(entry.user_id) === me) && !arr(approvalOf(run.batch).decisions).some((entry) => clean(entry.user_id) === me);
    /** The pay run to start on: the next one not paid. */
    function first(){
      const soonest = [...runs].reverse(), coming = soonest.filter((run) => run.date >= today);
      if (approver || focus === 'approvals') { const waiting = soonest.find(waitsForMe); if (waiting || approver) return waiting || runs[0] || null; }
      if (focus === 'history') return runs.find((run) => run.date < today) || runs[0] || null;
      return coming.find((run) => !['paid', 'void'].includes(run.status.key)) || runs.find((run) => run.date < today) || runs[0] || null;
    }
    /** What is wrong with the people of a run: on the soonest open run each of them is in, once. */
    function problems(run){
      const out = new Map();
      if (!run || !views) return out;
      // An off-cycle run pays only what was chosen for it: what is wrong with someone's pay is settled on their next regular one.
      const open = [...runs].reverse().filter((entry) => OPEN.includes(entry.status.key) && !entry.apart);
      for (const item of arr(obj(data.get('attention')).items)) {
        if (!item.payee) continue;
        const key = payeeKey(item.payee);
        const at = clean(item.run_id) ? runs.find((entry) => clean(entry.batch?.id) === clean(item.run_id)) : open.find((entry) => entry.keys.has(key) && (!clean(item.schedule_id) || clean(item.schedule_id) === clean(entry.schedule.id)));
        if (at?.id === run.id) out.set(key, [...(out.get(key) || []), item]);
      }
      return out;
    }

    // -- What can be done with it --
    /* An extra run pays the earnings chosen for it; one made for a period (an empty choice) takes in what is due in it. */
    const chosen = (run) => !!run?.apart && arr(obj(run.batch?.metadata).chosen_entry_ids || [true]).length > 0;
    /* Every step: its words, what it needs, and what it does (act). */
    const STEP = {
      draft:() => ({ label:t('draft_run', 'Draft pay run'), needs:'runs.draft' }),
      approve:() => ({ label:t('approve', 'Approve'), icon:'fa-check', needs:'runs.approve', tooltip:t('approve_self_tip', 'You approve it as the only approver.') }),
      ask:() => ({ label:t('ask_approval', 'Ask someone to approve'), icon:'fa-user-check', needs:'runs.ask' }),
      accept:() => ({ label:t('approve', 'Approve'), icon:'fa-check', needs:'runs.decide' }),
      reject:() => ({ label:t('reject', 'Reject'), icon:'fa-xmark', needs:'runs.decide' }),
      again:(run) => ({ label:t('work_out_again', 'Work out again'), icon:'fa-rotate', needs:'runs.reopen', tooltip:chosen(run) ? t('work_out_again_chosen_tip', 'Checks the earnings chosen for it again. Nothing else is added.') : t('work_out_again_tip', 'Brings in anything earned or fixed since it was drafted.') }),
      reopen:() => ({ label:t('reopen', 'Reopen'), icon:'fa-rotate-left', needs:'runs.reopen' }),
      fix:() => ({ label:t('reopen_fix', 'Reopen to fix'), icon:'fa-rotate-left', needs:'runs.reopen' }),
      restore:() => ({ label:t('draft_again', 'Draft again'), icon:'fa-rotate-left', needs:'runs.reopen' }),
      void:() => ({ label:t('void', 'Void'), icon:'fa-ban', tone:'danger', needs:'runs.void' }),
      run:() => ({ label:t('mark_submitted', 'Mark submitted'), icon:'fa-file-import', needs:'runs.done', tooltip:t('mark_submitted_tip', 'You submitted it in Gusto, QuickBooks or whatever you run payroll with.') }),
      paid:() => ({ label:t('mark_all_paid', 'Mark all paid'), icon:'fa-circle-check', needs:'runs.done' }),
      payroll:() => ({ label:t('mark_payroll_paid', 'Mark payroll paid'), icon:'fa-circle-check', needs:'runs.done', tooltip:t('mark_payroll_paid_tip', 'Marks everyone paid with payroll as paid. Bills are paid when payables pays them.') }),
      rest:() => ({ label:t('mark_rest_paid', 'Mark the rest paid'), icon:'fa-circle-check', needs:'runs.done' })
    };
    /** { primary, second, more }: the ids of the steps a run has now, only those this person may take. */
    function stepsOf(run, lines){
      const bills = lines.some((line) => line.section === 'bills'), off = approvalOff();
      const paid = bills ? 'payroll' : 'paid';
      const [primary = '', second = '', more = []] = {
        none:[run.total > 0 ? 'draft' : ''],
        draft:off ? ['run', '', [paid, 'ask', 'again', 'void']] : ['approve', '', ['ask', 'again', 'void']],
        pending:waitsForMe(run) ? ['accept', 'reject', ['reopen']] : ['', '', ['reopen']],
        rejected:['fix', '', ['void']],
        approved:['run', '', [paid, 'reopen']],
        run:[paid, '', ['reopen']], partial:['rest'], bills:[], paid:[], void:['restore']
      }[run.status.key] || [];
      const may = (id) => (id && ctx.can(STEP[id](run).needs) ? id : '');
      return { primary:may(primary), second:may(second), more:more.filter(may) };
    }
    /** Marking one person paid: the same rule as marking the run. */
    const payable = (run) => !!run.batch && ctx.can('runs.done') && (['approved', 'run', 'partial', 'bills'].includes(run.status.key) || (run.status.key === 'draft' && approvalOff()));

    /* Takes a step: drawn as taken at once, put back when the server says no. `work` resolves with the run as it is now. */
    let last = Promise.resolve(), next = null;
    async function take(run, guess, work){
      let free; const mine = last; last = new Promise((done) => { free = done; });
      await mine;
      const before = ahead.get(run.id);
      const put = (step) => { if (step) ahead.set(run.id, step); else ahead.delete(run.id); if (!dead) draw(); };
      // Nothing is drawn as taken while another write is going: that one is not joined by a second.
      const done = await ctx.perform(async () => {
        if (guess) put({ batch:guess, real:false });
        try { const batch = await work(); put(batch ? { batch, real:true } : null); return true; }
        catch (error) { put(before); throw error; }
      });
      free();
      if (!dead) draw();
      // The step asked for while this one was being saved, when it is still the one to take.
      const wanted = next, now = open(); next = null;
      if (done && !dead && wanted && now?.id === wanted.run && stepsOf(now, linesOf(now)).primary === wanted.id) act(wanted.id, now, null);
      return done;
    }
    const send = (batchId, action, options) => api().batches.action(ctx.orgId, batchId, action, options).then((result) => result.batch);
    /** The step before is still being done on the server: the next one waits for it (`next`). */
    const taking = (run) => !!ahead.get(run.id) && !ahead.get(run.id).real;
    /* An approved run is made final before anything is marked on it. */
    const final = async (batch) => { if (clean(approvalOf(batch).status) === 'approved') await send(batch.id, 'finalize'); };
    async function markPaid(run, anchor, itemId = ''){
      const values = await ui.form(anchor, { title:itemId ? t('mark_person_paid', 'Mark paid') : t('mark_all_paid', 'Mark all paid'), submitLabel:t('mark_paid', 'Mark paid'), fields:[{ id:'reference', label:t('payment_reference', 'Payment reference (optional)') }] });
      if (!values) return;
      const { batch } = run, reference = clean(values.reference);
      await take(run, itemId ? GUESS.person(run, itemId) : GUESS.paid(run), async () => {
        await final(batch);
        return itemId ? (await api().batches.updateItem(ctx.orgId, batch.id, itemId, { status:'paid', ...(reference ? { payment_reference:reference } : {}) })).batch : send(batch.id, 'paid', { payment_reference:reference });
      });
    }
    async function act(id, run, anchor){
      const { batch } = run;
      if (id === 'draft') {
        let unresolved = 0;
        await take(run, GUESS.draft(run), async () => {
          const result = await api().batches.create(ctx.orgId, { schedule_id:run.schedule.id, pay_date:run.date });
          unresolved = num(result.earnings_refresh?.unresolved_count);
          if (ctx.routed && selected === run.id && routed) { routed = clean(result.batch.id); ctx.openRun(routed, { replace:true }); }
          return result.batch;
        });
        if (unresolved) core.toast(t('some_not_worked_out', 'Some earnings could not be worked out'), t('see_attention', '{count} are under Needs attention. They are not paid as zero.', { count:unresolved }), false);
      } else if (id === 'approve') {
        await take(run, GUESS.approve(run), async () => { await send(batch.id, 'submit_approval', { approvers:[{ user_id:me }] }); await send(batch.id, 'approve'); return send(batch.id, 'finalize'); });
      } else if (id === 'ask') {
        // Who can sign in, those with Payroll first; someone without it can be asked, and the button says what they miss.
        const everyone = arr(obj(await data.once('directory')).users).filter((user) => clean(user.id)), known = everyone.some((user) => user.opens_payroll !== undefined);
        const people = known ? everyone.filter((user) => user.opens_payroll !== undefined).sort((a, b) => num(b.opens_payroll) - num(a.opens_payroll)) : everyone;
        const values = await ui.form(anchor, { title:t('ask_approval', 'Ask someone to approve'), submitLabel:t('ask', 'Ask'), choices:{ id:'approvers', label:t('who_approves', 'Who approves'), items:people.map((user) => ({ id:user.id, label:clean(user.name) || user.id, ...(user.opens_payroll === false ? { quiet:true, tooltip:t('approver_no_app', 'Does not have Payroll yet: turn it on in People, App experience') } : {}) })), value:[], min:1 } });
        if (values) await take(run, { ...batch, approval:{ status:'pending', requested_approvers:values.approvers.map((user_id) => ({ user_id, name:clean(people.find((user) => user.id === user_id)?.name) })), decisions:[] } }, () => send(batch.id, 'submit_approval', { approvers:values.approvers.map((user_id) => ({ user_id })) }));
      } else if (id === 'accept') {
        await take(run, GUESS.accept(run, me), async () => {
          const decided = await api().approvals.decide(ctx.orgId, batch.id, 'approve');
          if (!ctx.can('view.runs')) return decided;
          const fresh = (await api().batches.get(ctx.orgId, batch.id)).batch;
          return clean(approvalOf(fresh).status) === 'approved' && ctx.can('runs.approve') ? send(batch.id, 'finalize') : fresh;
        });
      } else if (id === 'reject') {
        const values = await ui.form(anchor, { title:t('reject_run', 'Reject this pay run'), submitLabel:t('reject', 'Reject'), fields:[{ id:'note', label:t('what_is_wrong', 'What is wrong'), required:true }] });
        if (values) await take(run, { ...batch, approval:{ ...approvalOf(batch), status:'rejected', decisions:[...arr(approvalOf(batch).decisions), { user_id:me, decision:'rejected', note:values.note }] } }, async () => { const decided = await api().approvals.decide(ctx.orgId, batch.id, 'reject', values.note); return !ctx.can('view.runs') ? decided : (await api().batches.get(ctx.orgId, batch.id)).batch; });
      } else if (id === 'again') {
        await take(run, batch, async () => { await api().pay.refreshEarnings(ctx.orgId); return send(batch.id, 'reopen', { note:t('worked_out_again_note', 'Worked out again') }); });
      } else if (id === 'reopen' || id === 'fix') {
        if (await ui.confirm(anchor, { title:chosen(run) ? t('reopen_chosen_confirm', 'Reopen this pay run? The earnings chosen for it are checked again and it needs approving again.') : t('reopen_confirm', 'Reopen this pay run? It is worked out again from current earnings and needs approving again.'), confirmLabel:t('reopen', 'Reopen') })) await take(run, GUESS.reopen(run), () => send(batch.id, 'reopen', { note:t('reopened_note', 'Reopened to fix') }));
      } else if (id === 'restore') {
        await take(run, GUESS.reopen(run), () => send(batch.id, 'reopen'));
      } else if (id === 'void') {
        if (await ui.confirm(anchor, { title:t('void_confirm', 'Void this pay run? Its earnings go back to the next pay run.'), confirmLabel:t('void', 'Void'), tone:'danger' })) await take(run, GUESS.void(run), () => send(batch.id, 'void'));
      } else if (id === 'run') {
        await take(run, GUESS.run(run), async () => { await final(batch); return send(batch.id, 'run'); });
      } else if (id === 'paid' || id === 'payroll' || id === 'rest') await markPaid(run, anchor);
    }

    // -- The list of runs --
    function railRow(run, many){
      const { key, label } = run.status;
      // The heading of an approver's list has said it already.
      const state = ['none', 'paid'].includes(key) || (approver && waitsForMe(run)) ? '' : waitsForMe(run) ? t('waiting_for_you_short', 'Waiting for you') : label;
      // A long schedule name is cut short before the state is.
      const small = [many || run.apart ? `<span>${esc(run.apart ? t('extra', 'Extra') : run.name)}</span>` : '', state ? `<span>${esc(state)}</span>` : ''].join('');
      const amount = run.total || !run.projected ? esc(moneyShort(run.total, run.currency)) : `<span class="fmp-muted"${tip(t('projected_only_tip', 'Projected. Nothing is earned yet.'))}>${esc(moneyShort(run.projected, run.currency))}</span>`;
      const isOpen = run.id === selected && (showing || !narrow());
      return `<button type="button" class="fmp-rail-row${isOpen ? ' selected' : ''}${key === 'void' ? ' void' : ''}" data-key="${esc(run.id)}" data-run="${esc(run.id)}"${isOpen ? ' aria-current="true"' : ''} aria-label="${esc([payDay(run.date), run.name, label, money(run.total, run.currency)].join(', '))}">${markHtml(run.status)}<b>${esc(payDay(run.date))}</b><span class="fmp-rail-sum fmp-num">${amount}</span>${small ? `<small>${small}</small>` : ''}</button>`;
    }
    function drawRail(){
      const listed = approver && narrow() && !showing ? runs.filter(waitsForMe) : runs;
      const coming = listed.filter((run) => run.date >= today), before = listed.filter((run) => run.date < today);
      const many = new Set(runs.map((run) => run.schedule.id)).size > 1;
      const at = before.findIndex((run) => run.id === selected);
      if (at >= past) past = at + 3;
      const failed = data.error(needs[0]);
      let html = '';
      if (loading() && (!runs.length || patient)) html = ui.skeletonRows(9, { parts:1 });
      // On its own the list says why it is empty; beside the run, the run's place does.
      else if (!listed.length) html = narrow() ? nothingHtml() : '';
      else {
        if (failed) html += `<div class="fmp-rail-failed" data-key="failed" role="alert"><span>${esc(needs[0] === 'dashboard' ? t('coming_failed', 'Coming pay runs could not be loaded.') : t('runs_failed', 'Pay runs could not be loaded.'))}</span>${ui.button({ label:t('try_again_short', 'Try again'), tone:'quiet', attrs:'data-act="retry"' })}</div>`;
        else if (needs[0] === 'dashboard' && data.loading('dashboard')) html += `<div data-key="coming">${ui.skeletonRows(2, { parts:1 })}</div>`;
        html += coming.map((run) => railRow(run, many)).join('');
        if (!approver && !pastOnly) html += `<div class="fmp-today" data-key="today"><span>${esc(t('today', 'Today'))}</span></div>`;
        html += before.slice(0, past).map((run) => railRow(run, many)).join('');
        if (before.length > past || (!approver && !olderDone && arr(data.get('batches')).length >= PAGE)) html += `<div class="fmp-rail-more" data-key="more">${ui.button({ label:t('show_older', 'Show older'), tone:'quiet', attrs:'data-act="older"', disabled:olderBusy })}</div>`;
      }
      ui.patch(el('rail'), html, { added:(node) => { if (placed) node.classList.add('fmp-enter'); } });

      const due = pastOnly ? before.filter((run) => (dates || run.date >= addDays(today, -30)) && run.status.key === 'paid') : coming.filter((run) => run.date <= addDays(today, 30)), projected = sum(due, (run) => run.projected);
      const currency = due[0]?.currency || 'USD';
      const sumHtml = (label, tooltip, cents) => `<div class="fmp-rail-due"${tip(tooltip)}><span>${esc(label)}</span><b class="fmp-num">${loading() ? '<span class="fmp-p-wait" aria-hidden="true"></span>' : failed && !data.get(needs[0]) ? dash : esc(money(cents, currency))}</b></div>`;
      const branches = core.branchOptions(data.get('structure'));
      const figure = approver ? `<strong>${esc(t('waiting_for_you', 'Waiting for your approval'))}</strong>`
        : pastOnly ? sumHtml(dates ? t('paid', 'Paid') : t('paid_last_30_days', 'Paid, last 30 days'), dates ? periodLabel(dates.from, dates.through) : t('paid_last_30_tip', 'What the pay runs of the last 30 days came to, once paid.'), sum(due, (run) => run.total))
          : sumHtml(t('next_30_days', 'Next 30 days'), [t('due_30_tip_short', 'What the pay runs of the next 30 days pay, from what is earned so far.'), projected ? t('projected_on_top_of', '{amount} more is projected.', { amount:money(projected, currency) }) : ''].filter(Boolean).join(' '), sum(due.filter((run) => run.status.key !== 'paid' && run.status.key !== 'void'), (run) => run.total));
      const count = inWidget && views && !approver && !pastOnly ? num(obj(data.get('attention')).total) : 0;
      ui.patch(el('rail-head'), `<div class="fmp-rail-top">${figure}${count ? ui.button({ label:t('needs_attention', 'Needs attention'), icon:'fa-triangle-exclamation', tone:'warn', collapse:true, count, attrs:'data-act="attention"' }) : ''}${everywhere().length ? ui.iconButton({ label:t('more', 'More'), icon:refreshing ? 'fa-rotate' : 'fa-ellipsis', attrs:`data-act="more-all" aria-haspopup="menu"${refreshing ? ' aria-busy="true"' : ''}` }) : ''}</div>${branches.length ? ui.select({ name:'branch', value:ctx.branch, options:branches, label:core.branchWords().Branch, attrs:'data-branch' }) : ''}`);
      if (!placed && !loading() && runs.length) { placed = true; reveal(); }
    }
    /** Brings the open run's row into the rail's view. */
    function reveal(){
      const scroller = el('rail'), row = selected && scroller.querySelector(`[data-run="${CSS.escape(selected)}"]`);
      if (!row) return;
      const box = scroller.getBoundingClientRect(), at = row.getBoundingClientRect();
      if (at.top < box.top || at.bottom > box.bottom) scroller.scrollTop += at.top - box.top - box.height / 3;
    }
    async function showOlder(){
      past += PAST_MORE;
      const before = runs.filter((run) => run.date < today);
      draw();
      if (past < before.length || olderDone || olderBusy || arr(data.get('batches')).length < PAGE) return;
      olderBusy = true; draw();
      const next = await Promise.resolve(api().batches.list(ctx.orgId, { ...data.args, through:addDays(runs.at(-1).date, -1), limit:PAGE })).then((result) => arr(result?.batches), () => null);
      olderBusy = false;
      if (next) { older = [...older, ...next]; olderDone = next.length < PAGE; }
      if (!dead) draw();
    }

    // -- The open run --
    /* Why a step is where it is: said on hover, never on the page. */
    function stepTips(run, lines){
      const { key } = run.status, approval = approvalOf(run.batch), off = approvalOff(), entered = clean(run.batch?.run_at);
      const approved = arr(approval.decisions).filter((entry) => entry.decision === 'approved');
      const bills = lines.filter((line) => line.section === 'bills' && line.status !== 'paid');
      const rejected = arr(approval.decisions).find((entry) => entry.decision === 'rejected');
      return {
        draft:run.batch ? t('drafted_on', 'Drafted {when}', { when:dateTimeLabel(run.batch.created_at) }) : t('draft_step_tip', 'Works out everyone\u2019s earnings again and fixes who is in it and what each is paid.'),
        approve:key === 'pending' ? t('step_pending', 'Waiting for {names}.', { names:waitingFor(run) }) : key === 'rejected' ? t('rejected_by', 'Rejected by {name}', { name:nameOf(rejected) }) : ['approved', 'finalized'].includes(clean(approval.status)) && approved.length ? t('approved_by', 'Approved by {names}', { names:list(approved.map(nameOf)) }) : off ? '' : t('approve_step_tip', 'Approve it yourself, or ask someone.'),
        enter:!OPEN.includes(key) && entered ? t('submitted_on', 'Submitted {when}', { when:dateTimeLabel(entered) }) : [t('submit_step_tip', 'Export it, submit it in Gusto, QuickBooks or whatever you run payroll with, then mark it submitted.'), bills.length && OPEN.includes(key) ? t('bills_step_tip', 'People paid through payables become bills.') : ''].filter(Boolean).join(' '),
        paid:key === 'paid' ? t('paid_step_done', 'Paid {date}. A later change comes out as a correction on another pay run.', { date:dateLabel(run.batch.paid_at) }) : key === 'bills' ? t('bills_wait_tip', 'Only bills are left, the last due {date}.', { date:near(bills.map((line) => line.due).sort().pop()) }) : t('paid_step_tip', 'Mark it paid once people are paid.')
      };
    }
    const nameOf = (entry) => clean(entry?.name) || clean(arr(obj(data.get('directory')).users).find((user) => clean(user.id) === clean(entry?.user_id))?.name) || t('someone', 'Someone');
    function waitingFor(run){
      const approval = approvalOf(run.batch), done = new Set(arr(approval.decisions).filter((entry) => entry.decision === 'approved').map((entry) => clean(entry.user_id)));
      return list(arr(approval.requested_approvers).filter((entry) => !done.has(clean(entry.user_id))).map(nameOf)) || t('the_approvers', 'the approvers');
    }
    function headHtml(run, lines){
      const { key, label, tone } = run.status, steps = stepsOf(run, lines), tips = stepTips(run, lines);
      const zone = clean(run.schedule.timezone);
      const from = run.batch?.period_start || run.occurrence?.period_start, through = run.batch?.period_end || run.occurrence?.period_end;
      // A run outside the schedule covers no days of its own; without the schedule's time zone its days are not known.
      const period = !zone || dayIn(from, zone) === dayIn(through, zone) ? '' : periodLabel(from, through, zone);
      const many = new Set(runs.map((entry) => entry.schedule.id)).size > 1;
      const track = key === 'void' ? ui.status({ label, tone }) : ui.steps(core.steps(run.batch, { approvalRequired:!approvalOff() }).map((step) => ({ ...step, tooltip:tips[step.id] })));
      const button = (id, primary) => { const step = STEP[id](run); return ui.button({ ...step, icon:'', tone:primary ? 'primary' : step.tone || '', attrs:`data-do="${id}"` }); };
      const waiting = !steps.primary && key === 'pending' ? ui.status({ label:t('step_waiting_for', 'Waiting for {names}', { names:waitingFor(run) }), tone:'warn' }) : '';
      const act = [steps.second ? button(steps.second, false) : '', steps.primary ? button(steps.primary, true) : '', waiting].join('');
      const rejected = key === 'rejected' ? arr(approvalOf(run.batch).decisions).find((entry) => entry.decision === 'rejected') : null;
      return `<div class="fmp-run-line">${ui.iconButton({ label:t('pay_runs', 'Pay runs'), icon:'fa-chevron-left', attrs:'data-act="back"', tone:'fmp-run-back' })}
        <div class="fmp-run-title"><span class="fmp-run-when"><b>${esc(payDay(run.date))}</b>${period ? `<span${tip(run.occurrence?.cutoff_at ? t('cutoff_until', 'Earnings up to {when}. Later ones are paid on a later pay run.', { when:dateLabel(dayIn(run.occurrence.cutoff_at, zone)) }) : '')}>${esc(t('for_period', 'for {period}', { period }))}</span>` : ''}</span>${many || run.apart ? `<small>${esc(run.name)}</small>` : ''}</div>
        <div class="fmp-run-track"${run.batch ? ` role="button" tabindex="0" data-act="story" aria-haspopup="dialog" aria-label="${esc(t('run_story', '{state}. Who did what', { state:label }))}"` : ''}>${track}</div>
        <div class="fmp-run-total${key === 'void' ? ' void' : ''}${settling && !run.batch ? ' settling' : ''}"${tip(settling && !run.batch ? t('settling_tip', 'Adding what was earned since the last time.') : t('to_pay_tip', 'After payments already made outside a pay run and clawbacks.'))}><b class="fmp-num">${esc(money(run.total, run.currency))}</b>${run.projected ? `<small class="fmp-num"${tip(t('projected_more_tip_short', 'Forecast from work not done yet. Not paid until it is earned.'))}>${esc(t('plus_projected', '+{amount} projected', { amount:moneyShort(run.projected, run.currency) }))}</small>` : ''}</div>
        ${act ? `<div class="fmp-run-act${taking(run) ? ' taking' : ''}"${taking(run) ? ' aria-busy="true"' : ''}>${act}</div>` : ''}
        ${menuItems(run, lines).length ? ui.iconButton({ label:t('more', 'More'), icon:'fa-ellipsis', attrs:'data-act="more" aria-haspopup="menu"', tone:'fmp-run-more' }) : ''}</div>
        ${rejected?.note ? `<div class="fmp-run-note">${ui.icon('fa-quote-left')}<span>${esc(rejected.note)}</span><small>${esc(nameOf(rejected))}</small></div>` : ''}`;
    }

    /* What the reimbursements of a run are for: only a run read on its own carries it. */
    function reimbursementsOf(run, line){
      if (!line.reimbursement || !clean(run.batch?.id) || approver) return '';
      const kept = details.get(run.batch.id);
      if (!kept || kept.revision !== num(run.batch.revision)) {
        details.set(run.batch.id, { revision:num(run.batch.revision), batch:kept?.batch || null });
        Promise.resolve(api().batches.get(ctx.orgId, run.batch.id)).then((result) => { const entry = details.get(run.batch.id); if (entry && result?.batch) { entry.batch = result.batch; if (!dead) draw(); } }).catch(() => {});
      }
      const item = arr(kept?.batch?.items).find((entry) => payeeKey(entry.payee) === line.id);
      return arr(item?.entries).filter((entry) => clean(entry.kind) === 'reimbursement' && num(entry.allocation_cents) > 0).map((entry) => `${clean(entry.description) || t('reimbursement', 'Reimbursement')} ${money(entry.allocation_cents, run.currency)}`).join('\n');
    }
    function stateCell(run, line){
      if (!line.item) return '';
      const name = payeeName(line.payee);
      if (line.status === 'paid') return `<span class="fmp-paid"${tip([t('paid', 'Paid'), line.item.paid_at ? dateLabel(line.item.paid_at) : '', clean(line.item.payment_reference)].filter(Boolean).join(' \u00b7 '))}>${ui.icon('fa-check')}<span class="fmp-sr">${esc(t('paid', 'Paid'))}</span></span>`;
      // A reimbursement in this run was paid in payables after it was drafted: reopened, it is worked out without it.
      if (arr(obj(line.item.metadata).reimbursement_paid_in_payables).length && ctx.can('runs.reopen')) return ui.flag({ label:t('paid_elsewhere', 'Paid elsewhere'), attrs:'data-do="reopen"', tooltip:t('reimbursement_paid_elsewhere_tip', 'Their reimbursement was paid in payables after this pay run was drafted. Reopen the pay run so it is worked out again without it.') });
      const bill = line.section === 'bills' ? arr(data.get('bills')).find((entry) => clean(entry.item_id) === clean(line.item.id)) : null;
      const billed = !bill ? '' : clean(bill.status) === 'partially_paid'
        ? ui.status({ label:t('partly_paid_short', '{paid} paid', { paid:money(bill.paid_cents, bill.currency) }), tone:'warn', tooltip:t('partly_paid_of', '{paid} of {amount} paid', { paid:money(bill.paid_cents, bill.currency), amount:money(bill.amount_cents, bill.currency) }) })
        : ui.status({ label:t('billed', 'Billed'), tone:'info', tooltip:t('billed_tip', 'A bill is waiting in payables. It shows paid here once payables pays it.') });
      return `${billed}${payable(run) && clean(line.item.id) ? `<button type="button" class="fmp-tick" data-item="${esc(line.item.id)}" aria-label="${esc(t('mark_name_paid', 'Mark {name} paid', { name }))}"${tip(line.section === 'bills' ? t('bill_paid_tip', 'You paid this bill yourself. The payment is recorded against the bill in payables, once.') : t('mark_paid', 'Mark paid'))}>${ui.icon('fa-check')}</button>` : ''}`;
    }
    function columns(run, lines, wrong){
      const { currency } = run;
      const cents = (value) => (num(value) ? esc(money(value, currency)) : dash);
      const total = (pick) => (rows) => cents(sum(rows, pick));
      // A figure or its heading is never cut short: a column is as wide as the longest of them, or it is not there.
      const room = (label, value) => ({ min:Math.max(88, Math.ceil(Math.max(label.length * 7.2, money(value, currency).length * 7.9)) + 22) });
      const less = (id, label, tooltip, pick, cell) => ({ id, label, tooltip, type:'money', hideEmpty:true, sortable:true, priority:3, ...room(label, -sum(lines, pick)), value:pick, render:(line) => (num(pick(line)) ? `<span class="fmp-neg"${tip(cell)}>${esc(minus(pick(line), currency))}</span>` : dash), total:(rows) => `<span class="fmp-neg">${esc(minus(sum(rows, pick), currency))}</span>` });
      const order = arr(obj(data.get('vocabulary')).earning_kinds);
      const kinds = [...new Set(lines.flatMap((line) => line.kinds.map(([kind]) => kind)))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
      // One flag for each kind of problem; several of one kind are settled one by one in the person's own panel.
      const flags = (line) => [...new Map((wrong.get(line.id) || []).map((item) => [item.kind, item])).values()];
      const flagHtml = (item, line) => { const { label, ...words } = core.problem(item), same = wrong.get(line.id).filter((other) => other.kind === item.kind).length; return ui.flag({ ...words, label:same > 1 ? `${label} ${same}` : label, attrs:`data-problem="${esc(item.id)}"${same > 1 ? ' data-several' : ''}` }); };
      const howMany = (rows) => { const paid = rows.filter((line) => line.section !== 'bills'); return core.howMany(paid.map((line) => line.payee), rows.length - paid.length); };
      // A bill says where it is beside its tick; everyone else has only the tick.
      const stateWidth = lines.some((line) => line.section === 'bills' && line.status !== 'paid') && !OPEN.includes(run.status.key) ? 132 : 56;
      const declared = [
        { id:'person', label:t('person', 'Person'), lead:true, min:200, width:'minmax(200px,3fr)', sortable:true, value:(line) => payeeName(line.payee), total:(rows) => esc(howMany(rows)),
          render:(line, { card }) => {
            const wrongs = flags(line).slice(0, card ? 2 : 4), html = wrongs.map((item) => flagHtml(item, line)).join('');
            const sub = [line.section !== 'bills' ? '' : line.due ? t('due_on', 'Due {date}', { date:near(line.due) }) : core.termsLabel(line.terms), card ? detail(run, line) : ''].filter(Boolean).join(' \u00b7 ');
            // In an item the flags keep their words: they take the line under the name.
            return `<div class="fmp-lead${wrongs.length > 1 ? ' two' : ''}${wrongs.length > 2 ? ' three' : ''}">${card && html ? ui.person(line.payee, { under:`<span class="fmp-lead-line">${html}${sub ? `<small>${esc(sub)}</small>` : ''}</span>` }) : `${ui.person(line.payee, { sub })}${html}`}</div>`;
          } },
        ...kinds.map((kind) => ({ id:`kind:${kind}`, dynamic:true, label:kindLabel(kind, data.get('vocabulary')), type:'money', sortable:true, priority:4, ...room(kindLabel(kind, data.get('vocabulary')), sum(lines, (line) => line.totals[kind])), value:(line) => num(line.totals[kind]), render:(line) => cents(line.totals[kind]), total:total((line) => line.totals[kind]) })),
        { id:'reimbursed', label:t('reimbursed', 'Reimbursed'), tooltip:t('reimbursed_tip', 'Approved expenses given back, on their own line in every file.'), type:'money', hideEmpty:true, sortable:true, priority:3, ...room(t('reimbursed', 'Reimbursed'), sum(lines, (line) => line.reimbursement)), value:(line) => line.reimbursement, render:(line) => (line.reimbursement ? `<span${tip(reimbursementsOf(run, line))}>${cents(line.reimbursement)}</span>` : dash), total:total((line) => line.reimbursement) },
        less('already_paid', t('already_paid', 'Already paid'), t('already_paid_col_tip', 'Payments recorded as made outside a pay run, taken off so nobody is paid twice.'), (line) => line.offCycle, t('already_paid_tip', 'Paid outside a pay run and taken off here.')),
        less('taken_back', t('taken_back', 'Taken back'), t('taken_back_tip', 'Clawbacks and corrections, limited by the pay schedule\u2019s clawback cap.'), (line) => line.clawback, ''),
        { id:'projected', label:t('projected', 'Projected'), tooltip:t('projected_more_tip_short', 'Forecast from work not done yet. Not paid until it is earned.'), type:'money', hideEmpty:true, sortable:true, priority:8, cls:'fmp-muted', value:(line) => line.projected, render:(line) => cents(line.projected), total:total((line) => line.projected) },
        { id:'to_pay', label:t('to_pay', 'To pay'), tooltip:t('to_pay_tip', 'After payments already made outside a pay run and clawbacks.'), type:'money', main:true, sortable:true, priority:0, ...room(t('to_pay', 'To pay'), run.total), value:(line) => line.net, render:(line) => esc(money(line.net, currency)), total:total((line) => line.net) },
        { id:'state', label:'', hideEmpty:true, inCard:true, priority:1, align:'end', cls:'fmp-state-cell', width:`${stateWidth}px`, min:stateWidth, value:(line) => stateCell(run, line), render:(line) => stateCell(run, line) }
      ];
      return core.columnsFor('run', declared, data.get('views'));
    }
    /* What a row says under the name when there is no room for columns. */
    function detail(run, line){
      const only = line.kinds.length === 1 && !line.reimbursement && !line.offCycle && !line.clawback;
      if (only) return kindLabel(line.kinds[0][0], data.get('vocabulary'));
      return [...line.kinds.map(([kind, cents]) => `${kindLabel(kind, data.get('vocabulary'))} ${moneyShort(cents, run.currency)}`),
        line.reimbursement ? `${t('reimbursed', 'Reimbursed')} ${moneyShort(line.reimbursement, run.currency)}` : '',
        line.offCycle ? `${t('already_paid', 'Already paid')} \u2212\u2060${moneyShort(line.offCycle, run.currency)}` : '',
        line.clawback ? `${t('taken_back', 'Taken back')} \u2212\u2060${moneyShort(line.clawback, run.currency)}` : ''].filter(Boolean).join(' \u00b7 ');
    }
    /** Why there is no pay run to show, and what to do about it. */
    function nothingHtml(){
      const failed = needs.map((name) => data.error(name)).find(Boolean);
      if (failed) return ui.state({ icon:'fa-triangle-exclamation', title:failed, retry:true });
      if (missing) return ui.state({ icon:'fa-magnifying-glass', title:t('run_not_found', 'This pay run could not be found.') });
      if (approver) return ui.state({ icon:'fa-circle-check', title:t('nothing_to_approve', 'Nothing is waiting for your approval.') });
      const nobody = !data.loading('schedules') && !arr(data.get('schedules')).some((schedule) => clean(schedule.status) !== 'archived');
      if (nobody && ctx.can('view.settings')) return ui.state({ icon:'fa-calendar-plus', title:t('no_schedule_yet', 'No pay schedule yet'), action:ui.button({ label:t('add_schedule', 'Add a pay schedule'), icon:'fa-plus', tone:'primary', attrs:'data-act="settings"' }) });
      return ui.state({ icon:'fa-money-check-dollar', title:pastOnly ? t('no_past_runs', 'No past pay runs yet') : t('nobody_to_pay', 'Nobody to pay in the next two months') });
    }
    function drawRun(){
      const run = open();
      section.classList.toggle('empty', !run);
      if (!run) {
        const waiting = loading() || (routed && !missing);
        ui.patch(el('head'), '');
        grid?.destroy(); grid = null;
        el('foot').replaceChildren();
        el('body').classList.toggle('fmp-run-blank', true);
        ui.patch(el('foot'), waiting ? ui.skeletonRows(6, { lead:true, parts:1 }) : nothingHtml());
        return;
      }
      el('body').classList.remove('fmp-run-blank');
      const lines = linesOf(run), wrong = problems(run);
      ui.patch(el('head'), headHtml(run, lines), { added:(node) => { if (node.closest?.('.fmp-run-act')) node.classList.add('fmp-enter'); } });
      const sections = [['employees', t('employees', 'Employees'), ''], ['contractors', t('contractors', 'Contractors'), t('contractors_section_tip', 'Contractors paid with payroll.')], ['bills', t('bills', 'Bills'), t('bills_section_tip_submitted', 'Paid through payables: each becomes a bill when the pay run is submitted.')]]
        .filter(([id]) => lines.some((line) => line.section === id));
      const options = {
        columns:columns(run, lines, wrong), rows:lines, sort,
        groups:sections.length > 1 ? sections.map(([id, label, tooltip]) => ({ id, label, tooltip })) : null, groupOf:sections.length > 1 ? (line) => line.section : null,
        selected:person,
        onOpen:ctx.can('earnings.why') ? (line) => openPerson(line.payee) : null,
        empty:{ icon:'fa-users', title:t('nobody_in_run', 'Nobody is in this pay run yet.') }
      };
      if (!grid) { el('grid').replaceChildren(); grid = window.FirstMateDataGrid.create(el('grid'), { label:t('people', 'People'), rowId:(line) => line.id, rowLabel:(line) => `${payeeName(line.payee)}, ${money(line.net, run.currency)}`, onSort:(next) => { sort = next; }, ...options }); }
      else grid.update(options);
      const hidden = num(run.batch?.branch_view?.hidden_payee_count || run.occurrence?.branch_view?.hidden_payee_count);
      const left = leftOut(run);
      ui.patch(el('foot'), `${left.length ? `<button type="button" class="fmp-run-left" data-key="left" data-act="left" aria-haspopup="dialog">${esc(t('left_out', '{count} left out', { count:left.length }))} \u00b7 <span class="fmp-num">${esc(money(sum(left, (entry) => entry.amount_cents), run.currency))}</span></button>` : ''}${hidden ? `<div class="fmp-run-hidden" data-key="hidden">${esc(t('hidden_people', '{count} people of other {branches} are not shown.', { count:hidden, branches:core.branchWords().branches }))}</div>` : ''}`);
    }

    /** Which part shows: beside each other, or one over the other. */
    function place(){
      const small = narrow(), tile = inWidget && host.clientHeight > 0 && (host.clientHeight < 300 || host.clientWidth < 300) && !approver;
      if (!small && host.clientWidth) showing = true;
      stage.classList.toggle('tile', tile);
      stage.classList.toggle('alone', !!pinned || nextOnly);
      stage.classList.toggle('nothing', approver && !runs.length && !loading());
      stage.classList.toggle('open', showing || tile || !!pinned || nextOnly);
      const over = small && !tile;
      rail.inert = tile || nextOnly || (over && (showing || !!pinned));
      section.inert = over && !showing && !pinned && !nextOnly;
    }
    function draw(){
      build();
      const linked = routed && find(routed);
      if (linked) selected = linked.id;
      else {
        // A coming run nobody could read is not one that is gone: Try again brings it.
        if (routed && !(approver || routed.includes('~') ? loading() || (!approver && data.error('dashboard')) : data.loading('batches'))) seek(routed);
        // Past pay runs are known before the coming ones are worked out.
        const known = focus === 'history' ? !data.loading('batches') : !loading();
        if (known && !routed && !missing && !open()) selected = first()?.id || '';
      }
      place(); drawRail(); drawRun(); panelDraw?.();
      ctx.changed();
      settle();
    }
    /* Coming pay runs count what was earned until now: asked for once the screen is up, and the figures move in place. */
    function settle(){
      if (settling || approver || pastOnly || loading()) return;
      const going = core.freshEarnings(ctx);
      if (!going) return;
      settling = true;
      drawRun();
      going.then(() => data.reload(['dashboard'])).then(() => { settling = false; if (!dead) draw(); });
    }
    /* A linked pay run older than the list: read on its own, once. One that is not there is said, and the link let go. */
    const sought = new Set();
    function seek(key){
      if (sought.has(key)) return;
      sought.add(key);
      const lost = () => {
        if (dead || routed !== key) return;
        routed = '';
        if (pinned) { missing = key; return; }
        showing = false;
        core.toast(approver ? t('run_not_waiting', 'This pay run is not waiting for your approval.') : t('run_not_found', 'This pay run could not be found.'), '', false);
        ctx.openRun('', { replace:true });
      };
      if (key.includes('~') || approver) { lost(); return; }
      Promise.resolve(api().batches.get(ctx.orgId, key)).then((result) => { if (result?.batch) older = [...older, result.batch]; else lost(); }, lost).then(() => { if (!dead) draw(); });
    }

    // -- Going places --
    function swap(){ section.classList.remove('swap'); void section.offsetWidth; section.classList.add('swap'); }
    function choose(id, { route = true } = {}){
      const run = find(id);
      if (!run) return;
      const changed = selected !== run.id;
      selected = run.id; showing = true; missing = '';
      if (ctx.routed) routed = core.runKey(run);
      if (changed) { el('body').scrollTop = 0; if (!narrow()) swap(); }
      draw();
      if (route) ctx.openRun(core.runKey(run));
    }
    function goBack(){
      showing = false; routed = '';
      const from = selected;
      draw();
      ctx.openRun('', { replace:true });
      el('rail').querySelector(`[data-run="${CSS.escape(from)}"]`)?.focus?.({ preventScroll:true });
    }
    function openPerson(payee){ if (ctx.routed) ctx.openPerson(payee); else showPerson(payeeKey(payee), ''); }
    /* The person's panel follows the route: opened by it, and leaves it when closed. */
    function showPerson(key, tab){
      personTab = tab;
      if (key === person && personPanel?.isOpen?.()) { personPanel.show(tab); return; }
      const [type, ...rest] = key.split(':'), id = rest.join(':');
      const known = runs.flatMap((run) => (run.keys.has(key) ? core.runLines(run) : [])).find((line) => line.id === key)?.payee;
      person = key;
      grid?.update({ selected:person });
      ctx.openPersonHere(known || { type, id }, { tab, onClose(){
        // Someone else's panel took its place: `person` is already them.
        if (dead || person !== key) return;
        person = ''; personPanel = null; grid?.update({ selected:'' });
        if (ctx.routed) ctx.openPerson(null, { replace:true });
      } }).then((panel) => { if (person === key) personPanel = panel; });
    }
    const openView = (id) => core.view(id).then((view) => { if (!dead) view.open(ctx, handle.context()); });

    // -- Menus and small panels --
    /* What is about payroll as a whole, not one run. */
    function everywhere(){
      if (approver) return [];
      const waiting = arr(data.get('offCycle')).filter((row) => num(row.waiting_cents) > 0).length, bills = openBills().length + stuckBills().length;
      return [
        ctx.can('offcycle.record') ? { id:'record', label:t('record_payment_short', 'Record a payment'), icon:'fa-hand-holding-dollar', tooltip:t('record_payment_tip', 'You paid someone outside the normal pay run. Record it here and their next pay run takes it off, so nobody is paid twice.') } : null,
        ctx.can('offcycle.record') && arr(data.get('offCycle')).length ? { id:'outside', label:t('paid_outside_runs', 'Paid outside pay runs'), icon:'fa-receipt', hint:waiting ? String(waiting) : '' } : null,
        ctx.can('bills.view') && bills ? { id:'bills', label:t('bills', 'Bills'), icon:'fa-file-invoice-dollar', hint:String(bills) } : null,
        ctx.can('earnings.refresh') ? { id:'refresh', disabled:refreshing, label:t('refresh_earnings', 'Refresh earnings'), icon:'fa-rotate', tooltip:t('refresh_tip', 'Work out everyone\u2019s earnings from their pay rules now. Drafting a pay run does this too.') } : null
      ].filter(Boolean);
    }
    function menuItems(run, lines){
      const more = stepsOf(run, lines).more, disabled = taking(run);
      const steps = more.filter((id) => id !== 'void').map((id) => ({ id, disabled, ...STEP[id](run) }));
      return [...steps,
        run.batch && run.status.key !== 'void' && ctx.can('runs.export') ? { id:'export', label:t('export', 'Export'), icon:'fa-arrow-up-from-bracket' } : null,
        more.includes('void') ? { separator:true } : null, more.includes('void') ? { id:'void', disabled, ...STEP.void() } : null].filter(Boolean);
    }
    async function everywhereAct(id, anchor){
      if (id === 'refresh') {
        if (refreshing) return;
        refreshing = true; draw();
        try { await core.view('attention'); await core.refreshEarnings(ctx); } finally { refreshing = false; if (!dead) draw(); }
      }
      else if (id === 'record') core.recordPayment(ctx, anchor);
      else if (id === 'outside') openOutside();
      else if (id === 'bills') openBillsPanel();
    }
    /** Who did what to a run, and who it waits for. */
    function story(run, anchor){
      const batch = obj(run.batch), approval = approvalOf(batch), asked = arr(approval.requested_approvers), decisions = new Map(arr(approval.decisions).map((entry) => [clean(entry.user_id), entry]));
      const by = (entry) => clean(obj(entry).user_id);
      const row = (icon, tone, title, when, note = '') => `<li class="${tone}"><i aria-hidden="true">${ui.icon(icon)}</i><span><b>${esc(title)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span><time>${esc(when)}</time></li>`;
      const rows = [batch.created_at ? row('fa-file-lines', '', t('story_drafted', 'Drafted'), dateTimeLabel(batch.created_at)) : ''];
      // Approving it yourself is one thing done, not three.
      if (approval.submitted_at && !(asked.length === 1 && by(asked[0]) === by(approval.submitted_by))) rows.push(row('fa-paper-plane', '', t('story_asked', '{name} asked for approval', { name:nameOf(approval.submitted_by) }), dateTimeLabel(approval.submitted_at)));
      for (const entry of asked) {
        const decision = decisions.get(clean(entry.user_id)), no = decision?.decision === 'rejected';
        // Once someone rejected it, nobody else is waited for.
        if (!decision && run.status.key !== 'pending') continue;
        rows.push(row(!decision ? 'fa-clock' : no ? 'fa-xmark' : 'fa-check', !decision ? 'warn' : no ? 'danger' : 'ok', !decision ? t('story_waiting', 'Waiting for {name}', { name:nameOf(entry) }) : no ? t('story_rejected', '{name} rejected it', { name:nameOf(entry) }) : t('story_approved', '{name} approved it', { name:nameOf(entry) }), dateTimeLabel(decision?.decided_at), decision?.note));
      }
      if (approval.finalized_at && !asked.some((entry) => by(entry) === by(approval.finalized_by))) rows.push(row('fa-lock', '', t('story_final', '{name} made it final', { name:nameOf(approval.finalized_by) }), dateTimeLabel(approval.finalized_at)));
      if (batch.run_at) rows.push(row('fa-file-import', 'ok', t('submitted', 'Submitted'), dateTimeLabel(batch.run_at)));
      if (batch.paid_at) rows.push(row('fa-circle-check', 'ok', t('paid', 'Paid'), dateTimeLabel(batch.paid_at)));
      if (run.status.key === 'void') rows.push(row('fa-ban', 'danger', t('voided', 'Voided'), dateTimeLabel(batch.voided_at)));
      ui.pop(anchor, { label:t('run_story_title', 'Who did what'), html:`<ol class="fmp-story">${rows.join('')}</ol>` });
    }
    /* What was chosen for an extra run and is no longer in it, since it was worked out again. */
    const leftOut = (run) => arr(run.batch?.left_out || obj(run.batch?.metadata).left_out);
    const WHY = { taken_back:() => t('left_taken_back', 'Taken back'), paid_outside:() => t('left_paid_outside', 'Paid outside a pay run'), paid_in_payables:() => t('left_paid_in_payables', 'Paid through payables'), in_another_run:() => t('left_in_another_run', 'In another pay run') };
    function showLeftOut(run, anchor){
      const row = (entry) => `<li><span><b>${esc(payeeName(entry.payee))}</b><small>${esc([WHY[entry.reason]?.(), kindLabel(entry.kind, data.get('vocabulary'))].filter(Boolean).join(' \u00b7 '))}</small></span><b class="fmp-num">${esc(money(entry.amount_cents, run.currency))}</b></li>`;
      ui.pop(anchor, { label:t('left_out_title', 'Left out of this pay run'), html:`<ul class="fmp-story plain">${leftOut(run).map(row).join('')}</ul>` });
    }
    /** A side panel with one small grid in it, kept current while it is open. */
    function gridPanel({ id, title, width = 480, actions, options, onClick }){
      ctx.panel({ id, label:title, header:`<strong class="fmp-panel-title">${esc(title)}</strong>`, actions:actions(), width, mount(body, panel){
        body.classList.add('fmp-in-panel');
        const inner = window.FirstMateDataGrid.create(body, { label:title, cardWidth:360, ...options() });
        const redraw = () => { inner.update(options()); panel.actions(actions()); };
        panelDraw = redraw;
        panel.el.addEventListener('click', onClick);
        return { destroy(){ if (panelDraw === redraw) panelDraw = null; inner.destroy(); } };
      } });
    }
    const openBills = () => arr(data.get('bills')).filter((bill) => ['open', 'partially_paid'].includes(clean(bill.status)));
    const stuckBills = () => arr(data.get('bills')).filter((bill) => bill.needs_settlement === true);
    function openBillsPanel(){
      gridPanel({ id:'bills', title:t('bills_waiting', 'Bills waiting to be paid'),
        actions:() => (stuckBills().length && ctx.can('bills.reconcile') ? ui.button({ label:t('update_runs', 'Show payments in pay runs'), icon:'fa-rotate', attrs:'data-reconcile', collapse:true, tooltip:t('update_runs_tip', 'Payables paid these bills, and their pay runs do not show it yet. This marks them paid, once.') }) : ''),
        options:() => ({ cardWidth:420, rows:[...stuckBills(), ...openBills()], empty:{ icon:'fa-circle-check', title:t('no_open_bills', 'Every bill is paid.') }, sort:{ id:'due', dir:'asc' }, columns:[
          { id:'payee', label:t('payee', 'Payee'), lead:true, value:(bill) => payeeName(bill.payee), render:(bill) => ui.person(bill.payee, { sub:[t('run_of', 'Pay run {date}', { date:near(bill.pay_date) }), core.termsLabel(bill.payment_terms)].join(' \u00b7 ') }) },
          { id:'due', label:t('due', 'Due'), inCard:true, min:110, value:(bill) => clean(bill.due_date), render:(bill, { card }) => bill.needs_settlement ? ui.status({ label:t('paid', 'Paid'), tone:'ok' }) : clean(bill.due_date) < today ? ui.status({ label:t('overdue_since', 'Overdue, {date}', { date:near(bill.due_date) }), tone:'danger' }) : `<span class="fmp-muted">${esc(card ? t('due_on', 'Due {date}', { date:near(bill.due_date) }) : near(bill.due_date))}</span>` },
          { id:'amount', label:t('amount', 'Amount'), type:'money', main:true, priority:0, value:(bill) => num(bill.amount_cents), render:(bill) => `<span${tip(num(bill.paid_cents) ? t('partly_paid_of', '{paid} of {amount} paid', { paid:money(bill.paid_cents, bill.currency), amount:money(bill.amount_cents, bill.currency) }) : '')}>${esc(money(num(bill.amount_cents) - (bill.needs_settlement ? 0 : num(bill.paid_cents)), bill.currency))}</span>` }
        ] }),
        onClick(event){ if (event.target.closest('[data-reconcile]')) ctx.perform(() => api().published.invoke(ctx.orgId, 'payroll.bills.reconcile', {})); } });
    }
    function openOutside(){
      const left = (row) => num(row.waiting_cents), removed = new Set();
      gridPanel({ id:'outside', title:t('paid_outside_runs', 'Paid outside pay runs'), width:560,
        actions:() => ui.button({ label:t('record', 'Record'), icon:'fa-plus', attrs:'data-record' }),
        options:() => ({ cardWidth:420, rows:arr(data.get('offCycle')).filter((row) => !removed.has(row.id)).sort((a, b) => (left(b) > 0) - (left(a) > 0) || clean(b.paid_on).localeCompare(clean(a.paid_on))), empty:{ icon:'fa-receipt', title:t('none_outside', 'Nothing has been paid outside a pay run.') }, columns:[
          { id:'payee', label:t('person', 'Person'), lead:true, value:(row) => payeeName(row.payee), render:(row, { card }) => `<span${tip(row.note)}>${ui.person(row.payee, { sub:[kindLabel(row.kind, data.get('vocabulary')), dateLabel(row.paid_on), clean(row.reference), card && left(row) ? `${t('to_take_off', 'To take off')} ${money(left(row), row.currency)}` : ''].filter(Boolean).join(' \u00b7 ') })}</span>` },
          { id:'amount', label:t('amount', 'Amount'), type:'money', main:true, min:84, priority:0, value:(row) => num(row.amount_cents), render:(row) => esc(money(row.amount_cents, row.currency)) },
          { id:'waiting', label:t('to_take_off', 'To take off'), tooltip:t('to_take_off_tip', 'What the next pay runs still take off what they are paid.'), type:'money', inCard:true, min:92, value:left, render:(row, { card }) => (left(row) ? (card ? '' : `<span class="fmp-neg">${esc(minus(left(row), row.currency))}</span>`) : `<span class="fmp-paid"${tip(t('taken_off_all', 'Taken off'))}>${ui.icon('fa-check')}</span>`) },
          { id:'remove', label:'', inCard:true, width:'64px', min:64, align:'end', render:(row) => (row.status === 'waiting' && ctx.can('offcycle.remove') ? ui.iconButton({ label:t('remove_tip', 'Remove a payment recorded by mistake. Only possible before a pay run takes it off.'), icon:'fa-trash-can', attrs:`data-remove="${esc(row.id)}"` }) : '') }
        ] }),
        async onClick(event){
          const record = event.target.closest('[data-record]'), remove = event.target.closest('[data-remove]');
          if (record) core.recordPayment(ctx, record);
          else if (remove && await ui.confirm(remove, { title:t('remove_confirm', 'Remove this payment? It was recorded by mistake and no pay run has taken it off.'), confirmLabel:t('remove', 'Remove'), tone:'danger' })) ctx.perform(async () => { await api().offCycle.remove(ctx.orgId, remove.dataset.remove); removed.add(remove.dataset.remove); panelDraw?.(); });
        } });
    }

    // -- Clicks --
    let pressed = { id:'', at:0 };
    function onClick(event){
      const row = event.target.closest('[data-run]');
      if (row) { choose(row.dataset.run); return; }
      const run = open();
      const problem = event.target.closest('[data-problem]');
      if (problem) { const item = arr(obj(data.get('attention')).items).find((entry) => entry.id === problem.dataset.problem); if (item && 'several' in problem.dataset) openPerson(item.payee); else if (item) core.resolveProblem(ctx, item, problem); return; }
      const item = event.target.closest('[data-item]');
      if (item && run) { markPaid(run, item, item.dataset.item); return; }
      const step = event.target.closest('[data-do]');
      if (step && run) {
        // The next step stands where the last one was: an impatient second press is not a press of it.
        const { id, at } = pressed, now = Date.now();
        pressed = { id:step.dataset.do, at:now };
        if (event.detail && id !== step.dataset.do && now - at < 800) { pressed.id = id; return; }
        // Being paid asks something first; any other step waits here for the one still being saved.
        if (taking(run) && !['paid', 'payroll', 'rest'].includes(step.dataset.do)) { next = { run:run.id, id:step.dataset.do }; step.classList.add('asked'); return; }
        act(step.dataset.do, run, step); return;
      }
      const button = event.target.closest('[data-act]');
      if (!button || button.closest('.fmsp')) return;
      const id = button.dataset.act;
      if (id === 'back') goBack();
      else if (id === 'older') showOlder();
      else if (id === 'retry') data.reload(approver ? needs : [...needs, 'schedules']);
      else if (id === 'story') { if (run) story(run, button); }
      else if (id === 'left') { if (run) showLeftOut(run, button); }
      else if (id === 'attention') openView('attention');
      else if (id === 'settings') core.openSettings(ctx);
      else if (id === 'more-all') ui.menu(button, { align:'end', label:t('more', 'More'), items:everywhere(), onSelect:(entry) => { everywhereAct(entry.id, button); } });
      else if (id === 'more' && run) ui.menu(button, { align:'end', label:t('more', 'More'), items:menuItems(run, linesOf(run)), onSelect:(entry) => { if (entry.id === 'export') openView('export'); else act(entry.id, open(), button); } });
    }
    function onKeydown(event){
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('.fmp-run-track[role="button"]')) { event.preventDefault(); event.target.click(); return; }
      const row = event.target.closest?.('[data-run]');
      if (!row || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const rows = [...rail.querySelectorAll('[data-run]')], next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    }
    const onChange = (event) => { if (event.target.matches?.('[data-branch]')) ctx.setBranch(event.target.value); };
    host.addEventListener('click', onClick); host.addEventListener('keydown', onKeydown); host.addEventListener('change', onChange);

    /* Coming and past pay runs are drawn together, so the list does not move under the pointer. Only when the coming ones
       take long are the past ones shown without them. */
    let patient = true;
    setTimeout(() => { patient = false; if (!dead && loading()) draw(); }, 1200);
    if (pinned) { routed = pinned; showing = true; }
    place();
    const watched = approver ? needs : [...needs, 'schedules', 'configuration', 'vocabulary', 'structure', 'views', 'offCycle', ...(views ? ['attention'] : []), ...(ctx.can('bills.view') ? ['bills'] : [])];
    const watch = data.watch(watched, draw);
    draw();
    let was = '';
    const observer = new ResizeObserver(() => { const now = `${narrow()}|${host.clientHeight < 300}|${host.clientWidth < 300}`; if (now === was) return; was = now; place(); drawRail(); });
    observer.observe(host);

    const handle = {
      show(target = {}){
        const run = clean(target.run), next = clean(target.focus);
        if (run && run !== routed) {
          routed = run; missing = '';
          const known = find(run);
          if (known) choose(known.id, { route:false }); else { showing = true; draw(); }
        } else if (!run && routed) {
          routed = ''; showing = false;
          if (!narrow()) { const start = first(); if (start && start.id !== selected) { selected = start.id; swap(); } }
          draw();
        }
        if (next && next !== focus) {
          focus = next;
          if (next === 'review') openView('attention');
          else if (next === 'exports') openView('export');
          else if (!run && !loading()) { selected = first()?.id || selected; draw(); reveal(); }
        } else if (!next) focus = clean(ctx.params.view);
        const wanted = clean(target.person), tab = clean(target.personTab);
        if (wanted && (wanted !== person || (tab && tab !== personTab))) showPerson(wanted, tab);
        else if (!wanted && person) { const panel = personPanel; person = ''; personPanel = null; grid?.update({ selected:'' }); panel?.close('close'); }
      },
      setActive(on){ watch.pause(!on); },
      context(){
        const run = open();
        if (!run || (narrow() && !showing)) return { suggest:'list', pay_runs_coming:runs.filter((entry) => entry.date >= today).length };
        const wrong = [...problems(run).values()].flat();
        const state = { none:'coming', run:'entered', partial:'entered', void:'voided' }[run.status.key] || run.status.key;
        return { suggest:wrong.length && ['coming', 'draft', 'rejected'].includes(state) ? 'problems' : state, run_id:clean(run.batch?.id), run_key:core.runKey(run), schedule_id:clean(run.schedule.id), pay_date:run.date, schedule:run.name, run_status:run.status.label, to_pay:money(run.total, run.currency), people:run.keys.size, problems:wrong.length, ...(person ? { person } : {}) };
      },
      destroy(){ dead = true; watch.stop(); observer.disconnect(); grid?.destroy(); host.removeEventListener('click', onClick); host.removeEventListener('keydown', onKeydown); host.removeEventListener('change', onChange); }
    };
    return handle;
  }

  core.defineView('runs', { mount });
})();
