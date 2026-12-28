/* public/libraries/apps/payroll/attention.js
 *
 * What payroll has waiting on a person, as one list (GP-743): earnings nobody could work out, forgotten clock-outs,
 * shifts to approve, corrections and back pay to decide on, finished work that earned nothing, money on no pay
 * schedule, and bills paid elsewhere. The header's count opens it beside any screen; on a dashboard it is a widget.
 *
 *   core.resolveProblem(ctx, item, anchor)   settles one item from wherever it is shown (a flag in a pay run): asks at
 *                                            `anchor` what it needs to, or opens where it is fixed
 *
 *   core.view('attention').rows(host, ctx, { payee, setup })   the same items of one person, with the same buttons, for that
 *                                            person's own panel; `setup()` opens how they are paid. Returns { refresh, destroy }
 *
 * An item that is settled folds away; the list closes itself when the last one has. What each item is called, its icon
 * and colour are core.problem(item). The items themselves are the published export `attention` (v1/payroll/attention.ts).
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, arr, num, t, esc, tip, money, minus, payeeKey, dateLabel, timeLabel, hours, ui } = core;
  const api = () => window.PayrollAPI;
  const LEAVE_MS = 260, CLEAR_MS = 1100;

  // ---- What settles each kind ------------------------------------------------------------------------------

  const signed = (cents, currency) => num(cents) < 0 ? minus(cents, currency) : `+${money(cents, currency)}`;
  const change = (item) => `${money(item.before_cents, item.currency)} \u2192 ${money(item.after_cents, item.currency)}`;

  /* A step: what it is called, who may take it, and what it does. `settled()` is called once the server has done it, and
     the item is gone from every screen; `setup()` is there in a person's own panel, which shows how they are paid itself. */
  const STEPS = {
    fix:{ label:() => t('fix', 'Fix'), needs:'earnings.why', run:(ctx, item, anchor, settled, setup) => setup ? setup() : ctx.openPerson(item.payee, { tab:'setup' }) },
    person:{ label:() => t('open', 'Open'), needs:'earnings.why', run:(ctx, item) => ctx.openPerson(item.payee) },
    shifts:{ label:() => t('review_shifts', 'Review'), needs:'timesheets.all', run:(ctx, item) => core.openTimesheets(ctx, item.payee?.id, item.kind === 'end_time' ? { day:item.clocked_in_at || item.at } : { at:item.at }) },
    schedule:{ label:() => t('choose_schedule', 'Choose schedule'), needs:'view.settings', run:(ctx, item, anchor, settled, setup) => setup ? setup() : core.openSettings(ctx) },
    approve:{ label:(item) => num(item.count) > 1 ? t('approve_count', 'Approve {count}', { count:num(item.count) }) : t('approve', 'Approve'), needs:'timesheets.approve', run:(ctx, item, anchor, settled) => ctx.perform(async () => {
      const found = await api().timesheets.list(ctx.orgId, { from:item.from, through:item.through, user_id:item.payee.id, limit:1000 });
      // One whose end time nobody settled is not approved with the rest (the server refuses it too).
      const waiting = arr(found?.timesheets).filter((shift) => clean(shift.user_id) === item.payee.id && clean(shift.status) === 'closed' && !['approved', 'rejected'].includes(clean(shift.approval_status)) && clean(shift.clock_out_review?.status) !== 'open');
      // A few at a time, as Timesheets does.
      for (let at = 0; at < waiting.length; at += 3) await Promise.all(waiting.slice(at, at + 3).map((shift) => api().timesheets.approve(ctx.orgId, shift.id, { expected_revision:num(shift.revision) })));
      settled();
      // Approving posts no pay: their pay rules are asked again (pay-rules.md, Time clock).
      if (ctx.can('timesheets.refresh_pay')) await api().pay.refreshEarnings(ctx.orgId, [{ type:item.payee.type, id:item.payee.id }]).catch(() => null);
    }) },
    accept:{ label:() => t('accept', 'Accept'), needs:'review.accept', tooltip:() => t('accept_tip', 'Counted in their next pay run.'), run:(ctx, item, anchor, settled) => ctx.perform(async () => { await api().ledger.accrueProjection(ctx.orgId, item.ref.id); settled(); }) },
    decline:{ label:() => t('decline', 'Decline'), needs:'review.decline', icon:'fa-xmark', tooltip:() => t('decline_tip', 'Decline: what was already paid stays as it is.'), async run(ctx, item, anchor, settled){
      const values = await ui.form(anchor, { title:t('decline_correction', 'Decline this correction'), submitLabel:t('decline', 'Decline'), fields:[{ id:'note', label:t('note_optional', 'Note (optional)') }] });
      if (values) await ctx.perform(async () => { await api().pay.declineCorrection(ctx.orgId, item.ref.id, values.note); settled(); });
    } },
    record:{ label:() => t('record_paid', 'Record as paid'), needs:'offcycle.record', tooltip:() => t('record_paid_tip', 'You paid it outside a pay run. The next one takes it off, so nobody is paid twice.'), async run(ctx, item, anchor, settled){
      const entry = clean(item.ref?.id) ? await Promise.resolve(api().ledger.get(ctx.orgId, item.ref.id)).then((result) => obj(result?.entry), () => ({})) : {};
      // Left meanwhile: a form does not come up over what is there now.
      if (!anchor.isConnected || anchor.closest('.closing,[inert]')) return;
      if (await core.recordPayment(ctx, anchor, { payee:item.payee, kind:clean(entry.kind), cents:item.amount_cents, entry_id:clean(item.ref?.id) }) === 'settled') settled();
    } },
    refresh:{ label:() => t('work_out_again', 'Work out again'), needs:'earnings.refresh', run:(ctx, item) => refreshEarnings(ctx, item.payee) },
    settle:{ label:() => t('show_as_paid', 'Show as paid'), needs:'bills.reconcile', tooltip:() => t('update_runs_tip', 'Payables paid these bills, and their pay runs do not show it yet. This marks them paid, once.'), run:(ctx, item, anchor, settled) => ctx.perform(async () => { await api().published.invoke(ctx.orgId, 'payroll.bills.reconcile', {}); settled(); }) }
  };
  const count = (item, one, many, key) => num(item.count) === 1 ? t(`${key}_one`, one) : t(`${key}_many`, many, { count:num(item.count) });
  /* Each kind: its heading, what the line under the person says, and its steps: one alone is what a flag does; of several
     the first is the usual one, and a flag asks which, with `figure` where there is no amount. */
  // The heading, or in the person's own panel the line's title, already says what it is: a line says only what that does not.
  const withoutLabel = (item) => { const title = clean(item.title), label = `${core.problem({ kind:'held' }).label}:`; return title.startsWith(label) ? title.slice(label.length).trim() : title; };
  const KINDS = {
    unresolved:{ title:() => t('attention_unresolved', 'Could not be worked out'), tooltip:() => t('attention_unresolved_tip', 'A pay rule is missing something, so this pay is in no pay run yet. It is never paid as zero.'), steps:['fix'], line:(item) => clean(item.reason) || clean(item.title) },
    end_time:{ title:() => t('attention_end_time', 'Forgot to clock out'), steps:['shifts'], line:(item) => { const day = dateLabel(core.dayIn(item.clocked_in_at || item.at, item.time_zone), { weekday:true }); return clean(item.claimed_out_at) ? t('says_stopped', '{day}, says {time}', { day, time:timeLabel(item.claimed_out_at, item.time_zone) }) : day; } },
    shifts:{ title:() => t('attention_shifts', 'Shifts to approve'), tooltip:() => t('attention_shifts_tip', 'Hours are paid once they are approved.'), steps:['approve', 'shifts'], figure:(item) => (num(item.worked_seconds) ? hours(item.worked_seconds) : ''), ownLine:(item) => (num(item.worked_seconds) ? hours(item.worked_seconds) : ''), line:(item) => [count(item, '1 shift', '{count} shifts', 'shift_count'), num(item.worked_seconds) ? hours(item.worked_seconds) : ''].filter(Boolean).join(' \u00b7 ') },
    held:{ title:() => t('attention_held', 'Corrections'), tooltip:() => t('attention_held_tip', 'A rule now works out a different amount for something already in a pay run.'), steps:['accept', 'decline'], line:(item) => `${change(item)} \u00b7 ${withoutLabel(item)}`, amount:(item) => signed(item.amount_cents, item.currency) },
    back_pay:{ title:() => t('attention_back_pay', 'Back pay'), tooltip:() => t('attention_back_pay_tip', 'Paid on the next pay run unless you pay it now and record it.'), steps:['record'], line:withoutLabel },
    finalized:{ title:() => t('attention_finalized', 'Finished work with no pay'), tooltip:() => t('attention_finalized_tip', 'Work confirmed as done that has earned nothing yet. Work it out again, or check how they are paid.'), steps:['refresh'], line:(item) => [clean(item.title), clean(item.reason)].filter(Boolean).join(' \u00b7 ') },
    reimbursement:{ title:() => t('attention_reimbursement', 'Reimbursements on no pay schedule'), steps:['schedule'], line:(item) => clean(item.title) },
    no_schedule:{ title:() => t('attention_no_schedule', 'On no pay schedule'), tooltip:() => t('attention_no_schedule_tip', 'No pay run pays these until a pay schedule is chosen.'), steps:['schedule'], line:(item) => count(item, '1 earning', '{count} earnings', 'earning_count') },
    bill:{ title:() => t('attention_bill', 'Bills paid, not shown in the pay run'), steps:['settle'], line:(item) => clean(item.pay_date) ? t('run_of', 'Pay run {date}', { date:core.dateNear(item.pay_date) }) : '' }
  };
  const ORDER = Object.keys(KINDS);
  const kindOf = (item) => KINDS[clean(item?.kind)] || { title:() => clean(item?.title), steps:item?.payee ? ['person'] : [], line:() => clean(item?.reason) };
  const amountOf = (item) => item.amount_cents === null || item.amount_cents === undefined ? '' : kindOf(item).amount ? kindOf(item).amount(item) : money(item.amount_cents, item.currency);
  const stepsFor = (ctx, item) => kindOf(item).steps.filter((id) => ctx.can(STEPS[id].needs));
  const stepsHtml = (steps, item) => (steps.length ? `<div class="fmp-att-steps">${steps.map((id) => STEPS[id].icon ? ui.iconButton({ label:STEPS[id].tooltip?.() || STEPS[id].label(item), icon:STEPS[id].icon, attrs:`data-step="${id}"` }) : ui.button({ label:STEPS[id].label(item), attrs:`data-step="${id}"`, tooltip:STEPS[id].tooltip?.() })).join('')}</div>` : '');

  /** Works out everyone's earnings again, or one person's, and says what came of it. */
  async function refreshEarnings(ctx, payee = null){
    const result = await ctx.perform(() => api().pay.refreshEarnings(ctx.orgId, payee ? [{ type:payee.type, id:payee.id }] : undefined));
    if (result) core.toast(t('refreshed', 'Earnings refreshed'), t('refresh_result', '{posted} changes posted, {held} held for review, {unresolved} could not be worked out.', { posted:num(result.posted_count), held:num(result.held_count), unresolved:num(result.unresolved_count) }), !num(result.unresolved_count));
    return result;
  }

  core.refreshEarnings = refreshEarnings;
  function take(id, ctx, item, anchor, setup){
    // Payables' bills are settled together, whichever one was pressed.
    const done = () => ctx.data.settle(item.kind === 'bill' ? arr(ctx.data.get('attention')?.items).filter((other) => other.kind === 'bill') : [item]);
    return STEPS[id].run(ctx, item, anchor, done, setup);
  }
  core.resolveProblem = function resolveProblem(ctx, item, anchor){
    const steps = stepsFor(ctx, item);
    if (!steps.length) return undefined;
    if (steps.length === 1) return take(steps[0], ctx, item, anchor);
    // A decision: what it is about and its choices, at the flag.
    return ui.pop(anchor, { label:kindOf(item).title(),
      html:`<div class="fmp-ask"><strong>${esc(clean(item.title))}</strong>${item.before_cents === undefined ? '' : `<span class="fmp-num">${esc(change(item))}</span>`}<b class="fmp-num${num(item.amount_cents) < 0 ? ' fmp-neg' : ''}">${esc(amountOf(item) || kindOf(item).figure?.(item) || '')}</b><div class="fmp-ask-steps">${steps.map((id, index) => ui.button({ label:STEPS[id].label(item), tone:index ? '' : 'primary', attrs:`data-step="${id}"`, tooltip:STEPS[id].tooltip?.() })).join('')}</div></div>`,
      onClick(event, handle){
        const button = event.target.closest('[data-step]');
        if (!button) return;
        handle.close('select');
        take(button.dataset.step, ctx, item, anchor);
      }
    });
  };

  // ---- The list --------------------------------------------------------------------------------------------

  /**
   * Draws the list in `host` and keeps it current. `onClear` runs once when the last item it showed is settled. With a
   * `payee` it is only theirs: no headings, no faces, and nothing at all when there is nothing.
   */
  function list(host, ctx, { onClear = null, onCount = null, payee = null, setup = null } = {}){
    let shown = 0, folding = 0, stopped = false, timer = 0;
    const read = () => obj(ctx.data.get('attention'));
    const items = () => arr(read().items).filter((item) => !payee || (item.payee && payeeKey(item.payee) === payeeKey(payee)));

    function row(item){
      const line = kindOf(item).line(item), amount = amountOf(item), steps = stepsFor(ctx, item);
      if (payee) {
        const what = core.problem(item), said = (kindOf(item).ownLine || kindOf(item).line)(item);
        return `<div class="fmp-att-item" role="listitem" data-key="${esc(item.id)}" data-attention="${esc(item.id)}"><div class="fmp-att-in"><div class="fmp-att-row"><span class="fmp-att-what ${esc(what.tone)}"${tip(what.tooltip)}>${ui.icon(what.icon)}<span><b>${esc(what.label)}</b>${said ? `<small>${esc(said)}</small>` : ''}</span></span>${amount ? `<b class="fmp-att-sum fmp-num${num(item.amount_cents) < 0 ? ' fmp-neg' : ''}">${esc(amount)}</b>` : ''}${stepsHtml(steps, item)}</div></div></div>`;
      }
      const who = item.payee ? ui.person(item.payee, { sub:line, size:30 }) : `<span class="fmp-person">${ui.icon('fa-circle-exclamation')}<span class="fmp-person-name"><b>${esc(line || clean(item.title))}</b></span></span>`;
      const opens = item.payee && ctx.can('earnings.why');
      const full = [clean(item.title), clean(item.reason)].filter(Boolean).join(': ');
      return `<div class="fmp-att-item" role="listitem" data-key="${esc(item.id)}" data-attention="${esc(item.id)}"><div class="fmp-att-in"><div class="fmp-att-row">
        ${opens ? `<button type="button" class="fmp-att-who" data-person${tip(full)}>${who}</button>` : `<div class="fmp-att-who"${tip(full)}>${who}</div>`}
        ${amount ? `<b class="fmp-att-sum fmp-num${num(item.amount_cents) < 0 ? ' fmp-neg' : ''}">${esc(amount)}</b>` : ''}
        ${stepsHtml(steps, item)}
      </div></div></div>`;
    }
    function html(all){
      if (payee) return all.length ? `<div role="list" data-key="own">${all.map(row).join('')}</div>` : '';
      if (ctx.data.loading('attention')) return ui.skeleton(6);
      if (ctx.data.error('attention') && !read().items) return ui.state({ icon:'fa-triangle-exclamation', title:ctx.data.error('attention'), retry:true });
      const missing = arr(read().unavailable).length ? `<div class="fmp-att-missing" data-key="missing">${ui.icon('fa-triangle-exclamation')}<span>${esc(t('attention_unavailable', 'Not everything could be checked.'))}</span>${ui.button({ label:t('try_again_short', 'Try again'), tone:'quiet', attrs:'data-act="retry"' })}</div>` : '';
      if (!all.length) return missing || `<div class="fmp-clear" data-key="clear" role="status"><i aria-hidden="true">${ui.icon('fa-check')}</i><strong>${esc(t('all_clear', 'All clear'))}</strong></div>`;
      const kinds = [...new Set([...ORDER, ...all.map((item) => item.kind)])];
      return kinds.map((kind) => {
        const mine = all.filter((item) => item.kind === kind);
        if (!mine.length) return '';
        const words = kindOf(mine[0]);
        return `<section class="fmp-att-group" data-key="kind-${esc(kind)}" data-kind="${esc(kind)}"><h3><span${tip(words.tooltip?.())}>${esc(words.title())}</span><small>${num(obj(read().counts)[kind]) || mine.length}</small></h3><div role="list">${mine.map(row).join('')}</div></section>`;
      }).join('') + missing;
    }
    function draw(){
      if (stopped) return;
      const all = items(), keep = new Set(all.map((item) => item.id));
      onCount?.(num(read().total));
      // What was settled here and is still there on the server unfolds again.
      for (const node of host.querySelectorAll('[data-attention].leaving')) if (keep.has(node.dataset.attention)) { node.classList.remove('leaving'); node.closest('.fmp-att-group')?.classList.remove('leaving'); }
      // What is no longer there folds away before the list is drawn without it.
      const leaving = [...host.querySelectorAll('[data-attention]:not(.leaving)')].filter((node) => !keep.has(node.dataset.attention));
      if (leaving.length) {
        for (const node of leaving) node.classList.add('leaving');
        for (const group of host.querySelectorAll('.fmp-att-group')) if (!group.querySelector('[data-attention]:not(.leaving)')) group.classList.add('leaving');
        folding = Date.now() + LEAVE_MS;
        clearTimeout(timer); timer = setTimeout(draw, LEAVE_MS);
        return;
      }
      if (Date.now() < folding - 8) return;
      ui.patch(host, html(all), { added:(node) => node.classList.add('fmp-enter') });
      if (!all.length && shown && !arr(read().unavailable).length) { clearTimeout(timer); timer = setTimeout(() => { if (!stopped && !items().length) onClear?.(); }, CLEAR_MS); }
      shown = all.length;
    }
    function onClick(event){
      if (event.target.closest('[data-act="retry"]')) { ctx.data.reload(['attention']); return; }
      const node = event.target.closest('[data-attention]');
      const item = node && items().find((entry) => entry.id === node.dataset.attention);
      if (!item) return;
      const step = event.target.closest('[data-step]');
      if (step) take(step.dataset.step, ctx, item, step, setup);
      else if (event.target.closest('[data-person]')) ctx.openPerson(item.payee);
    }
    host.classList.add('fmp-att');
    host.addEventListener('click', onClick);
    const watch = ctx.data.watch(['attention'], draw);
    draw();
    return { setActive:(on) => watch.pause(!on), total:() => num(read().total), destroy(){ stopped = true; clearTimeout(timer); watch.stop(); host.removeEventListener('click', onClick); } };
  }

  const refreshButton = (ctx) => ctx.can('earnings.refresh') ? ui.iconButton({ label:t('refresh_earnings', 'Refresh earnings'), icon:'fa-rotate', attrs:'data-refresh' }) : '';
  function onRefresh(ctx){ return async (event) => { const button = event.target.closest('[data-refresh]'); if (!button || button.classList.contains('spin')) return; button.classList.add('spin'); await refreshEarnings(ctx); button.classList.remove('spin'); }; }
  const heading = (total) => `<span class="fmp-att-title">${ui.icon('fa-triangle-exclamation')}<strong>${esc(t('needs_attention', 'Needs attention'))}</strong>${total ? `<b class="fmp-count">${esc(total)}</b>` : ''}</span>`;

  core.defineView('attention', {
    /** One person's, in their own panel. */
    rows(host, ctx, { payee, setup = null } = {}){
      const inner = list(host, ctx, { payee, setup });
      return { refresh:() => ctx.data.reload(['attention']), destroy:inner.destroy };
    },
    /** Beside whatever screen asked for it. */
    open(ctx){
      let inner = null;
      const refresh = onRefresh(ctx);
      const panel = ctx.panel({ id:'attention', label:t('needs_attention', 'Needs attention'), header:heading(0), actions:refreshButton(ctx), width:480,
        mount(body, self){
          body.classList.add('fmp-in-panel');
          self.el.addEventListener('click', refresh);
          inner = list(body, ctx, { onClear:() => self.close('close'), onCount:(total) => self.header(heading(total)) });
          return { destroy:() => inner.destroy() };
        }
      });
      return panel;
    },
    mount(host, ctx){
      host.innerHTML = `<div class="fmp-tools fmp-att-tools"><div data-head></div><span class="fmp-gap"></span>${refreshButton(ctx)}</div><div class="fmp-scroll" data-list></div>`;
      const refresh = onRefresh(ctx);
      host.addEventListener('click', refresh);
      const inner = list(host.querySelector('[data-list]'), ctx, { onCount:(total) => ui.patch(host.querySelector('[data-head]'), heading(total)) });
      return {
        setActive:(on) => inner.setActive(on),
        context:() => ({ suggest:inner.total() ? 'attention' : 'clear', problems:inner.total() }),
        destroy(){ host.removeEventListener('click', refresh); inner.destroy(); }
      };
    }
  });
})();
