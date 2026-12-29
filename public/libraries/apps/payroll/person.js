/* public/libraries/apps/payroll/person.js
 *
 * One person's pay (or a group's, or a company's): what they are owed, why, and how they are paid (GP-743). The same
 * panel opens from a pay run, the list of people, a shift, a dashboard tile and the assistant.
 *
 *   open(ctx, payee, { tab, onClose })   the panel; `payee` needs only { type, id }
 *   mount(host, ctx)                     the same, filling a widget (params.payee_type, params.payee_id)
 *
 * `tab` is where to start: pay | setup | change (how they are paid, open to be changed), and the names older links use: paid_by, results, divided, ledger, projected,
 * payments. Nothing is worked out here: an amount is a posted earning, what a rule returned or a payment, and what a
 * rule could not work out is a problem with its reason, never zero.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, arr, num, sum, t, tip, esc, ui, money, minus, dateNear:dateLabel, kindLabel, payeeKey, payeeName, dayKey } = core;
  const earningsCount = (count) => (count === 1 ? t('one_earning', '1 earning') : t('earnings_count', '{count} earnings', { count }));

  // ---- A payment made outside a pay run --------------------------------------------------------------------

  /** Everyone who can be paid, for a list of names. */
  function everyone(directory){
    const of = (list, type) => arr(list).map((entry) => ({ value:`${type}:${clean(entry.id)}`, label:clean(entry.name || entry.display_name) || clean(entry.id) }));
    const known = obj(directory);
    return [...of(known.users, 'organization_user'), ...of(known.resource_groups, 'resource_group'), ...of(known.connections, 'organization_connection')].sort((a, b) => a.label.localeCompare(b.label));
  }
  /** Records a payment someone already got. `preset`: { payee, kind, cents, entry_id (back pay it settles), align }. Resolves once it is recorded: 'settled' when that back pay was, else 'recorded'. */
  core.recordPayment = async function recordPayment(ctx, anchor, preset = {}){
    if (!ctx.can('offcycle.record')) return false;
    // Only the kinds the organization offers (pay_rule_vocabulary); there is no second list here.
    const [directory, vocabulary] = await Promise.all([ctx.data.once('directory'), ctx.data.once('vocabulary')]);
    const people = everyone(directory);
    const who = preset.payee ? payeeKey(preset.payee) : '';
    if (who && !people.some((entry) => entry.value === who)) people.unshift({ value:who, label:core.payeeName(preset.payee) });
    let settles = false;
    const recorded = await core.ui.form(anchor, {
      title:t('record_payment_short', 'Record a payment'), submitLabel:t('record', 'Record'), align:preset.align, focus:who ? 'amount' : 'payee',
      fields:[
        { id:'payee', label:t('who_was_paid', 'Who was paid'), type:'select', options:people, value:who, placeholder:t('choose', 'Choose') },
        { id:'kind', label:t('paid_for', 'Paid for'), type:'select', options:arr(obj(vocabulary).earning_kinds).map((kind) => ({ value:kind, label:kindLabel(kind, vocabulary) })), value:clean(preset.kind) || 'hourly' },
        { id:'amount', label:t('amount', 'Amount'), type:'number', value:num(preset.cents) ? (num(preset.cents) / 100).toFixed(2) : '', required:true },
        { id:'paid_on', label:t('paid_on', 'Paid on'), type:'date', value:core.dayKey(), required:true },
        { id:'reference', label:t('reference_optional', 'Reference (optional)'), value:'' },
        { id:'note', label:t('note_optional', 'Note (optional)'), value:'' }
      ],
      submit:async (form) => {
        const [type, ...rest] = clean(form.payee).split(':');
        const cents = Math.round(Number(form.amount) * 100);
        if (!type || !rest.length) throw new Error(t('choose_person', 'Choose who was paid.'));
        if (!Number.isFinite(cents) || cents <= 0 || cents > 1e10) throw new Error(t('amount_positive', 'Enter the amount that was paid.'));
        // The back pay it settles is named only while it is still that person, that kind of pay and all of it.
        settles = !!preset.entry_id && form.payee === who && form.kind === clean(preset.kind) && cents === num(preset.cents);
        return window.PayrollAPI.offCycle.record(ctx.orgId, { payee:{ type, id:rest.join(':') }, kind:form.kind, amount_cents:cents, paid_on:form.paid_on, ...(form.reference ? { reference:form.reference } : {}), ...(form.note ? { note:form.note } : {}), ...(settles ? { entry_id:preset.entry_id } : {}) });
      }
    });
    if (!recorded) return false;
    core.toast(t('recorded', 'Payment recorded'), t('recorded_note', 'The next pay run takes it off what they are paid.'));
    // Not waited for: what asked for the payment moves on while the figures are read again.
    ctx.data.reload().catch(() => {});
    return settles ? 'settled' : 'recorded';
  };

  // ---- Words for an earning --------------------------------------------------------------------------------

  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  /* "Salary for 2026-12-14" reads "Salary for Dec 14", and "40.00 hours" reads "40 hours". */
  const readable = (text) => clean(text).replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => dateLabel(day)).replace(/\b(\d+)\.00\b/g, '$1');
  const signed = (cents, currency) => (num(cents) < 0 ? minus(cents, currency) : money(cents, currency));
  function span(from, through){
    const a = clean(from).slice(0, 10), b = clean(through).slice(0, 10);
    if (!a || !b || a === b) return dateLabel(a || b);
    try { return new Intl.DateTimeFormat(core.locale(), { month:'short', day:'numeric', ...(b.slice(0, 4) === dayKey().slice(0, 4) ? {} : { year:'numeric' }) }).formatRange(new Date(`${a}T12:00:00`), new Date(`${b}T12:00:00`)); }
    catch (_) { return `${dateLabel(a)} \u2013 ${dateLabel(b)}`; }
  }
  const plainKey = (key) => clean(key).replace(/_(cents|bps)$/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  function plainValue(key, value, currency){
    if (typeof value === 'boolean') return value ? t('yes', 'Yes') : t('no', 'No');
    if (/_cents$/.test(key)) return money(value, currency);
    if (/_bps$/.test(key)) return `${(num(value) / 100).toLocaleString(core.locale(), { maximumFractionDigits:2 })}%`;
    return typeof value === 'number' ? value.toLocaleString(core.locale(), { maximumFractionDigits:2 }) : readable(value);
  }
  const metaOf = (entry) => obj(entry?.metadata);
  const ruleOf = (entry) => clean(metaOf(entry).pay_rule?.rule_id || obj(entry?.basis).rule_id);
  const detailsOf = (entry) => ({ ...obj(obj(entry?.basis).details), ...obj(metaOf(entry).details) });
  const unitOf = (entry) => clean(metaOf(entry).pay_rule?.unit || obj(entry?.basis).unit);
  const earnedOn = (entry) => clean(metaOf(entry).pay_rule?.earned_on || entry?.eligible_at).slice(0, 10);
  const isOutside = (entry) => clean(entry?.subgroup) === 'off_cycle';
  /** The days one earning is for: a week's hours are its week, anything else the day it was earned. */
  const daysOf = (entry) => (DAY.test(unitOf(entry)) ? span(unitOf(entry), earnedOn(entry)) : dateLabel(earnedOn(entry)));

  // ---- One person's pay ------------------------------------------------------------------------------------

  const SHOW = 6;                          // payments shown before "Show all"
  const GROUP_FROM = 4;                    // this many earnings of one rule on one pay date are one line that opens
  const TABS = { paid_by:'setup', setup:'setup', change:'setup', results:'pay', ledger:'pay', divided:'pay', projected:'pay', payments:'pay', pay:'pay' };

  /** Draws it in `body`. `head(html)` shows who it is, where the holder has a place for that. */
  function draws(body, ctx, given, { tab = '', head = null } = {}){
    const payee = { ...given, type:clean(given?.type) || 'organization_user', id:clean(given?.id) };
    const orgId = ctx.orgId, api = window.PayrollAPI;
    const managed = ctx.can('earnings.why');
    const isGroup = payee.type === 'resource_group';
    const state = { report:null, ledger:null, setup:null, units:null, projected:null, projecting:ctx.can('earnings.projected'), splitRules:null, shifts:new Map(), error:'', at:TABS[clean(tab)] || 'pay', all:false, editing:false };
    const opened = new Set(), seen = new Set();      // lines that are open; lines drawn at least once, kept so they can close
    let dead = false, token = 0, landing = clean(tab), editor = null, timer = 0;
    const currency = () => clean(state.report?.currency || state.projected?.currency || 'USD');

    // -- What is known --
    const directory = () => obj(ctx.data.get('directory'));
    const listed = (list, id) => arr(list).find((entry) => clean(entry.id) === clean(id));
    const nameIn = (list, id) => { const found = listed(list, id); return clean(found?.name || found?.display_name); };
    const record = () => listed(payee.type === 'organization_user' ? directory().users : isGroup ? directory().resource_groups : directory().connections, payee.id);
    const who = () => ({ ...payee, name:clean(payee.name) || clean(record()?.name) || clean(state.report?.subject?.name), worker_type:clean(payee.worker_type) || clean(record()?.worker_classification) || clean(state.report?.subject?.worker_type) || 'employee' });
    const rules = () => arr(ctx.data.get('rules'));
    // Its id is only a name once it is known that nothing better is.
    const ruleName = (id) => clean(rules().find((rule) => rule.id === id)?.name) || (ctx.data.loading('rules') ? '' : plainKey(id));
    const parameters = (id) => obj(obj(arr(rules().find((rule) => rule.id === id)?.versions).at(-1)?.definition).parameters);
    const upcoming = () => arr(ctx.data.get('dashboard')?.upcoming);
    const full = (entry) => ({ ...entry, ...obj(state.byId?.get(clean(entry.id))), basis:entry.basis });
    const problemsOf = () => arr(ctx.data.get('attention')?.items).filter((item) => item.payee && payeeKey(item.payee) === payeeKey(payee));

    /* What they are owed, by the pay date that pays it: what unpaid pay runs hold, then what is waiting for one. */
    function owed(){
      const buckets = new Map(), byId = new Map(arr(state.report?.entries).map((entry) => [clean(entry.id), entry]));
      const bucket = (key, value) => { if (!buckets.has(key)) buckets.set(key, { key, lines:[], ...value }); return buckets.get(key); };
      for (const payment of arr(state.report?.payments).filter((row) => row.status !== 'paid')) {
        const at = bucket(`run:${payment.batch_id}`, { date:clean(payment.pay_date), schedule:core.runName(payment), run:clean(payment.batch_id), bill:payment.paid_through === 'payables', due:clean(payment.due_date) });
        for (const row of arr(payment.allocations)) at.lines.push({ entry:full(byId.get(clean(row.ledger_entry_id)) || { ...row, id:row.ledger_entry_id }), cents:num(row.amount_cents) });
        if (!arr(payment.allocations).length) at.lines.push({ entry:{ id:payment.id, kind:'other', description:clean(payment.schedule?.name) }, cents:num(payment.net_cents) });
      }
      for (const entry of arr(state.report?.entries)) {
        if (entry.state !== 'accrued' || !num(entry.remaining_cents)) continue;
        const known = full(entry), schedule = clean(known.schedule_id);
        const next = upcoming().find((run) => !run.batch && clean(run.schedule?.id) === schedule && Date.parse(run.cutoff_at) >= Date.parse(entry.eligible_at));
        const unscheduled = !!state.byId && !schedule && !isOutside(entry);
        const at = bucket(next ? `next:${schedule}:${next.pay_date}` : unscheduled ? 'none' : 'later', { date:clean(next?.pay_date), schedule:clean(next?.schedule?.name), unscheduled });
        at.lines.push({ entry:known, cents:num(entry.remaining_cents) });
      }
      return [...buckets.values()].sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
    }
    function nextPayDate(buckets){
      const waiting = buckets.find((bucket) => bucket.date && sum(bucket.lines, (row) => row.cents) > 0);
      if (waiting) return waiting.date;
      const schedule = arr(state.setup?.schedule_today).find((row) => row.earning_kind === '*') || arr(state.setup?.schedule_today)[0];
      // A pay run made without them, or that has paid them already, is not their next one.
      const over = (run) => { const batch = arr(ctx.data.get('batches')).find((entry) => clean(entry.id) === clean(run.batch?.id)) || run.batch; return !!batch && (['paid', 'void'].includes(clean(batch.status)) || !arr(batch.items).some((item) => clean(item.status) !== 'paid' && payeeKey(item.payee) === payeeKey(payee))); };
      return clean(upcoming().find((run) => clean(run.schedule?.id) === clean(schedule?.schedule_id) && clean(run.pay_date) >= dayKey() && !over(run))?.pay_date);
    }

    // -- Lines --
    /** One line with an amount. `more` (a function) is what it opens to. */
    function lineHtml({ key, title, sub = '', cents = null, amount = '', tone = '', more = null, tooltip = '', cls = '', attrs = '' }){
      const open = opened.has(key);
      if (open) seen.add(key);
      const figure = amount || (cents === null ? '' : esc(signed(cents, currency())));
      const inside = `<span class="fmp-p-line-name"${tip(tooltip)}><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span><span class="fmp-p-line-amount${num(cents) < 0 ? ' fmp-neg' : ''}${tone ? ` ${tone}` : ''}">${figure}</span>`;
      if (!more) return `<div class="fmp-p-line${cls ? ` ${cls}` : ''}" data-key="${esc(key)}" ${attrs}><div class="fmp-p-line-head">${inside}</div></div>`;
      return `<div class="fmp-p-line opens${open ? ' open' : ''}${cls ? ` ${cls}` : ''}" data-key="${esc(key)}" ${attrs}><button type="button" class="fmp-p-line-head" data-line="${esc(key)}" aria-expanded="${open}">${inside}<i class="fas fa-chevron-down" aria-hidden="true"></i></button><div class="fmp-folded${open ? ' open' : ''}"${open ? '' : ' inert'}><div>${seen.has(key) ? more() : ''}</div></div></div>`;
    }
    const factsHtml = (rows) => `<dl class="fmp-p-facts">${rows.filter((row) => row && row[1] !== '' && row[1] !== null && row[1] !== undefined).map(([label, value, html]) => `<div><dt>${esc(label)}</dt><dd>${html ? value : esc(value)}</dd></div>`).join('')}</dl>`;

    /** Why one earning is what it is: its rule, the work it came from and the figures the rule worked with. */
    function evidenceHtml(entry){
      const meta = metaOf(entry), rule = ruleOf(entry), details = detailsOf(entry), money_ = clean(entry.currency) || currency();
      const outside = obj(meta.off_cycle_payment || entry.off_cycle_payment), split = obj(meta.split), correction = obj(meta.correction);
      if (isOutside(entry)) return factsHtml([[t('paid_on', 'Paid on'), dateLabel(outside.paid_on)], [t('paid_for', 'Paid for'), kindLabel(entry.kind)], [t('reference', 'Reference'), clean(outside.reference)], [t('note', 'Note'), clean(outside.note)], [t('recorded_by', 'Recorded by'), clean(outside.recorded_by_name)]]);
      const labels = parameters(rule), used = obj(meta.pay_rule?.params);
      const label = (key) => clean(labels[key]?.label) || plainKey(key);
      const project = clean(entry.project_title) || (clean(entry.project_id) ? t('open_project', 'Open project') : '');
      const facts = factsHtml([
        [t('rule', 'Rule'), rule ? ruleName(rule) : kindLabel(entry.kind)],
        [t('project', 'Project'), clean(entry.project_id) ? `<button type="button" class="fmp-p-text-btn" data-project="${esc(entry.project_id)}" data-project-title="${esc(clean(entry.project_title))}">${esc(project)}${ui.icon('fa-arrow-up-right-from-square')}</button>` : '', true],
        [t('earned', 'Earned'), daysOf(entry)],
        ...Object.entries(details).filter(([, value]) => ['number', 'string', 'boolean'].includes(typeof value)).map(([key, value]) => [label(key), plainValue(key, value, money_)]),
        ...Object.entries(used).filter(([key, value]) => !(key in details) && ['number', 'string', 'boolean'].includes(typeof value)).map(([key, value]) => [label(key), plainValue(key, value, money_)]),
        ...(Object.keys(correction).length ? [[t('before', 'Before'), money(correction.posted_cents, money_)], [t('now_amount', 'Now'), money(correction.target_cents, money_)]] : []),
        ...(split.of ? [[t('share_of_name', 'Share of {name}', { name:nameIn(directory().resource_groups, clean(split.of).split(':').slice(1).join(':')) || t('group', 'Group') }), money(split.line_cents, money_)], [t('share', 'Share'), split.method === 'rule' ? (num(split.total_weight) ? `${Math.round(num(split.weight) / num(split.total_weight) * 1000) / 10}%` : '') : t('n_of_m', '{part} of {total}', { part:1, total:num(split.members) || 1 })], [t('reason', 'Reason'), clean(split.reason) || methodText(split)]] : [])
      ]);
      return facts + shiftsHtml(entry);
    }
    /* The shifts a week's hours came from, read when the line is first opened. */
    const shiftKey = (entry) => (clean(entry.kind) === 'hourly' && payee.type === 'organization_user' && DAY.test(unitOf(entry)) && ctx.can('timesheets.all') ? `${unitOf(entry)}~${earnedOn(entry)}` : '');
    function shiftsHtml(entry){
      const key = shiftKey(entry);
      if (!key) return '';
      if (!state.shifts.has(key)) {
        state.shifts.set(key, null);
        const [from, through] = key.split('~');
        api.timesheets.list(orgId, { from, through, user_id:payee.id, limit:200 }).then((result) => arr(result?.timesheets), () => []).then((rows) => { state.shifts.set(key, rows.filter((shift) => clean(shift.user_id) === payee.id).sort((a, b) => clean(a.clocked_in_at).localeCompare(clean(b.clocked_in_at)))); draw(); });
      }
      const rows = arr(state.shifts.get(key));
      return rows.length ? `<ul class="fmp-p-shifts">${rows.map((shift) => `<li data-key="${esc(shift.id)}"><span>${esc(dateLabel(shift.clocked_in_at, { weekday:true }))}</span><span>${esc(clean(shift.project?.title))}</span><b>${esc(core.hours(shift.worked_seconds))}</b></li>`).join('')}</ul>` : '';
    }
    /** What one earning is called, and the short why under it. */
    function entryLine(entry, cents, prefix){
      const details = detailsOf(entry), hourly = Number(details.hours) > 0 && Number(details.rate_cents) > 0;
      const why = isOutside(entry) ? '' : hourly ? t('an_hour', '{rate} an hour', { rate:money(details.rate_cents, currency()) }) : clean(window.FirstMateMyPay?.whyOf?.(details, currency()));
      const title = isOutside(entry) ? t('already_paid', 'Already paid') : readable(entry.description) || clean(entry.project_title) || kindLabel(entry.kind);
      const outside = obj(metaOf(entry).off_cycle_payment || entry.off_cycle_payment);
      const day = isOutside(entry) ? dateLabel(outside.paid_on || entry.eligible_at) : daysOf(entry);
      const share = metaOf(entry).split?.of ? t('their_share', 'Share of a group') : '';
      return lineHtml({ key:`${prefix}:${entry.id}`, title, cents, sub:[isOutside(entry) ? [kindLabel(entry.kind), clean(outside.reference)].filter(Boolean).join(' \u00b7 ') : why, share, title.includes(day) ? '' : day].filter(Boolean).join(' \u00b7 '), more:() => evidenceHtml(entry) });
    }
    /** Earnings of one pay date or payment: many of the same rule are one line that opens to each of them. */
    function linesHtml(lines, prefix){
      const groups = new Map();
      for (const row of lines) {
        const key = isOutside(row.entry) ? `outside:${row.entry.id}` : ruleOf(row.entry) || clean(row.entry.kind);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      // What is taken off comes after what was earned.
      const order = [...groups].sort(([, a], [, b]) => Number(isOutside(a[0].entry)) - Number(isOutside(b[0].entry)));
      return order.map(([key, rows]) => {
        rows.sort((a, b) => earnedOn(b.entry).localeCompare(earnedOn(a.entry)));
        if (rows.length < GROUP_FROM) return rows.map((row) => entryLine(row.entry, row.cents, prefix)).join('');
        const days = rows.map((row) => (DAY.test(unitOf(row.entry)) ? unitOf(row.entry) : earnedOn(row.entry))).filter(Boolean).sort();
        return lineHtml({ key:`${prefix}:${key}`, title:(ruleOf(rows[0].entry) && ruleName(key)) || kindLabel(rows[0].entry.kind), sub:[earningsCount(rows.length), span(days[0], rows.map((row) => earnedOn(row.entry)).sort().at(-1))].filter(Boolean).join(' \u00b7 '), cents:sum(rows, (row) => row.cents),
          more:() => rows.slice(0, 200).map((row) => entryLine(row.entry, row.cents, prefix)).join('') });
      }).join('');
    }

    // -- Parts --
    function figuresHtml(buckets){
      const totals = obj(state.report?.totals);
      // Not said until every pay date is known: an earlier one may still come.
      const date = ctx.data.loading('dashboard') && buckets.some((bucket) => !bucket.date) ? '' : nextPayDate(buckets);
      const loading = '<span class="fmp-p-wait" aria-hidden="true"></span>';
      const missing = !!state.setup && !ctx.data.loading('dashboard') && !arr(state.setup.schedule_today).length;
      return `<div class="fmp-p-sum"><div data-key="owed"${tip(t('owed_tip', 'Earned and not paid yet, after anything paid outside a pay run.'))}><span>${esc(t('owed', 'Owed'))}</span><b data-owed>${state.report ? esc(money(totals.owed_cents, currency())) : loading}</b></div>
        <div data-key="next"><span>${esc(t('next_pay_date', 'Next pay date'))}</span><b data-next-pay>${date ? esc(dateLabel(date, { weekday:true })) : missing ? `<em class="fmp-warn">${esc(t('no_schedule', 'No schedule'))}</em>` : state.setup && !ctx.data.loading('dashboard') ? '\u2013' : loading}</b></div></div>`;
    }
    function owedHtml(buckets){
      return buckets.map((bucket) => {
        const total = sum(bucket.lines, (row) => row.cents);
        const label = bucket.date ? dateLabel(bucket.date, { weekday:true }) : bucket.unscheduled ? t('no_schedule', 'No schedule') : t('later', 'Later');
        const run = bucket.run && ctx.routed ? `<button type="button" class="fmp-p-text-btn" data-run="${esc(bucket.run)}"${tip(t('open_pay_run', 'Open the pay run'))}>${esc(label)}${ui.icon('fa-chevron-right')}</button>` : !bucket.date && !bucket.unscheduled && ctx.data.loading('dashboard') ? '<span class="fmp-p-wait" aria-hidden="true"></span>' : `<b>${esc(label)}</b>`;
        return `<section class="fmp-p-part" data-key="${esc(bucket.key)}" data-part="owed"><header>${run}<small>${esc([bucket.schedule, bucket.bill ? (bucket.due ? t('bill_due', 'Bill due {date}', { date:dateLabel(bucket.due) }) : t('bill', 'Bill')) : ''].filter(Boolean).join(' \u00b7 '))}</small>${buckets.length > 1 ? `<span class="fmp-num">${esc(signed(total, currency()))}</span>` : ''}</header>${linesHtml(bucket.lines, bucket.key)}</section>`;
      }).join('');
    }
    function methodText(split){
      if (split.method === 'rule') return clean(arr(state.splitRules).find((rule) => rule.id === split.split_rule_id)?.name) || plainKey(split.split_rule_id) || t('divided_by_rule', 'Divided by a rule');
      return split.method === 'shares' ? t('fixed_shares', 'Fixed shares') : t('equal_shares', 'Equal shares');
    }
    /** What a group earned and each member's part of it. */
    function dividedHtml(){
      if (!isGroup) return '';
      const units = arr(state.units).filter((unit) => unit.split && unit.status === 'ok').slice(0, 40);
      if (!units.length) return '';
      const rows = units.flatMap((unit) => Object.entries(obj(unit.split.lines)).filter(([, row]) => num(row.amount_cents)).map(([key, row]) => {
        const id = `divided:${unit.id}:${key}`, total = num(row.total_weight);
        return lineHtml({ key:id, attrs:`data-divided-unit="${esc(unit.id)}"`, title:readable(arr(unit.lines).find((entry) => entry.key === key)?.description) || ruleName(unit.rule_id), sub:[methodText(unit.split), dateLabel(unit.earned_at)].join(' \u00b7 '), cents:num(row.amount_cents), more:() => arr(row.shares).map((share) => {
          const name = nameIn(directory().users, share.id) || clean(share.id);
          return `<div class="fmp-p-member" data-key="${esc(share.id)}" data-divided-member="${esc(share.id)}">${ui.person({ type:'organization_user', id:share.id, name }, { size:24, sub:[total ? `${Math.round(num(share.weight) / total * 1000) / 10}%` : '', readable(share.reason)].filter(Boolean).join(' \u00b7 ') })}<span class="fmp-p-line-amount">${esc(money(share.cents, currency()))}</span></div>`;
        }).join('') });
      }));
      return `<section class="fmp-p-part" data-key="divided" data-part="divided"><header><b>${esc(t('divided_members', 'Divided among members'))}</b></header>${rows.join('')}</section>`;
    }
    function projectedHtml(){
      if (!state.projecting) return '';
      const value = state.projected;
      if (value === undefined) return '';
      // Its place is kept while every pay rule is asked, and stays when there is nothing: what is under it never moves.
      const part = (more) => `<div class="fmp-p-group" data-key="projected" data-part="projected">${lineHtml({ key:'projected', title:t('projected', 'Projected'), tooltip:t('projected_tip', 'What their pay rules say they can expect from work not done yet. Never paid until earned.'), cls:'head', ...more })}</div>`;
      const earnings = arr(value?.earnings), unresolved = arr(value?.unresolved);
      if (!earnings.length && !unresolved.length) return part({ amount:value ? '\u2013' : '<span class="fmp-p-wait" aria-hidden="true"></span>' });
      const groups = new Map();
      for (const earning of earnings) { const key = clean(earning.rule_id) || clean(earning.kind); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(earning); }
      // A day that has passed is not coming: the work is late.
      const when = (row) => (!row.expected_on ? t('not_scheduled', 'Not scheduled') : clean(row.expected_on).slice(0, 10) < dayKey() ? t('late_since', 'Late since {date}', { date:dateLabel(row.expected_on) }) : dateLabel(row.expected_on));
      const one = (earning) => { const title = clean(earning.project_title) || readable(earning.description) || readable(earning.record_title); return lineHtml({ key:`projected:${earning.id}`, title, cents:num(earning.amount_cents), sub:[clean(earning.share_of?.payee_name) ? t('share_of_name', 'Share of {name}', { name:earning.share_of.payee_name }) : clean(window.FirstMateMyPay?.whyOf?.(earning.details, currency())), title.includes(when(earning)) ? '' : when(earning)].filter(Boolean).join(' \u00b7 ') }); };
      // The same thing missing on every day of a salary is said once.
      const inside = () => [...groups].map(([key, rows]) => rows.length < GROUP_FROM && groups.size === 1 ? rows.map(one).join('') : lineHtml({ key:`projected-rule:${key}`, title:clean(rows[0].rule_name) || ruleName(key), sub:earningsCount(rows.length), cents:sum(rows, (row) => row.amount_cents), more:() => rows.slice(0, 200).map(one).join('') })).join('')
        + [...unresolved.reduce((same, row) => { const key = [row.rule_id, clean(row.project_title), clean(row.reason)].join('|'); same.set(key, [...(same.get(key) || []), row]); return same; }, new Map()).values()].map((rows, index) => lineHtml({ key:`projected-un:${index}`, title:clean(rows[0].project_title) || ruleName(rows[0].rule_id), sub:[clean(rows[0].reason), rows.length > 1 ? earningsCount(rows.length) : when(rows[0])].filter(Boolean).join(' \u00b7 '), amount:esc(t('not_worked_out_short', 'Not worked out')), tone:'fmp-warn' })).join('');
      return part({ cents:earnings.length ? num(value.total_cents) : null, amount:earnings.length ? '' : esc(t('not_worked_out_short', 'Not worked out')), tone:earnings.length ? '' : 'fmp-warn', more:inside });
    }
    /** A payment's reference without the day its line already names ("Direct deposit Dec 15" under Dec 15). */
    const withoutDay = (reference, day) => (day && reference.endsWith(day) ? reference.slice(0, -day.length).replace(/[\s,\u00b7-]+$/, '') : reference);
    /** Every payment, in and outside pay runs, newest first. */
    function paymentsHtml(){
      const off = new Map(arr(state.offCycle).map((row) => [clean(row.id), row]));
      const byId = new Map(arr(state.report?.entries).map((entry) => [clean(entry.id), entry]));
      const rows = [
        ...arr(state.report?.payments).filter((row) => row.status === 'paid').map((row) => ({ id:row.id, at:clean(row.pay_date), run:row })),
        ...arr(state.report?.off_cycle_payments).map((row) => ({ id:row.id, at:clean(row.paid_on), outside:{ ...row, ...obj(off.get(clean(row.id))) } }))
      ].sort((a, b) => b.at.localeCompare(a.at));
      const shown = state.all ? rows : rows.slice(0, SHOW);
      const add = ctx.can('offcycle.record') ? ui.iconButton({ label:t('record_payment_short', 'Record a payment'), icon:'fa-plus', attrs:'data-record' }) : '';
      const runLine = ({ id, at, run }) => lineHtml({ key:`payment:${id}`, title:dateLabel(at), cls:'one', sub:[core.runName(run), run.paid_through === 'payables' ? t('bill', 'Bill') : '', withoutDay(readable(run.payment_reference), dateLabel(at))].filter(Boolean).join(' \u00b7 '), cents:num(run.net_cents), more:() => linesHtml(arr(run.allocations).map((row) => ({ entry:full(byId.get(clean(row.ledger_entry_id)) || { ...row, id:row.ledger_entry_id }), cents:num(row.amount_cents) })), `payment:${id}`) });
      const outsideLine = ({ id, at, outside }) => lineHtml({ key:`payment:${id}`, title:dateLabel(at), cls:'one', sub:[t('paid_outside', 'Paid outside a pay run'), kindLabel(outside.kind), withoutDay(clean(outside.reference), dateLabel(at))].filter(Boolean).join(' \u00b7 '), cents:num(outside.amount_cents), more:() => factsHtml([
        ...(outside.status ? [[t('taken_off_runs', 'Taken off pay runs'), money(outside.subtracted_cents, outside.currency)], [t('still_to_take_off', 'Still to take off'), money(outside.waiting_cents, outside.currency)]] : []),
        [t('note', 'Note'), clean(outside.note)], [t('recorded_by', 'Recorded by'), clean(outside.recorded_by_name)]
      ]) + (outside.status === 'waiting' && ctx.can('offcycle.remove') ? `<div class="fmp-p-fold-acts">${ui.button({ label:t('remove', 'Remove'), icon:'fa-trash', tone:'danger', attrs:`data-remove="${esc(id)}"`, tooltip:t('remove_tip', 'Remove a payment recorded by mistake. Only possible before a pay run takes it off.') })}</div>` : '') });
      if (!rows.length && !add) return '';
      // A total says which days it is of: the year of the newest payment.
      const year = clean(rows[0]?.at).slice(0, 4), inYear = sum(rows.filter((row) => row.at.startsWith(year)), (row) => (row.run ? row.run.net_cents : row.outside.amount_cents));
      return `<section class="fmp-p-part" data-key="payments" data-part="payments"><header><b>${esc(t('paid', 'Paid'))}</b>${add}<small></small>${rows.length ? `<span class="fmp-num"><small>${esc(year)}</small>${esc(money(inYear, currency()))}</span>` : ''}</header>${shown.map((row) => (row.run ? runLine(row) : outsideLine(row))).join('') || `<div class="fmp-p-none">${esc(t('nothing_paid_yet', 'Nothing paid yet'))}</div>`}${rows.length > shown.length ? `<button type="button" class="fmp-btn quiet fmp-p-more" data-all>${esc(t('show_all_count', 'Show all {count}', { count:rows.length }))}</button>` : ''}</section>`;
    }
    /** Earnings that were taken back before anyone was paid them. */
    function takenBackHtml(){
      const rows = arr(state.ledger).filter((entry) => entry.state === 'void' && !isOutside(entry)).slice(0, 100);
      if (!rows.length) return '';
      return `<div class="fmp-p-group" data-key="void">${lineHtml({ key:'void', cls:'head', title:t('taken_back_title', 'Taken back'), sub:earningsCount(rows.length), more:() => rows.map((entry) => entryLine(entry, num(entry.amount_cents), 'void')).join('') })}</div>`;
    }

    // -- How they are paid --
    function originText(slot){
      const origin = slot.origin;
      const from = !origin ? '' : ({ organization:t('everyone', 'Everyone'), role:t('role_default', '{name} role', { name:clean(origin.name) || clean(origin.id) }), group_type:t('group_type_default', '{name} groups', { name:clean(origin.name) || clean(origin.id) }), company_type:t('company_type_default', '{name} companies', { name:clean(origin.name) || clean(origin.id) }) })[clean(origin.type)] || clean(origin.name) || clean(origin.id);
      return !origin ? t('only_them', 'Only them') : slot.changed_above ? t('changed_for_them', 'Changed for them') : from;
    }
    function setupHtml(){
      const setup = state.setup;
      if (!setup || ctx.data.loading('rules')) return state.setupError ? `<div class="fmp-p-none">${esc(state.setupError)}</div>` : ui.skeleton(4);
      const slots = arr(setup.effective), choices = arr(setup.schedule_today), divided = obj(setup.distribution_today);
      const settings = (slot) => { const labels = parameters(slot.definition_rule_id || slot.rule_id); return [...new Set([...Object.keys(labels), ...Object.keys(obj(slot.params))])].map((key) => [key, obj(slot.params)[key] ?? labels[key]?.default]).filter(([, value]) => value !== undefined && value !== null && value !== '' && typeof value !== 'object').filter(([, value]) => value !== false).map(([key, value]) => [clean(labels[key]?.label) || plainKey(key), value === true ? '' : plainValue(key, value, currency())].filter(Boolean).join(' ')).join(' \u00b7 '); };
      const plans = arr(setup.entries).filter((entry) => entry.kind === 'plan' && clean(entry.effective_from) <= dayKey() && (!clean(entry.effective_through) || clean(entry.effective_through) >= dayKey())).map((entry) => clean(arr(state.plans).find((plan) => plan.id === entry.plan_id)?.name) || plainKey(entry.plan_id));
      const row = (key, title, sub, side, tooltip = '') => `<div class="fmp-p-line" data-key="${esc(key)}"><div class="fmp-p-line-head"><span class="fmp-p-line-name"${tip(tooltip)}><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span><span class="fmp-p-line-side">${esc(side)}</span></div></div>`;
      const change = ctx.can('setup.change') && window.FirstMatePeople?.compensationPanel ? ui.button({ label:t('change', 'Change'), icon:'fa-pen', attrs:'data-edit-setup' }) : '';
      const terms = obj(record()?.payment_terms);
      return `<section class="fmp-p-part" data-key="rules"><header class="acts"><b>${esc(plans.length ? plans.join(', ') : t('paid_for_title', 'Paid for'))}</b><small></small>${change}</header>${slots.map((slot) => row(`rule:${slot.rule_id}`, ruleName(slot.rule_id), settings(slot), originText(slot), clean(rules().find((rule) => rule.id === slot.rule_id)?.description))).join('') || `<div class="fmp-p-none">${esc(t('no_pay_rules', 'No pay set up'))}</div>`}</section>
        <section class="fmp-p-part" data-key="when"><header><b>${esc(t('paid_when', 'Paid when'))}</b></header>${choices.map((choice) => row(`when:${choice.earning_kind}`, choice.earning_kind === '*' ? t('everything', 'Everything') : kindLabel(choice.earning_kind), [clean(choice.schedule_name) || t('missing_schedule', 'A schedule that no longer exists'), clean(choice.timing_basis) === 'completed' ? t('once_completed', 'once the job is completed') : ''].filter(Boolean).join(' \u00b7 '), originText(choice), num(choice.clawback_cap_percent) && num(choice.clawback_cap_percent) < 100 ? t('cap', 'clawbacks capped at {percent}% of a check', { percent:num(choice.clawback_cap_percent) }) : '')).join('') || `<div class="fmp-p-none">${esc(t('no_schedule', 'No schedule'))}</div>`}${clean(terms.basis) ? row('terms', t('payment_terms', 'Payment terms'), '', core.termsLabel(terms)) : ''}</section>
        ${isGroup ? `<section class="fmp-p-part" data-key="split"><header><b>${esc(t('divided_members', 'Divided among members'))}</b></header>${row('split', clean(divided.mode) === 'split' ? methodText(divided) : t('paid_as_one', 'Paid as one'), '', '')}</section>` : ''}`;
    }
    /* Changing it is the People editor itself, which shows what a change would do before it is saved. */
    function editSetup(){
      if (editor || !ctx.can('setup.change') || !window.FirstMatePeople?.compensationPanel) return;
      state.at = 'setup';
      draw();
      const holder = document.createElement('div');
      holder.className = 'fmp-p-editor';
      holder.innerHTML = `<div class="fmp-p-editor-body" data-editor></div><div class="fmp-p-editor-foot">${ui.button({ label:t('cancel', 'Cancel'), tone:'quiet', attrs:'data-editor-cancel' })}${ui.button({ label:t('save', 'Save'), tone:'primary', attrs:'data-editor-save', disabled:true })}</div>`;
      shell.classList.add('editing');
      page.inert = true;
      shell.appendChild(holder);
      const save = holder.querySelector('[data-editor-save]'), group = record();
      const handle = window.FirstMatePeople.compensationPanel.mount(holder.querySelector('[data-editor]'), { orgId, branchId:clean(window.__APP?.userBranchId || 'default'), readOnly:false, onDirty:(dirty) => { save.disabled = !dirty; editor && (editor.dirty = dirty); },
        entity:{ kind:payee.type, id:payee.id, key:payeeKey(payee), name:payeeName(who()), ...(isGroup ? { traits:{ has_members:true }, members:arr(group?.members).map((member) => ({ id:clean(member.user_id), name:nameIn(directory().users, member.user_id) })) } : {}) } });
      void holder.offsetWidth;
      holder.classList.add('in');
      const close = () => {
        if (!editor) return;
        editor = null;
        page.inert = false; holder.inert = true; holder.classList.remove('in'); shell.classList.remove('editing');
        setTimeout(() => { handle?.destroy?.(); holder.remove(); }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280);
      };
      holder.addEventListener('click', async (event) => {
        if (event.target.closest('[data-editor-cancel]')) { close(); return; }
        if (!event.target.closest('[data-editor-save]')) return;
        save.disabled = true;
        // Nothing is read between the two: it would still say what is missing.
        ctx.data.hold(true);
        try {
          await handle.save();
          core.toast(t('pay_setup_saved', 'Pay changed')); close();
          // Saving posts no pay: their pay rules are asked again, and every screen reads what came of it.
          // What could not be worked out before is not said again until they have answered.
          const again = ctx.can('earnings.refresh');
          if (again) ctx.data.settle(problemsOf().filter((item) => item.kind === 'unresolved'));
          Promise.resolve(again && api.pay.refreshEarnings(orgId, [{ type:payee.type, id:payee.id }])).catch(() => null).then(() => { ctx.data.hold(false); return ctx.data.reload(); }).catch(() => null);
        }
        // The first save shows what it changes; the second saves it (compensation-panel.js).
        catch (error) { ctx.data.hold(false); save.disabled = false; if (error?.code !== 'preview_required') core.toast(t('not_done', 'That did not work'), clean(error?.message), false); else holder.querySelector('[data-comp-preview]')?.scrollIntoView({ block:'nearest', behavior:'smooth' }); }
      });
      editor = { dirty:false, close, destroy(){ handle?.destroy?.(); holder.remove(); } };
    }

    // -- Drawing --
    const shell = document.createElement('div');
    shell.className = 'fmp-who';
    shell.innerHTML = '<div class="fmp-who-page"><div></div><div class="fmp-p-problems"></div><div></div></div>';
    const page = shell.firstElementChild, [figures, wrong, main] = page.children;
    body.appendChild(shell);

    /* Someone asked to approve a pay run, without the right to see why: what that run pays this person. */
    function approverHtml(){
      const runs = arr(ctx.data.get('approvals')?.approvals).map((run) => ({ run, item:arr(run.items).find((item) => payeeKey(item.payee) === payeeKey(payee)) })).filter((row) => row.item);
      if (!runs.length) return ctx.data.loading('approvals') ? ui.skeleton(4) : ui.state({ icon:'fa-lock', title:t('not_available_person', 'Not available to you') });
      return runs.map(({ run, item }) => `<div class="fmp-p-sum" data-key="${esc(run.id)}"><div><span>${esc(t('to_pay', 'To pay'))}</span><b>${esc(money(item.net_cents, run.currency))}</b></div><div><span>${esc(t('pay_date', 'Pay date'))}</span><b>${esc(dateLabel(run.pay_date, { weekday:true }))}</b></div></div><section class="fmp-p-part" data-key="${esc(run.id)}:lines">${Object.entries(obj(item.subgroup_totals)).filter(([, cents]) => num(cents)).map(([kind, cents]) => lineHtml({ key:`${run.id}:${kind}`, title:kindLabel(kind), cents:['off_cycle', 'clawback'].includes(kind) ? -Math.abs(num(cents)) : num(cents) })).join('')}</section>`).join('');
    }
    function headHtml(){
      const person = who(), terms = obj(record()?.payment_terms);
      return ui.person(person, { size:36, sub:core.paidAs(person) === t('employee', 'Employee') ? '' : [core.paidAs(person), clean(terms.basis) === 'net_days' ? core.termsLabel(terms) : ''].filter(Boolean).join(' \u00b7 ') });
    }
    function draw(){
      if (dead) return;
      head?.(headHtml());
      const at = state.at;
      let html, top = '';
      if (!managed) html = approverHtml();
      else if (state.error) html = ui.state({ icon:'fa-triangle-exclamation', title:state.error, retry:true });
      else {
        const buckets = state.report ? owed() : [];
        const segments = ui.segments([{ id:'pay', label:t('pay', 'Pay') }, { id:'setup', label:t('how_paid', 'How they are paid') }], at, { attr:'data-at', label:t('pay', 'Pay') });
        const content = at === 'setup' ? setupHtml() : !state.report ? ui.skeleton(6) : owedHtml(buckets) + dividedHtml() + projectedHtml() + paymentsHtml() + takenBackHtml();
        top = figuresHtml(buckets);
        html = `<div class="fmp-who-at" data-key="at">${segments}</div><div class="fmp-who-content${state.moved ? ' moved' : ''}" data-key="content-${at}">${content}</div>`;
      }
      ui.patch(figures, top);
      ui.patch(main, html);
      land();
    }
    /* A link that names a part opens it, once what it shows is there. */
    function land(){
      if (!landing || !managed || !state.report) return;
      const part = { projected:'projected', payments:'payments', divided:'divided', ledger:'owed' }[landing];
      if (!part) { landing = ''; return; }
      if (part === 'projected' && state.projected === null) return;
      if (part === 'divided' && (state.units === null || state.ledger === null)) return;
      landing = '';
      if (part === 'projected' && state.projected) opened.add('projected');
      let target = page.querySelector(`[data-part="${part}"]`);
      if (part === 'divided') {
        // For a person: the newest share of a group's earning they were paid, with the figures behind it.
        const line = isGroup ? target?.querySelector('[data-line]') : [...page.querySelectorAll('[data-line]')].find((button) => arr(state.ledger).some((entry) => metaOf(entry).split && button.dataset.line.endsWith(`:${entry.id}`)));
        if (line) { opened.add(line.dataset.line); target = line; }
      }
      if (opened.size) draw();
      requestAnimationFrame(() => target?.isConnected && target.scrollIntoView({ block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    }

    // -- Reading --
    async function load(){
      if (!managed) { draw(); return; }
      const mine = ++token;
      const put = (key, value) => { if (dead || mine !== token) return; state[key] = value; if (key === 'ledger') state.byId = new Map(arr(value).map((entry) => [clean(entry.id), entry])); draw(); };
      await Promise.all([
        api.earnings.forPayee(orgId, payee.type, payee.id, { payment_limit:200 }).then((result) => { state.error = ''; put('report', (Array.isArray(result.earnings) ? result.earnings[0] : result.earnings) || {}); }, (error) => { if (!state.report) { state.error = clean(error?.message) || t('unavailable', 'This could not be loaded.'); draw(); } }),
        api.ledger.list(orgId, { payee_type:payee.type, payee_id:payee.id, limit:1000 }).then((result) => put('ledger', arr(result.entries)), () => put('ledger', state.ledger || [])),
        api.pay.units(orgId, payee).then((rows) => put('units', arr(rows)), () => put('units', state.units || [])),
        api.pay.setup(orgId, payee).then((value) => put('setup', obj(value)), (error) => { state.setupError = clean(error?.message) || t('unavailable', 'This could not be loaded.'); draw(); }),
        api.offCycle.list(orgId, { payee_type:payee.type, payee_id:payee.id }).then((rows) => put('offCycle', arr(rows)), () => {}),
        api.pay.plans(orgId).then((rows) => put('plans', arr(rows)), () => {}),
        api.pay.splitRules(orgId).then((rows) => put('splitRules', arr(rows)), () => {}),
        state.projecting ? api.pay.projected(orgId, payee).then((value) => put('projected', obj(value)), () => put('projected', state.projected || undefined)) : null
      ]);
    }
    const again = () => { clearTimeout(timer); timer = setTimeout(load, 80); };
    window.addEventListener('fm:payroll:updated', again);
    const watch = ctx.data.watch(managed ? ['dashboard', 'directory', 'rules', 'vocabulary', 'attention'] : ['approvals'], () => draw());

    // -- Doing --
    async function onClick(event){
      const at = (selector) => { const found = event.target.closest(selector); return found && page.contains(found) ? found : null; };
      const line = at('[data-line]');
      if (line) { const key = line.dataset.line; if (opened.has(key)) opened.delete(key); else opened.add(key); draw(); return; }
      const segment = at('[data-at]');
      if (segment) { state.at = segment.dataset.at; state.moved = true; draw(); return; }
      const run = at('[data-run]');
      if (run) { ctx.openRun(run.dataset.run); return; }
      const project = at('[data-project]');
      if (project) { const value = { id:project.dataset.project, title:project.dataset.projectTitle }; if (window.Portal?.modules?.request?.openProject) window.Portal.modules.request.openProject(value); else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ project:value } })); return; }
      if (at('[data-all]')) { state.all = true; draw(); return; }
      if (at('[data-edit-setup]')) { editSetup(); return; }
      if (at('[data-act="retry"]')) { state.error = ''; draw(); load(); return; }
      const record_ = at('[data-record]');
      // Starts on what they were last paid for.
      if (record_) { const last = arr(state.report?.entries).filter((entry) => num(entry.amount_cents) > 0 && !isOutside(entry)).sort((a, b) => clean(b.earned_at).localeCompare(clean(a.earned_at)))[0]; await core.recordPayment(ctx, record_, { payee:who(), kind:last?.kind, align:'start' }); return; }
      const remove = at('[data-remove]');
      if (remove && await ui.confirm(remove, { title:t('remove_confirm', 'Remove this payment? It was recorded by mistake and no pay run has taken it off.'), confirmLabel:t('remove', 'Remove'), tone:'danger' })) await ctx.perform(() => api.offCycle.remove(orgId, remove.dataset.remove), { root:shell, done:t('removed', 'Removed') });
    }
    page.addEventListener('click', onClick);
    draw();
    load();
    if (landing === 'change') editSetup();
    // What is wrong for them, each with its fix, is the attention list's own rows (attention.js).
    let problems = null;
    if (managed) core.view('attention').then((view) => { if (!dead) problems = view.rows(wrong, ctx, { payee, setup:() => editSetup() }); }, () => {});
    return {
      refresh:load,
      /** Another part of the same person, asked for by a link. */
      show(next){ if (!clean(next)) return; editor?.close(); landing = clean(next); state.at = TABS[landing] || 'pay'; draw(); if (landing === 'change') editSetup(); },
      context:() => ({ payee_type:payee.type, payee_id:payee.id, person:payeeName(who()), ...(state.report ? { owed:money(state.report.totals?.owed_cents, currency()) } : {}), problems:problemsOf().length, showing:state.at }),
      unsaved:() => !!editor?.dirty,
      letGo(){ if (editor) editor.dirty = false; },
      destroy(){ dead = true; clearTimeout(timer); window.removeEventListener('fm:payroll:updated', again); watch.stop(); problems?.destroy(); editor?.destroy(); shell.remove(); }
    };
  }

  function open(ctx, payee, { tab = '', onClose = null } = {}){
    let inner = null;
    const panel = ctx.panel({ id:`person:${payeeKey(payee)}`, label:t('pay_of', 'Pay of {name}', { name:payeeName(payee) }), width:480,
      canClose(_reason, self){
        if (!inner?.unsaved()) return true;
        ui.discard(self.el.querySelector('[data-sp-close]')).then((yes) => { if (yes) { inner.letGo(); self.close('close'); } });
        return false;
      },
      mount(body, self){ inner = draws(body, ctx, payee, { tab, head:(html) => (self || panel)?.header(html) }); return inner; }, onClose });
    return Object.assign(panel, { payee, show:(next) => inner?.show(next), context:() => inner?.context() || {} });
  }
  core.defineView('person', {
    open,
    mount(host, ctx){
      const { params } = ctx, id = clean(params.payee_id);
      if (!id) { host.innerHTML = ui.state({ icon:'fa-user', title:t('choose_someone', 'Choose a person') }); return {}; }
      host.innerHTML = '<div class="fmp-who-title"></div><div class="fmp-scroll"></div>';
      const [title, body] = host.children;
      const inner = draws(body, ctx, { type:clean(params.payee_type) || 'organization_user', id, name:clean(params.payee_name) }, { tab:clean(params.tab), head:(html) => ui.patch(title, html) });
      return { refresh:inner.refresh, destroy:inner.destroy, context:() => ({ suggest:'person', ...inner.context() }) };
    }
  });
})();
